import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test, { type TestContext } from 'node:test';
import { NextRequest } from 'next/server';
import { GET } from '../app/api/analytics/ads/reconciliation/route';
import { token } from '../lib/auth';
import { db } from '../lib/db';
import { adReconciliation } from '../services/ad-reconciliation-service';
import { deleteTestCustomers } from './identity-test-cleanup';

const date = '2026-03-08'; // Los Angeles 23-hour day
const metricDate = new Date(date);
const start = new Date('2026-03-08T08:00:00Z');
const end = new Date('2026-03-09T07:00:00Z');
const last = new Date(+end - 1);
const period = { from: date, to: date };

async function fixture(t: TestContext) {
  const accountId = randomUUID(), other = randomUUID(), adId = randomUUID();
  const aliases = [accountId, `act_${accountId}`, other];
  const old = process.env.META_AD_ACCOUNT_ID;
  process.env.META_AD_ACCOUNT_ID = aliases[1];
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const { id: customerId } = await db.customer.create({ data: { name: 'private-customer', ownerId: admin.id, stage: 'WON' } });
  t.after(async () => {
    if (old === undefined) delete process.env.META_AD_ACCOUNT_ID;
    else process.env.META_AD_ACCOUNT_ID = old;
    await db.metaAdCoverage.deleteMany({ where: { accountId: { in: aliases } } });
    await db.adDailyMetric.deleteMany({ where: { accountId: { in: aliases } } });
    await db.adDimension.deleteMany({ where: { accountId: { in: aliases } } });
    await db.metaAdAccount.deleteMany({ where: { externalId: { in: aliases } } });
    await db.customerLeadAttribution.deleteMany({ where: { leadKey: { startsWith: accountId } } });
    await deleteTestCustomers({ where: { id: customerId } });
  });
  await db.metaAdAccount.create({ data: { externalId: aliases[1], name: 'Test', currency: 'USD', timezone: 'America/Los_Angeles' } });
  const metric = { accountId, adId, metricDate, currency: 'USD', spend: '12.34', leads: 5, metaPurchases: '2.125',
    metaPurchaseValue: '42.1234', metaPurchaseRoas: '2.100001', metaAttribution: 'impression:unified_adset' };
  const lead = (owner: string | null, ad: string | null = adId, occurredAt = start, matched = true) => ({
    accountId: owner, adId: ad, occurredAt, leadKey: `${accountId}-${randomUUID()}`, source: 'WEBHOOK',
    customerId: matched ? customerId : null, status: matched ? 'MATCHED' : 'AMBIGUOUS', emailNormalized: 'private@example.test',
  });
  const order = async (amount: string, statuses: string[], options: {
    currency?: string; owner?: string | null; status?: string; at?: Date; ad?: string; attributed?: boolean; noDeal?: boolean;
  } = {}) => {
    const { currency = 'USD', owner = accountId, status = 'PENDING_PAYMENT', at = last, ad = adId, attributed = true } = options;
    const deal = options.noDeal ? null : await db.deal.create({ data: { customerId, dealDate: at, dealAmount: amount, currency,
      productCost: 0, grossProfit: 0, grossMargin: 0 } });
    const order = await db.order.create({ data: { orderNo: randomUUID(), customerId, dealId: deal?.id, status, currency,
      amountRMB: 888, orderDate: deal ? end : start, notes: '', createdBy: admin.id,
      attribution: { create: { status: attributed ? 'ATTRIBUTED' : 'UNATTRIBUTED', adId: ad,
        snapshot: { lastTouch: { adId: ad, accountId: owner, phoneRaw: 'private-phone' } } } } } });
    await db.advertisingFeedback.createMany({ data: [...statuses, 'NOT_PURCHASE'].map(s => ({
      eventName: s === 'NOT_PURCHASE' ? 'Lead' : 'Purchase', customerId, orderId: order.id, eventId: randomUUID(),
      eventTime: at, status: s, currency, value: amount, payload: { user: 'private-event' },
    })) });
  };
  const coverage = (status: string, rowCount: number) => db.metaAdCoverage.create({
    data: { accountId, metricDate, grain: 'AD', status, rowCount, runId: randomUUID() },
  });
  const report = () => adReconciliation({ ...period, adId }, admin);
  return { accountId, other, adId, admin, customerId, metric, lead, order, coverage, report };
}

