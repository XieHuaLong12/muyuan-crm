import assert from 'node:assert/strict';
import test from 'node:test';
import { ZodError } from 'zod';
import { analysisPeriod, periodFields } from '../lib/analytics-period';
import { reportParams, type ReportPeriod } from '../lib/report-contract';
import { analysisTabHref, loginDestination, reportLink } from '../lib/report-links';
import { reportCalendar } from '../lib/report-period';
import { activeWorkspace, workspaceCommands } from '../lib/role-workspace';
import { loginHref, workspaceReturn } from '../lib/workspace-return';

const tz = 'Asia/Shanghai';
const now = new Date('2026-12-26T08:30:00.000Z');
const calendar = (query: unknown = {}, asOf = now, timezone = tz) =>
  reportCalendar(query, timezone, 'CNY', asOf);
const shanghai = (s: string) => new Date(s + '+08:00');
const dates = (p: ReportPeriod) => [p.startKey, p.endKey];
const queryOf = (href: string) => new URL(href, 'https://crm.invalid').searchParams;
const overview = '/command-center';

function exactBuckets(p: ReportPeriod) {
  let start = p.start;
  for (const bucket of p.buckets) {
    assert.equal(+bucket.start, +start, '相邻区间不能重叠或留空');
    assert.ok(bucket.start < bucket.end, '不能预填未来时段');
    start = bucket.end;
  }
  assert.equal(+start, +p.end, '末桶须与同一份报告的截止点一致');
}

test('R01 未指定首页按角色进入，今日、旧书签、会话提醒和合法 next 优先', () => {
  for (const next of ['', '/', '//example.test', '/login?next=%2Fcommand-center', '/api/bos/report']) {
    assert.equal(loginDestination('ADMIN', next), overview);
    assert.equal(loginDestination('SALES', next), '/workbench');
    assert.equal(loginDestination('OTHER', next), '/sales');
  }
  for (const href of [
    '/workbench',
    '/today',
    '/workbench/history',
    '/messages?conversation=c1&message=m1',
    '/customers/c1',
  ]) {
    const next = queryOf(loginHref(href)).get('next')!;
    assert.equal(next, href);
    assert.equal(loginDestination('ADMIN', next), href);
    assert.equal(loginDestination('SALES', next), href);
  }
  for (const href of [overview, '/command-center/customers', '/command-center/messages', '/analytics/ads']) {
    const deep = href + '?range=year';
    assert.equal(loginDestination('ADMIN', deep), deep);
    assert.equal(loginDestination('SALES', deep), '/workbench');
    assert.equal(activeWorkspace(deep, 'ADMIN')?.tab?.href, href);
    assert.equal(activeWorkspace(deep, 'SALES'), null);
  }
  assert.deepEqual(
    workspaceCommands('ADMIN').filter((entry) => entry.href === overview),
    [{ href: overview, label: '经营总览' }],
  );
  assert.equal(
    workspaceCommands('SALES').some((entry) => entry.href === overview),
    false,
  );
});

test('R03 默认月报按上海业务时钟对齐上月同日同刻，保留毫秒和下次跨日时刻', () => {
  const c = calendar();
  assert.deepEqual(c.query, {
    range: 'month',
    view: 'actual',
    compare: 'previous',
    currency: 'CNY',
    window: 'latest',
  });
  assert.match(c.title, /12.*月.*月报/);
  assert.equal(c.grain, 'day');
  assert.deepEqual(dates(c.period), ['2026-12-01', '2026-12-26']);
  assert.deepEqual(dates(c.comparison), ['2026-11-01', '2026-11-26']);
  assert.equal(c.period.start.toISOString(), '2026-11-30T16:00:00.000Z');
  assert.equal(c.period.end.toISOString(), now.toISOString());
  assert.equal(c.comparison.start.toISOString(), '2026-10-31T16:00:00.000Z');
  assert.equal(c.comparison.end.toISOString(), '2026-11-26T08:30:00.000Z');
  assert.equal(c.midnight, '2026-12-26T16:00:00.000Z');
  assert.equal(c.period.buckets.length, 26);
  assert.equal(c.comparison.buckets.length, 26);
  exactBuckets(c.period);
  exactBuckets(c.comparison);
  const ms = calendar({}, shanghai('2026-12-26T16:30:08.376'));
  assert.equal(ms.comparison.end.toISOString(), '2026-11-26T08:30:08.376Z');
});

