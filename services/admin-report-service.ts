import { createHash, randomUUID } from 'node:crypto';
import { formatInTimeZone } from 'date-fns-tz';
import { z } from 'zod';
import { db } from '@/lib/db';
import { requireAdmin, HttpError, type Actor } from '@/lib/auth';
import { dayKey } from '@/lib/time';
import { reportCalendar, type ReportCalendar } from '@/lib/report-period';
import type { ReportFacts, ReportPeriod, ReportQuery } from '@/lib/report-contract';
import { values } from '@/lib/report-values';
import { executiveBrief } from '@/lib/report-brief';
import { groupCounts, reportGroups, reportMarkets, reportOperations } from './report-operations';
import { reportEvidence } from './report-evidence';
import { reportAds, type ReportAds } from './report-ads';
import { salesForReport, type ReportSales } from './report-sales';
import { reportDemand, type ReportDemand } from './report-demand';
import { readReportAi, type ReportAi } from './report-ai';
import { todayBrief } from './boss-brief-service';

export { reportEvidence };

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const scope = 'system';
type Sources = {
  sales: ReportSales | null;
  ads: ReportAds | null;
  demand: ReportDemand | null;
  operations: ReturnType<typeof reportGroups>;
  ranks: ReturnType<typeof reportMarkets>;
};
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
  const [sales, demand, ads, live] = await Promise.all([
    s,
    source(reportDemand(user, period, tz)),
    s.then((sales) =>
      source(reportAds(user, period, tz, now, q.currency, sales?.sourceAvailable ? sales.people : null)),
    ),
    s.then((sales) => sales && source(reportOperations(user, sales, now))),
  ]);
  const ranks = reportMarkets(sales);
  return { sales, demand, ads, ranks, operations: reportGroups(sales, live, ranks) };
}

function publicPeriod(
  { sales: s, ads, demand, operations, ranks }: Sources,
  span: ReportPeriod,
  q: ReportQuery,
) {
  const funnel = s?.funnel;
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
    operations: groupCounts(operations),
    warnings: [
      ...(s ? s.warnings : ['客户及成交数据暂不可用']),
      ...(s && !operations.overdue ? ['客户分级、首联时限与跟进任务暂不可用'] : []),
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
      native: ads.native,
      fx: ads.fx,
      conflicts: ads.conflicts,
      corrected: ads.corrected,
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
    s.operations,
    ads && [
      ads.spend,
      ads.cost,
      ads.reason,
      ads.accounts,
      ads.native,
      ads.fx,
      ads.conflicts,
      ads.corrected,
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
    id: hash(['admin-v2', scope, user.id, user.role, tz, cal.today, cal.query, dates, dataVersion]),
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
    operations: s.operations,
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
          current.operations.overdue == null ||
          previous.operations.overdue == null ||
          !current.ads ||
          !previous.ads ||
          !current.demand ||
          !previous.demand
        ) {
          failed++;
          continue;
        }
        const aggregate = facts.evidence.map(({ localText, ...entry }) => {
          void localText;
          return entry;
        });
        const brief = executiveBrief({ id: facts.id, evidence: aggregate });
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
            analysis: {
              evidence: aggregate,
              brief: { headlineId: brief.main?.id ?? '', lines: brief.lines, questions: brief.questions },
            },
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
