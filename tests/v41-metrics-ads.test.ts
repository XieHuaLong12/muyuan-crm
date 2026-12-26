import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { db } from '../lib/db';
import { HttpError } from '../lib/auth';
import { adsEnv, verifyAdvertisingAccount } from '../services/meta-ads-service';
import { adReconciliation } from '../services/ad-reconciliation-service';
import { readMediaFacts } from '../services/ad-spend-service';
import { adHistoryCoverage, advertisingAccounts, syncAdHistory } from '../services/meta-ad-history-service';
import { creativeOverview, refreshCreative, trustedCreativePreview } from '../services/ad-creative-service';
import { adsAnalytics, adFactDetail } from '../services/identity-analytics-service';
import { getExpenses } from '../services/expense-service';
import { freezeOrderAttribution } from '../services/order-attribution-service';

const uid = () => randomUUID();
const blocked = (e: unknown) => e instanceof HttpError && e.status === 403;
test('V4.1 X14/X15 · 账户凭据与零日隔离、重拉失败保留可信值、素材权限、模型切换、冻结订单与指标穿透', async (t) => {
  const [admin, sales] = await Promise.all(
    ['ADMIN', 'SALES'].map((role) => db.user.findFirstOrThrow({ where: { role, isActive: true } })),
  );
  const first = String(Date.now()),
    second = String(Number(first) + 1),
    third = String(Number(first) + 2);
  const accounts = [first, second, third],
    identities = accounts.flatMap((v) => [v, 'act_' + v]);
  const credentials = {
    META_AD_ACCOUNT_ID: 'act_' + first,
    META_ADS_ACCESS_TOKEN: uid(),
    META_AD_ACCOUNTS: 'act_' + second + ',' + second + ',' + third,
    ['META_ADS_ACCESS_TOKEN_' + second]: uid(),
  };
  const previous = Object.keys(credentials).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, credentials);
  const [ad1, ad2, creative, campaign] = [uid(), uid(), uid(), uid()];
  const ads = [ad1, ad2];
  const range = { from: '2022-04-04', to: '2022-04-05' },
    metricDate = new Date(range.from);
  const runs: string[] = [],
    jobs: string[] = [];
  const c = await db.customer.create({
    data: {
      name: uid(),
      ownerId: admin.id,
      stage: 'QUOTED',
      countryCode: 'AU',
      purchaseType: 'WHOLESALE',
      manualFields: { purchaseType: { source: 'manual' } },
    },
  });
  const owner = { customerId: c.id };
  t.after(async () => {
    for (const [k, v] of previous) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    const accountId = { in: identities };
    const scope = { accountId };
    await db.orderAttribution.deleteMany({ where: { order: owner } });
    await db.order.deleteMany({ where: owner });
    await db.deal.deleteMany({ where: owner });
    await db.customerLeadAttribution.deleteMany({ where: owner });
    await db.quotation.deleteMany({ where: owner });
    await db.workflowEvent.deleteMany({ where: owner });
    await db.customer.delete({ where: { id: c.id } });
    await db.adDailyMetric.deleteMany({ where: scope });
    await db.adHourlyMetric.deleteMany({ where: scope });
    await db.adDimension.deleteMany({ where: scope });
    await db.metaAdCoverage.deleteMany({ where: scope });
    await db.adVerifiedDay.deleteMany({ where: scope });
    await db.adSyncCheckpoint.deleteMany({ where: scope });
    await db.adCreativeSnapshot.deleteMany({ where: scope });
    await db.metaAdAccount.deleteMany({ where: { externalId: accountId } });
    await db.leadSource.deleteMany({ where: { externalId: accountId } });
    await db.syncJob.deleteMany({ where: { id: { in: jobs } } });
    await db.metaSyncRun.deleteMany({ where: { id: { in: runs } } });
  });
  const calls: string[] = [];
  let failure = '',
    wrong = false;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input)),
      op = url.pathname.split('/').at(-1)!;
    const id = url.pathname.includes('/act_' + first) ? first : second;
    const auth = new Headers(init?.headers).get('authorization');
    if (
      auth !==
      'Bearer ' + (id === first ? credentials.META_ADS_ACCESS_TOKEN : credentials['META_ADS_ACCESS_TOKEN_' + second])
    )
      wrong = true;
    calls.push(id);
    if (op === ad1) {
      if (failure === 'creative') return Response.json({ error: { code: 10 } }, { status: 403 });
      return Response.json({
        id: ad1,
        account_id: second,
        creative: {
          id: creative,
          title: '隔离素材',
          body: '目录文案',
          thumbnail_url: 'https://assets.fbcdn.net/creative.jpg',
          object_story_spec: { link_data: { call_to_action: { value: { lead_gen_form_id: '42' } } } },
        },
        adset: { targeting: { geo_locations: { countries: ['AU'], regions: [{ name: 'Sydney' }] } } },
      });
    }
    if (op === 'act_' + id)
      return Response.json({
        id: op,
        name: '账户 ' + id,
        currency: 'USD',
        timezone_name: id === first ? 'Asia/Shanghai' : 'Australia/Sydney',
        account_status: 1,
      });
    if (op === 'campaigns' || url.searchParams.get('level') === 'campaign') return Response.json({ data: [] });
    if (op === 'ads')
      return Response.json({
        data: ads.map((ad) => ({
          id: ad,
          name: '广告 ' + ad,
          campaign_id: campaign,
          adset_id: campaign,
          creative: { id: creative },
        })),
      });
    if (op !== 'insights') throw new Error('未知读请求');
    const breakdown = url.searchParams.get('breakdowns');
    if (failure === 'failed' && !breakdown) return Response.json({ error: { code: 2, message: 'temporary' } }, { status: 503 });
    const data = ads.map((ad) => ({
      ad_id: ad,
      date_start: range.from,
      date_stop: range.from,
      account_currency: 'USD',
      impressions: '10',
      clicks: '3',
      spend: failure === 'short' ? '80' : ad === ad1 ? '30' : '70',
      ...(breakdown
        ? {
            [breakdown]:
              breakdown === 'country' ? 'AU' : breakdown === 'publisher_platform' ? 'facebook' : '02:00:00 - 02:59:59',
          }
        : {}),
    }));
    return Response.json({ data: failure === 'short' ? [data[0]] : data });
  });
  await assert.rejects(verifyAdvertisingAccount(second, sales), blocked);
  await assert.rejects(verifyAdvertisingAccount(third, admin), /独立配置/);
  assert.equal(adsEnv(third).token, '');
  assert.equal(calls.length, 0);
  await verifyAdvertisingAccount(first, admin);
  await verifyAdvertisingAccount(second, admin);
  const waiting = await advertisingAccounts(admin);
  assert.equal(waiting.filter((a) => a.accountId === second).length, 1);
  assert.ok(!JSON.stringify(waiting).includes(credentials.META_ADS_ACCESS_TOKEN));
  await assert.rejects(adHistoryCoverage({ from: '2099-04-02', to: '2099-04-03' }, admin, second), /已结束/);
  const request = async () => {
    const result = await syncAdHistory(range, admin, 'act_' + second);
    runs.push(result.data.runId);
    const log = await db.metaSyncRun.findUniqueOrThrow({ where: { id: result.data.runId } });
    const record = (log.detail as { adFacts?: { runId: string } } | null)?.adFacts;
    if (record) jobs.push(record.runId);
    return result;
  };
  assert.equal((await request()).success, true);
  await db.metaAdCoverage.create({ data: { accountId: first, metricDate, grain: 'AD', status: 'FAILED', runId: uid() } });
  for (const [i, adId] of ads.entries()) {
    await db.customerLeadAttribution.create({
      data: {
        ...owner,
        leadKey: uid(),
        adId,
        campaignId: campaign,
        accountId: 'act_' + second,
        source: i ? 'CTWA' : 'WEBHOOK',
        platform: 'facebook',
        status: 'MATCHED',
        occurredAt: new Date(+metricDate + (8 + i) * 3600000),
      },
    });
  }
  const at = new Date(+metricDate + 10 * 3600000),
    quote = {
      ...owner,
      product: '样品',
      quantity: 1,
      unitPrice: 50,
      currency: 'USD',
      incoterm: 'FOB',
      notes: '',
      createdBy: admin.id,
    };
  await db.quotation.create({ data: { ...quote, quoteNumber: uid(), status: 'DRAFT' } });
  await db.quotation.create({ data: { ...quote, quoteNumber: uid(), status: 'SENT', sentAt: at } });
  await db.workflowEvent.create({
    data: { ...owner, kind: 'SAMPLE_SENT', happenedAt: at, description: '样品已寄出', requestId: uid(), createdBy: admin.id },
  });
  const deal = await db.deal.create({
    data: {
      ...owner,
      dealDate: new Date(+at + 8 * 86400000),
      currency: 'USD',
      dealAmount: 500,
      productCost: 300,
      grossProfit: 200,
      grossMargin: 0.4,
    },
  });
  const order = await db.order.create({
    data: {
      ...owner,
      orderNo: uid(),
      createdBy: admin.id,
      orderDate: at,
      currency: 'USD',
      amountRMB: 3500,
      notes: '',
      dealId: deal.id,
    },
  });
  const frozen = await freezeOrderAttribution(db, order.id, c.id, at);
  assert.equal(frozen.adId, ad2);
  const q = { preset: 'custom', ...range, campaignId: campaign };
  for (const model of ['first', 'last']) {
    const report = (await adsAnalytics({ ...q, model }, admin)).breakdown;
    assert.deepEqual([report.expected, report.confirmed, report.zeroDays.length, report.incomplete], [2, 2, 1, false]);
    assert.equal(report.daily['2022-04-05|USD'], 0);
    const selected = report.rows.find((row) => row.customers === 1)!;
    assert.equal(selected.id, model === 'first' ? ad1 : ad2);
    assert.deepEqual(
      [selected.confirmedWholesale, selected.effectiveWholesale, selected.sampled, selected.quoted],
      [1, 1, 1, 1],
    );
    assert.equal(report.people[0].acquisition.quotes.length, 1);
    assert.equal(report.details.length, 1);
    assert.equal(report.details[0].ad, ad2);
    assert.equal(report.people[0].acquisition.history.length, 2);
    assert.deepEqual([report.summaries[0].roas, report.summaries[0].cpwholesale, report.summaries[0].cac], [5, 100, 100]);
    const detail = await adFactDetail({ filters: { ...q, model }, groupId: selected.id }, admin);
    assert.equal(detail.total, 1);
    assert.equal(detail.verified[0].amount, selected.verifiedSpend);
  }
  const byAccount = (await adsAnalytics({ ...q, group: 'account' }, admin)).breakdown;
  assert.equal(byAccount.rows.length, 1);
  assert.equal(byAccount.rows[0].id, second);
  assert.equal(byAccount.rows[0].orders, 1);
  const segment = (await adsAnalytics({ ...q, buyer: 'WHOLESALE', entry: 'CTWA' }, admin)).breakdown;
  assert.equal(segment.cohortCustomers, 1);
  assert.equal(segment.summaries[0].spend, null);
  const overall = (await adsAnalytics({ ...q, campaignId: '', to: '2022-04-06', accountId: first }, admin)).breakdown;
  assert.deepEqual(
    overall.coverageByAccount[0].gaps.map((g) => g.status),
    ['FAILED', 'MISSING'],
  );
  await assert.rejects(adFactDetail({ filters: q }, sales), blocked);
  const preview = await refreshCreative({ accountId: second, adId: ad1 }, admin);
  assert.ok(preview.status === 'KNOWN' && preview.preview);
  assert.deepEqual(preview.preview.regions, ['AU', 'Sydney']);
  assert.equal(preview.preview.formId, '42');
  assert.equal(trustedCreativePreview('https://photos.fbcdn.net/a?access_token=secret'), null);
  assert.equal(trustedCreativePreview('https://fbcdn.net.example.org/a'), null);
  failure = 'creative';
  await assert.rejects(refreshCreative({ accountId: second, adId: ad1 }, admin), /素材读取被拒/);
  const denied = await creativeOverview({ accountId: second, adId: ad1 }, admin);
  assert.ok(denied.status === 'KNOWN' && denied.preview === null && denied.creativeId === creative);
  for (failure of ['failed', 'short']) {
    assert.equal((await request()).success, false);
    const report = (await adsAnalytics(q, admin)).breakdown;
    assert.equal(report.incomplete, true);
    assert.equal(report.summaries[0].roas, null);
    assert.equal(report.summaries[0].verifiedSpend, '100.00');
    assert.ok(report.retainedDays.length > 0);
    const last = (await advertisingAccounts(admin)).find((x) => x.accountId === second);
    assert.ok(last?.lastSuccessAt && last.failureAt && last.trustedThrough);
    const compare = await adReconciliation(range, admin, second);
    assert.deepEqual(compare.rows.map((r) => r.spend).sort(), ['30.00', '70.00']);
    assert.ok(compare.rows.every((r) => r.purchaseDelta === null && r.leadDelta === null));
    assert.equal((await getExpenses({ month: '2022-04', adAccountId: second }, admin)).balances[0].total, '100.00');
    assert.equal(
      (await db.adSyncCheckpoint.findUniqueOrThrow({ where: { accountId: second } })).nextFrom?.toISOString().slice(0, 10),
      range.from,
    );
  }
  failure = '';
  assert.equal((await request()).success, true);
  const recovered = (await adsAnalytics(q, admin)).breakdown;
  assert.equal(recovered.retainedDays.length, 0);
  assert.equal(recovered.summaries[0].roas, 5);
  assert.equal(wrong, false);
  assert.equal((await db.orderAttribution.findUniqueOrThrow({ where: { orderId: order.id } })).lastLeadKey, frozen.lastLeadKey);
  await db.adSyncCheckpoint.update({
    where: { accountId: second },
    data: { leaseId: uid(), leaseUntil: new Date(Date.now() + 600000) },
  });
  await assert.rejects(request(), /已有补拉任务/);
});

