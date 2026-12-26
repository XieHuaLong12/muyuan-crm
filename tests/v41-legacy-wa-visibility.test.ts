import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { db } from '../lib/db';
import { identityKey } from '../lib/contact-identity';
import { allowedWaMessages } from '../services/wa-visibility';
import { restrictedWaHistory, visibleWaHistory } from '../services/wa-metric-visibility';
import { legacyWaRows, visibleLegacyFollowUps } from '../services/wa-legacy-visibility';
import { businessKey } from '../services/wa-business-service';
import { communicationHistory } from '../services/communication-history-service';
import { taskInsight, actionCenter } from '../services/action-center-service';
import { countryCard } from '../services/country-card-service';
import { analyzeIncrementalCustomer, overrideCustomerIntelligence } from '../services/customer-intelligence-service';
import { customerTool, newRefs } from '../services/assistant/queries-service';
import { acceptTurn, getTurn } from '../services/assistant/conversation-service';
import { listTasks, updateTask, deleteTask } from '../services/task-service';
import { createSnapshot, readSnapshot } from '../services/assistant/snapshot-service';
import { createArtifact, getArtifact } from '../services/assistant/artifacts-service';
import { downloadFile, renderExport, requestExport } from '../services/assistant/exports-service';
import { generateWhatsAppReply, getConversation } from '../services/whatsapp-ai-service';
import { demandProfile, lossSuggestion, scanDemand, updateDemand } from '../services/demand-profile-service';
import { translateForCustomer, translateToChinese } from '../services/sales-copilot-service';
import { deleteTestCustomers } from './identity-test-cleanup';

