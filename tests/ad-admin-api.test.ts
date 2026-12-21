import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test, { type TestContext } from 'node:test';
import { token } from '../lib/auth';
import { db } from '../lib/db';
import { GET as diagnostics } from '../app/api/advertising-feedback/route';
import { POST as retry } from '../app/api/advertising-feedback/retry/route';
import { POST as sendTest } from '../app/api/advertising-feedback/test/route';
import { GET as coverage, POST as backfill } from '../app/api/meta/ads/history/route';
import { deleteTestCustomers } from './identity-test-cleanup';

const post = (data: unknown) => new Request('https://example.test', { method: 'POST', body: JSON.stringify(data) });
const get = (params = '') => new Request('https://example.test/?' + params);

async function auth(t: TestContext) {
  const env = {
    AUTH_SECRET: randomUUID(), META_AD_ACCOUNT_ID: randomUUID(), META_ADS_ACCESS_TOKEN: randomUUID(),
    META_FEEDBACK_ENABLED: 'true', META_DATASET_ID: '1111', META_CAPI_ACCESS_TOKEN: randomUUID(),
    META_CAPI_TEST_DATASET_ID: '2222', META_CAPI_TEST_ACCESS_TOKEN: randomUUID(),
  };
  const old = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, v] of old) {
      if (v === undefined) delete process.env[key];
      else process.env[key] = v;
    }
  });
  const admin = await db.user.findFirstOrThrow({ where: { isActive: true, role: 'ADMIN' } });
  const sales = await db.user.findFirstOrThrow({ where: { isActive: true, role: 'SALES' } });
  let session = token(admin.id, admin.sessionVersion);
  t.mock.method(createRequire(import.meta.url)('next/headers'), 'cookies', async () => ({ get: () => ({ value: session }) }));
  return { admin, env, asSales() { session = token(sales.id, sales.sessionVersion); }, logout() { session = ''; } };
}

test('历史补拉按账户自然日分段，区分无记录、空结果、失败与完成，并能续拉', async t => {
  const { env } = await auth(t);
  const accountId = env.META_AD_ACCOUNT_ID, externalId = 'act_' + accountId;
  const runs: string[] = [];
  t.after(async () => {
    const jobs = await db.metaAdCoverage.findMany({ where: { accountId }, select: { runId: true } });
    const details = await db.metaSyncRun.findMany({ where: { id: { in: runs } }, select: { detail: true } });
    const ids = details.flatMap(row => (row.detail as { adFacts?: { runId: string } })?.adFacts?.runId ?? []);
    await db.syncJob.deleteMany({ where: { id: { in: ids.concat(jobs.map(j => j.runId)) } } });
    await db.metaSyncRun.deleteMany({ where: { id: { in: runs } } });
    await db.metaAdCoverage.deleteMany({ where: { accountId } });
    await db.metaAdAccount.deleteMany({ where: { externalId } });
    await db.leadSource.deleteMany({ where: { externalId } });
  });
  const range = { from: '2024-02-01', to: '2024-03-02' };
  const find = () => coverage(get(new URLSearchParams(range).toString()));
  assert.equal((await find()).status, 409);
  await db.metaAdAccount.create({ data: { externalId, name: accountId, timezone: 'America/Los_Angeles' } });
  const before = (await (await find()).json()).data;
  assert.equal(before.incompleteDays, 31);
  assert.equal(before.days[0].results[0].status, 'UNKNOWN');
  let fail = false;
  const dates = new Set<string>();
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith(externalId)) return Response.json({ id: externalId, name: accountId, currency: 'USD', timezone_name: 'America/Los_Angeles' });
    if (url.pathname.endsWith('insights')) {
      dates.add(url.searchParams.get('time_range') ?? '');
      if (fail && url.searchParams.get('breakdowns') === 'country') return Response.json({ error: { code: 2 } }, { status: 503 });
    }
    return Response.json({ data: [] });
  });
  const run = async (from: string, status: number) => {
    const response = await backfill(post({ ...range, from }));
    const result = await response.json();
    if (result.data?.runId) runs.push(result.data.runId);
    assert.equal(response.status, status, result.error);
    return result.data;
  };
  const first = await run(range.from, 200);
  assert.equal(first.to, '2024-03-01');
  assert.equal(first.nextFrom, range.to);
  fail = true;
  const last = await run(first.nextFrom, 502);
  assert.equal(last.retryFrom, range.to);
  const middle = (await (await find()).json()).data;
  assert.equal(middle.incompleteDays, 1);
  assert.equal(middle.days.at(-1).results[2].status, 'FAILED');
  assert.deepEqual(middle.days[0].results.map((r: { rowCount: number }) => r.rowCount), [0,0,0,0]);
  fail = false;
  assert.equal((await run(last.retryFrom, 200)).nextFrom, null);
  assert.equal((await (await find()).json()).data.incompleteDays, 0);
  assert.deepEqual([...dates].map(v => JSON.parse(v)), [
    { since: range.from, until: '2024-03-01' }, { since: range.to, until: range.to },
  ]);
  for (const bad of [{ from: '2024-02-30' }, { from: '2022-01-01' }, { from: '2024-03-04' }, { to: '2024-02-31' }, { accountId }]) {
    assert.equal((await backfill(post({ ...range, ...bad }))).status, 400);
  }
  assert.equal((await backfill(post({ from: '2099-01-01', to: '2099-01-01' }))).status, 400);
});

