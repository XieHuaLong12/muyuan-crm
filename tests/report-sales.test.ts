import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import { HttpError } from '../lib/auth';
import { db } from '../lib/db';
import { reportCalendar } from '../lib/report-period';
import { markets, pivotRows } from '../lib/report-values';
import { localDate } from '../lib/time';
import { salesForReport, summarizeSales, type SalesCustomer, type SalesDeal } from '../services/report-sales';

const timezone = 'Asia/Shanghai';
const at = (day: string, time = '10:00') => localDate(day + 'T' + time, timezone);
const now = at('2027-01-15', '16:30');
const period = reportCalendar({ range: 'lastMonth' }, timezone, 'CNY', now).period;
const ctx = { timezone, period, now, currency: 'CNY', window: 'latest', view: 'actual' } as const;

function customer(id: string, inquiryAt: Date): SalesCustomer {
  return {
    id,
    name: id,
    inquiryAt,
    createdAt: inquiryAt,
    source: 'WEBSITE',
    stage: 'NEW',
    isQualified: null,
    country: '巴西',
    productInterest: '沙发',
    firstContactAt: null,
    contactedAt: null,
    manualContactAt: null,
  };
}
function deal(
  id: string,
  customer: SalesCustomer,
  dealDate: Date,
  amount: number,
  currency = 'CNY',
): SalesDeal {
  return { id, customer, dealDate, dealAmount: new Prisma.Decimal(amount), currency, order: null };
}
const a = customer('甲', at('2026-11-15'));
const b = customer('乙', at('2026-12-03'));
const c = customer('丙', at('2026-12-15'));
const d = customer('丁', at('2026-12-28'));
const people = [a, b, c, d];
const deals = [
  deal('甲首单', a, at('2026-12-05'), 90000),
  deal('乙首单', b, at('2026-12-21'), 10000),
  deal('丙首单', c, at('2027-01-10'), 20000),
];

test('R05 十二月实际成交与首询群累计成交分别归属，按发生日或获客日归组', () => {
  const actual = summarizeSales(ctx, people, deals, {});
  assert.deepEqual(
    actual.people.map((p) => p.id),
    ['乙', '丙', '丁'],
  );
  assert.deepEqual([actual.actual.customers, actual.actual.amount], [2, 100000]);
  assert.deepEqual([actual.actual.old.amount, actual.actual.new.amount], [90000, 10000]);
  assert.deepEqual([actual.cohort.atEnd.customers, actual.cohort.atEnd.amount], [1, 10000]);
  assert.deepEqual([actual.cohort.latest.customers, actual.cohort.latest.amount], [2, 30000]);
  assert.deepEqual([actual.cohort.after.customers, actual.cohort.after.amount], [1, 20000]);
  assert.equal(actual.trend[4].amount, 90000);
  assert.equal(actual.trend[20].amount, 10000);
  assert.equal(actual.trend[14].amount, 0);
  const cohort = summarizeSales({ ...ctx, view: 'cohort' }, people, deals, {});
  assert.equal(cohort.trend[2].amount, 10000);
  assert.equal(cohort.trend[14].amount, 20000);
  assert.equal(cohort.trend[20].amount, null);
  assert.equal(cohort.funnel.won, 2);
  assert.equal(cohort.funnel.contacted, 0);
  assert.equal(cohort.funnel.replied, 0);
  assert.equal(cohort.funnel.quoted, 0);
  const end = summarizeSales({ ...ctx, window: 'period' }, people, deals, {});
  assert.equal(end.cohort.amount, 10000);
  assert.equal(end.funnel.won, 1);
  assert.equal(end.people[1].won, false);
  assert.equal(end.cohort.latest.amount, 30000);
  const january = reportCalendar({ range: 'month' }, timezone, 'CNY', now).period;
  const after = summarizeSales({ ...ctx, period: january }, people, deals, {});
  assert.equal(after.actual.amount, 20000);
  assert.equal(after.actual.old.amount, 20000);
  assert.equal(after.cohort.amount, 0);
});

