import { randomUUID } from 'node:crypto';
import { formatInTimeZone } from 'date-fns-tz';
import {
  cash,
  comparableMetric,
  funnelNames,
  marketDimensions,
  percent,
  visible,
  windowLabel,
  type Stage,
} from '@/lib/report-values';
import type { ReportSide } from './admin-report-service';
import type { ReportTotals } from './report-sales';
import { z } from 'zod';
import type { AssistantCard, AssistantTurnView } from '@/lib/assistant';
import { HttpError, requireAdmin, type Actor } from '@/lib/auth';
import { viewLabels, type ReportEvidence, type ReportFacts, type ReportGroup } from '@/lib/report-contract';
import { requireAssistant } from './assistant/guard-service';
import { readReportAi, type ReportAi } from './report-ai';
import { isNamedMarket } from '@/lib/report-brief';

const request = z
  .object({
    mode: z.literal('report'),
    asOf: z.string().datetime().optional(),
    reportId: z.string().min(1).max(191),
    query: z.record(z.unknown()),
    text: z.string().trim().min(1).max(3000),
    focus: z.array(z.string().max(191)).max(3).optional(),
  })
  .strict();

const topics = [
  {
    question: /逾期|承诺|首联|分配|跟进|超时|分级|评级|[AB]\s*级/,
    evidence: /逾期|承诺|首联|分配|跟进|超时|分级|评级|[AB]\s*级/,
    note: '首联时限、分级、分配和逾期跟进取本期获客群体的当前状态，客户可能同时出现在多组。',
  },
  {
    question:
      /成本|客单|费用|消耗|花费|广告|投放|归因|归属|时区|汇率|原币|换汇|预算|投产比|广告回报|投入产出|ROI|ROAS|CPA/i,
    evidence: /广告|获客成本|消耗|投放|归因|花费/,
    note: '广告有效获客成本按同范围的确认消耗除以广告归属有效客户计算。自然流量不进入分母。',
  },
  {
    question: /成交|金额|签单|订单|老客|复购|期后|滞后|观察|成熟|D(?:30|60|90)/i,
    evidence: /成交|金额|老客|往期客户|观察|成熟|滞后/,
    note: '实际成交按成交日期统计，获客后续成交按客户首次询盘日期归组。同一笔成交可能出现在两种视角中，金额不能相加。',
  },
  {
    question: /市场|国家|地区|渠道|产品|品类|来源|排行/,
    evidence: /市场|国家|地区|渠道|产品|品类|来源|占比/,
    note: '市场表现按本期获客群体核对。可打开市场表现，切换维度或查看国家与产品交叉明细。',
  },
  {
    question: /需求|话题|主题|运费|样品|批发|定制|装柜|关键词/,
    evidence: /需求|话题|主题|识别|样品|运费|批发|定制|装柜/,
    note: '同一客户对同一主题只计一次。未绑定访客单列，未识别到需求不代表没有需求。',
  },
  {
    question: /有效|质量|询盘|新客|新增|线索|联系|客户|获客|回复|报价|漏斗|转化/,
    evidence: /有效|质量|询盘|新客|新增|回复|报价|转化|联系/,
    note: '有效客户来自同批新增客户。未标无效且被确认有效或达到既定进阶条件才计入，回复不能直接替代有效认定。',
  },
];
const followUp = /这|那|它|原因|为什么|如何|怎么|继续|展开|依据|然后|核实|核对/;
const changes = /变化|增长|下降|增加|减少|少了|多了|上升|下滑|下跌|涨|跌|比较|对比|上期|同比|环比/;
const broad =
  /建议|变化|核对|核实|怎么做|下一步|为什么|原因|为何|风险|问题|注意|重要|经营|摘要|概述|总结|机会|重点|依据|怎么查|看看|结论/;
const instructions =
  /(?:帮我|请|直接|马上|立刻|代我|替我)?(?:群发|发送|回复给|调整预算|修改|删除|新建|创建|新增任务|提高预算|降低预算|加预算|打标|改价|导出)|(?:调高|调低|改成|改为|增加|减少).{0,6}预算|(?:send|delete|update|create|change)\s/i;

