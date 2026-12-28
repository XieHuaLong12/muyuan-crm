import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { executiveBrief } from '../lib/report-brief';
import type { ReportFacts, ReportQuery } from '../lib/report-contract';
import { cachedReportAi, reportAiInput, type ReportAi } from '../services/report-ai';
import { reportAnswerCards } from '../services/report-ai-questions';
import { reportEvidence } from '../services/report-evidence';
import { groupCounts, reportGroups, reportOperations } from '../services/report-operations';
import type { ReportPerson } from '../services/report-sales';

const query: ReportQuery = {
  range: 'month',
  compare: 'previous',
  currency: 'CNY',
  view: 'actual',
  window: 'latest',
};
const empty = { customers: 0, count: 0, amount: 0, byCurrency: [] };
const ads = {
  spend: null,
  cost: null,
  subtotal: null,
  native: [
    { currency: 'USD', amount: 150 },
    { currency: 'EUR', amount: 100 },
  ],
  fx: [{ date: '2026-12-01', from: 'USD', to: 'CNY', rate: '7', source: 'private-source' }],
  conflicts: 0,
  corrected: 0,
  unattributed: 1,
  qualified: 2,
  accounts: [
    {
      accountId: 'private-account',
      name: 'private-name',
      currency: 'USD',
      timezone: 'America/New_York',
      amount: 150,
      converted: 1050,
      aligned: null,
      confirmed: 27,
      expected: 28,
      retained: null,
      required: '12-01',
      through: null,
      reason: '账户日界不同',
      connection: '已配置凭据',
      from: '2026-12-01',
      to: '2026-12-28',
    },
  ],
  scope: 'private-scope',
  reason: '账户日界不同，private-error',
};
const current = {
  actual: { ...empty, new: empty, old: empty, unknown: empty },
  cohort: {
    ...empty,
    eligible: 48,
    immature: 0,
    estimated: 0,
    atEnd: empty,
    latest: empty,
    after: empty,
    minDays: 0,
    maxDays: 28,
  },
  funnel: { leads: 48, contacted: 28, replied: 5, qualified: 9, quoted: 0, won: 0 },
  operations: {
    marketCountry: 4,
    marketChannel: null,
    marketProduct: null,
    highGrade: 4,
    firstContact: 0,
    unassigned: 0,
    overdue: 0,
    promises: 0,
    uncontacted: 20,
    noReply: 23,
    unquoted: 9,
    quotedOpen: 0,
    missingDate: 0,
  },
  markets: { country: [{ name: 'private-country', count: 4 }], channel: [], product: [], ad: [] },
  sourceAvailable: true,
  demand: {
    sample: 48,
    recognized: 43,
    visitors: 2,
    coverage: 89.6,
    note: 'private-note',
    topics: [
      { label: 'private-topic', count: 12, visitors: 0 },
      { label: '定制', count: 8, visitors: 2 },
    ],
  },
  ads,
};
const previous = {
  ...current,
  funnel: { ...current.funnel, leads: 77, qualified: 15 },
  demand: { ...current.demand, sample: 77, topics: [{ label: '定制', count: 3, visitors: 1 }] },
};
type Side = Parameters<typeof reportEvidence>[0];
const sample = (a: Side = current, b: Side = previous, q: ReportQuery = query): ReportFacts => ({
  id: 'report-id',
  dataVersion: 'private-version',
  timezone: 'Asia/Shanghai',
  asOf: '2026-12-28T01:02:00Z',
  period: { start: '2026-12-01', end: '2026-12-28' },
  comparison: { start: '2026-11-01', end: '2026-11-28' },
  currency: q.currency,
  view: q.view,
  query: q,
  label: '本月报告',
  evidence: reportEvidence(a, b, q),
});
const blocked: ReportAi = {
  reportId: 'report-id',
  status: 'blocked',
  canGenerate: false,
  reason: 'blocked',
  headline: '',
  headlineId: '',
  generatedAt: null,
  evidenceIds: [],
  insightIds: [],
};
const ask = (question: string) =>
  reportAnswerCards(sample(), blocked, question, [], { current, previous })[0];

