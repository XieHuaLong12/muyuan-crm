import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import { parseReportFx } from '../services/report-ad-fx';
import { reportCalendar } from '../lib/report-period';
import { verifiedAdBatch } from '../services/ad-spend-service';
import { reportAds, summarizeReportAds } from '../services/report-ads';

const timezone = 'Asia/Shanghai';
const now = new Date('2026-12-26T08:30Z');
const date = '2026-12-25';
const yesterday = reportCalendar({ range: 'yesterday' }, timezone, 'CNY', now).period;
const account = (externalId = '127', currency = 'CNY', zone = timezone) => ({
  externalId,
  currency,
  timezone: zone,
  name: '测试账户',
});
const check = (accountId = '127', status = 'OK', rowCount = 1, day = date) => ({
  accountId,
  metricDate: new Date(day),
  syncedAt: now,
  status,
  rowCount,
});
const fact = (amount: string, accountId = '127', currency = 'CNY', day = date, adId = 'ad-1') => ({
  accountId,
  currency,
  metricDate: new Date(day),
  adId,
  _max: { syncedAt: now },
  _sum: { spend: new Prisma.Decimal(amount), impressions: 100, clicks: 1, leads: 100 },
});
const acquisition = (id: string, accountId: string | null = 'act_127', day = date) => ({
  id,
  accountId,
  estimated: false,
  qualified: true,
  adId: 'ad-1',
  inquiryAt: day + 'T10:00:00+08:00',
  touchAt: day + 'T10:00:00+08:00',
});

test('R06 · 1000 元的广告只除以 20 位广告有效客户，排除 30 位自然获客、无效和重复触点', () => {
  const batch = verifiedAdBatch(
    [fact('1000'), fact('1000', 'act_127')],
    [check(), check('act_127')],
    [account(), account('act_127')],
    now,
  );
  const people = [
    ...Array.from({ length: 20 }, (_, n) => acquisition('ad-' + n)),
    ...Array.from({ length: 30 }, (_, n) => ({
      ...acquisition('organic-' + n, null),
      adId: null,
      touchAt: null,
    })),
    acquisition('ad-1'),
    { ...acquisition('invalid'), qualified: false },
  ];
  const summary = summarizeReportAds(yesterday, timezone, 'CNY', people, batch);
  assert.deepEqual(
    [summary.spend, summary.qualified, summary.cost, summary.unattributed],
    [1000, 20, 50, 30],
  );
  assert.equal(summary.accounts.length, 1);
  assert.equal(summary.accounts[0].confirmed, 1);
  assert.equal(summary.people.length, 20);
  assert.equal(summary.people[0].href, '/analytics/ads/ad-1?accountId=127&from=2026-12-25&to=2026-12-25');
  assert.equal(summary.points.length, 24);
  assert.ok(
    summary.points.every((p) => p.spend === null && p.cost === null && p.reason.includes('不可分时')),
  );
});

test('R06 · 核实零花费、没有分母和同步缺口分别呈现，失败保留值不能计算成本', () => {
  const spend = (status: string, count: number) =>
    summarizeReportAds(
      yesterday,
      timezone,
      'CNY',
      [],
      verifiedAdBatch([fact('1000')], [check('127', status, count)], [account()], now),
    );
  const zero = spend('OK', 0);
  assert.deepEqual([zero.spend, zero.cost, zero.qualified], [0, null, 0]);
  assert.match(zero.reason, /无归属/);
  for (const row of [spend('FAILED', 1), spend('PARTIAL', 1), spend('OK', 2)]) {
    assert.equal(row.spend, null);
    assert.equal(row.cost, null);
    assert.equal(row.subtotal, null);
    assert.match(row.reason, /同步/);
  }
  const snapshot = {
    accountId: '127',
    metricDate: new Date(date),
    rowCount: 1,
    runId: 'old',
    syncedAt: new Date(+now - 60000),
    facts: [{ adId: 'ad-1', spend: '100.20', currency: 'CNY', impressions: 1, clicks: 1, leads: 1 }],
  };
  const retained = summarizeReportAds(
    yesterday,
    timezone,
    'CNY',
    [acquisition('p')],
    verifiedAdBatch([fact('1000')], [check('127', 'FAILED')], [account()], now, [
      snapshot,
      { ...snapshot, accountId: 'act_127' },
    ]),
  );
  assert.deepEqual([retained.spend, retained.cost, retained.subtotal], [null, null, 100.2]);
  const empty = summarizeReportAds(yesterday, timezone, 'CNY', [], verifiedAdBatch([], [], [account()], now));
  assert.equal(empty.spend, null);
  assert.match(empty.reason, /缺少/);
});