function supportedEntries(question: string, report: ReportFacts, ai: ReportAi, focus: string[]) {
  const byId = new Map(report.evidence.map((e) => [e.id, e]));
  const fromIds = (ids: string[]) =>
    [...new Set(ids)].map((k) => byId.get(k)).filter((e): e is ReportEvidence => !!e);
  const topic = topics.find((t) => t.question.test(question));
  const ranked = fromIds([
    ...(ai.reportId === report.id && ai.status === 'ready'
      ? [ai.headlineId, ...ai.insightIds, ...ai.evidenceIds]
      : []),
    ...byId.keys(),
  ]);
  const named = ranked.filter((e) => e.title && question.includes(e.title));
  if (named.length) return { entries: named, topic };
  if (topic) {
    const inTitle = ranked.filter((e) => topic.evidence.test(e.title));
    return { entries: inTitle.length ? inTitle : ranked.filter((e) => topic.evidence.test(e.text)), topic };
  }
  const previous = fromIds(focus);
  if (previous.length && followUp.test(question)) {
    return { entries: previous, topic };
  }
  if (!broad.test(question)) return { entries: [], topic };
  const changing = ranked.filter((e) => changes.test(e.title + e.text));
  return { entries: changes.test(question) && changing.length ? changing : ranked, topic };
}

type Side = Pick<
  ReportSide,
  'actual' | 'cohort' | 'markets' | 'ads' | 'demand' | 'funnel' | 'sourceAvailable'
>;
type Sides = { current: Side & Partial<Pick<ReportSide, 'operations'>>; previous: Side };

const operationalQuestions: [RegExp, ReportGroup, string][] = [
  [/承诺/, 'promises', '当前承诺任务逾期'],
  [/首联.*(?:超时|时限|逾期)|超时.*首联/, 'firstContact', '当前首联超时'],
  [/逾期|跟进任务/, 'overdue', '当前跟进任务逾期'],
  [/待分配|未分配/, 'unassigned', '当前待分配'],
  [/[AB]\s*级|评级|分级/, 'highGrade', '当前 A/B 级'],
  [/(?:未|没有|无)联系/, 'uncontacted', '无联系记录'],
  [/(?:未|没有|无)回复/, 'noReply', '已联系但无回复记录'],
  [/(?:未|没有|无)报价/, 'unquoted', '有效且无报价和成交记录'],
  [/已报价.*(?:无|未|没有)成交/, 'quotedOpen', '有报价但无成交记录'],
  [/缺.*首询/, 'missingDate', '首询日期缺失'],
];

