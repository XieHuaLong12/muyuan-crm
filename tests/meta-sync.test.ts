import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { db } from '../lib/db';
import { token } from '../lib/auth';
import { POST as manual } from '../app/api/meta/sync/route';
import { GET as cron } from '../app/api/cron/meta-sync/route';
import { metaAdsStatus, syncAds } from '../services/meta-ads-service';
import { defaultMetaRange, metaInsightParams } from '../services/meta-sync-rows';

test('默认同步按广告账户时区取截至昨天的 30 个完整自然日，跨夏令时仍按自然日', () => {
  const now = new Date('2026-03-15T01:00:00Z');
  assert.deepEqual(defaultMetaRange('America/Los_Angeles', now), { from: '2026-02-12', to: '2026-03-13' });
  assert.deepEqual(defaultMetaRange('Asia/Shanghai', now), { from: '2026-02-13', to: '2026-03-14' });
  assert.throws(() => defaultMetaRange('', now), /时区/);
  assert.throws(() => defaultMetaRange('Invalid/Timezone', now), /时区/);
  assert.throws(() => metaInsightParams({ from: '2026-02-29', to: '2026-03-01' }), /有效/);
  assert.throws(() => metaInsightParams({ from: '2026-01-01', to: '2026-01-31' }), /30 天/);
});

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
    await db.metaAdCoverage.deleteMany({ where: { accountId: key } });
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
    const date = JSON.parse(url.searchParams.get('time_range') || '{}').since;
    const metric = { date_start: date, date_stop: date, spend: fault === 'unsupported' ? '80' : fault ? '99' : '7', account_currency: 'USD', impressions: '8', clicks: '1' };
    if (path === account) return Response.json({ id: account, name, currency: 'USD', timezone_name: fault === 'purchases' ? '' : 'UTC', account_status: 1 });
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
    if (fault === 'empty') return Response.json({ data: [] });
    if (url.searchParams.get('level') === 'campaign') {
      return Response.json({ data: [{ ...metric, campaign_id: key, spend: fault === 'campaign' ? 'invalid' : metric.spend }] });
    }
    if (fault === 'country' && breakdown === 'country') {
      return Response.json({ error: { code: 2, message: 'temporary' } }, { status: 503 });
    }
    const value = breakdown === 'country' ? 'DE' : breakdown === 'publisher_platform' ? 'facebook' : '01:00:00 - 01:59:59';
    const row = { ...metric, ad_id: key, ...(breakdown && { [breakdown]: value }) };
    if (!breakdown && url.searchParams.get('fields')?.includes('purchase_roas')) {
      if (fault === 'unsupported') return Response.json({ error: { code: 100, message: 'purchase_roas not supported' } }, { status: 400 });
      if (fault === 'purchases') return Response.json({ data: [
        { ...row, actions: [{ action_type: 'lead', value: '3' }, { action_type: 'purchase', value: '1' }, { action_type: 'omni_purchase', value: '1.25' }],
          action_values: [{ action_type: 'omni_purchase', value: '103.45' }, { action_type: 'offsite_conversion.fb_pixel_purchase', value: '100' }],
          purchase_roas: [{ action_type: 'omni_purchase', value: '1.045' }] },
        { ...row, ad_id: `${key}-zero`, actions: [{ action_type: 'purchase', value: '0' }] },
        { ...row, ad_id: `${key}-unknown`, actions: null },
      ] });
      if (fault === 'duplicate') return Response.json({ data: [row, row] });
      if (fault === 'outside') return Response.json({ data: [{ ...row, date_start: '2000-01-01', date_stop: '2000-01-01' }] });
    }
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
  assert.equal(await db.metaAdCoverage.count({ where: { accountId: key, status: 'OK' } }), 120);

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
    assert.equal(await db.metaAdCoverage.count({ where: { runId: body.data.results.ads.adFacts.runId, status: 'FAILED' } }), 120);
  });
  await t.test('指定日期覆盖 5 个维度，购买别名不重复计数，缺失、零与空日分开保存', async () => {
    const range = { from: '2020-02-28', to: '2020-03-01' };
    const where = { accountId: key, metricDate: new Date(range.from), grain: 'AD' };
    async function sync(issue: string) {
      fault = issue;
      const result = await syncAds(range);
      runs.push(result.runId);
      assert.ok('adFacts' in result, result.error);
      jobs.push(result.adFacts.runId);
      return result;
    }
    const before = graph.mock.callCount();
    const result = await sync('purchases');
    assert.equal(result.status, 'OK');
    const insights = graph.mock.calls.slice(before).map(call => new URL(String(call.arguments[0]))).filter(url => url.pathname.endsWith('/insights'));
    assert.equal(insights.length, 5);
    for (const { searchParams } of insights) {
      assert.equal(searchParams.has('date_preset'), false);
      assert.deepEqual(JSON.parse(searchParams.get('time_range')!), { since: range.from, until: range.to });
      assert.equal(searchParams.get('action_report_time'), 'impression');
      assert.equal(searchParams.get('use_unified_attribution_setting'), 'true');
      const adDay = searchParams.get('level') === 'ad' && !searchParams.has('breakdowns');
      for (const field of ['action_values', 'purchase_roas']) assert.equal(searchParams.get('fields')?.split(',').includes(field), adDay);
    }
    const [ad, unknown, zero] = await db.adDailyMetric.findMany({ where, orderBy: { adId: 'asc' } });
    assert.equal(ad.leads, 3);
    assert.equal(ad.metaPurchases?.toString(), '1.25');
    assert.equal(ad.metaPurchaseValue?.toString(), '103.45');
    assert.equal(ad.metaPurchaseRoas?.toString(), '1.045');
    assert.equal(ad.metaAttribution, 'impression:unified_adset');
    assert.equal(zero.metaPurchases?.toString(), '0');
    assert.equal(zero.metaPurchaseValue, null);
    assert.equal(unknown.metaPurchases, null);
    assert.equal(unknown.metaPurchaseRoas, null);
    const coverage = await db.metaAdCoverage.findMany({ where: { runId: result.adFacts.runId } });
    assert.equal(coverage.length, 12);
    assert.equal(coverage.filter(c => !c.rowCount && c.status === 'OK').length, 8);
    assert.equal(coverage.find(c => c.grain === 'AD' && c.rowCount)?.rowCount, 3);
    const duplicate = await sync('duplicate');
    assert.equal(duplicate.status, 'PARTIAL');
    assert.match(duplicate.error, /重复统计行/);
    assert.deepEqual(await db.adDailyMetric.findMany({ where, orderBy: { adId: 'asc' } }), [ad, unknown, zero]);
    const outside = await sync('outside');
    assert.equal(outside.status, 'PARTIAL');
    assert.deepEqual(await db.adDailyMetric.findMany({ where, orderBy: { adId: 'asc' } }), [ad, unknown, zero]);
    assert.equal(await db.metaAdCoverage.count({ where: { runId: outside.adFacts.runId, status: 'FAILED', grain: 'AD' } }), 3);
    const fallback = await sync('unsupported');
    assert.equal(fallback.status, 'PARTIAL');
    assert.match(fallback.error, /purchase_roas/);
    const basic = await db.adDailyMetric.findMany({ where, orderBy: { adId: 'asc' } });
    assert.deepEqual(basic.map(row => row.id), [ad.id, unknown.id, zero.id]);
    assert.equal(basic[0].metaPurchaseValue?.toString(), '103.45', '购买字段降级时保留上次购买记录');
    assert.equal(basic[0].spend.toString(), '80');
    assert.equal(await db.metaAdCoverage.count({ where: { runId: fallback.adFacts.runId, status: 'PARTIAL', grain: 'AD' } }), 3);
    const byHour = await db.adHourlyMetric.findMany({ where: { accountId: key, metricDate: where.metricDate } });
    const empty = await sync('empty');
    assert.equal(empty.status, 'PARTIAL');
    assert.match(empty.error, /保留历史数据/);
    const after = await db.metaAdCoverage.findMany({ where: { runId: empty.adFacts.runId } });
    assert.deepEqual(after.map(item => item.id).sort(), coverage.map(item => item.id).sort());
    assert.equal(after.filter(item => item.status === 'OK' && item.rowCount === 0).length, 8);
    assert.equal(after.filter(item => item.status === 'PARTIAL' && item.rowCount === 0 && item.metricDate.getTime() === where.metricDate.getTime()).length, 4);
    assert.deepEqual(await db.adDailyMetric.findMany({ where, orderBy: { adId: 'asc' } }), basic);
    assert.deepEqual(await db.adHourlyMetric.findMany({ where: { accountId: key, metricDate: where.metricDate } }), byHour);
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
