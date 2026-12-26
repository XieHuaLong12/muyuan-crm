import { createHash, randomUUID } from 'node:crypto';
import { formatInTimeZone } from 'date-fns-tz';
import { z } from 'zod';
import { db } from '@/lib/db';
import { requireAdmin, HttpError, type Actor } from '@/lib/auth';
import { dayKey } from '@/lib/time';
import { reportCalendar, type ReportCalendar } from '@/lib/report-period';
import type { ReportFacts, ReportEvidence, ReportPeriod, ReportQuery } from '@/lib/report-contract';
import {
  values,
  markets,
  percent,
  cash,
  marketDimensions,
  windowLabel,
  type MarketDimension,
} from '@/lib/report-values';
import { reportAds, type ReportAds } from './report-ads';
import { salesForReport, type ReportSales } from './report-sales';
import { reportDemand, type ReportDemand } from './report-demand';
import { readReportAi, type ReportAi } from './report-ai';
import { todayBrief } from './boss-brief-service';

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const scope = 'system';
type Sources = { sales: ReportSales | null; ads: ReportAds | null; demand: ReportDemand | null };
async function source<T>(query: Promise<T>): Promise<T | null> {
  try {
    return await query;
  } catch (e) {
    if (e instanceof HttpError && [401, 403].includes(e.status)) throw e;
    return null;
  }
}
async function readPeriod(
  user: Actor,
  period: ReportPeriod,
  now: Date,
  tz: string,
  q: ReportQuery,
): Promise<Sources> {
  const s = source(salesForReport(user, period, now, tz, q.currency, q.window, q.view));
  const [sales, demand, ads] = await Promise.all([
    s,
    source(reportDemand(user, period, tz)),
    s.then((sales) =>
      source(reportAds(user, period, tz, now, q.currency, sales?.sourceAvailable ? sales.people : null)),
    ),
  ]);
  return { sales, demand, ads };
}

function publicPeriod({ sales: s, ads, demand }: Sources, span: ReportPeriod, q: ReportQuery) {
  const funnel = s?.funnel;
  const ranks = Object.fromEntries(
    (Object.keys(marketDimensions) as MarketDimension[]).map((key) => [
      key,
      key === 'ad' && !s?.sourceAvailable ? [] : markets(s?.people ?? [], key),
    ]),
  ) as Record<MarketDimension, ReturnType<typeof markets>>;
  return {
    startKey: span.startKey,
    endKey: span.endKey,
    from: span.start.toISOString(),
    to: span.end.toISOString(),
    funnel,
    actual: s?.actual,
    cohort: s?.cohort,
    sourceAvailable: s?.sourceAvailable,
    markets: ranks,
    warnings: [
      ...(s ? s.warnings : ['客户及成交数据暂不可用']),
      ...(!ads ? ['广告数据暂不可用'] : ads.reason ? [ads.reason] : []),
      ...(!demand ? ['需求数据暂不可用'] : /暂不可用|同步中断|只读/.test(demand.note) ? [demand.note] : []),
    ],
    ads: ads && {
      spend: ads.spend,
      cost: ads.cost,
      qualified: ads.qualified,
      unattributed: ads.unattributed,
      reason: ads.reason,
      scope: ads.scope,
      subtotal: ads.subtotal,
      accounts: ads.accounts,
    },
    demand: demand && {
      ...demand,
      topics: demand.topics.map((t) => ({ label: t.label, count: t.count, visitors: t.visitors })),
    },
    values: values(s, ads, q),
    trend: span.buckets.map((b, i) => {
      const t = s?.trend[i],
        ad = ads?.points[i];
      return {
        label: b.label,
        startKey: b.startKey,
        endKey: b.endKey,
        from: b.start.toISOString(),
        to: b.end.toISOString(),
        reason: ad?.reason ?? '无广告数据',
        denominator: ad?.qualified ?? null,
        values: {
          leads: t?.leads ?? null,
          qualified: t?.qualified ?? null,
          customers: t?.customers ?? null,
          amount: t?.amount ?? null,
          spend: ad?.spend ?? null,
          cost: ad?.cost ?? null,
        },
      };
    }),
  };
}
export type ReportSide = ReturnType<typeof publicPeriod>;