test('经营简报 · 无成交不掩盖获客变化，区分有效人数和有效率，所有短行可追溯', () => {
  const report = sample();
  const { real, main, lines, questions } = executiveBrief(report, blocked);
  assert.equal(real, false);
  assert.match(main!.title, /新增客户减少37.7%/);
  assert.deepEqual(
    lines.map((line) => line.label),
    ['结果', '问题', '建议'],
  );
  assert.match(lines[0].text, /48 位.*37.7%.*9 位.*18.8%/);
  assert.match(lines[1].text, /9 位有效客户无已发报价和成交记录/);
  assert.match(lines[2].text, /核实需求/);
  for (const line of lines) {
    const entry = report.evidence.find((e) => e.id === line.id)!;
    assert.equal(line.text, line.label === '建议' ? entry.check : entry.text);
  }
  assert.equal(new Set(questions).size, 3);
  assert.equal(
    report.evidence.some((e) => e.id === 'change'),
    false,
  );
  assert.match(ask(questions[0]).text!, /有效率下降0.7 个百分点/);
  assert.match(ask(questions[1]).text!, /9 位有效客户/);
  assert.match(ask(questions[2]).text!, /20 位无联系记录/);
  assert.equal(ask('需求主题和对比期有何变化？').id, 'needs');
  assert.match(ask('定制需求较对比期有何变化？').text!, /定制.*8 位.*对比期 3 位/);
});

test('经营简报 · 未对齐的账户小计不得充当期间总额，原币、账户和汇率仅用于本地核对', () => {
  const report = sample();
  const coverage = report.evidence.find((e) => e.id === 'coverage')!;
  assert.match(coverage.text, /未对齐.*2 种原币小计/);
  assert.doesNotMatch(coverage.text, /150|100|￥|¥/);
  const answer = ask(coverage.question!);
  assert.match(answer.text!, /确认消耗 —/);
  assert.match(answer.text!, /USD 150、EUR 100/);
  assert.match(answer.text!, /private-name.*America\/New_York.*27\/28/);
  assert.match(answer.text!, /1 USD = 7 CNY/);
  const prompt = reportAiInput(report);
  assert.doesNotMatch(JSON.stringify(prompt), /private/);
  for (const row of prompt.evidence) assert.deepEqual(Object.keys(row).sort(), ['id', 'text', 'title']);
  const verified = { ...current, ads: { ...ads, spend: 1750, cost: 875, reason: '', corrected: 2 } };
  assert.match(sample(verified).evidence.find((e) => e.id === 'ads')!.text, /¥1,750.*¥875/);
  const conflict = { ...verified, ads: { ...verified.ads, conflicts: 1, cost: null } };
  assert.match(sample(conflict).evidence.find((e) => e.id === 'attribution')!.text, /冲突 1 位.*纠偏 2 位/);
});

test('经营简报 · 观察窗口与币种独立，等龄样本不足不推断涨跌', () => {
  const cohort = { ...current.cohort, eligible: 9, immature: 39, amount: 125, customers: 1 };
  const a = { ...current, cohort };
  const b = { ...previous, cohort: { ...cohort, eligible: 20, amount: 50 } };
  const q = { ...query, view: 'cohort' as const, window: 30 as const, currency: 'USD' };
  const summary = executiveBrief(sample(a, b, q));
  assert.match(summary.lines[0].text, /D30.*9 位.*\$125/);
  assert.doesNotMatch(summary.lines[0].text, /较对比期|¥/);
  const mature = { ...a, cohort: { ...cohort, eligible: 10, immature: 38 } };
  assert.match(executiveBrief(sample(mature, b, q)).lines[0].text, /较对比期增150%/);
  assert.doesNotMatch(
    executiveBrief(sample(mature, b, { ...q, window: 'latest' })).lines[0].text,
    /较对比期/,
  );
  const absent = { ...a, actual: { ...a.actual, customers: 1, amount: null } };
  assert.match(sample(absent).evidence.find((e) => e.id === 'sales')!.text, /暂无 CNY 成交额/);
});

test('经营简报 · 已核实逾期先于一般机会，模型只能重排同一快照，证据缺失时安全降级', () => {
  const urgent = {
    ...current,
    operations: { ...current.operations, overdue: 3, promises: 1, firstContact: 2 },
  };
  const report = sample(urgent);
  const rule = executiveBrief(report);
  assert.equal(rule.main?.id, 'promises');
  assert.match(rule.lines[1].text, /3 位.*1 位/);
  assert.match(rule.lines[2].text, /承诺内容/);
  const ready = cachedReportAi(report, {
    createdAt: new Date(),
    analysis: {
      state: 'ready',
      generatedAt: report.asOf,
      choice: { headlineId: 'E2', evidenceIds: ['E2'], insightIds: [] },
    },
  });
  assert.equal(executiveBrief(report, ready).main?.id, 'firstContact');
  assert.equal(executiveBrief(report, ready).real, true);
  assert.deepEqual(executiveBrief(report, { ...ready, reportId: 'other' }), rule);
  const missing = {
    ...current,
    funnel: undefined,
    actual: undefined,
    cohort: undefined,
    ads: null,
    demand: null,
    operations: groupCounts(reportGroups(null, null)),
  };
  const fallback = executiveBrief(sample(missing));
  assert.match(fallback.main!.title, /暂不可用/);
  assert.doesNotMatch(JSON.stringify(fallback.lines), /0 位|¥0|未成交|已核实成交/);
  assert.equal(fallback.questions.length, 3);
});