test('R05 等龄样本排除未成熟和窗口外交易，D30 为 2/2，另有一位未成熟', () => {
  const rows = [
    ...deals,
    deal('乙过期交易', b, at('2027-01-05'), 100),
    deal('丁早单', d, at('2026-12-29'), 900),
  ];
  const r = summarizeSales({ ...ctx, window: 30, view: 'cohort' }, people, rows, {});
  assert.deepEqual(
    [r.cohort.eligible, r.cohort.immature, r.cohort.customers, r.cohort.amount],
    [2, 1, 2, 30000],
  );
  assert.equal(r.people[2].amount, null);
  assert.equal(r.trend[27].customers, null);
  assert.equal(r.cohort.latest.amount, 31000);
  for (const window of [60, 90] as const) {
    const long = summarizeSales({ ...ctx, window, view: 'cohort' }, people, rows, {});
    assert.equal(long.cohort.eligible, 0);
    assert.equal(long.cohort.immature, 3);
    assert.ok(long.trend.every((x) => x.customers === null && x.amount === null));
  }
});

test('R05 复购笔数保留，客户按 ID 去重，关联取消、退款和重放均不重复计入', () => {
  const repeat = deal('乙次单', b, at('2026-12-21', '15:00'), 23.45);
  const cancelled = deal('撤单', b, at('2026-12-21'), 300);
  cancelled.order = { id: 'order', status: 'CANCELLED', paymentStatus: 'UNPAID', attribution: null };
  const refunded = deal('退款', b, at('2026-12-21'), 400);
  refunded.order = { id: 'refunded', status: 'COMPLETED', paymentStatus: 'REFUNDED', attribution: null };
  const r = summarizeSales(ctx, [...people, b], [...deals, repeat, repeat, cancelled, refunded], {});
  assert.deepEqual([r.actual.customers, r.actual.count, r.actual.amount], [2, 3, 100023.45]);
  assert.deepEqual([r.trend[20].customers, r.trend[20].amount], [1, 10023.45]);
  assert.deepEqual([r.cohort.customers, r.cohort.count, r.cohort.amount], [2, 3, 30023.45]);
  assert.equal(r.people.length, 3);
});

test('R05 多币种只分列，缺少询盘用建档日计新增，归属未知单列', () => {
  const estimated = { ...customer('旧', at('2026-12-12')), inquiryAt: null };
  const rows = [
    deal('旧成交', estimated, at('2026-12-19'), 9000),
    deal('美元', b, at('2026-12-20'), 120, 'USD'),
    deal('人民币', b, at('2026-12-20'), 100),
    deal('未来', c, now, 3000),
  ];
  const r = summarizeSales({ ...ctx, currency: 'USD' }, [b, estimated], rows, {});
  assert.equal(r.funnel.leads, 2);
  assert.equal(r.actual.customers, 2);
  assert.equal(r.actual.amount, 120);
  assert.equal(r.actual.unknown.customers, 1);
  assert.equal(r.actual.unknown.amount, null);
  assert.equal(r.cohort.estimated, 1);
  assert.equal(r.cohort.eligible, 1);
  assert.equal(r.cohort.customers, 1);
  assert.deepEqual(r.actual.byCurrency, [
    { currency: 'CNY', amount: 9100 },
    { currency: 'USD', amount: 120 },
  ]);
});

test('R05 跨夏令时按业务时区的日历天数判定满 30 天', () => {
  const tz = 'America/New_York';
  const inquiry = localDate('2026-03-01T10:00', tz);
  const original = customer('跨时区', inquiry);
  const till = localDate('2026-03-31T10:00', tz);
  const span = reportCalendar({ range: 'month' }, tz, 'CNY', till).period;
  const earlier = deal('在期', original, new Date(+till - 1), 120);
  const later = deal('超期', original, new Date(+till + 1), 500);
  const settings = { ...ctx, timezone: tz, period: span, window: 30 } as const;
  assert.equal(
    summarizeSales({ ...settings, now: new Date(+till - 1) }, [original], [earlier], {}).cohort.eligible,
    0,
  );
  const result = summarizeSales(
    { ...settings, now: new Date(+till + 9999) },
    [original],
    [earlier, later],
    {},
  );
  assert.equal(result.cohort.eligible, 1);
  assert.equal(result.cohort.amount, 120);
  assert.equal(result.cohort.latest.amount, 620);
});