test('对账按账户自然日和锁定成交统计，隔离其他账户、拆分维度、重复回传和取消订单', async t => {
  const { accountId, other, adId, metric, lead, order, coverage, report, customerId } = await fixture(t);
  await coverage('OK', 1);
  await db.adDailyMetric.createMany({ data: [
    metric, { ...metric, accountId: other, spend: 999 },
    { ...metric, grain: 'COUNTRY', country: 'US' }, { ...metric, grain: 'PLATFORM', platform: 'facebook' },
  ] });
  await db.customerLeadAttribution.createMany({ data: [
    lead(accountId), lead(`act_${accountId}`, adId, last), lead(accountId, adId, start, false),
    lead(other), lead(null), lead(accountId, adId, new Date(+start - 1)), lead(accountId, adId, end),
  ] });
  await order('10.15', ['SENT', 'FAILED']);
  await order('10.05', [], { owner: `act_${accountId}` });
  await order('999', ['SENT'], { status: 'CANCELLED' });
  await order('999', ['SENT'], { noDeal: true });
  await order('999', ['SENT'], { at: end });
  await order('999', ['SENT'], { owner: other });
  await order('999', ['SENT'], { owner: null });
  await order('999', ['SENT'], { attributed: false });
  const result = await report();
  assert.equal(result.total, 1);
  assert.equal(result.unassignedLeads, 1, '两个账户有同一广告 ID，缺账户的线索不得猜测归属');
  assert.equal(result.unassignedOrders, 1, '不能将缺失账户的锁定订单归给同客户其他线索');
  assert.equal(result.timezone, 'America/Los_Angeles');
  const [r] = result.rows;
  assert.deepEqual([r.date, r.adId, r.currency, r.coverage], [date, adId, 'USD', 'OK']);
  assert.deepEqual([r.platformLeads, r.spend, r.metaPurchases, r.metaPurchaseValue, r.metaPurchaseRoas, r.metaAttribution],
    [5, '12.34', '2.125', '42.1234', '2.100001', 'impression:unified_adset']);
  assert.deepEqual([r.crmLeads, r.matchedLeads, r.qualifiedCustomers, r.orders, r.revenue], [3, 2, 1, 2, '20.20']);
  assert.deepEqual([r.leadDelta, r.purchaseDelta, r.valueDelta], [2, '0.125', '21.9234']);
  assert.deepEqual([r.feedback.SENT, r.feedback.MISSING, r.feedback.FAILED], [1, 1, 0]);
  assert.equal(Object.values(r.feedback).reduce((s, n) => s + n, 0), 2);
  assert.ok(r.gaps.some(s => s.includes('重复')));
  assert.ok(result.notes.some(s => s.includes('接收') && s.includes('归因')));
  for (const marker of ['private', customerId, other]) assert.ok(!JSON.stringify(result).includes(marker));
});

test('对账金额按原币分列，账户可唯一推断时补足归属，缺平台数据不填零', async t => {
  const { adId, accountId, metric, lead, order, report } = await fixture(t);
  await db.adDailyMetric.create({ data: { ...metric, metaPurchases: null, metaPurchaseValue: null, metaPurchaseRoas: null } });
  await db.customerLeadAttribution.create({ data: lead(null) });
  await order('200', ['FAILED'], { currency: 'EUR', owner: null });
  await order('30', ['PENDING']);
  const mixed = await report();
  assert.equal(mixed.total, 2);
  const usd = mixed.rows.find(r => r.currency === 'USD')!;
  const eur = mixed.rows.find(r => r.currency === 'EUR')!;
  assert.deepEqual([usd.crmLeads, usd.orders, usd.revenue, usd.feedback.PENDING, usd.metaPurchaseValue, usd.purchaseDelta],
    [1, 1, '30.00', 1, null, null]);
  assert.deepEqual([eur.crmLeads, eur.orders, eur.revenue, eur.feedback.FAILED, eur.spend, eur.platformLeads],
    [0, 1, '200.00', 1, null, null]);
  assert.ok(mixed.rows.every(r => r.valueDelta === null && r.gaps.some(s => s.includes('币种'))));
  await db.adDailyMetric.deleteMany({ where: { accountId } });
  await db.adDimension.create({ data: { accountId, adId, adName: '', adsetId: '', adsetName: '', campaignId: '', campaignName: '' } });
  const missing = await report();
  assert.equal(missing.unassignedLeads, 0);
  assert.ok(missing.rows.every(r => r.platformLeads === null && r.spend === null && r.leadDelta === null));
});