// Only fixed, system-authored language and aggregate numbers can reach the model.
export function reportEvidence(a: ReportSide, b: ReportSide, q: ReportQuery) {
  const list: ReportEvidence[] = [];
  const add = (id: string, title: string, text: string, reason: string, check: string) =>
    list.push({ id, title, text, reason, check });
  const money = (n: number | null) => (n === null ? '—（无 ' + q.currency + ' 金额）' : cash(n, q.currency));
  const actual = a.actual,
    c = a.cohort,
    f = a.funnel;
  if (actual && c) {
    if (q.view === 'actual') {
      const old = actual.old.byCurrency.find((m) => m.currency === q.currency)?.amount ?? 0;
      const lead = actual.amount && old > actual.amount / 2;
      add(
        'sales',
        lead
          ? '本期成交额主要来自往期客户'
          : actual.customers
            ? '本期有 ' + actual.customers + ' 位客户成交'
            : '本期暂无已核实成交',
        actual.amount === null
          ? '本期成交涉及其他币种，未换算为 ' + q.currency + '。'
          : '实际成交 ' + money(actual.amount) + '，其中往期客户贡献 ' + money(old) + '。',
        '获客与签单可能跨期，复购也计入实际成交。',
        '查看每笔成交日期、首次询盘和币种，再核对客户归属。',
      );
    } else {
      const empty = !c.eligible;
      add(
        'sales',
        empty
          ? typeof q.window === 'number'
            ? '本批尚无成熟样本'
            : '本期没有可核实的获客样本'
          : c.customers
            ? '这批新客已有 ' + c.customers + ' 位成交'
            : '这批新客尚未出现有效成交',
        empty
          ? '本期未成熟 ' + c.immature + ' 位，缺首询时间 ' + c.estimated + ' 位。'
          : windowLabel(q.window) +
              '，纳入 ' +
              c.eligible +
              ' 位，成交 ' +
              money(c.amount) +
              '，另有 ' +
              c.immature +
              ' 位未成熟。',
        '近期客户的观察时间可能较短。',
        '按 D30、D60 或 D90 对照已成熟的同龄客户。',
      );
    }
    add(
      'lag',
      '获客与签单分开核算',
      q.view === 'actual'
        ? c.eligible
          ? '本期获客' + windowLabel(q.window) + '成交 ' + money(c.amount) + '，两种口径不可相加。'
          : '本期获客暂无可比较的成交样本。'
        : '按签单日统计，本期实际成交 ' + money(actual.amount) + '，共 ' + actual.customers + ' 位。',
      '一笔订单可出现在两个口径中。',
      '对照期末与最新累计成交，切勿相加。',
    );
  }
  if (f) {
    add(
      'quality',
      f.leads ? '新增客户中有 ' + f.qualified + ' 位有效' : '本期暂无新增客户',
      f.leads
        ? '新增 ' + f.leads + ' 位，有效率 ' + percent(f.qualified, f.leads) + '。'
        : '暂无可计算的有效率。',
      '历史有效性按当前确认状态读取。',
      '核对未确认客户的阶段和首询时间。',
    );
    const prev = b.funnel;
    if (prev && f.leads >= 10 && prev.leads >= 10) {
      const diff = Math.round(1000 * (f.qualified / f.leads - prev.qualified / prev.leads)) / 10;
      if (Math.abs(diff) >= 2)
        add(
          'change',
          '有效率' + (diff > 0 ? '上升' : '下降') + Math.abs(diff) + ' 个百分点',
          '当前 ' + percent(f.qualified, f.leads) + '，对比期 ' + percent(prev.qualified, prev.leads) + '。',
          '渠道和市场构成可能不同。',
          '按市场和来源核对样本结构及有效标记。',
        );
    }
    if (f.quoted && c) {
      const open = a.funnel?.quoted;
      if (open)
        add(
          'quotes',
          '已报价客户值得复核',
          '本批有 ' + open + ' 位已报价，报价与成交并非严格先后。',
          '客户可能在不同时间获得报价或直接成交。',
          '核对已发送报价和有效成交的重叠名单。',
        );
    }
  }
  if (a.ads?.cost != null)
    add(
      'ads',
      '广告有效获客成本 ' + money(a.ads.cost),
      '确认消耗 ' + money(a.ads.spend) + '，归属有效客户 ' + a.ads.qualified + ' 位。',
      '自然流量不计入广告分母。',
      '按账户日核对归因、消耗与覆盖。',
    );
  else
    add(
      'coverage',
      '广告成本暂不可比',
      a.ads?.reason || '缺少可核对的广告数据。',
      '账户同步、结算进度或客户归因可能不完整。',
      '查看账户时区及已核实天数。',
    );
  if (a.demand?.recognized)
    add(
      'needs',
      '已识别 ' + a.demand.recognized + ' 位客户的需求',
      '可核对样本 ' +
        a.demand.sample +
        ' 位，识别覆盖 ' +
        percent(a.demand.recognized, a.demand.sample) +
        '。',
      '客户在多条沟通中可能重复同一主题。',
      '比对去重主题及已确认需求。',
    );
  return list;
}
function displayRange(period: ReportPeriod, tz: string) {
  return {
    start: formatInTimeZone(period.start, tz, 'yyyy-MM-dd HH:mm'),
    end:
      dayKey(period.end, tz) > period.endKey &&
      formatInTimeZone(period.end, tz, 'HH:mm:ss.SSS') === '00:00:00.000'
        ? period.endKey + ' 24:00'
        : formatInTimeZone(period.end, tz, 'yyyy-MM-dd HH:mm'),
  };
}
function revision(s: Sources) {
  const { sales, ads, demand } = s;
  // Content revisions include late deals for older cohorts, revoked evidence and same-count replacements.
  // Wall clock minutes, request order and rendering choices do not invalidate unchanged evidence.
  return [
    sales &&
      [...sales.people]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(({ days, ...p }) => {
          void days;
          return p;
        }),
    sales && [...sales.deals].sort((a, b) => a.id.localeCompare(b.id)),
    sales?.warnings,
    ads && [
      ads.spend,
      ads.cost,
      ads.reason,
      ads.accounts,
      ads.subtotal,
      ads.qualified,
      ads.unattributed,
      ads.points.filter((p) => p.spend != null),
      [...ads.people].sort((a, b) => a.id.localeCompare(b.id)),
    ],
    demand,
  ];
}
export function reportIdentity(
  user: Actor,
  cal: ReportCalendar,
  tz: string,
  current: Sources,
  previous: Sources,
) {
  const dataVersion = hash([revision(current), revision(previous)]);
  const dates = [cal.period, cal.comparison].map((s) => [s.startKey, s.endKey]);
  return {
    dataVersion,
    id: hash(['admin-v1', scope, user.id, user.role, tz, cal.today, cal.query, dates, dataVersion]),
  };
}
async function build(user: Actor, raw: unknown, now: Date) {
  requireAdmin(user);
  const setting = await db.setting.findUniqueOrThrow({
    where: { id: scope },
    select: { timezone: true, currency: true },
  });
  const tz = setting.timezone,
    cal = reportCalendar(raw, tz, setting.currency, now),
    { query: q, period, comparison } = cal;
  const [a, b] = await Promise.all([period, comparison].map((p) => readPeriod(user, p, now, tz, q)));
  const current = publicPeriod(a, period, q),
    previous = publicPeriod(b, comparison, q);
  const currencies = [
    ...new Set([
      setting.currency,
      q.currency,
      ...[a, b].flatMap((side) => [...(side.sales?.currencies ?? []), ...(side.ads?.currencies ?? [])]),
    ]),
  ];
  const facts: ReportFacts = {
    ...reportIdentity(user, cal, tz, a, b),
    query: q,
    label: cal.title,
    currency: q.currency,
    timezone: tz,
    asOf: now.toISOString(),
    view: q.view,
    evidence: reportEvidence(current, previous, q),
    period: displayRange(period, tz),
    comparison: displayRange(comparison, tz),
  };
  return { facts, current, previous, currencies, cal, a, b };
}
export async function reportFacts(user: Actor, raw: unknown, now = new Date()): Promise<ReportFacts> {
  return (await build(user, raw, now)).facts;
}
export async function adminReport(user: Actor, raw: unknown, now = new Date()) {
  const { facts, current, previous, cal, currencies } = await build(user, raw, now);
  const ai: ReportAi = await readReportAi(user, facts).catch((e) => {
    if (e instanceof HttpError && [401, 403].includes(e.status)) throw e;
    return {
      status: 'blocked' as const,
      reason: 'AI 服务暂不可用',
      headline: '',
      headlineId: '',
      evidenceIds: [],
      insightIds: [],
      generatedAt: null,
      canGenerate: false,
      reportId: facts.id,
    };
  });
  const { grain, today, note, midnight } = cal;
  return {
    ...facts,
    current,
    previous,
    currencies,
    grain,
    today,
    note,
    midnight,
    ai,
    viewerId: user.id,
    requestId: randomUUID(),
  };
}
export type AdminReport = Awaited<ReturnType<typeof adminReport>>;
const reference = z
  .object({ reportId: z.string().regex(/^[0-9a-f]{64}$/), query: z.record(z.unknown()) })
  .strict();