test('R06 · 同帖多个广告各计一次，客户首触只计一次，排除同日稍后的广告触点', () => {
  const batch = verifiedAdBatch(
    [fact('33.33'), fact('33.33', 'act_127'), fact('66.67', '127', 'CNY', date, 'ad-2')],
    [check('127', 'OK', 2)],
    [account()],
    now,
  );
  const result = summarizeReportAds(
    yesterday,
    timezone,
    'CNY',
    [
      acquisition('one', null),
      { ...acquisition('one'), adId: 'ad-2' },
      { ...acquisition('other'), touchAt: date + 'T10:02:00+08:00' },
      { ...acquisition('unknown', null), adId: null },
    ],
    batch,
  );
  assert.deepEqual([result.spend, result.cost, result.qualified, result.unattributed], [100, 100, 1, 2]);
  assert.equal(result.people[0].accountId, '127');
});

test('R06 · 同名广告跨账户不猜归属，缺汇率保留原币，后续触点不补首询，时间错位收起结论', () => {
  const mixed = verifiedAdBatch(
    [fact('125.20'), fact('1.23', '456', 'USD')],
    [check(), check('act_456')],
    [account(), account('456', 'USD')],
    now,
  );
  const known = [
    acquisition('one'),
    acquisition('two', 'act_456'),
    { ...acquisition('later'), touchAt: '2026-12-26T08:00:00Z' },
    { ...acquisition('fallback'), estimated: true },
  ];
  const cny = summarizeReportAds(yesterday, timezone, 'CNY', known, mixed);
  const usd = summarizeReportAds(yesterday, timezone, 'USD', known, mixed);
  assert.deepEqual(cny.currencies, ['CNY', 'USD']);
  assert.deepEqual([cny.spend, cny.cost, cny.qualified, cny.unattributed], [null, null, 2, 2]);
  assert.deepEqual([usd.spend, usd.cost, usd.qualified, usd.unattributed], [null, null, 2, 2]);
  assert.deepEqual(cny.native, [
    { currency: 'CNY', amount: 125.2 },
    { currency: 'USD', amount: 1.23 },
  ]);
  assert.match(usd.reason, /汇率/);
  const ambiguous = summarizeReportAds(
    yesterday,
    timezone,
    'CNY',
    [...known, acquisition('unknown', null)],
    mixed,
  );
  assert.equal(ambiguous.cost, null);
  assert.match(ambiguous.reason, /归属账户/);
  assert.equal(summarizeReportAds(yesterday, timezone, 'EUR', known, mixed).spend, null);
  const zone = summarizeReportAds(
    yesterday,
    timezone,
    'CNY',
    known,
    verifiedAdBatch([fact('125.20')], [check()], [account('127', 'CNY', 'America/Denver')], now),
  );
  assert.deepEqual([zone.spend, zone.cost, zone.subtotal], [null, null, 125.2]);
  assert.match(zone.reason, /日界/);
});

test('R06 · 两日花费按合并的有效人数计算，日数值不取均值，未结束自然日不填零', () => {
  const day = '2026-12-24';
  const period = reportCalendar(
    { range: 'custom', startDate: day, endDate: date },
    timezone,
    'CNY',
    now,
  ).period;
  const records = [acquisition('p1', '127', day), acquisition('p2'), acquisition('p3'), acquisition('p4')];
  const batch = verifiedAdBatch(
    [fact('500', '127', 'CNY', day), fact('300')],
    [check(), check('127', 'OK', 1, day)],
    [account()],
    now,
  );
  const result = summarizeReportAds(period, timezone, 'CNY', records, batch);
  assert.deepEqual(
    result.points.map((p) => p.cost),
    [500, 100],
  );
  assert.equal(result.cost, 200);
  const unavailable = summarizeReportAds(period, timezone, 'CNY', null, batch);
  assert.deepEqual([unavailable.spend, unavailable.cost, unavailable.qualified], [800, null, null]);
  const dates = reportCalendar(
    { range: 'custom', startDate: date, endDate: '2026-12-26' },
    timezone,
    'CNY',
    now,
  );
  const open = summarizeReportAds(dates.period, timezone, 'CNY', records, batch);
  assert.deepEqual(
    [open.spend, open.cost, open.subtotal, open.points[0].spend, open.points[1].spend],
    [null, null, 300, 300, null],
  );
  assert.equal(open.reason, '今日未结算');
  const comparison = summarizeReportAds(
    dates.comparison,
    timezone,
    'CNY',
    [],
    verifiedAdBatch(
      [fact('11', '127', 'CNY', '2026-12-23'), fact('99', '127', 'CNY', day)],
      [check('127', 'OK', 1, '2026-12-23'), check('127', 'OK', 1, day)],
      [account()],
      now,
    ),
  );
  assert.deepEqual([comparison.spend, comparison.subtotal, comparison.points[1].spend], [null, 11, null]);
  assert.match(comparison.reason, /不可分时/);
});

