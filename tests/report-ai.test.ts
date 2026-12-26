import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { type Actor, HttpError } from '../lib/auth';
import { type ReportFacts } from '../lib/report-contract';
import { reportCalendar } from '../lib/report-period';
import { comparableMetric } from '../lib/report-values';
import {
  cachedReportAi,
  generateReportAi,
  readReportAi,
  reportAiInput,
  reportAiKey,
  reportChoice,
} from '../services/report-ai';
import { answerReport, reportAnswerCards } from '../services/report-ai-questions';

const admin: Actor = { id: 'a1', role: 'ADMIN', name: '管理员', email: 'admin@example.test' };
const sales: Actor = { ...admin, id: 's1', role: 'SALES' };
const report: ReportFacts = {
  id: 'current',
  dataVersion: 'v1',
  label: '12 月经营月报',
  timezone: 'Asia/Shanghai',
  currency: 'CNY',
  asOf: '2026-12-26T08:30:00.000Z',
  view: 'actual',
  query: { range: 'month', currency: 'CNY', view: 'actual', window: 'latest', compare: 'previous' },
  period: { start: '2026-12-01', end: '2026-12-26' },
  comparison: { start: '2026-11-01', end: '2026-11-26' },
  evidence: [
    {
      id: 'deals',
      title: '成交主要来自老客',
      text: '成交额 100,000 元，往期客户贡献 90,000 元。',
      reason: '新客观察时间可能较短。',
      check: '查看期后成交。',
    },
    {
      id: 'ads',
      title: '广告有效获客成本变化',
      text: '确认消耗 1,000 元，有效客户 20 位，成本 50 元。',
      reason: '广告受众可能变化。',
      check: '检查覆盖情况。',
    },
    {
      id: 'market',
      title: '市场表现',
      text: '本期有 3 个市场。',
      reason: '市场分布可能变化。',
      check: '查看市场透视。',
    },
  ],
};
const choice = { headlineId: 'E1', evidenceIds: ['E1', 'E2'], insightIds: ['E3'] };
const receipt = (analysis: unknown) => ({ createdAt: new Date(), analysis });
const ready = cachedReportAi(report, receipt({ state: 'ready', choice, generatedAt: report.asOf }));
const forbidden = (e: unknown) => e instanceof HttpError && e.status === 403;

test('R07 · 报告读取、缓存、生成与追问均先校验管理员', async () => {
  assert.throws(() => reportAiKey(sales, report, 'cfg'), forbidden);
  await assert.rejects(readReportAi(sales, report), forbidden);
  await assert.rejects(generateReportAi(sales, {}), forbidden);
  await assert.rejects(answerReport(sales, {}), forbidden);
});

test('R07 · 模型输入严格投影，不发送客户、凭据、私信、证据链接或内部标识', () => {
  const raw = {
    ...report,
    people: [{ email: 'private@example.test' }],
    privateMessage: 'private-message',
    evidence: report.evidence.map((e) => ({
      ...e,
      href: '/private-link',
      ownerId: 'private-owner',
      phone: 'private-phone',
    })),
  };
  const input = reportAiInput(raw);
  assert.deepEqual(Object.keys(input).sort(), ['currency', 'evidence', 'range', 'view', 'window']);
  assert.deepEqual(input.evidence[0], {
    id: 'E1',
    title: report.evidence[0].title,
    text: report.evidence[0].text,
  });
  assert.doesNotMatch(JSON.stringify(input), /private|deals|current|v1/);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.headline, report.evidence[0].title);
  assert.deepEqual(ready.evidenceIds, ['deals', 'ads']);
  assert.deepEqual(ready.insightIds, ['market']);
  assert.equal(ready.canGenerate, false);
});