// These additional read-only facts are useful for a follow-up, but are never
// included in the model prompt (a product/channel name could contain user text).
function detailForQuestion(
  report: ReportFacts,
  sides: Sides,
  query: string,
  focus: string[],
): ReportEvidence | undefined {
  const { current, previous } = sides;
  const { actual, cohort, ads, funnel, demand } = current;
  const { currency } = report;
  const prior = followUp.test(query) && !topics.some((t) => t.question.test(query)) ? focus[0] : undefined;
  const money = (amount: number | null) => cash(amount, currency);
  const total = (value: ReportTotals) => visible(value.customers) + ' 位 · ' + money(value.amount);
  const stamp = formatInTimeZone(report.asOf, report.timezone, 'yyyy-MM-dd HH:mm');
  const selected = report.evidence.find((e) => e.question === query || e.id === prior);
  const op = current.operations;
  const operation = operationalQuestions.find(
    ([pattern, key]) => pattern.test(query) || selected?.group === key,
  );
  if (operation && op) {
    const [, key, label] = operation;
    const entry = report.evidence.find((e) => e.group === key);
    const extra: string[] = [];
    if (key === 'highGrade')
      extra.push('当前有效 ' + visible(funnel?.qualified) + ' 位。表单评级和有效资格独立判定。');
    if (key === 'overdue' || (key === 'promises' && !entry))
      extra.push('跟进逾期 ' + visible(op.overdue) + ' 位，其中含逾期承诺 ' + visible(op.promises) + ' 位。');
    const windowed = ['uncontacted', 'noReply', 'unquoted', 'quotedOpen'].includes(key);
    return {
      id: entry?.id ?? key,
      title: '本期获客 · ' + label,
      text: [
        op[key] == null
          ? '数据暂不可用，不能按零计。'
          : (entry?.text ??
            (windowed ? windowLabel(report.query.window) + '，' : '') + label + ' ' + op[key] + ' 位。'),
        ...extra,
      ].join('\n'),
      reason: entry?.reason ?? '同一客户可能同时满足多项条件，人数不可相加。',
      check: entry?.check ?? '在本期获客明细中核对客户状态与记录。',
    };
  }
  if (selected && ['data', 'review'].includes(selected.id)) return selected;
  if (
    /成本|消耗|花费|归因|广告归属|账户归属|时区|汇率|原币|换汇|投产比|广告回报|投入产出|ROI|ROAS|CPA/i.test(
      query,
    ) ||
    ['ads', 'coverage', 'attribution'].includes(prior ?? '')
  ) {
    if (!ads) return report.evidence.find((e) => e.id === 'coverage');
    const amounts = ads.native.map((n) => n.currency + ' ' + visible(n.amount));
    const rates = ads.fx
      .slice(0, 4)
      .map((r) => r.date + ' · 1 ' + r.from + ' = ' + r.rate + ' ' + r.to + ' · ' + r.source);
    const gaps = ads.accounts.filter((row) => row.reason || row.aligned == null);
    const returns = /投产比|广告回报|投入产出|ROI|ROAS/i.test(query);
    const basis = selected ?? report.evidence.find((e) => e.id === (ads.spend == null ? 'coverage' : 'ads'));
    return {
      id: basis?.id ?? 'ads',
      title: returns
        ? '广告投放回报的核算边界'
        : basis?.id === 'attribution'
          ? basis.title
          : ads.spend == null
            ? '广告消耗暂不能汇总'
            : ads.cost == null
              ? '广告有效获客成本暂不可算'
              : '广告有效获客成本 ' + money(ads.cost),
      text: [
        returns && '这份报告没有核实全部广告归属收入，不能直接用全部成交额计算投放回报。',
        '同范围确认消耗 ' + money(ads.spend),
        '广告归属有效客户 ' + visible(ads.qualified) + ' 位',
        '未归因 ' + visible(ads.unattributed) + ' 位',
        ads.qualified != null && '归属冲突 ' + ads.conflicts + ' 位，已纠偏 ' + ads.corrected + ' 位',
        amounts.length && '已核实原币小计（账户当地日，不能直接相加）' + amounts.join('、'),
        ...rates,
        ads.fx.length > rates.length && '共用到 ' + ads.fx.length + ' 条汇率，详见广告明细。',
        ...gaps
          .slice(0, 5)
          .map(
            (row) =>
              (row.name || '未命名账户') +
              ' · ' +
              (row.timezone || '时区未知') +
              ' · 已核实 ' +
              row.confirmed +
              '/' +
              row.expected +
              ' 天 · ' +
              (row.connection ? row.connection + ' · ' : '') +
              (row.reason || '报告区间未对齐'),
          ),
        gaps.length > 5 && '共 ' + gaps.length + ' 个账户需核对，请查看广告明细。',
        ads.scope,
        ads.reason,
        changes.test(query) &&
          (previous.ads
            ? '对比期消耗 ' +
              money(previous.ads.spend) +
              '，成本 ' +
              money(previous.ads.cost) +
              ' · ' +
              (previous.ads.reason || '覆盖完整')
            : '对比期广告来源暂不可用'),
      ]
        .filter(Boolean)
        .join('\n'),
      reason: '自然流量不计入广告分母。覆盖不足或分母为零时无法计算成本。',
      check: '在广告明细栏核对每个账户的日期覆盖和归属名单。',
    };
  }
  if (/市场|产品|渠道|广告排行|国家|地区/.test(query) || prior?.startsWith('market-')) {
    const key =
      /产品/.test(query) || prior === 'market-product'
        ? 'product'
        : /渠道/.test(query) || prior === 'market-channel'
          ? 'channel'
          : /广告/.test(query) || prior === 'market-ad'
            ? 'ad'
            : 'country';
    const list = current.markets[key].filter(isNamedMarket);
    const rows = selected?.dimension
      ? []
      : list.filter((r) => query.toLowerCase().includes(r.name.toLowerCase()));
    const compared = new Map(previous.markets[key].map((r) => [r.name, r.count]));
    const lines = (rows.length ? rows : list).slice(0, 3).map((r) => {
      const previousCount =
        previous.funnel && (key !== 'ad' || previous.sourceAvailable) ? (compared.get(r.name) ?? 0) : null;
      return (
        r.name +
        ' · ' +
        r.count +
        ' 位，占 ' +
        percent(r.count, funnel?.qualified ?? null) +
        '，对比期 ' +
        visible(previousCount) +
        ' 位'
      );
    });
    return {
      id: 'market-' + key,
      title: '本期有效客户 · 按' + marketDimensions[key],
      text: !funnel
        ? '客户数据暂不可用'
        : key === 'ad' && !current.sourceAvailable
          ? '广告首询归属暂不可用'
          : lines.join('\n') || '当前没有可核对的分布记录。',
      reason: '未知及未填项不参与排名，占比按全部有效客户计算。排名不代表成交额。',
      check: '打开市场表现，在国家与产品透视中分别查看报价及成交。',
    };
  }
  if (/需求|话题|主题|运费|样品|批发|装柜|定制/.test(query) || prior === 'needs') {
    if (!demand) return;
    const rows = demand.topics.filter((t) => query.includes(t.label));
    const lines = (rows.length ? rows : demand.topics).slice(0, 5).map((t) => {
      const old = previous.demand?.topics.find((r) => r.label === t.label);
      return (
        t.label +
        ' · ' +
        t.count +
        ' 位客户，另有 ' +
        t.visitors +
        ' 位访客' +
        (changes.test(query)
          ? '，对比期 ' +
            visible(
              old?.count ??
                (previous.demand?.sample && !/暂不可用|同步中断/.test(previous.demand.note) ? 0 : null),
            ) +
            ' 位客户'
          : '')
      );
    });
    return {
      id: 'needs',
      title: '需求主题与识别范围',
      text: [
        '客户样本 ' +
          demand.sample +
          ' 位，识别 ' +
          demand.recognized +
          ' 位，覆盖 ' +
          percent(demand.recognized, demand.sample),
        ...lines,
        changes.test(query) &&
          (previous.demand
            ? '对比期可见客户 ' + previous.demand.sample + ' 位。' + previous.demand.note
            : '对比期需求数据暂不可用'),
        demand.note,
      ]
        .filter(Boolean)
        .join('\n'),
      reason: '同一客户可能提及多个主题，各项人数不能相加。',
      check: '打开需求变化，核对授权范围内的表单、会话和评论。',
    };
  }
  if (
    /成交|签单|新老客|老客|复购|期后|成熟|观察|滞后|D(?:30|60|90)/i.test(query) ||
    prior === 'sales' ||
    prior === 'lag'
  ) {
    if (!actual || !cohort) return;
    const requested = query.match(/D(30|60|90)/i)?.[1];
    const window = report.query.window;
    if (requested && Number(requested) !== window)
      return {
        id: 'lag',
        title: '当前观察条件为' + windowLabel(window),
        text: '请先在成交明细切换至 D' + requested + ' 再追问，避免混用不同观察窗口。',
        reason: '',
        check: '',
      };
    const byDate = [
      '按签单日 ' + total(actual),
      '本期新客 ' + total(actual.new),
      '往期客户 ' + total(actual.old),
      '首询未知 ' + total(actual.unknown),
      changes.test(query) &&
        (previous.actual ? '对比期按签单日 ' + total(previous.actual) : '对比期成交数据暂不可用'),
    ]
      .filter(Boolean)
      .join('\n');
    const cohortLines = [
      '本期首次询盘 · 观察至 ' + stamp,
      '截至期末 ' + total(cohort.atEnd),
      '期后成交 ' + total(cohort.after),
      '截至最新 ' + total(cohort.latest),
    ];
    if (typeof window === 'number') {
      const prior = previous.cohort;
      const line = (title: string, c: typeof prior) =>
        title +
        (!c
          ? '成交数据暂不可用'
          : (c.eligible
              ? c.customers +
                '/' +
                c.eligible +
                ' 位 · ' +
                percent(c.customers, c.eligible) +
                ' · ' +
                money(c.amount)
              : '暂无成熟样本') +
            '，未成熟 ' +
            c.immature +
            ' 位，首询未知 ' +
            c.estimated +
            ' 位');
      cohortLines.push('D' + window + ' 等龄口径', line('本期 ', cohort), line('对比期 ', prior));
      if (!comparableMetric('customers', { query: { ...report.query, view: 'cohort' }, current, previous }))
        cohortLines.push('两期成熟样本不足或来源缺失，不判断趋势。');
    } else if (changes.test(query)) {
      cohortLines.push('累计观察时间不同，不比较涨跌。');
    }
    const byCohort = cohortLines.join('\n');
    return {
      id: selected?.id === 'lag' ? 'lag' : 'sales',
      title: '成交来源与后续贡献',
      text: (report.view === 'actual' ? [byDate, byCohort] : [byCohort, byDate]).join('\n\n'),
      reason: '新客签单可能跨期，复购也属于实际成交。两个口径存在重叠，人数跨币种去重，金额不能相加。',
      check: '核对成交日与首次询盘，按相同观察窗口复核两期成熟样本。',
    };
  }
  if (/有效|质量|询盘|新增|获客|联系|回复|报价|漏斗|转化/.test(query) || prior === 'quality') {
    if (!funnel) return;
    const fixed = typeof report.query.window === 'number';
    const counts = (Object.keys(funnelNames) as Stage[]).map((k) => {
      if (k === 'won' && fixed) {
        if (!cohort) return '已成交资料暂不可用';
        const result = cohort.eligible
          ? cohort.customers + '/' + cohort.eligible + ' 位 · ' + percent(cohort.customers, cohort.eligible)
          : '暂无成熟样本';
        return (
          '已成交 ' + result + '，未成熟 ' + cohort.immature + ' 位，首询未知 ' + cohort.estimated + ' 位'
        );
      }
      return funnelNames[k] + ' ' + visible(funnel[k]) + ' 位 · ' + percent(funnel[k], funnel.leads);
    });
    if (changes.test(query)) {
      const prior = previous.funnel;
      const points =
        prior && prior.leads >= 10 && funnel.leads >= 10
          ? Math.round(1000 * (funnel.qualified / funnel.leads - prior.qualified / prior.leads)) / 10
          : null;
      counts.push(
        prior
          ? '对比期新增 ' +
              visible(prior.leads) +
              ' 位，当前有效 ' +
              visible(prior.qualified) +
              ' 位，有效率 ' +
              percent(prior.qualified, prior.leads)
          : '对比期客户数据暂不可用',
      );
      if (points != null)
        counts.push(
          points === 0
            ? '两期有效率持平。'
            : '有效率' + (points > 0 ? '上升' : '下降') + Math.abs(points) + ' 个百分点。',
        );
      else counts.push('样本不足，不判断有效率趋势。');
    }
    return {
      id: selected?.id === 'change' ? 'change' : 'quality',
      title: '本期获客进展 · ' + windowLabel(report.query.window),
      text: counts.join('\n'),
      reason:
        (fixed ? '已成交占成熟样本，其余节点占本期新增。' : '占比均以本期新增为分母。') +
        '各环节可跳过，已回复不等于有效。',
      check: '点击获客进展的节点核对名单。有效资格取当前状态，未知环节显示为横线。',
    };
  }
}

