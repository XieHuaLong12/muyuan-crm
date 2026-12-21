import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { db } from '../lib/db';
import { localDate } from '../lib/time';
import { adsAnalytics, identityDataQuality } from '../services/identity-analytics-service';
import { deleteTestCustomers } from './identity-test-cleanup';

async function fixture(t: TestContext) {
  const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@example.com' } });
  const { timezone } = await db.setting.findUniqueOrThrow({ where: { id: 'system' } });
  const country = randomUUID().slice(0, 8);
  const date = '2026-11-24';
  const at = localDate(`${date}T12:00:00`, timezone);
  const campaignId = `campaign-${country}`;
  t.after(async () => {
    await db.adDailyMetric.deleteMany({ where: { accountId: country } });
    await db.adDimension.deleteMany({ where: { accountId: country } });
    await deleteTestCustomers({ where: { country } });
  });
  const spend = async (adId: string, currency = 'USD', amount = 100) => {
    await db.adDimension.create({ data: { accountId: country, adId, adName: adId, campaignId, campaignName: campaignId, adsetId: country, adsetName: country } });
    await db.adDailyMetric.create({ data: { accountId: country, adId, metricDate: new Date(date), grain: 'COUNTRY', country, currency, spend: amount } });
  };
  const order = async (adId: string | null, currency = 'USD', amount: number | null = 500) => {
    const { id: customerId } = await db.customer.create({ data: { name: country, country, ownerId: admin.id, isQualified: true } });
    await db.customerLeadAttribution.create({ data: { customerId, adId, campaignId: adId ? campaignId : null, occurredAt: at,
      leadKey: randomUUID(), source: 'META_LEAD_ADS', status: 'MATCHED' } });
    const deal = amount === null ? null : await db.deal.create({ data: { customerId, dealDate: at, dealAmount: amount, currency,
      productCost: amount * 0.6, grossProfit: amount * 0.4, grossMargin: 0.4 } });
    return db.order.create({ data: { orderNo: randomUUID(), customerId, dealId: deal?.id, currency, amountRMB: 0, notes: '', createdBy: admin.id,
      orderDate: at, attribution: { create: { status: adId ? 'ATTRIBUTED' : 'UNATTRIBUTED', adId, campaignId: adId ? campaignId : null, snapshot: {} } } } });
  };
  const report = async (group = 'ad') => (await adsAnalytics({ preset: 'custom', from: date, to: date, country, group }, admin)).current;
  return { spend, order, report, ad: `ad-${country}`, admin, country, date };
}

test('广告明细部分失败时表单同步不会掩盖告警，筛选无花费的广告不能显示已同步', async t => {
  const { spend, ad, admin, country, date } = await fixture(t);
  await spend(ad);
  const start = new Date();
  const ids = [randomUUID(), randomUUID()];
  await db.metaSyncRun.createMany({ data: [
    { id: ids[0], kind: 'ADS', status: 'PARTIAL', error: 'COUNTRY', startedAt: start, finishedAt: start },
    { id: ids[1], kind: 'FORMS', status: 'OK', error: '', startedAt: new Date(+start + 1) },
  ] });
  t.after(async () => { await db.metaSyncRun.deleteMany({ where: { id: { in: ids } } }); });
  const query = { country, preset: 'custom', from: date, to: date };
  const current = await adsAnalytics(query, admin);
  assert.equal(current.lastAdsSync?.status, 'PARTIAL');
  assert.equal(current.current.summaries[0].spend, '100.00');
  assert.equal((await adsAnalytics({ ...query, adId: 'unrelated' }, admin)).current.spendStatus, 'NO_SYNCED_DATA');
  assert.equal((await identityDataQuality({}, admin)).metaState, 'PARTIAL');
});