test('R08 同批进展按真实证据独立统计，透视、趋势、首触点和锁定归因可复核', () => {
  const customers = [
    { ...b, stage: 'INVALID', isQualified: true },
    { ...c, stage: 'QUOTED', isQualified: false },
    { ...d, country: '', isQualified: true },
  ];
  const sale = deal('乙新单', b, at('2026-12-26'), 350);
  sale.order = {
    id: 'o',
    status: 'PENDING_PAYMENT',
    paymentStatus: 'UNPAID',
    attribution: { adId: 'locked', status: 'ATTRIBUTED', lastLeadKey: 'lead' },
  };
  const touch = { adId: 'ad1', accountId: 'act_123', adName: '广告 1' };
  const evidence = {
    quotes: new Map([[c.id, at('2027-01-02')]]),
    contacts: new Map([[d.id, { contacted: at('2026-12-29'), replied: null }]]),
    sources: new Map([
      [b.id, { ...touch, occurredAt: b.inquiryAt }],
      [c.id, { ...touch, occurredAt: at('2026-12-20') }],
      [d.id, { ...touch, occurredAt: at('2026-12-28', '16:00') }],
    ]),
  };
  const r = summarizeSales(ctx, customers, [sale], evidence);
  assert.deepEqual(r.funnel, { leads: 3, contacted: 1, replied: 0, qualified: 2, quoted: 1, won: 1 });
  assert.equal(r.people[0].accountId, '123');
  assert.equal(r.people[0].adId, 'ad1');
  assert.equal(r.deals[0].adId, 'locked');
  assert.equal(r.people[1].adId, null);
  assert.equal(r.people[2].adId, null);
  assert.equal(r.people[2].country, '未知');
  assert.equal(markets(r.people, 'country').find((g) => g.name === '巴西')?.count, 1);
  const cell = pivotRows(r.people, 'country', '巴西', 'qualified');
  assert.deepEqual(cell, [{ country: '巴西', product: '沙发', count: 2, ids: [c.id], value: 1 }]);
  assert.deepEqual(pivotRows(r.people, 'country', '巴西', 'quoted')[0].ids, [c.id]);
  const revenue = pivotRows(r.people, 'product', '沙发', 'amount');
  assert.deepEqual(revenue[0].ids, [b.id]);
  assert.equal(revenue[0].value, r.cohort.amount);
  assert.equal(
    r.trend.reduce((sum, p) => sum + p.qualified, 0),
    r.funnel.qualified,
  );
  assert.equal(
    r.people.reduce((sum, p) => sum + (p.amount ?? 0), 0),
    r.cohort.amount,
  );
  const ended = summarizeSales({ ...ctx, window: 'period' }, customers, [sale], evidence);
  assert.equal(ended.funnel.quoted, 0);
  const missing = summarizeSales(ctx, customers, [sale], { contacts: null, quotes: null, sources: null });
  assert.equal(missing.funnel.contacted, null);
  assert.equal(missing.funnel.quoted, null);
  assert.equal(missing.sourceAvailable, false);
  assert.equal(missing.actual.amount, 350);
});