test('旧版入口按 WhatsApp 原记录和会话双方撤权，保留获授权的历史', async (t) => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(['localhost', '127.0.0.1', 'mysql'].includes(url.hostname) && url.pathname.endsWith('_test'));
  const original = { ...process.env };
  process.env.AI_ASSISTANT_ENABLED = 'true';
  process.env.AI_ASSISTANT_CANVAS_ENABLED = 'true';
  let localAdapter: typeof fetch | undefined,
    unknown = 0;
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (!localAdapter) {
      unknown++;
      throw new Error('Unplanned provider call');
    }
    return localAdapter(input, init);
  });
  const marker = randomUUID(),
    provider = 'cloud_api',
    good = 'active-' + marker,
    bad = 'revoked-' + marker;
  // An arbitrary UUID can resemble a telephone number and be redacted in exports.
  const sentinel = marker.replace(/\d/g, (d) => String.fromCharCode(103 + Number(d)));
  const forbidden = 'private-' + sentinel,
    visible = 'public-' + sentinel;
  const ids: string[] = [],
    threads: string[] = [];
  const actor = await db.user.findUniqueOrThrow({ where: { email: 'admin@example.com' } });
  const sales = await db.user.findUniqueOrThrow({ where: { email: 'sales@example.com' } });
  const now = Date.now(),
    when = (days: number) => new Date(now - days * 86400000);
  const policy = async (accountId: string, mode: string) => {
    const key = businessKey(provider, accountId);
    await db.inboxBusinessPolicy.upsert({
      where: { key },
      create: { key, provider, accountId, mode, brand: 'isolated', alias: 'isolated', updatedBy: actor.id },
      update: { mode, version: { increment: 1 } },
    });
  };
  const clean = (v: unknown) => assert.equal(JSON.stringify(v).includes(forbidden), false, '受限正文或快照不应返回');
  t.after(async () => {
    for (const k of [
      'AI_ASSISTANT_ENABLED',
      'AI_ASSISTANT_CANVAS_ENABLED',
      'DEEPSEEK_API_KEY',
      'DEEPSEEK_BASE_URL',
      'AI_MODEL_MANAGEMENT_ENABLED',
      'AI_MANAGED_CALLS_PAUSED',
      'CRM_BLOCK_EXTERNAL',
    ]) {
      if (original[k] === undefined) delete process.env[k];
      else process.env[k] = original[k];
    }
    const artifacts = await db.assistantArtifact.findMany({ where: { threadId: { in: threads } }, select: { id: true } });
    const owned = { artifactId: { in: artifacts.map((a) => a.id) } };
    await db.assistantExport.deleteMany({ where: owned });
    await db.assistantRevision.deleteMany({ where: owned });
    await db.assistantArtifact.deleteMany({ where: { threadId: { in: threads } } });
    await db.assistantSnapshot.deleteMany({ where: { threadId: { in: threads } } });
    await db.assistantTurn.deleteMany({ where: { threadId: { in: threads } } });
    await db.assistantThread.deleteMany({ where: { id: { in: threads } } });
    await db.inboxBusinessPolicy.deleteMany({ where: { provider, accountId: { in: [good, bad] } } });
    await db.identityAudit.deleteMany({ where: { entityId: { in: ids } } });
    await db.inboxOperation.deleteMany({
      where: { assetId: { in: [businessKey(provider, good), businessKey(provider, bad)] } },
    });
    await deleteTestCustomers({ where: { id: { in: ids } } });
    assert.equal(unknown, 0);
  });
  const customer = async (suffix: string) => {
    const c = await db.customer.create({
      data: {
        ownerId: actor.id,
        name: marker + '-' + suffix,
        country: marker,
        inquiryAt: when(9),
        leadGrade: 'A',
        aiSummary: forbidden,
        aiNextAction: forbidden,
        aiReason: forbidden,
        lastInboundAt: when(1),
      },
    });
    ids.push(c.id);
    return c;
  };
  const mixed = await customer('mixed'),
    hidden = await customer('hidden');
  const room = async (accountId: string) => {
    const key = identityKey(accountId, mixed.id);
    const contact = await db.whatsAppContact.create({
      data: { identityKey: key, provider, accountId, peerId: 'local-' + marker, customerId: mixed.id, status: 'MANUAL' },
    });
    return db.whatsAppConversation.create({ data: { identityKey: key, contactId: contact.id, externalId: key } });
  };
  const active = await room(good),
    revoked = await room(bad);
  const add = (
    customerId: string,
    conversationId: string | null,
    account: string,
    text: string,
    direction: string,
    days: number,
  ) =>
    db.whatsAppMessage.create({
      data: {
        customerId,
        conversationId,
        source: provider,
        providerAccountId: account,
        content: text,
        direction,
        sentAt: when(days),
        status: direction === 'INBOUND' ? 'RECEIVED' : 'SENT',
        raw: '{}',
        waId: 'local-' + marker,
      },
    });
  await add(mixed.id, active.id, good, visible + ' hello', 'OUTBOUND', 7);
  const inbound = await add(mixed.id, active.id, good, visible + ' I need 60 pieces of mattresses.', 'INBOUND', 6);
  const wrongContact = await add(mixed.id, revoked.id, good, forbidden + ' wrong contact', 'INBOUND', 4);
  const wrongOrigin = await add(mixed.id, active.id, bad, forbidden + ' wrong origin', 'INBOUND', 3);
  await add(hidden.id, null, bad, forbidden + ' no room', 'OUTBOUND', 5);
  const last = await add(mixed.id, null, bad, forbidden + ' too expensive', 'INBOUND', 1);
  const intel = await db.customerIntelligence.create({
    data: {
      customerId: mixed.id,
      productsJson: '[]',
      summary: forbidden,
      lastAnalyzedMessageId: last.id,
      aiAnalysis: {
        score: 56,
        confidence: 60,
        intent: 'MEDIUM',
        customerType: 'WHOLESALE',
        summary: forbidden,
        concerns: [forbidden],
        lossReasons: ['PRICE_TOO_HIGH'],
      },
    },
  });
  await db.customerDemandField.createMany({
    data: [
      {
        customerId: mixed.id,
        field: 'size',
        value: forbidden,
        evidence: forbidden,
        evidenceAt: last.sentAt,
        source: 'RULE',
        status: 'SUGGESTED',
      },
      {
        customerId: mixed.id,
        field: 'quantity',
        value: '60',
        evidence: '60 pieces',
        evidenceAt: inbound.sentAt,
        source: 'RULE',
        status: 'CONFIRMED',
      },
      {
        customerId: mixed.id,
        field: 'port',
        value: 'Manually verified port',
        evidence: forbidden,
        evidenceAt: wrongOrigin.sentAt,
        source: 'HUMAN',
        status: 'CONFIRMED',
      },
    ],
  });
  const task = await db.task.create({
    data: {
      customerId: mixed.id,
      title: 'Manual ' + marker,
      description: 'Manual',
      source: 'MANUAL',
      createdBy: actor.id,
      dueDate: when(0),
    },
  });
  const aiTask = await db.task.create({
    data: {
      customerId: mixed.id,
      title: forbidden,
      description: forbidden,
      aiReason: forbidden,
      source: 'AI',
      automationKey: 'intelligence:' + mixed.id + ':' + last.id + ':follow',
      createdBy: actor.id,
      dueDate: when(0),
    },
  });
  const note = await db.followUp.create({
    data: { customerId: mixed.id, type: 'OTHER', content: forbidden, createdBy: actor.id, followUpAt: when(0) },
  });
  await db.inboxOperation.create({
    data: {
      key: identityKey(note.id),
      userId: actor.id,
      assetId: businessKey(provider, bad),
      threadId: revoked.id,
      audience: 'DM',
      reference: note.id,
      action: 'HANDOVER',
      snapshot: identityKey(note.id),
    },
  });
  const thread = await db.assistantThread.create({ data: { ownerId: actor.id, title: 'Privacy ' + marker } });
  threads.push(thread.id);
  const saveTurn = (refs: unknown, cards: unknown) =>
    db.assistantTurn.create({
      data: {
        ownerId: actor.id,
        threadId: thread.id,
        clientTurnId: randomUUID(),
        operationId: randomUUID(),
        fingerprint: identityKey(randomUUID()),
        question: 'history',
        status: 'DONE',
        progress: 'done',
        refs: JSON.parse(JSON.stringify(refs)),
        cards: JSON.parse(JSON.stringify(cards)),
      },
    });
  const legacy = await saveTurn({ customers: [mixed.id], tasks: [], products: [], orders: [], snapshots: [], admin: false }, [
    { type: 'answer', title: 'Old saved analysis', text: forbidden },
  ]);
  const context = () => ({ user: actor, refs: newRefs(), operationId: randomUUID(), now: new Date(), timezone: 'UTC' });
  await policy(good, 'READ_ONLY');
  await policy(bad, 'REVOKED');

  await t.test('V4.1 X02 X29 · 搜索、计数、旧通知和只读归档对撤权与撤回共享同一边界', async () => {
    const { pendingReplies } = await import('../services/crm-pending-reply-service');
    const { ownUnread, ownMessages, unifiedRooms } = await import('../services/inbox-rooms-service');
    const { archiveSelector, roomContext, roomMessages } = await import('../services/inbox-context-service');
    const hiddenText = 'oldnote' + sentinel;
    const archive = await add(mixed.id, null, good, visible + ' approved', 'INBOUND', 6);
    const fallback = await add(mixed.id, null, good, forbidden + ' indirect', 'INBOUND', 2);
    const recalled = await add(mixed.id, active.id, good, hiddenText, 'INBOUND', 1);
    try {
      await db.crmInbound.create({
        data: {
          messageId: fallback.id,
          customerId: mixed.id,
          conversationId: revoked.id,
          receivedAt: fallback.sentAt,
        },
      });
      await db.whatsAppMessage.update({ where: { id: recalled.id }, data: { status: 'REVOKED' } });
      const matches = (q: string) => unifiedRooms(actor, { q, platform: 'WHATSAPP' });
      await policy(bad, 'READ_ONLY');
      const pendingImports = async () =>
        (await pendingReplies({ id: mixed.id })).get(mixed.id)?.filter((r) => r.archive === archive.id);
      assert.deepEqual((await pendingImports())?.map((r) => r.incoming), [2]);
      const before = (await ownUnread(actor)).filter((r) => r.customerId === mixed.id && r.anchor === archive.id);
      assert.equal(before.length, 1);
      assert.ok(before[0].newest?.endsWith(fallback.id));
      await policy(bad, 'REVOKED');
      const after = (await ownUnread(actor)).filter((r) => r.customerId === mixed.id && !r.conversationId);
      assert.equal(after.length, 1);
      assert.deepEqual((await pendingImports())?.map((r) => r.incoming), [1]);
      assert.equal(Number(after[0].unread), 1, '撤权后只有原导入行可读');
      assert.ok(after[0].newest?.endsWith(archive.id));
      assert.deepEqual(await ownMessages(actor, when(8), before), [], '已取到的旧提醒也要重新鉴权');
      assert.equal((await matches(hiddenText)).counts.total, 0);
      assert.equal((await matches(forbidden + ' indirect')).counts.total, 0);
      assert.equal((await matches(visible + ' approved')).counts.total, 1);
      await assert.rejects(archiveSelector(actor, mixed.id, fallback.id), { status: 404 });
      const ctx = await roomContext(actor, {
        platform: 'WHATSAPP',
        customerId: mixed.id,
        archive: archive.id,
        audience: 'DM',
      });
      assert.equal(ctx.latest, archive.id);
      const rows = await roomMessages(ctx, { take: 10 });
      assert.deepEqual(
        rows.map((r) => r.id),
        [archive.id],
      );
    } finally {
      await policy(bad, 'REVOKED');
      await db.whatsAppMessage.deleteMany({ where: { id: { in: [archive.id, fallback.id, recalled.id] } } });
    }
  });
  await t.test('沟通档案的计数、预览、时间、游标与附件使用同一范围', async () => {
    const result = await communicationHistory(actor, { customer: mixed.id, q: marker });
    clean(result);
    assert.equal(result.total, 1);
    assert.equal(result.conversations[0].messageCount, 2);
    assert.equal(result.messages.at(-1)?.id, inbound.id);
    assert.equal((await communicationHistory(actor, { customer: hidden.id })).selected, null);
    assert.equal((await communicationHistory(actor, { customer: mixed.id, before: wrongOrigin.id })).viewingOlder, false);
    await assert.rejects(communicationHistory(sales, {}), { status: 403 });
  });
  await t.test('旧导入记录没有号码时，不能因其他号码停用丢失读取权限', async () => {
    const original = await db.whatsAppMessage.create({
      data: {
        customerId: mixed.id,
        source: provider,
        content: visible,
        direction: 'INBOUND',
        sentAt: when(8),
        status: 'RECEIVED',
        raw: '{}',
        waId: 'archive-' + marker,
      },
    });
    try {
      assert.equal(original.providerAccountId, null);
      assert.equal(await db.whatsAppMessage.count({ where: { id: original.id, ...(await legacyWaRows(mixed.id, actor)) } }), 1);
    } finally {
      await db.whatsAppMessage.delete({ where: { id: original.id } });
    }
  });
  await t.test('仅入站记录保存原会话时，撤权业务号不能借用无会话导入记录绕行', async () => {
    const inbound = await add(mixed.id, null, good, forbidden + ' inbound', 'INBOUND', 5);
    const readable = async () => db.whatsAppMessage.count({ where: { ...(await allowedWaMessages()), id: inbound.id } });
    try {
      await db.crmInbound.create({
        data: { messageId: inbound.id, customerId: mixed.id, conversationId: revoked.id, receivedAt: inbound.sentAt },
      });
      assert.equal(await readable(), 0);
      await policy(bad, 'READ_ONLY');
      assert.equal(await readable(), 1);
    } finally {
      await policy(bad, 'REVOKED');
      await db.whatsAppMessage.delete({ where: { id: inbound.id } });
    }
  });
  await t.test('孤立入站引用和联系人改绑时，历史、摘要、AI 任务和模型均按实际归属隔离', async () => {
    const old = await customer('old-link');
    const stale = await add(old.id, active.id, good, forbidden + ' moved', 'INBOUND', 6);
    const fallback = await add(old.id, null, good, forbidden + ' archived', 'INBOUND', 5);
    const allowed = await add(old.id, null, good, visible + ' original', 'INBOUND', 7);
    await db.crmInbound.create({
      data: { messageId: fallback.id, customerId: old.id, conversationId: revoked.id, receivedAt: fallback.sentAt },
    });
    await db.task.create({
      data: {
        customerId: old.id,
        title: forbidden,
        description: forbidden,
        source: 'AI',
        createdBy: actor.id,
        dueDate: new Date(),
      },
    });
    try {
      assert.deepEqual(await restrictedWaHistory([old.id]), new Set([old.id]));
      assert.equal(await db.customer.count({ where: { id: old.id, AND: [await visibleWaHistory()] } }), 0);
      const rows = await db.whatsAppMessage.findMany({ where: await legacyWaRows(old.id, actor), select: { id: true } });
      assert.deepEqual(rows, [{ id: allowed.id }]);
      const { pendingReplies } = await import('../services/crm-pending-reply-service');
      assert.deepEqual((await pendingReplies({ id: old.id })).get(old.id)?.map((r) => r.archive), [allowed.id]);
      const archive = await communicationHistory(actor, { customer: old.id, q: old.name });
      clean(archive);
      assert.deepEqual(
        archive.messages.map((m) => m.id),
        [allowed.id],
      );
      const tasks = await listTasks(actor, { customerId: old.id });
      clean(tasks);
      assert.equal(tasks.total, 0);
      await assert.rejects(analyzeIncrementalCustomer(old.id, actor), { status: 403 });
      await policy(bad, 'READ_ONLY');
      assert.ok((await restrictedWaHistory([old.id])).has(old.id));
      await db.whatsAppMessage.delete({ where: { id: stale.id } });
      assert.ok((await restrictedWaHistory([old.id])).has(old.id));
      await db.whatsAppMessage.delete({ where: { id: fallback.id } });
      assert.equal((await restrictedWaHistory([old.id])).size, 0);
    } finally {
      await policy(bad, 'REVOKED');
      await deleteTestCustomers({ where: { id: old.id } });
    }
  });
  await t.test('可读会话不会混入原记录停权号或其他客户的正文', async () => {
    const c = await getConversation(mixed.id, actor, active.id);
    clean(c);
    assert.equal(c.whatsappMessages.length, 2);
    await assert.rejects(getConversation(mixed.id, actor, revoked.id), { status: 403 });
    await assert.rejects(getConversation(mixed.id, sales, active.id), { status: 404 });
    await assert.rejects(translateToChinese(wrongOrigin.content, actor, mixed.id, wrongOrigin.id), { status: 403 });
    await assert.rejects(translateToChinese(wrongContact.content, actor, mixed.id, wrongContact.id), { status: 403 });
  });
  await t.test('旧助手只摘录可见消息，已保存的跨账号摘要与撤权前的卡片不可回放', async () => {
    const ctx = context();
    const history = await customerTool(ctx, 'get_chat_history', {}, mixed.id);
    clean(history);
    assert.ok(JSON.stringify(history).includes(visible));
    for (const tool of ['summarize_conversation', 'get_customer_detail', 'get_followup_history'] as const)
      clean(await customerTool(context(), tool, {}, mixed.id));
    clean(await getTurn(actor, legacy.id));
    await assert.rejects(
      acceptTurn(actor, thread.id, {
        clientTurnId: randomUUID(),
        text: 'history',
        context: { customerId: mixed.id, messageId: wrongContact.id },
      }),
      { status: 404 },
    );
    const saved = await saveTurn(ctx.refs, [history]);
    assert.ok(JSON.stringify(await getTurn(actor, saved.id)).includes(visible));
    await policy(good, 'REVOKED');
    try {
      assert.equal(JSON.stringify(await getTurn(actor, saved.id)).includes(visible), false);
    } finally {
      await policy(good, 'READ_ONLY');
    }
  });
  await t.test('旧模型的混合快照不能重放、覆盖或作为提示词发送', async () => {
    await assert.rejects(analyzeIncrementalCustomer(mixed.id, actor), { status: 403 });
    await assert.rejects(
      overrideCustomerIntelligence(
        {
          customerId: mixed.id,
          updatedAt: intel.updatedAt.toISOString(),
          reason: 'review',
          overrides: { summary: 'New summary' },
        },
        actor,
      ),
      { status: 403 },
    );
    assert.equal((await db.customerIntelligence.findUniqueOrThrow({ where: { customerId: mixed.id } })).summary, forbidden);
  });
  await t.test('采购需求区分人工确认、可追溯证据和隐藏字段，停权号拒绝扫描', async () => {
    const profile = await demandProfile(actor, mixed.id);
    clean(profile);
    assert.equal(profile.fields.find((f) => f.field === 'quantity')?.value, '60');
    assert.equal(profile.fields.find((f) => f.field === 'port')?.value, 'Manually verified port');
    await assert.rejects(scanDemand(actor, mixed.id, randomUUID(), revoked.id), { status: 403 });
    await assert.rejects(updateDemand(actor, { action: 'confirm', customerId: mixed.id, field: 'size' }), { status: 403 });
    clean(await scanDemand(actor, mixed.id, randomUUID(), active.id));
    clean(await lossSuggestion(actor, mixed.id));
    assert.equal(
      (await db.customerDemandField.findUniqueOrThrow({ where: { customerId_field: { customerId: mixed.id, field: 'size' } } }))
        .value,
      forbidden,
    );
  });
  await t.test('旧行动抽屉仅保留获准消息，AI 任务标题及建议不能透露混合快照', async () => {
    const detail = await taskInsight(actor, task.id);
    clean(detail);
    assert.equal(detail.timeline.filter((m) => m.kind === 'WHATSAPP').length, 2);
    const center = await actionCenter(actor, { view: 'ALL', q: marker });
    clean(center);
    assert.ok(center.tasks.some((r) => r.id === task.id));
    await assert.rejects(taskInsight(actor, aiTask.id), { status: 404 });
    const tasks = await listTasks(actor, { customerId: mixed.id });
    assert.equal(tasks.total, 1);
    clean(tasks);
    await assert.rejects(listTasks(actor, { cursor: aiTask.id }), { status: 400 });
    await assert.rejects(updateTask(aiTask.id, { status: 'DONE' }, actor), { status: 404 });
    await assert.rejects(deleteTask(aiTask.id, actor), { status: 404 });
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: aiTask.id } })).status, 'TODO');
  });
  await t.test('国家卡不计停权号触达与回复', async () => {
    const result = await countryCard(actor, { country: marker });
    assert.ok(!result.empty);
    assert.equal(result.sendMap.n, 1);
    clean(result);
  });
  await t.test('旧查询及撤权前真实导出文件按当前权限重新验证，恢复授权后原文件可用', async (sub) => {
    sub.after(() => policy(bad, 'REVOKED'));
    await policy(bad, 'READ_ONLY');
    const snapshot = await createSnapshot(actor, thread.id, { ids: [mixed.id], filters: {} });
    assert.equal(snapshot.rows[0].evidence, forbidden);
    const document = await createArtifact(actor, {
      threadId: thread.id,
      kind: 'document',
      sourceId: snapshot.id,
      title: 'Private report',
      text: snapshot.rows[0].evidence,
    });
    const job = await requestExport(actor, document.id, { baseRevision: document.revision, format: 'md' });
    await renderExport(actor, job.id);
    const body = Buffer.from((await downloadFile(actor, job.id)).bytes);
    assert.ok(body.toString().includes(forbidden));
    await policy(bad, 'REVOKED');
    clean(await readSnapshot(actor, snapshot.id));
    const revised = await createSnapshot(actor, thread.id, { ids: [mixed.id], filters: {} });
    clean(revised);
    await assert.rejects(getArtifact(actor, document.id), { status: 404 });
    await assert.rejects(downloadFile(actor, job.id), { status: 404 });
    const safe = await createArtifact(actor, {
      threadId: thread.id,
      kind: 'document',
      sourceId: revised.id,
      title: 'Current report',
    });
    clean(await getArtifact(actor, safe.id));
    await policy(bad, 'READ_ONLY');
    assert.deepEqual(Buffer.from((await downloadFile(actor, job.id)).bytes), body);
    await policy(bad, 'REVOKED');
  });
  await t.test('本地模型适配器只收到获准正文，等待模型期间停权的旧结果不再显示', async () => {
    const captured: string[] = [];
    let revoke = false;
    localAdapter = async (input, init) => {
      assert.equal(String(input), 'https://isolated-provider.invalid/chat/completions');
      const payload = JSON.parse(String(init?.body));
      captured.push(payload.messages[1].content);
      if (revoke) await policy(good, 'REVOKED');
      const result = payload.messages[0].content.includes('Translate')
        ? { translation: 'Hello', language: 'English' }
        : { reply: 'Thanks for the details.' };
      return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
    };
    Object.assign(process.env, {
      CRM_BLOCK_EXTERNAL: '0',
      DEEPSEEK_BASE_URL: 'https://isolated-provider.invalid',
      DEEPSEEK_API_KEY: 'synthetic-only',
      AI_MODEL_MANAGEMENT_ENABLED: 'false',
      AI_MANAGED_CALLS_PAUSED: 'false',
    });
    try {
      await generateWhatsAppReply(mixed.id, actor, undefined, randomUUID(), false, active.id);
      await translateForCustomer(actor, { customerId: mixed.id, conversationId: active.id, text: '您好' });
      assert.equal(captured.length, 2);
      assert.ok(captured.every((s) => s.includes(visible) && !s.includes(forbidden)));
      revoke = true;
      await assert.rejects(generateWhatsAppReply(mixed.id, actor, undefined, randomUUID(), false, active.id), { status: 403 });
      assert.equal(captured.length, 3);
      clean(captured);
    } finally {
      localAdapter = undefined;
      for (const k of [
        'DEEPSEEK_API_KEY',
        'DEEPSEEK_BASE_URL',
        'AI_MODEL_MANAGEMENT_ENABLED',
        'AI_MANAGED_CALLS_PAUSED',
        'CRM_BLOCK_EXTERNAL',
      ]) {
        if (original[k] === undefined) delete process.env[k];
        else process.env[k] = original[k];
      }
      await policy(good, 'READ_ONLY');
    }
  });
  await t.test('恢复读取后重新使用原记录，无需复制、删除或重置消息', async () => {
    await policy(bad, 'READ_ONLY');
    const result = await communicationHistory(actor, { customer: mixed.id, q: marker });
    assert.equal(result.total, 2);
    assert.equal(result.messages.length, 5);
    assert.ok(JSON.stringify(await getTurn(actor, legacy.id)).includes(forbidden));
    assert.ok(JSON.stringify(await demandProfile(actor, mixed.id)).includes(forbidden));
  });
  await t.test('消息撤回后原始历史、助手、AI 标题、交接和需求引文都不能回放', async () => {
    const archive = await db.followUp.create({
      data: { customerId: mixed.id, type: 'OTHER', content: forbidden, createdBy: actor.id, followUpAt: when(0) },
    });
    await db.inboxOperation.create({
      data: {
        key: identityKey(archive.id),
        userId: actor.id,
        assetId: businessKey(provider, bad),
        threadId: last.id,
        audience: 'DM',
        reference: archive.id,
        action: 'HANDOVER',
        snapshot: identityKey(archive.id),
      },
    });
    const snapshot = await createSnapshot(actor, thread.id, { ids: [mixed.id], filters: {} });
    assert.equal(snapshot.rows[0].evidence, forbidden);
    await db.whatsAppMessage.update({ where: { id: last.id }, data: { messageType: 'DELETED', content: '[消息已撤回]' } });
    assert.ok((await restrictedWaHistory([mixed.id])).has(mixed.id));
    assert.equal(await db.whatsAppMessage.count({ where: { id: last.id, ...(await legacyWaRows(mixed.id, actor)) } }), 0);
    assert.equal(await db.followUp.count({ where: { id: archive.id, AND: [await visibleLegacyFollowUps(actor)] } }), 0);
    const history = await communicationHistory(actor, { customer: mixed.id, q: marker });
    assert.ok(history.messages.every((m) => m.id !== last.id));
    clean(await getTurn(actor, legacy.id));
    clean(await readSnapshot(actor, snapshot.id));
    const profile = await demandProfile(actor, mixed.id);
    clean(profile.fields.find((f) => f.field === 'size'));
    assert.equal(profile.fields.find((f) => f.field === 'quantity')?.value, '60');
    await db.whatsAppMessage.update({
      where: { id: wrongOrigin.id },
      data: { messageType: 'DELETED', content: '[消息已撤回]' },
    });
    clean(await demandProfile(actor, mixed.id));
    await assert.rejects(taskInsight(actor, aiTask.id), { status: 404 });
    await assert.rejects(analyzeIncrementalCustomer(mixed.id, actor), { status: 403 });
    assert.equal(await db.customerDemandField.count({ where: { customerId: mixed.id, field: 'size', value: forbidden } }), 1);
  });
});