test('R07 · 额外数字、无效证据、重复引用、来源过量和旧快照均不能产生 AI 标记', () => {
  for (const forged of [
    { ...choice, headline: '多赚了 2 亿元' },
    { ...choice, headlineId: 'E101' },
    { ...choice, evidenceIds: ['E1', 'E1'] },
    { ...choice, evidenceIds: ['E1', 'E2', 'E3'] },
    { ...choice, insightIds: ['E1', 'E2', 'E3', 'E4'] },
    { ...choice, insightIds: ['E0'] },
    { ...choice, evidenceIds: [] },
    { ...choice, insightIds: ['deals'] },
  ]) {
    assert.throws(() => reportChoice(report, forged));
    const state = cachedReportAi(
      report,
      receipt({ state: 'ready', choice: forged, generatedAt: report.asOf }),
    );
    assert.equal(state.status, 'failed');
    assert.equal(state.headline, '');
    assert.deepEqual(state.evidenceIds, []);
  }
  const reduced = { ...report, evidence: report.evidence.slice(0, 1) };
  assert.equal(
    cachedReportAi(reduced, receipt({ state: 'ready', choice, generatedAt: report.asOf })).status,
    'failed',
  );
});

test('R07 · 超时、无权限、预算不足、证据不符、未完成任务均降级且不会自动重试', () => {
  for (const [code, reason] of [
    ['TIMEOUT', /超时/],
    ['AUTH', /认证/],
    ['PERMISSION', /拒绝/],
    ['BUDGET', /预算/],
    ['FORMAT', /证据/],
    ['private-error', /暂不可用/],
  ] as const) {
    const state = cachedReportAi(report, receipt({ state: 'failed', code }));
    assert.equal(state.status, 'failed');
    assert.match(state.reason, reason);
    assert.doesNotMatch(state.reason, /private/);
    assert.equal(state.canGenerate, false);
    assert.equal(state.generatedAt, null);
  }
  const pending = receipt({ state: 'pending' });
  assert.equal(cachedReportAi(report, pending).status, 'pending');
  assert.equal(cachedReportAi(report, pending, Date.now() + 120001).status, 'failed');
});

test('R07 · 缓存绑定管理员、业务版本、时间、日期、币种、视角、AI 配置，刷新不重复计费', () => {
  const initial = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = randomUUID();
  try {
    const key = (r: ReportFacts) => reportAiKey(admin, r, 'version1').reportKey;
    const original = key(report);
    assert.equal(original, key({ ...report, asOf: '2026-12-26T08:55:00.000Z' }));
    for (const next of [
      { ...report, id: 'different-scope' },
      { ...report, dataVersion: 'late-deal' },
      { ...report, asOf: '2026-12-26T16:00:00.000Z' },
      { ...report, timezone: 'UTC' },
      { ...report, currency: 'USD' },
      { ...report, view: 'cohort' as const },
      { ...report, query: { ...report.query, window: 60 as const } },
      { ...report, evidence: report.evidence.slice().reverse() },
    ])
      assert.notEqual(key(next), original);
    assert.notEqual(reportAiKey({ ...admin, id: 'another' }, report, 'version1').reportKey, original);
    assert.notEqual(reportAiKey(admin, report, 'version2').reportKey, original);
  } finally {
    if (initial == null) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = initial;
  }
});

test('R03/R08 · 追问使用当前报告的日期和证据，不能借用其他周期或执行写入', () => {
  const initial = report.asOf;
  for (const query of [
    {},
    { range: 'yesterday' },
    { range: 'lastWeek' },
    { range: 'lastMonth' },
    { range: 'rollingYear' },
    { range: 'custom', startDate: '2026-03-01', endDate: '2026-03-20', compare: 'year' },
  ]) {
    const { period, comparison, title } = reportCalendar(
      query,
      report.timezone,
      report.currency,
      new Date(initial),
    );
    const snapshot = {
      ...report,
      label: title,
      period: { start: period.startKey, end: period.endKey },
      comparison: { start: comparison.startKey, end: comparison.endKey },
    };
    const [card] = reportAnswerCards(snapshot, ready, '本次报告日期和对比期？');
    assert.ok(card.source?.includes(title));
    for (const day of [period.startKey, period.endKey, comparison.startKey, comparison.endKey])
      assert.ok(card.text?.includes(day));
  }
  const [cost] = reportAnswerCards(report, ready, '有效获客成本怎么算？');
  assert.equal(cost.id, 'ads');
  assert.match(cost.text!, /50 元/);
  assert.match(cost.text!, /自然流量/);
  const [next] = reportAnswerCards(report, ready, '为什么？如何核实？', ['ads']);
  assert.equal(next.id, 'ads');
  assert.match(next.text!, /检查覆盖情况/);
  const [deal] = reportAnswerCards(report, ready, '成交来自哪些客户？');
  assert.match(deal.text!, /90,000 元/);
  assert.match(deal.text!, /不能相加/);
  const [market] = reportAnswerCards(report, ready, '哪些市场值得关注？');
  assert.equal(market.id, 'market');
  for (const q of ['帮我修改资料', '请直接调整预算', '发送给客户', '删除所有数据', '创建任务提醒']) {
    const cards = reportAnswerCards(report, ready, q);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].type, 'answer');
    assert.match(cards[0].text!, /未执行/);
  }
  assert.doesNotMatch(
    JSON.stringify(reportAnswerCards(report, ready, '为什么', ['injected-source'])),
    /injected/,
  );
});