test('R03 昨日、上周、上月、过去一年各用完整日历周期和相邻比较，年度首尾标明不足整月', () => {
  for (const [range, grain, start, end, previousStart, previousEnd, count] of [
    ['yesterday', 'hour', '2026-12-25', '2026-12-25', '2026-12-24', '2026-12-24', 24],
    ['lastWeek', 'day', '2026-12-14', '2026-12-20', '2026-12-07', '2026-12-13', 7],
    ['lastMonth', 'day', '2026-11-01', '2026-11-30', '2026-10-01', '2026-10-31', 30],
    ['rollingYear', 'month', '2025-12-26', '2026-12-25', '2024-12-26', '2025-12-25', 13],
  ] as const) {
    const c = calendar({ range });
    assert.equal(c.current, false);
    assert.equal(c.grain, grain);
    assert.deepEqual(dates(c.period), [start, end]);
    assert.deepEqual(dates(c.comparison), [previousStart, previousEnd]);
    assert.equal(+c.comparison.end, +c.period.start);
    assert.equal(c.period.buckets.length, count);
    assert.equal(+c.period.end, +shanghai(end + 'T23:59:59.999') + 1);
    exactBuckets(c.period);
    exactBuckets(c.comparison);
  }
  const year = calendar({ range: 'rollingYear' });
  const { buckets } = year.period;
  assert.equal(buckets[0].endKey, '2025-12-31');
  assert.equal(buckets.at(-1)?.startKey, '2026-12-01');
  assert.match(buckets[0].label, /\*/);
  assert.match(buckets.at(-1)!.label, /\*/);
  assert.equal(
    buckets.slice(1, -1).some((b) => b.label.includes('*')),
    false,
  );
});

test('R03 旧书签今天、本周、本月、本季度、本年保留原义，不把本年当滚动十二个月', () => {
  for (const [range, start, previous, cutoff] of [
    ['today', '2026-12-26', '2026-12-25', '2026-12-25'],
    ['week', '2026-12-21', '2026-12-14', '2026-12-19'],
    ['month', '2026-12-01', '2026-11-01', '2026-11-26'],
    ['quarter', '2026-10-01', '2026-07-01', '2026-09-26'],
    ['year', '2026-01-01', '2025-01-01', '2025-12-26'],
  ]) {
    const c = calendar({ range, trend: 'year' });
    assert.deepEqual(dates(c.period), [start, '2026-12-26']);
    assert.deepEqual(dates(c.comparison), [previous, cutoff]);
    assert.equal(+c.period.end, +now);
    assert.equal(+c.comparison.end, +shanghai(cutoff + 'T16:30:00'));
    exactBuckets(c.period);
    exactBuckets(c.comparison);
    assert.equal(
      analysisTabHref('/command-center/customers', overview, new URLSearchParams({ range })),
      overview + '?range=' + range,
    );
  }
  const today = calendar({ range: 'today' });
  assert.equal(today.period.buckets.length, 17);
  assert.equal(today.period.buckets.at(-1)?.label, '16:00');
  assert.equal(today.period.buckets.at(-1)?.end.toISOString(), now.toISOString());
});