test('对账保留明确零值，部分同步或已确认零行时不使用可能过期的值计算差异', async t => {
  const { accountId, metric, coverage, lead, report } = await fixture(t);
  await db.customerLeadAttribution.create({ data: lead(accountId) });
  await db.adDailyMetric.create({ data: { ...metric, spend: 0, leads: 0, metaPurchases: 0, metaPurchaseValue: 0 } });
  const { id } = await coverage('OK', 1);
  const [zero] = (await report()).rows;
  assert.deepEqual([zero.spend, zero.platformLeads, zero.metaPurchases, zero.leadDelta], ['0.00', 0, '0', -1]);
  for (const status of ['PARTIAL', 'FAILED']) {
    await db.metaAdCoverage.update({ where: { id }, data: { status } });
    const [r] = (await report()).rows;
    assert.deepEqual([r.coverage, r.leadDelta, r.purchaseDelta, r.valueDelta], [status, null, null, null]);
    assert.deepEqual([r.metaPurchases, r.metaPurchaseValue, r.metaPurchaseRoas], [null, null, null]);
    assert.ok(r.gaps.some(s => s.includes('上次保存') && s.includes('不比较')));
  }
  await db.metaAdCoverage.update({ where: { id }, data: { status: 'OK', rowCount: 0 } });
  const [empty] = (await report()).rows;
  assert.deepEqual([empty.crmLeads, empty.platformLeads, empty.spend, empty.leadDelta], [1, null, null, null]);
});

test('对账接口要求管理员、有效账户时区和不超过 31 天的日期范围，按聚合结果分页', async t => {
  const { admin, accountId, metric } = await fixture(t);
  const oldSecret = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = randomUUID();
  t.after(() => {
    if (oldSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = oldSecret;
  });
  const sales = await db.user.findFirstOrThrow({ where: { role: 'SALES', isActive: true } });
  let session = token(sales.id, sales.sessionVersion);
  t.mock.method(createRequire(import.meta.url)('next/headers'), 'cookies', async () => ({ get: () => ({ value: session }) }));
  const get = (params: Record<string, string>) =>
    GET(new NextRequest(`https://example.test/api/analytics/ads/reconciliation?${new URLSearchParams(params)}`));
  assert.equal((await get(period)).status, 403);
  session = token(admin.id, admin.sessionVersion);
  const invalid: Record<string, string>[] = [{ ...period, to: '2026-04-08' }, { ...period, from: '2026-02-30' },
    { ...period, to: '2026-03-07' }, { ...period, page: '0' }, { ...period, accountId: 'other' }];
  for (const q of invalid) assert.equal((await get(q)).status, 400);
  await db.adDailyMetric.createMany({ data: Array.from({ length: 51 }, (_, i) => ({ ...metric, adId: `ad-${100 + i}` })) });
  const response = await get({ ...period, to: '2026-04-07', page: '2' });
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.deepEqual([data.total, data.page, data.pageSize, data.rows.length, data.rows[0].adId], [51, 2, 50, 1, 'ad-150']);
  await db.metaAdAccount.update({ where: { externalId: `act_${accountId}` }, data: { timezone: 'invalid' } });
  assert.equal((await get(period)).status, 400);
});