test('V4.1 X14 · 账户日未结束、历史半日抓取、断行、待归档旧账户及广告筛选的校验一致', async (t) => {
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const accountId = String(BigInt('0x' + uid().slice(0, 8)) + 60000000000n),
    adId = uid();
  const day = '2024-02-29',
    metricDate = new Date(day);
  const range = { from: day, to: day };
  const original = { accountId, metricDate, grain: 'AD' };
  const customerDay = new Date(day + 'T12:52:00Z'); // 23:52 Sydney
  const finished = new Date(day + 'T13:06:00Z');
  const query = { ...range, adId, adAccountId: accountId, currency: 'USD' };
  t.after(async () => {
    await db.adDailyMetric.deleteMany({ where: { accountId } });
    await db.metaAdCoverage.deleteMany({ where: { accountId } });
    await db.metaAdAccount.deleteMany({ where: { externalId: accountId } });
  });
  await db.metaAdAccount.create({
    data: { externalId: accountId, name: uid(), currency: 'USD', timezone: 'Australia/Sydney', syncedAt: customerDay },
  });
  await db.adDailyMetric.create({ data: { ...original, adId, spend: '10', currency: 'USD' } });
  const check = await db.metaAdCoverage.create({
    data: { ...original, status: 'OK', rowCount: 1, syncedAt: customerDay, runId: uid() },
  });
  const partial = await readMediaFacts(query, db, customerDay);
  assert.equal(partial.scopedChecks[0].status, 'OPEN');
  assert.deepEqual(partial.facts, []);
  const elapsed = await readMediaFacts(query, db, finished);
  assert.equal(elapsed.scopedChecks[0].status, 'PARTIAL');
  assert.deepEqual(elapsed.facts, []);
  const coverage = await adHistoryCoverage(range, admin, accountId);
  assert.equal(coverage.days[0].results.find((g) => g.grain === 'AD')?.status, 'PARTIAL');
  const report = await adReconciliation({ ...range, adId }, admin, accountId);
  assert.equal(report.rows[0].coverage, 'PARTIAL');
  assert.equal(report.rows[0].leadDelta, null);
  const unverified = (await advertisingAccounts(admin, finished)).find((row) => row.accountId === accountId);
  assert.equal(unverified?.lastSuccessAt, null);
  assert.ok(unverified?.failureAt);
  await db.metaAdCoverage.update({ where: { id: check.id }, data: { syncedAt: finished, rowCount: 2 } });
  assert.deepEqual((await readMediaFacts(query, db, finished)).facts, []);
  assert.equal((await adReconciliation({ ...range, adId }, admin, accountId)).rows[0].coverage, 'PARTIAL');
  await db.adDailyMetric.create({ data: { ...original, adId: uid(), spend: '28', currency: 'USD' } });
  const filtered = await readMediaFacts(query, db, finished);
  assert.equal(filtered.scopedChecks[0].status, 'OK');
  assert.deepEqual(
    filtered.facts.map((f) => f.amount),
    ['10.00'],
  );
  const oldAccount = (await advertisingAccounts(admin, new Date('2025-04-03'))).find((row) => row.accountId === accountId);
  assert.equal(oldAccount?.lastSuccessAt, finished.toISOString());
  assert.equal(oldAccount?.trustedThrough, day);
});