test('R05 · 累计批次及一侧样本过小的同龄成交不做涨跌比较，其余指标独立', () => {
  const current = { cohort: { eligible: 10 } },
    previous = { cohort: { eligible: 10 } };
  const query = { ...report.query, view: 'cohort' as const, window: 30 as const };
  const mature = { query, current, previous },
    small = { cohort: { eligible: 9 } };
  for (const k of ['customers', 'amount'] as const) {
    assert.equal(comparableMetric(k, mature), true);
    for (const window of ['latest', 'period'] as const)
      assert.equal(comparableMetric(k, { ...mature, query: { ...query, window } }), false);
    for (const window of [30, 60, 90] as const) {
      for (const sides of [
        { current, previous: small },
        { current: small, previous },
        { current: {}, previous },
      ]) {
        const batch = { ...sides, query: { ...query, window } };
        assert.equal(comparableMetric(k, batch), false);
        assert.equal(comparableMetric(k, { ...batch, query: { ...query, window, view: 'actual' } }), true);
        assert.equal(comparableMetric('leads', batch), true);
        assert.equal(comparableMetric('cost', batch), true);
      }
    }
  }
});

test('R05/R08 · 追问按等龄分母回答，区分未成熟和来源缺失，比较期指标不会退回日期', () => {
  const empty = { customers: 0, count: 0, amount: 0, byCurrency: [] };
  const won = { customers: 2, count: 2, amount: 30000, byCurrency: [{ currency: 'CNY', amount: 30000 }] };
  const actual = { ...empty, new: empty, old: empty, unknown: empty };
  const cohort = {
    ...won,
    eligible: 2,
    immature: 1,
    estimated: 0,
    atEnd: empty,
    latest: won,
    after: won,
    minDays: 15,
    maxDays: 40,
  };
  const funnel = { leads: 3, contacted: 2, replied: 1, qualified: 2, quoted: 1, won: 2 };
  const current = {
    funnel,
    cohort,
    actual,
    ads: null,
    demand: null,
    sourceAvailable: true,
    markets: { country: [], product: [], channel: [], ad: [] },
  };
  const previous = { ...current, cohort: undefined, actual: undefined };
  for (const window of [30, 60, 90] as const) {
    const batch = {
      ...report,
      query: { ...report.query, view: 'cohort' as const, window },
      view: 'cohort' as const,
    };
    const read = (q: string, c: typeof current) =>
      reportAnswerCards(batch, ready, q, [], { current: c, previous })[0].text!;
    const details = read('本期和对比期的成交情况', current);
    assert.match(details, /2\/2 位 · 100%/);
    assert.match(details, /对比期 成交数据暂不可用/);
    assert.match(details, /不判断趋势/);
    const progress = read('获客质量和漏斗', current);
    assert.match(progress, /已成交 2\/2 位 · 100%，未成熟 1 位/);
    assert.match(progress, /有效客户 2 位 · 66.7%/);
    const early = {
      ...current,
      funnel: { ...funnel, won: 0 },
      cohort: { ...cohort, ...empty, eligible: 0, immature: 3 },
    };
    for (const q of ['新客成交率', '本期获客漏斗']) {
      const response = read(q, early);
      assert.match(response, /暂无成熟样本，未成熟 3 位/);
      assert.doesNotMatch(response, /已成交 0 位|0\/0| · 0%/);
    }
  }
});