test('R03 月末缺少对应日按上月最后一天结束截断，闰年二月和自然年天数各自计算', () => {
  for (const [year, febDays] of [
    [2024, 29],
    [2025, 28],
  ]) {
    const c = calendar({}, shanghai(year + '-03-31T16:30:00'));
    assert.equal(c.clamped, true);
    assert.equal(c.comparison.endKey, year + '-02-' + febDays);
    assert.equal(c.comparison.buckets.length, febDays);
    assert.equal(+c.comparison.end, +shanghai(year + '-03-01T00:00:00'));
    assert.ok(c.note.includes('31') && c.note.includes(String(febDays)));
    exactBuckets(c.comparison);
  }
  const leap = calendar({ range: 'lastMonth' }, shanghai('2024-03-01T00:01:00'));
  assert.deepEqual(dates(leap.period), ['2024-02-01', '2024-02-29']);
  assert.deepEqual(dates(leap.comparison), ['2024-01-01', '2024-01-31']);
  const onLeapDay = calendar({ range: 'year' }, shanghai('2024-02-29T16:30:00'));
  assert.deepEqual(dates(onLeapDay.comparison), ['2023-01-01', '2023-02-28']);
  assert.equal(+onLeapDay.comparison.end, +shanghai('2023-03-01T00:00:00'));
  const full = calendar({ range: 'rollingYear' }, shanghai('2025-01-01T00:01:00'));
  assert.deepEqual(dates(full.period), ['2024-01-01', '2024-12-31']);
  assert.equal(full.period.buckets.length, 12);
  assert.equal(
    full.period.buckets.some((b) => b.label.includes('*')),
    false,
  );
});

test('R03 周一零点按业务时区换周，跨年覆盖上一个完整周一至周日', () => {
  const before = calendar({ range: 'lastWeek' }, new Date('2027-01-03T15:59:59.999Z'));
  const after = calendar({ range: 'lastWeek' }, new Date('2027-01-03T16:00:00.000Z'));
  assert.deepEqual(dates(before.period), ['2026-12-21', '2026-12-27']);
  assert.deepEqual(dates(after.period), ['2026-12-28', '2027-01-03']);
  assert.deepEqual(dates(after.comparison), dates(before.period));
  assert.equal(+after.period.end, +shanghai('2027-01-04T00:00:00'));
  exactBuckets(after.period);
  assert.deepEqual(dates(calendar({}, shanghai('2027-01-01T08:30:00')).comparison), [
    '2026-12-01',
    '2026-12-01',
  ]);
});

test('R03 夏令时切换日按真实小时生成 23 或 25 个桶，重复小时可区分', () => {
  const ny = 'America/New_York';
  const spring = calendar({ range: 'yesterday' }, new Date('2026-03-09T12:00:00Z'), ny);
  const autumn = calendar({ range: 'yesterday' }, new Date('2026-11-02T12:00:00Z'), ny);
  assert.deepEqual(dates(spring.period), ['2026-03-08', '2026-03-08']);
  assert.equal(spring.period.buckets.length, 23);
  assert.equal(
    spring.period.buckets.some((b) => b.label === '02:00'),
    false,
  );
  assert.equal(autumn.period.buckets.length, 25);
  const repeated = autumn.period.buckets.filter((b) => b.label.startsWith('01:00'));
  assert.equal(repeated.length, 2);
  assert.notEqual(repeated[0].label, repeated[1].label);
  assert.equal(+repeated[1].start - +repeated[0].start, 3600000);
  for (const c of [spring, autumn]) {
    exactBuckets(c.period);
    assert.equal(+c.comparison.end, +c.period.start);
    assert.equal(c.comparison.buckets.length, 24);
  }
});

test('R03 自定义包含结束日，今天只到快照，比较可按前一等长区间或去年同期', () => {
  const input = { range: 'custom', startDate: '2026-12-20', endDate: '2026-12-26' };
  const first = calendar(input);
  assert.deepEqual(dates(first.comparison), ['2026-12-13', '2026-12-19']);
  assert.equal(+first.period.end, +now);
  assert.equal(+first.comparison.end, +shanghai('2026-12-19T16:30:00'));
  const historical = calendar(input, shanghai('2027-01-05T08:00:00'));
  assert.deepEqual(dates(historical.period), dates(first.period));
  assert.equal(+historical.period.end, +shanghai('2026-12-27T00:00:00'));
  const priorYear = calendar({ ...input, compare: 'year' });
  assert.deepEqual(dates(priorYear.comparison), ['2025-12-20', '2025-12-26']);
  assert.equal(+priorYear.comparison.end, +shanghai('2025-12-26T16:30:00'));
  for (const [startDate, grain] of [
    ['2026-12-26', 'hour'],
    ['2026-12-01', 'day'],
    ['2026-11-01', 'week'],
    ['2026-07-17', 'month'],
  ]) {
    const c = calendar({ ...input, startDate });
    assert.equal(c.grain, grain);
    exactBuckets(c.period);
    exactBuckets(c.comparison);
  }
  const leap = calendar({ range: 'custom', startDate: '2024-01-01', endDate: '2024-12-31' });
  assert.deepEqual(dates(leap.period), ['2024-01-01', '2024-12-31']);
  for (const query of [
    { range: 'custom' },
    { ...input, startDate: '2026-02-29' },
    { ...input, startDate: '2023-01-01' },
    { ...input, startDate: '2026-12-25', endDate: '2026-12-24' },
    { ...input, endDate: '2026-12-27' },
    { window: '45' },
    { view: 'other' },
    { compare: 'invalid' },
    { currency: 'USDT' },
  ])
    assert.throws(() => calendar(query), ZodError);
});

