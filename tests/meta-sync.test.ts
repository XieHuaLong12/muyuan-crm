import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { db } from '../lib/db';
import { token } from '../lib/auth';
import { POST as manual } from '../app/api/meta/sync/route';
import { GET as cron } from '../app/api/cron/meta-sync/route';
import { metaAdsStatus } from '../services/meta-ads-service';

test('Meta 同步分辨完整、部分和失败，失败时保留上次有效数据', async t => {
  const key = randomUUID();
  const account = `act_${key}`;
  const settings = { META_AD_ACCOUNT_ID: key, META_ADS_ACCESS_TOKEN: randomUUID(), META_SYNC_SECRET: randomUUID(),
    META_PAGE_ID: key, META_PAGE_ACCESS_TOKEN: randomUUID(), AUTH_SECRET: randomUUID() };
  const old = Object.keys(settings).map(name => [name, process.env[name]] as const);
  Object.assign(process.env, settings);
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true }, orderBy: { createdAt: 'asc' } });
  const session = token(admin.id, admin.sessionVersion);
  t.mock.method(createRequire(import.meta.url)('next/headers'), 'cookies', async () => ({ get: () => ({ value: session }) }));
  const runs: string[] = [], jobs: string[] = [];
  t.after(async () => {
    for (const [name, value] of old) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await db.syncJob.deleteMany({ where: { id: { in: jobs } } });
    await db.metaSyncRun.deleteMany({ where: { id: { in: runs } } });
    await db.adDailyMetric.deleteMany({ where: { accountId: key } });
    await db.adHourlyMetric.deleteMany({ where: { accountId: key } });
    await db.adDimension.deleteMany({ where: { accountId: key } });
    await db.campaign.deleteMany({ where: { externalId: key } });
    await db.leadSource.deleteMany({ where: { externalId: account } });
    await db.metaAdAccount.deleteMany({ where: { externalId: account } });
    await db.metaLeadForm.deleteMany({ where: { formId: key } });
    await db.$disconnect();
  });

  let fault = '';
  const graph = t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const path = url.pathname.split('/').at(-1), breakdown = url.searchParams.get('breakdowns');
    const name = fault || 'valid';
    const metric = { date_start: '2026-09-25', date_stop: '2026-09-25', spend: fault ? '99' : '7', account_currency: 'USD', impressions: '8', clicks: '1' };
    if (path === account) return Response.json({ id: account, name, currency: 'USD', timezone_name: 'UTC', account_status: 1 });
    if (fault === 'unavailable') {
      return Response.json({ error: { code: 190, message: settings.META_ADS_ACCESS_TOKEN } }, { status: 401 });
    }
    if (path === 'campaigns') return Response.json({ data: [{ id: key, name }] });
    if (fault === 'nullPage' && path === 'ads') return Response.json(null);
    if (fault === 'directory' && path === 'ads') {
      if (url.searchParams.get('after')) return Response.json({ error: { code: 2 } }, { status: 503 });
      url.searchParams.set('after', 'next');
      return Response.json({ data: [{ id: key, name, campaign_id: key, adset_id: key }], paging: { next: url.toString() } });
    }
    if (path === 'ads') return Response.json({ data: [{ id: key, name, campaign_id: key, adset_id: key }] });
    if (path === 'leadgen_forms') return Response.json({ data: [{ id: key, name, status: 'ACTIVE' }] });
    assert.equal(path, 'insights');
    if (url.searchParams.get('level') === 'campaign') {
      return Response.json({ data: [{ ...metric, campaign_id: key, spend: fault === 'campaign' ? 'invalid' : metric.spend }] });
    }
    if (fault === 'country' && breakdown === 'country') {
      return Response.json({ error: { code: 2, message: 'temporary' } }, { status: 503 });
    }
    const value = breakdown === 'country' ? 'DE' : breakdown === 'publisher_platform' ? 'facebook' : '01:00:00 - 01:59:59';
    const row = { ...metric, ad_id: key, ...(breakdown && { [breakdown]: value }) };
    const badHour = fault === 'hour' && breakdown?.startsWith('hourly');
    return Response.json({ data: badHour ? [row, { ...row, ad_id: 'bad', clicks: 'invalid' }] : [row] });
  });
  async function request(source: 'manual' | 'cron', kind: 'ads' | 'forms' | 'all' = 'ads') {
    const response = source === 'manual'
      ? await manual(new Request('https://example.test/api/meta/sync', { method: 'POST', body: JSON.stringify({ kind }) }))
      : await cron(new NextRequest(`https://example.test/api/cron/meta-sync?kind=${kind}`, { headers: { 'x-cron-secret': settings.META_SYNC_SECRET } }));
    const body = await response.json();
    for (const result of [body.data?.results?.ads, body.data?.results?.forms]) {
      if (result?.runId) runs.push(result.runId);
      if (result?.adFacts?.runId) jobs.push(result.adFacts.runId);
    }
    return { response, body };
  }
  async function snapshot() {
    return Promise.all([
      db.metaAdAccount.findUnique({ where: { externalId: account } }),
      db.campaign.findMany({ where: { externalId: key }, include: { metrics: true } }),
      db.adDimension.findMany({ where: { accountId: key } }),
      db.adDailyMetric.findMany({ where: { accountId: key }, orderBy: { grain: 'asc' } }),
      db.adHourlyMetric.findMany({ where: { accountId: key } }),
    ]);
  }
  const initial = await request('manual', 'all');
  assert.equal(initial.response.status, 200);
  assert.equal(initial.body.success, true);
  assert.equal(initial.body.data.results.ads.adFacts.succeeded, 4);
  assert.equal(initial.body.data.results.forms.forms.total, 1);
  const initialData = await snapshot();
  assert.equal(initialData[3].length, 3);
  assert.equal(initialData[4].length, 1);

  for (const [issue, source] of [['nullPage', 'manual'], ['country', 'manual'], ['hour', 'cron'], ['campaign', 'manual'], ['directory', 'cron']] as const) {
    await t.test(`${source} 同步遇到 ${issue} 异常`, async () => {
      const before = await snapshot();
      fault = issue;
      const { response, body } = await request(source);
      assert.equal(response.ok, false);
      assert.equal(body.success, false);
      assert.equal(body.data.status, 'PARTIAL');
      assert.ok(body.error);
      const result = body.data.results.ads;
      assert.equal(result.ok, false);
      const lastRun = (await metaAdsStatus()).lastRun;
      assert.equal(lastRun?.status, 'PARTIAL');
      assert.ok(lastRun?.error);
      const directoryFailed = issue === 'directory' || issue === 'nullPage';
      if (issue !== 'campaign') {
        const job = await db.syncJob.findUniqueOrThrow({ where: { id: result.adFacts.runId } });
        assert.equal(job.status, 'PARTIAL');
        assert.match(job.error ?? '', issue === 'country' ? /COUNTRY/ : directoryFailed ? /DIRECTORY/ : /HOURLY/);
      }
      const after = await snapshot();
      if (directoryFailed) assert.deepEqual(after[2], before[2], '任一页失败时不覆盖上次完整目录');
      else assert.equal(after[2][0].adName, issue, '广告目录正常更新');
      assert.equal(Number(after[3].find(r => r.grain === 'AD')?.spend), 99, '广告总花费正常更新');
      if (issue === 'country') {
        assert.deepEqual(after[3].find(r => r.grain === 'COUNTRY'), before[3].find(r => r.grain === 'COUNTRY'));
      } else if (issue === 'hour') {
        assert.deepEqual(after[4], before[4]);
      } else if (issue === 'campaign') {
        assert.deepEqual(after[1][0].metrics, before[1][0].metrics);
      }
    });
  }
  await t.test('各拉数维度全部失败时同步标记 FAILED，错误脱敏且已有明细不变', async () => {
    const before = await snapshot();
    fault = 'unavailable';
    const { response, body } = await request('cron');
    assert.equal(response.ok, false);
    assert.equal(body.success, false);
    assert.equal(body.data.status, 'FAILED');
    assert.equal(body.data.results.ads.adFacts.status, 'FAILED');
    assert.equal((await metaAdsStatus()).lastRun?.status, 'FAILED');
    assert.ok(!JSON.stringify(body).includes(settings.META_ADS_ACCESS_TOKEN));
    assert.deepEqual((await snapshot()).slice(1), before.slice(1));
  });
  await t.test('未配置广告账户时，定时任务保留表单结果但整体不报成功', async () => {
    const before = await snapshot();
    fault = '';
    delete process.env.META_AD_ACCOUNT_ID;
    const { response, body } = await request('cron', 'all');
    assert.equal(response.ok, false);
    assert.equal(body.success, false);
    assert.equal(body.data.results.ads.ok, false);
    assert.equal(body.data.results.forms.ok, true);
    assert.equal(body.data.status, 'PARTIAL');
    assert.match(body.error, /META_AD_ACCOUNT_ID/);
    assert.equal((await metaAdsStatus()).lastRun?.status, 'FAILED');
    assert.deepEqual(await snapshot(), before);
  });
  await t.test('表单未配置时，手动同步不发请求也不报成功', async () => {
    delete process.env.META_PAGE_ACCESS_TOKEN;
    const calls = graph.mock.callCount();
    const { response, body } = await request('manual', 'forms');
    assert.equal(response.ok, false);
    assert.equal(body.success, false);
    assert.match(body.error, /META_PAGE_ACCESS_TOKEN/);
    assert.equal(graph.mock.callCount(), calls);
  });
});