test('R01 · 非管理员的广告汇总在查询前被拒绝', async () => {
  await assert.rejects(
    reportAds({ role: 'SALES', id: 's', name: 'S', email: '' }, yesterday, timezone, now, 'CNY', []),
    /管理员/,
  );
});

test('R03/R06 · 仅已完成分时同步且逐广告核对通过的自然日提供小时趋势，不与日账相加', () => {
  const batch = verifiedAdBatch(
    [fact('30.10'), fact('69.90', '127', 'CNY', date, 'ad-2')],
    [check('127', 'OK', 2)],
    [account()],
    now,
  );
  const row = (spend: string, hour: number, adId: string, accountId = '127') => ({
    metricDate: new Date(date),
    syncedAt: now,
    currency: 'CNY',
    accountId,
    adId,
    spend: new Prisma.Decimal(spend),
    hour,
  });
  const hours = {
    checks: [check('127', 'COMPLETE', 3)],
    rows: [
      row('30.10', 10, 'ad-1'),
      row('30.10', 10, 'ad-1', 'act_127'),
      row('9.90', 10, 'ad-2'),
      row('60.00', 15, 'ad-2'),
    ],
  };
  const summarize = (input: typeof hours) =>
    summarizeReportAds(yesterday, timezone, 'CNY', [acquisition('p1'), acquisition('p2')], batch, [], input);
  const result = summarize(hours);
  assert.deepEqual(
    [result.spend, result.cost, result.points[10].spend, result.points[10].cost],
    [100, 50, 40, 20],
  );
  assert.deepEqual([result.points[15].spend, result.points[15].cost, result.points[9].spend], [60, null, 0]);
  assert.equal(
    result.points.reduce((total, p) => total + p.spend!, 0),
    100,
  );
  const invalid = [
    { ...hours, checks: [check('127', 'PARTIAL', 3)] },
    { ...hours, checks: [check('127', 'OK', 4)] },
    { ...hours, rows: [row('30.20', 10, 'ad-1'), row('9.80', 10, 'ad-2'), row('60', 15, 'ad-2')] },
  ];
  for (const data of invalid) {
    const report = summarize(data);
    assert.equal(report.spend, 100);
    assert.ok(report.points.every((p) => p.spend === null && p.reason === '小时消耗未核实'));
  }
});

test('汇率按消耗日选取，按原币保留且只在最后舍入，反向换算可复算', () => {
  const first = '2026-12-24';
  const period = reportCalendar(
    { range: 'custom', startDate: first, endDate: date },
    timezone,
    'CNY',
    now,
  ).period;
  const entry = { date: first, from: 'USD', to: 'CNY', rate: '7.125', source: '验收' };
  const rates = [entry, { ...entry, date, rate: '7.25' }, { ...entry, date: '2026-12-26', rate: '8' }];
  const batch = verifiedAdBatch(
    [
      fact('0.01', '456', 'USD', first),
      fact('0.02', '456', 'USD'),
      fact('2'),
      fact('5', '127', 'CNY', first),
    ],
    [check(), check('456'), check('act_456', 'OK', 1, first), check('127', 'OK', 1, first)],
    [account(), account('456', 'USD')],
    now,
  );
  const q = (code: string, data: unknown) =>
    summarizeReportAds(
      period,
      timezone,
      code,
      [acquisition('c'), acquisition('u', '456')],
      batch,
      [],
      undefined,
      parseReportFx(JSON.stringify(data)),
    );
  const cny = q('CNY', rates);
  assert.deepEqual([cny.spend, cny.cost, cny.qualified], [7.22, 3.61, 2]);
  assert.deepEqual(
    cny.fx.map((r) => r.date),
    [date, first],
  );
  assert.equal(cny.accounts[1].converted, 0.22);
  assert.equal(q('USD', rates).spend, 1.01);
  for (const bad of [
    rates.slice(1),
    [{ ...entry, rate: '0' }],
    [entry, entry],
    [entry, { ...entry, from: 'CNY', to: 'USD' }],
  ]) {
    const r = q('CNY', bad);
    assert.equal(r.spend, null);
    assert.match(r.reason, /汇率/);
    assert.equal(r.native.length, 2);
  }
  assert.equal(parseReportFx('['), null);
});