test('R01 销售无权读取全局经营报告，权限检查在查询前发生', async () => {
  const actor = { id: 'test', name: 'sales', role: 'SALES', email: 'sales@example.test' };
  await assert.rejects(
    salesForReport(actor, period, now, timezone, 'CNY', 'latest', 'actual'),
    (err) => err instanceof HttpError && err.status === 403,
  );
});
test('R05/R08 隔离库按客户归并授权沟通和已发报价，关联已取消订单不计成交', async (t) => {
  const target = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  assert.ok(
    target.protocol === 'mysql:' &&
      ['localhost', '127.0.0.1', 'mysql'].includes(target.hostname) &&
      target.pathname.endsWith('_test'),
    '只允许本机或 CI 的隔离测试库',
  );
  const { deleteTestCustomers } = await import('./identity-test-cleanup');
  const user = await db.user.findFirstOrThrow({ where: { isActive: true, role: 'ADMIN' } });
  const snapshot = at('2041-01-15');
  const december = reportCalendar({ range: 'lastMonth' }, timezone, 'CNY', snapshot).period;
  const ids: string[] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  t.after(async () => {
    await db.quotation.deleteMany({ where: { customerId: { in: ids } } });
    await deleteTestCustomers({ where: { id: { in: ids } } });
  });
  await db.customer.createMany({
    data: ids.map((id, i) => ({
      id,
      ownerId: user.id,
      name: '经营报告验收' + i,
      inquiryAt: at(['2040-11-15', '2040-12-03', '2040-12-15', '2040-12-28'][i]),
      isQualified: i !== 3,
      country: '日本',
      productInterest: '沙发',
    })),
  });
  const created = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await db.deal.createMany({
    data: created.map((id, i) => ({
      id,
      customerId: ids[i],
      dealDate: at(['2040-12-05', '2040-12-21', '2041-01-10', '2040-12-31'][i]),
      productCost: 1,
      grossMargin: 1,
      grossProfit: 1,
      dealAmount: [90000, 10000, 20000, 888][i],
    })),
  });
  const source = randomUUID(),
    later = randomUUID();
  await db.customerLeadAttribution.createMany({
    data: [
      {
        leadKey: source,
        customerId: ids[1],
        status: 'MATCHED',
        occurredAt: at('2040-12-03'),
        adId: 'first',
        accountId: 'act_101',
        source: 'META',
      },
      {
        leadKey: later,
        customerId: ids[1],
        status: 'MATCHED',
        occurredAt: at('2040-12-08'),
        adId: 'locked',
        accountId: '101',
        source: 'META',
      },
    ],
  });
  const order = { amountRMB: 1, notes: '', createdBy: user.id };
  await db.order.create({
    data: {
      ...order,
      orderNo: randomUUID(),
      customerId: ids[3],
      dealId: created[3],
      status: 'CANCELLED',
    },
  });
  await db.order.create({
    data: {
      ...order,
      orderNo: randomUUID(),
      customerId: ids[1],
      dealId: created[1],
      attribution: { create: { status: 'ATTRIBUTED', lastLeadKey: later, adId: 'locked', snapshot: {} } },
    },
  });
  const quote = {
    product: '沙发',
    quantity: 1,
    unitPrice: 120,
    currency: 'CNY',
    incoterm: 'FOB',
    notes: '',
    createdBy: user.id,
  };
  await db.quotation.createMany({
    data: [
      { ...quote, customerId: ids[1], quoteNumber: randomUUID(), status: 'DRAFT' },
      { ...quote, customerId: ids[2], quoteNumber: randomUUID(), status: 'SENT', sentAt: at('2040-12-23') },
    ],
  });
  const room = { customerId: ids[1], providerAccountId: randomUUID(), waId: ids[1], raw: '{}' };
  await db.whatsAppMessage.createMany({
    data: [
      { ...room, direction: 'OUTBOUND', status: 'SENT', content: 'Hello', sentAt: at('2040-12-04') },
      { ...room, direction: 'INBOUND', status: 'RECEIVED', content: 'Price?', sentAt: at('2040-12-05') },
      {
        ...room,
        customerId: ids[3],
        direction: 'INBOUND',
        status: 'RECEIVED',
        content: 'MOQ?',
        sentAt: at('2040-12-30'),
      },
    ],
  });
  const read = () => salesForReport(user, december, snapshot, timezone, 'CNY', 30, 'cohort');
  const result = await read();
  assert.equal(result.sourceAvailable, true);
  const events = result.deals.filter((event) => ids.includes(event.customerId));
  assert.equal(events.length, 3);
  assert.equal(
    events.filter((d) => d.actual).reduce((n, d) => n + d.amount, 0),
    100000,
  );
  assert.equal(
    events.filter((d) => d.cohort).reduce((n, d) => n + d.amount, 0),
    30000,
  );
  assert.equal(events.find((d) => d.id === created[1])?.adId, 'locked');
  const rows = ids.slice(1).map((id) => result.people.find((p) => p.id === id)!);
  assert.equal(rows[0].adId, 'first');
  assert.equal(rows[0].accountId, '101');
  assert.deepEqual(
    rows.map((p) => p.won),
    [true, true, false],
  );
  assert.deepEqual(
    rows.map((p) => p.eligible),
    [true, true, false],
  );
  assert.deepEqual(
    rows.map((p) => p.contacted),
    [true, false, false],
  );
  assert.deepEqual(
    rows.map((p) => p.replied),
    [true, false, false],
  );
  assert.deepEqual(
    rows.map((p) => p.quoted),
    [false, true, false],
  );
  await db.deal.create({
    data: {
      customerId: ids[1],
      dealDate: at('2040-12-30'),
      productCost: 1,
      grossMargin: 1,
      grossProfit: 1,
      dealAmount: 123,
    },
  });
  const updated = await read();
  assert.equal(updated.actual.amount! - result.actual.amount!, 123);
  assert.equal(updated.cohort.amount! - result.cohort.amount!, 123);
  assert.equal(updated.cohort.customers, result.cohort.customers);
});