test('R01/R03 自定义日期、比较方式、币种、成交视角和观察窗经过登录返回及 URL 编解码仍一致', () => {
  const c = calendar({
    range: 'custom',
    startDate: '2026-09-15',
    endDate: '2026-11-02',
    compare: 'year',
    currency: 'USD',
    view: 'cohort',
    window: '60',
  });
  const href = overview + '?' + reportParams(c.query);
  const next = queryOf(loginHref(href + '&notes=private&token=test')).get('next')!;
  assert.equal(next, href);
  assert.equal(workspaceReturn(next), href);
  assert.equal(loginDestination('ADMIN', next), href);
  assert.equal(loginDestination('SALES', next), '/workbench');
  const restored = calendar(Object.fromEntries(queryOf(next)));
  assert.deepEqual(restored.query, c.query);
  assert.deepEqual(restored.period, c.period);
  assert.deepEqual(restored.comparison, c.comparison);
  assert.equal(analysisTabHref(overview, overview, queryOf(href), c.period), href);
});

test('R03 年报按各分析页契约下钻并返回同一完整范围，广告不回退默认七天', () => {
  const c = calendar({ range: 'rollingYear', view: 'cohort', window: 30 });
  const params = reportParams(c.query);
  const from = '2025-12-26',
    to = '2026-12-25';
  for (const path of [
    '/analytics/ads',
    '/analytics/ads/reconcile',
    '/command-center/messages',
    '/analytics/social',
    '/command-center/customers',
    '/analytics/loss-reasons',
  ]) {
    const link = analysisTabHref(overview, path, params, c.period);
    assert.equal(link, reportLink(path, c.period));
    const query = queryOf(link);
    if (path.startsWith('/analytics/ads')) {
      assert.deepEqual(Object.fromEntries(query), { preset: 'custom', from, to });
    } else if (path === '/command-center/messages' || path === '/analytics/social') {
      assert.deepEqual(Object.fromEntries(query), { range: 'custom', from, to });
      const parsed = analysisPeriod(
        {
          from: periodFields.from.parse(query.get('from')),
          to: periodFields.to.parse(query.get('to')),
          range: periodFields.range.parse(query.get('range')),
        },
        tz,
        now,
      );
      assert.deepEqual([parsed.from, parsed.to], [from, to]);
    } else assert.deepEqual(Object.fromEntries(query), { range: 'custom', startDate: from, endDate: to });
    const returned = analysisTabHref(path, overview, query);
    assert.deepEqual(dates(calendar(Object.fromEntries(queryOf(returned))).period), [from, to]);
  }
  const drill = reportLink('/analytics/ads', c.period, { adId: 'A+B', accountId: 'act_125' });
  assert.deepEqual(Object.fromEntries(queryOf(drill)), {
    preset: 'custom',
    from,
    to,
    adId: 'A+B',
    accountId: 'act_125',
  });
  for (const [preset, range] of [
    ['today', 'today'],
    ['yesterday', 'yesterday'],
    ['this_month', 'month'],
    ['last_month', 'lastMonth'],
  ]) {
    const href = analysisTabHref('/analytics/ads', overview, new URLSearchParams({ preset }));
    assert.equal(href, overview + '?range=' + range);
  }
});