test('上海报表与洛杉矶跨日，准确截取两端小时并核对中间整日，不重复加总', () => {
  const first = '2026-12-23',
    second = '2026-12-24';
  const period = reportCalendar(
    { range: 'custom', startDate: second, endDate: date },
    timezone,
    'CNY',
    now,
  ).period;
  const days = [first, second, date];
  const batch = verifiedAdBatch(
    days.map((d, i) => fact(String(10 * (i + 1)), '127', 'USD', d)),
    days.map((d) => check('act_127', 'OK', 1, d)),
    [account('127', 'USD', 'America/Los_Angeles')],
    now,
  );
  const row = (d: string, hour: number, n: number) => ({
    accountId: '127',
    currency: 'USD',
    metricDate: new Date(d),
    adId: 'ad-1',
    hour,
    spend: new Prisma.Decimal(n),
    syncedAt: now,
  });
  const data = {
    checks: [first, date].map((d) => check('127', 'COMPLETE', 2, d)),
    rows: [row(first, 7, 3), row(first, 8, 7), row(date, 7, 1), row(date, 8, 29)],
  };
  const q = (h: typeof data) =>
    summarizeReportAds(period, timezone, 'CNY', [acquisition('p')], batch, [], h, [
      { date: first, from: 'USD', to: 'CNY', rate: '7', source: '验收' },
    ]);
  const r = q(data);
  assert.deepEqual([r.spend, r.cost, r.accounts[0].aligned], [196, 196, 196]);
  assert.deepEqual(r.native, [{ currency: 'USD', amount: 50 }]);
  assert.ok(r.points.every((p) => p.spend === null));
  const all = q({
    checks: [...data.checks, check('127', 'OK', 2, second)],
    rows: [...data.rows, row(second, 1, 5), row(second, 9, 15)],
  });
  assert.deepEqual(
    all.points.map((p) => p.spend),
    [84, 112],
  );
  for (const bad of [
    data.rows.slice(1),
    [...data.rows, row(date, 8, 31)],
    [...data.rows.slice(0, 3), row(date, 8, 30)],
  ]) {
    const partial = q({ ...data, rows: bad });
    assert.equal(partial.spend, null);
    assert.match(partial.reason, /日界/);
    assert.equal(partial.accounts[0].amount, 50);
  }
});

test('半小时时区、重复小时及无效时区保留原币，不把未知归属回填给报告中唯一广告', () => {
  const batch = verifiedAdBatch([fact('4')], [check()], [account()], now);
  const r = summarizeReportAds(
    yesterday,
    timezone,
    'CNY',
    [
      { ...acquisition('p'), ownerStatus: 'CORRECTED' },
      { ...acquisition('q', null), ownerStatus: 'CONFLICT' },
      { ...acquisition('z', null), ownerStatus: 'MISSING' },
    ],
    batch,
  );
  assert.deepEqual(
    [r.spend, r.cost, r.qualified, r.corrected, r.conflicts, r.unattributed],
    [4, null, 1, 1, 1, 2],
  );
  for (const [day, zone] of [
    [date, 'Asia/Kolkata'],
    ['2026-11-01', 'America/Los_Angeles'],
    ['2026-12-23', 'Invalid/Zone'],
  ]) {
    const prior = new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10);
    const period = reportCalendar(
      { range: 'custom', startDate: day, endDate: day },
      timezone,
      'CNY',
      now,
    ).period;
    const checks = [prior, day].map((d) => check('127', 'OK', 1, d));
    const data = verifiedAdBatch(
      [prior, day].map((d) => fact('5', '127', 'CNY', d)),
      checks,
      [account('127', 'CNY', zone)],
      now,
    );
    const h = {
      checks,
      rows: checks.map((c) => ({
        ...c,
        currency: 'CNY',
        adId: 'ad-1',
        hour: 10,
        spend: new Prisma.Decimal(5),
      })),
    };
    const result = summarizeReportAds(period, timezone, 'CNY', [], data, [], h);
    assert.deepEqual([result.spend, result.accounts[0].amount], [null, 5]);
  }
});