test('经营简报 · 逐客交集排除伪漏斗、未成熟样本及未知记录，非管理员拒绝访问', async () => {
  const person: ReportPerson = {
    id: 'a',
    name: '',
    country: '',
    product: '',
    channel: '',
    ad: '',
    adId: null,
    accountId: null,
    touchAt: null,
    inquiryAt: '',
    estimated: false,
    qualified: true,
    contacted: true,
    replied: false,
    quoted: false,
    won: false,
    eligible: true,
    amount: 0,
    days: 0,
  };
  const people = [
    person,
    { ...person, id: 'b', quoted: true, qualified: false, contacted: false, replied: true },
    { ...person, id: 'c', won: true },
    { ...person, id: 'd', eligible: false },
  ];
  const funnel = { leads: 4, qualified: 3, quoted: 1, contacted: 3, replied: 1, won: 1 };
  const groups = reportGroups({ people, funnel }, null);
  assert.deepEqual(groups.noReply, ['a', 'c', 'd']);
  assert.deepEqual(groups.uncontacted, ['b']);
  assert.deepEqual(groups.unquoted, ['a']);
  assert.deepEqual(groups.quotedOpen, ['b']);
  assert.equal(groups.firstContact, null);
  const unavailable = reportGroups({ people, funnel: { ...funnel, contacted: null, quoted: null } }, null);
  assert.equal(unavailable.noReply, null);
  assert.equal(unavailable.quotedOpen, null);
  assert.equal(unavailable.unquoted, null);
  await assert.rejects(
    reportOperations(
      { id: 's', name: '', role: 'SALES', email: '' },
      {
        ...current,
        sourceAvailable: true,
        people,
        deals: [],
        trend: [],
        warnings: [],
        currencies: [],
      },
      new Date(),
    ),
    /管理员权限/,
  );
});

test('经营简报 · 国家、渠道与产品可追溯至同批客户，未知分组不参与排名，市场名称不外发', () => {
  const a = {
    ...current,
    markets: {
      ...current.markets,
      country: [
        { name: '未知', count: 5 },
        { name: 'private-country', count: 4 },
      ],
      channel: [
        { name: 'private-channel', count: 3 },
        { name: 'private-other', count: 3 },
      ],
      product: [{ name: '未填写', count: 9 }],
    },
  };
  const report = sample(a);
  const country = report.evidence.find((e) => e.dimension === 'country')!;
  const channel = report.evidence.find((e) => e.dimension === 'channel')!;
  assert.equal(country.group, 'marketCountry');
  assert.equal(channel.group, 'marketChannel');
  assert.match(country.localText!, /private-country.*4 位.*44.4%/);
  assert.match(channel.localText!, /private-channel.*并列/);
  assert.equal(
    report.evidence.some((e) => e.dimension === 'product'),
    false,
  );
  assert.doesNotMatch(JSON.stringify(reportAiInput(report)), /private/);
  const [answer] = reportAnswerCards(report, blocked, channel.question!, [], { current: a, previous });
  assert.equal(answer.id, channel.id);
  assert.match(answer.text!, /private-channel.*3 位/);
  const noMarket = sample({ ...a, funnel: { ...a.funnel, qualified: 0 } });
  assert.equal(
    noMarket.evidence.some((e) => e.dimension),
    false,
  );
});

test('经营简报 · 广告成本变化要求同范围数据及两期充足的归属样本', () => {
  const a = { ...current, ads: { ...ads, spend: 1200, cost: 120, qualified: 10, reason: '' } };
  const b = { ...previous, ads: { ...ads, spend: 1000, cost: 100, qualified: 10, reason: '' } };
  const evidence = sample(a, b).evidence.find((e) => e.id === 'ads')!;
  assert.equal(evidence.role, 'issue');
  assert.match(evidence.title, /成本上升 20%/);
  assert.match(evidence.text, /¥100.*¥120/);
  const small = { ...b, ads: { ...b.ads, qualified: 9 } };
  assert.doesNotMatch(sample(a, small).evidence.find((e) => e.id === 'ads')!.title, /上升/);
});

test('经营简报 · 推荐问题逐条回到自身证据，不用总成交伪造广告回报', () => {
  for (const entry of sample().evidence) {
    assert.ok(entry.question);
    const card = ask(entry.question);
    assert.equal(card.id, entry.id, entry.question);
  }
  assert.match(ask('这期广告 ROAS 是多少？').text!, /不能直接用全部成交额计算投放回报/);
});