async function verify(user: Actor, raw: unknown) {
  requireAdmin(user);
  const ref = reference.parse(raw);
  const result = await build(user, ref.query, new Date());
  if (result.facts.id !== ref.reportId) throw new HttpError(409, '数据已更新，请刷新报告再查看');
  return result;
}
export async function resolveReport(user: Actor, raw: unknown): Promise<ReportFacts> {
  return (await verify(user, raw)).facts;
}
export async function reportDetails(user: Actor, raw: unknown) {
  const { a, b, facts } = await verify(user, raw);
  const details = (s: Sources) => ({
    people: s.sales?.people ?? [],
    deals: s.sales?.deals ?? [],
    ads: s.ads?.people ?? [],
    topics: s.demand?.topics ?? [],
  });
  return { reportId: facts.id, current: details(a), previous: details(b) };
}
export type ReportDetails = Awaited<ReturnType<typeof reportDetails>>;
export async function morningReport(user: Actor) {
  requireAdmin(user);
  return todayBrief();
}

export async function reportForQuestion(user: Actor, raw: unknown, asOf?: string) {
  // A new read can share the same data revision but have a newer cutoff. First
  // verify live access and current facts, then bind any time labels to the user's
  // actual snapshot. Never serve superseded facts or trust an arbitrary client date.
  const live = await verify(user, raw);
  const { facts, current, previous } = live;
  if (asOf && asOf.slice(0, 16) !== facts.asOf.slice(0, 16)) {
    const cutoff = new Date(asOf);
    if (
      !Number.isFinite(+cutoff) ||
      +cutoff > Date.parse(facts.asOf) ||
      dayKey(cutoff, facts.timezone) !== live.cal.today
    )
      throw new HttpError(409, '报告时间已变化，请刷新后追问');
    const prior = await build(user, facts.query, cutoff);
    if (prior.facts.id !== facts.id) throw new HttpError(409, '报告有更新，请刷新后追问');
    return { facts: prior.facts, current: prior.current, previous: prior.previous };
  }
  return { facts, current, previous };
}