test('未归因订单保留在总额和明细，不进入广告每单成本、ROAS 和毛利 ROAS', async t => {
  const { spend, order, report, ad } = await fixture(t);
  await spend(ad);
  await order(ad);
  const organic = await order(null);
  const { summaries: [usd], rows } = await report();
  assert.equal(usd.spend, '100.00');
  assert.deepEqual([usd.orders, usd.revenue, usd.profit], [2, '1000.00', '400.00']);
  assert.deepEqual([usd.attributedOrders, usd.attributedRevenue, usd.unattributedRevenue], [1, '500.00', '500.00']);
  assert.deepEqual([usd.costPerOrder, usd.cpql, usd.roas, usd.profitRoas], [100, 100, 5, 2]);
  assert.deepEqual(rows.find(r => r.id === 'UNATTRIBUTED')?.orderIds, [organic.id]);
  await order(null, 'USD', null);
  const [incomplete] = (await report()).summaries;
  assert.deepEqual([incomplete.revenue, incomplete.unattributedRevenue, incomplete.attributedRevenue, incomplete.roas], [null, null, '500.00', 5]);
});

test('同一广告跨币种时保留原币销售额，明细和汇总都不显示虚假零回报', async t => {
  const { spend, order, report, ad } = await fixture(t);
  await spend(ad);
  await order(ad, 'CNY');
  for (const group of ['ad', 'campaign']) {
    const { rows, summaries } = await report(group);
    assert.equal(rows.length, 2);
    for (const row of rows) assert.deepEqual([row.roas, row.profitAdRatio, row.currencyMismatch], [null, null, true]);
    for (const row of summaries) assert.deepEqual([row.roas, row.profitRoas, row.currencyMismatch], [null, null, true]);
    assert.equal(summaries.find(r => r.currency === 'USD')?.spend, '100.00');
    assert.equal(summaries.find(r => r.currency === 'CNY')?.attributedRevenue, '500.00');
  }
  await order(ad, 'USD');
  const [usd] = (await report()).summaries.filter(r => r.currency === 'USD');
  assert.equal(usd.roas, null, '另有同币订单时也不能只取部分收入报告回报率');
});

test('没有成交的真实零回报、没有花费记录和未登记金额分别处理', async t => {
  const { spend, order, report, ad } = await fixture(t);
  await spend(ad);
  const [zero] = (await report()).summaries;
  assert.deepEqual([zero.roas, zero.profitRoas], [0, 0]);
  await order(ad, 'USD', null);
  const [unknown] = (await report()).summaries;
  assert.deepEqual([unknown.spend, unknown.attributedRevenue, unknown.roas, unknown.profitRoas], ['100.00', null, null, null]);
  await order(`${ad}-missing`, 'EUR');
  const eur = (await report()).summaries.find(r => r.currency === 'EUR')!;
  assert.deepEqual([eur.spend, eur.roas, eur.profitRoas, eur.currencyMismatch], [null, null, null, false]);
});

test('同一系列里的不同广告各自币种一致时，分币种计算回报，不相互影响', async t => {
  const { spend, order, report, ad } = await fixture(t);
  await spend(ad);
  await spend(`${ad}-cn`, 'CNY', 50);
  await order(ad);
  await order(`${ad}-cn`, 'CNY', 200);
  const { summaries, rows } = await report('campaign');
  assert.equal(summaries.find(r => r.currency === 'USD')?.roas, 5);
  assert.equal(summaries.find(r => r.currency === 'CNY')?.roas, 4);
  assert.ok(rows.every(r => !r.currencyMismatch));
});

test('已归因但缺少花费的订单不能借用同系列其他广告的花费计算回报', async t => {
  const { spend, order, report, ad } = await fixture(t);
  await spend(ad);
  await order(ad);
  await order(`${ad}-missing`);
  const { summaries: [usd], rows: [campaign] } = await report('campaign');
  for (const row of [usd, campaign]) {
    assert.equal(row.missingSpend, true);
    assert.deepEqual([row.attributedRevenue, row.spend, row.costPerOrder, row.roas], ['1000.00', null, null, null]);
  }
});