test('回传诊断只读脱敏，测试事件隔离于正式队列，定向重试仅发送指定失败事件', async t => {
  const { env, admin } = await auth(t);
  const customer = await db.customer.create({ data: { ownerId: admin.id, name: randomUUID() } });
  t.after(() => deleteTestCustomers({ where: { id: customer.id } }).then(() => {}));
  const secret = randomUUID(), eventId = randomUUID();
  const row = await db.advertisingFeedback.create({ data: {
    customerId: customer.id, status: 'FAILED', eventId, eventName: 'Lead', eventTime: new Date(),
    payload: { event_id: eventId, user_data: { em: [secret] } }, response: { httpStatus: 429, code: 4, message: secret, traceId: secret },
  } });
  const url = get('eventName=Lead&status=FAILED');
  const report = await (await diagnostics(url)).json();
  assert.equal(report.data.testConfigured, true);
  assert.ok(report.data.queue.pending >= 1);
  assert.ok(!JSON.stringify(report).includes(secret));
  assert.deepEqual(report.data.rows.find((r: { id:string }) => r.id === row.id).receipt, { httpStatus: 429, code: 4 });
  assert.equal((await diagnostics(get('status=FAKE'))).status, 400);
  const requests: { url: string; auth: string | null; body: string }[] = [];
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push({ url, auth: new Headers(init.headers).get('Authorization'), body: String(init.body) });
    return Response.json(fail ? { error: { message: secret, code: 2 } } : { events_received: 1 });
  });
  const sample = { testEventCode: 'TEST123', eventName: 'Purchase' };
  process.env.META_CAPI_TEST_DATASET_ID = env.META_DATASET_ID;
  assert.equal((await sendTest(post(sample))).status, 409);
  process.env.META_CAPI_TEST_DATASET_ID = env.META_CAPI_TEST_DATASET_ID;
  assert.equal((await sendTest(post({ ...sample, payload: {} }))).status, 400);
  assert.equal((await sendTest(post({}))).status, 400);
  assert.equal(requests.length, 0);
  assert.equal((await sendTest(post(sample))).status, 200);
  assert.ok(requests[0].url.endsWith('/2222/events'));
  assert.equal(requests[0].auth, 'Bearer ' + env.META_CAPI_TEST_ACCESS_TOKEN);
  assert.equal(JSON.parse(requests[0].body).test_event_code, sample.testEventCode);
  assert.equal(JSON.parse(requests[0].body).data[0].event_name, 'Purchase');
  assert.ok(!requests[0].body.includes(secret));
  fail = true;
  const rejected = await sendTest(post(sample));
  assert.equal(rejected.status, 502);
  assert.ok(!(await rejected.text()).includes(secret));
  assert.deepEqual(await db.advertisingFeedback.findUnique({ where: { id: row.id } }), row);
  fail = false;
  assert.equal((await retry(post({ id: row.id }))).status, 200);
  assert.ok(requests[2].url.endsWith('/1111/events'));
  assert.equal(JSON.parse(requests[2].body).data[0].event_id, eventId);
  assert.equal((await retry(post({ id: row.id }))).status, 409);
  assert.equal(requests.length, 3);
});

test('非管理员无法读取或操作历史补拉、诊断、单条重试和测试投递', async t => {
  const { asSales, logout } = await auth(t);
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  for (const denied of [403, 401]) {
    if (denied === 403) asSales(); else logout();
    for (const endpoint of [coverage, diagnostics, backfill, sendTest, retry]) {
      assert.equal((await endpoint(post({}))).status, denied);
    }
  }
  assert.equal(network.mock.callCount(), 0);
});