test('R03 缺失的比较时刻按真实夏令时缺口顺延，保留分钟、秒和毫秒', () => {
  const ny = calendar({}, new Date('2026-04-08T06:30:01.134Z'), 'America/New_York');
  assert.equal(ny.comparison.end.toISOString(), '2026-03-08T07:30:01.134Z');
  assert.match(ny.note, /夏令时.*03:30/);
  const lordHowe = calendar({}, new Date('2026-11-03T15:15:00.000Z'), 'Australia/Lord_Howe');
  assert.equal(lordHowe.comparison.end.toISOString(), '2026-10-03T15:45:00.000Z');
  assert.match(lordHowe.note, /夏令时.*02:45/);
  exactBuckets(ny.comparison);
  exactBuckets(lordHowe.comparison);
});

test('R03 夏令时跳过或重复零点时，整个自然日仍含且仅含当地真实时段', () => {
  const spring = calendar({ range: 'yesterday' }, new Date('2026-09-07T12:00:00Z'), 'America/Santiago');
  assert.equal(spring.period.start.toISOString(), '2026-09-06T04:00:00.000Z');
  assert.equal(spring.period.buckets.length, 23);
  assert.equal(spring.period.buckets[0].label, '01:00');
  const autumn = calendar({ range: 'yesterday' }, new Date('2026-11-02T12:00:00Z'), 'America/Havana');
  assert.equal(autumn.period.start.toISOString(), '2026-11-01T04:00:00.000Z');
  assert.equal(autumn.period.buckets.length, 25);
  assert.equal(autumn.period.buckets.filter((b) => b.label.startsWith('00:00')).length, 2);
  for (const c of [spring, autumn]) {
    exactBuckets(c.period);
    exactBuckets(c.comparison);
    assert.equal(+c.comparison.end, +c.period.start);
  }
});

test('R03 准点刷新不生成空的日期桶，不把尚未结束的月末标成完整月份', () => {
  for (const range of ['today', 'week', 'month', 'quarter', 'year']) {
    const initial = calendar({ range }, shanghai('2024-01-01T00:00:00'));
    assert.equal(+initial.period.start, +initial.period.end);
    assert.equal(initial.period.buckets.length, 0);
    assert.equal(initial.comparison.buckets.length, 0);
    assert.match(initial.note, /尚无可统计时段/);
  }
  const next = calendar({}, shanghai('2026-12-10T00:00:00'));
  for (const p of [next.period, next.comparison]) {
    assert.equal(p.buckets.length, 9);
    exactBuckets(p);
  }
  const ytd = calendar({ range: 'year' }, shanghai('2026-12-31T12:31:00'));
  assert.match(ytd.period.buckets.at(-1)!.label, /\*/);
  assert.match(ytd.comparison.buckets.at(-1)!.label, /\*/);
});

test('R02/R03 老书签按来源页的有效控件取值，不把失效的日期带入报告或无日期页面', () => {
  const stale = new URLSearchParams({ range: 'year', startDate: '2025-01-01', endDate: '2025-01-02' });
  assert.equal(analysisTabHref('/command-center/customers', overview, stale), overview + '?range=year');
  const mixed = new URLSearchParams({
    range: 'custom',
    from: '2026-01-01',
    to: '2026-01-02',
    startDate: '2026-02-01',
    endDate: '2026-02-02',
  });
  assert.equal(
    analysisTabHref('/command-center/customers', overview, mixed),
    overview + '?range=custom&startDate=2026-02-01&endDate=2026-02-02',
  );
  assert.equal(
    analysisTabHref('/command-center/messages', overview, mixed),
    overview + '?range=custom&startDate=2026-01-01&endDate=2026-01-02',
  );
  for (const page of ['/outreach', '/analytics/data-quality']) {
    assert.equal(analysisTabHref(overview, page, stale, calendar().period), page);
    assert.equal(analysisTabHref(page, overview, new URLSearchParams({ range: '30' })), overview);
  }
});
