import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { db } from '../lib/db';
import { HttpError, type Actor } from '../lib/auth';
import { initialRouting, json } from '../services/ai/config';
import { reportFacts } from '../services/admin-report-service';
import { generateReportAi, readReportAi, reportAiKey } from '../services/report-ai';
import { dispatch } from '../services/assistant/conversation-service';

test('R07 · 隔离库并发预占、模型拒绝、超时、错误证据与报告只读追问', async () => {
  const location = new URL(process.env.DATABASE_URL!);
  assert.ok(
    ['localhost', '127.0.0.1', 'mysql'].includes(location.hostname) && location.pathname.endsWith('_test'),
  );
  const user: Actor = await db.user.findUniqueOrThrow({ where: { email: 'admin@example.com' } });
  const sales: Actor = await db.user.findUniqueOrThrow({ where: { email: 'sales@example.com' } });
  assert.equal(await db.aiConfig.count({ where: { scope: 'system' } }), 0);
  assert.equal(await db.aiBudgetPeriod.count({ where: { scope: 'system' } }), 0);

  const old = { ...process.env },
    fetch = globalThis.fetch;
  const marker = randomUUID();
  const variables = {
    AUTH_SECRET: marker,
    AI_ASSISTANT_ENABLED: 'true',
    AI_MODEL_MANAGEMENT_ENABLED: 'true',
    AI_MANAGED_CALLS_PAUSED: 'false',
    CRM_BLOCK_EXTERNAL: '0',
    OPENAI_API_KEY: 'test-' + marker,
    OPENAI_BASE_URL: 'https://api.openai.com/v1',
    DEEPSEEK_API_KEY: '',
  };
  let mode = 'ok',
    calls = 0,
    prefix = '';
  // No request can leave this test, including for other URLs.
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.equal(String(url), 'https://api.openai.com/v1/responses');
    const input = JSON.parse(JSON.parse(String(init?.body)).input[1].content);
    assert.ok(input.evidence.length > 0);
    assert.ok(input.evidence.every((e: object) => Object.keys(e).sort().join(',') === 'id,text,title'));
    assert.doesNotMatch(JSON.stringify(input), /@example|phone|whatsapp|actorId|customerId/i);
    if (mode === 'forbidden') return Response.json({ error: { message: marker } }, { status: 403 });
    if (mode === 'timeout') throw new DOMException(marker, 'TimeoutError');
    const answer = { headlineId: 'E1', evidenceIds: [mode === 'invalid' ? 'E999' : 'E1'], insightIds: [] };
    return Response.json({
      model: 'gpt-6-luna',
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }],
      usage: { input_tokens: 120, output_tokens: 25 },
    });
  };
  try {
    Object.assign(process.env, variables);
    const cfg = initialRouting();
    cfg.providers.openai = true;
    for (const route of cfg.scenes) route.enabled = route.scene === 'boss_brief';
    await db.aiConfig.create({
      data: { scope: 'system', version: 1, managed: true, updatedBy: marker, routing: json(cfg) },
    });
    const facts = await reportFacts(user, { range: 'month' });
    const scope = { reportId: facts.id, query: facts.query };
    prefix = reportAiKey(user, facts, 'test').prefix;
    assert.equal((await readReportAi(user, facts)).status, 'blocked');
    assert.equal((await generateReportAi(user, scope)).status, 'blocked');
    assert.equal(calls, 0);
    await db.aiBudgetPeriod.create({
      data: {
        id: marker,
        provider: 'openai',
        currency: 'USD',
        timezone: 'Asia/Shanghai',
        startAt: new Date(Date.now() - 3_600_000),
        endAt: new Date(Date.now() + 3_600_000),
        limitUnits: 10_000_000,
      },
    });
    assert.equal((await readReportAi(user, facts)).status, 'idle');
    await assert.rejects(
      generateReportAi(user, { ...scope, reportId: '0'.repeat(64) }),
      (e) => e instanceof HttpError && e.status === 409,
    );
    assert.equal(calls, 0);

    const answers = await Promise.all([generateReportAi(user, scope), generateReportAi(user, scope)]);
    assert.ok(
      answers.some((v) => v.status === 'ready'),
      JSON.stringify(answers),
    );
    assert.ok(answers.every((v) => ['pending', 'ready'].includes(v.status)));
    assert.equal((await generateReportAi(user, scope)).status, 'ready');
    assert.equal((await readReportAi(user, facts)).status, 'ready');
    assert.equal(calls, 1);

    const question = { ...scope, mode: 'report', text: '成交来源如何核实？' };
    const before = await db.assistantTurn.count();
    const ask = (actor: Actor, body: unknown) => dispatch(actor, 'turns', {}, 'POST', body, {});
    assert.ok(JSON.stringify(await ask(user, question)).includes(facts.label));
    await assert.rejects(ask(sales, question), (e) => e instanceof HttpError && e.status === 403);
    await assert.rejects(
      ask(user, { ...question, reportId: '0'.repeat(64) }),
      (e) => e instanceof HttpError && e.status === 409,
    );
    assert.match(JSON.stringify(await ask(user, { ...question, text: '修改客户资料' })), /未执行/);
    assert.equal(await db.assistantTurn.count(), before);
    assert.equal(calls, 1);

    for (const [failure, message] of [
      ['invalid', /证据/],
      ['timeout', /超时/],
      ['forbidden', /拒绝/],
    ] as const) {
      mode = failure;
      await db.aiConfig.updateMany({
        where: { scope: 'system', updatedBy: marker },
        data: { version: { increment: 1 } },
      });
      assert.equal((await readReportAi(user, facts)).status, 'idle');
      const result = await generateReportAi(user, scope);
      assert.equal(result.status, 'failed');
      assert.match(result.reason, message);
      assert.ok(!result.reason.includes(marker));
      assert.equal((await generateReportAi(user, scope)).status, 'failed');
    }
    assert.equal(calls, 4);
    assert.equal(await db.aiUsageLog.count({ where: { periodId: marker, scene: 'boss_brief' } }), 4);
    await db.aiConfig.updateMany({
      where: { scope: 'system', updatedBy: marker },
      data: { version: { increment: 1 } },
    });
    assert.match((await generateReportAi(user, scope)).reason, /频繁/);
    assert.equal(calls, 4);
  } finally {
    globalThis.fetch = fetch;
    for (const k of Object.keys(variables)) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
    if (prefix) await db.dailyAdInsight.deleteMany({ where: { reportKey: { startsWith: prefix } } });
    await db.aiUsageLog.deleteMany({ where: { periodId: marker, scene: 'boss_brief' } });
    await db.aiBudgetPeriod.deleteMany({ where: { id: marker } });
    await db.aiConfig.deleteMany({ where: { scope: 'system', updatedBy: marker } });
    await db.$disconnect();
  }
});