// The workflow scheduler only materializes aggregate snapshots. It never generates AI or sends a notification.
export async function refreshAdminReports(now = new Date()) {
  const [{ timezone }, admins] = await Promise.all([
    db.setting.findUniqueOrThrow({ where: { id: scope }, select: { timezone: true } }),
    db.user.findMany({
      where: { isActive: true, role: 'ADMIN' },
      select: { id: true, name: true, role: true, email: true },
    }),
  ]);
  const date = dayKey(now, timezone);
  let refreshed = 0,
    failed = 0;
  for (const range of ['month', 'yesterday', 'lastWeek', 'lastMonth', 'rollingYear']) {
    for (const user of admins) {
      try {
        const key = 'cockpit:daily:' + hash([scope, user.id, timezone, date, range]);
        if (await db.dailyAdInsight.findUnique({ where: { reportKey: key }, select: { id: true } })) continue;
        const { facts, current, previous } = await build(user, { range }, now);
        if (
          !current.funnel ||
          !previous.funnel ||
          !current.ads ||
          !previous.ads ||
          !current.demand ||
          !previous.demand
        ) {
          failed++;
          continue;
        }
        await db.dailyAdInsight.upsert({
          where: { reportKey: key },
          update: {},
          create: {
            reportKey: key,
            reportDate: new Date(date + 'T00:00Z'),
            timezone,
            model: 'rules',
            evidence: {
              id: facts.id,
              range,
              asOf: facts.asOf,
              values: current.values,
              prior: previous.values,
            },
            analysis: { evidence: facts.evidence },
          },
        });
        refreshed++;
      } catch {
        failed++;
      }
    }
  }
  return { date, refreshed, failed };
}