/** No model call, command planning, action preview or persisted assistant thread. Only
 * previously verified IDs can change ranking, every value comes from the live report. */
export function reportAnswerCards(
  report: ReportFacts,
  ai: ReportAi,
  question: string,
  focus: string[] = [],
  sides?: Sides,
): AssistantCard[] {
  const source = [report.label, viewLabels[report.view], report.currency].join(' · ');
  if (instructions.test(question)) {
    return [
      {
        type: 'answer',
        source,
        title: '此处仅核对经营数据',
        text: '未执行任何操作。可以继续询问成交来源、获客质量、广告成本或数据依据。',
      },
    ];
  }
  if (
    /日期|起止|哪天|哪一(?:天|周|年|月)|什么时间|时间范围|截至何时|哪个月/.test(question) ||
    (/对比期/.test(question) && !topics.some((t) => t.question.test(question)))
  ) {
    return [
      {
        type: 'answer',
        source,
        title: '报告的业务时间',
        text: [
          '本期 ' + report.period.start + ' 至 ' + report.period.end,
          '对比期 ' + report.comparison.start + ' 至 ' + report.comparison.end,
          '时区 ' + report.timezone,
        ].join('\n'),
      },
    ];
  }
  const detail = sides && detailForQuestion(report, sides, question, focus);
  const { entries, topic } = detail
    ? { entries: [detail], topic: undefined }
    : supportedEntries(question, report, ai, focus);
  if (!entries.length)
    return [
      {
        type: 'answer',
        source,
        title: '本期没有足够的对应证据',
        text:
          topic?.note ||
          '请询问当前报告的成交、客户质量、广告、需求或市场。要分析其他时段，请先在报告中切换日期。',
      },
    ];
  return entries.slice(0, 3).map((e, i) => ({
    type: 'answer',
    id: e.id,
    title: e.title,
    source: source + ' · 依据 ' + e.id,
    text: [
      e.text,
      e.reason && '可能原因（待核实）\n' + e.reason,
      e.check && '验证建议\n' + e.check,
      i === 0 && topic?.note,
    ]
      .filter(Boolean)
      .join('\n\n'),
  }));
}

export async function answerReport(
  user: Actor,
  raw: unknown,
): Promise<{ reportId: string; turn: AssistantTurnView }> {
  requireAdmin(user);
  requireAssistant();
  const { reportId, query, text, focus, asOf } = request.parse(raw);
  const { reportForQuestion } = await import('./admin-report-service');
  const { facts: report, current, previous } = await reportForQuestion(user, { reportId, query }, asOf);
  if (report.id !== reportId) throw new HttpError(409, '报告有更新，请刷新后追问');
  const ai = await readReportAi(user, report);
  return {
    reportId,
    turn: {
      id: randomUUID(),
      status: 'DONE',
      progress: '已核对本期报告',
      question: text,
      cards: reportAnswerCards(report, ai, text, focus, { current, previous }),
      createdAt: new Date().toISOString(),
    },
  };
}
