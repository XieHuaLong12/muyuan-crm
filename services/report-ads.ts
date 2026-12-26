import { Prisma, type AdHourlyMetric, type MetaAdCoverage } from '@prisma/client';
import { accountDay, adAccountKey, distinctFacts, latestChecks } from '@/lib/ad-account';
import { adDayCount, shiftAdDate } from '@/lib/ad-dates';
import { accountCoverage } from '@/lib/ad-quality';
import { requireAdmin, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import type { ReportPeriod } from '@/lib/report-contract';
import { dayKey, localDate } from '@/lib/time';
import { adAttempt, metricKey, readMediaFacts } from './ad-spend-service';
import type { ReportPerson } from './report-sales';

type Acquisition = Pick<
  ReportPerson,
  'id' | 'inquiryAt' | 'estimated' | 'qualified' | 'adId' | 'accountId' | 'touchAt'
>;
type AdPoint = {
  spend: number | null;
  cost: number | null;
  qualified: number | null;
  reason: string;
};
export type ReportAds = AdPoint & {
  subtotal: number | null;
  unattributed: number | null;
  currencies: string[];
  scope: string;
  points: AdPoint[];
  accounts: {
    accountId: string;
    name: string;
    timezone: string;
    currency: string;
    amount: number | null;
    confirmed: number;
    expected: number;
    reason: string;
  }[];
  people: { id: string; adId: string; accountId: string; href: string }[];
};

type Media = Pick<
  Awaited<ReturnType<typeof readMediaFacts>>,
  'accepted' | 'unique' | 'scopedChecks' | 'byAccount' | 'today'
>;
type Hourly = {
  checks: Pick<MetaAdCoverage, 'accountId' | 'metricDate' | 'status' | 'rowCount' | 'syncedAt'>[];
  rows: Pick<
    AdHourlyMetric,
    'accountId' | 'metricDate' | 'adId' | 'hour' | 'currency' | 'spend' | 'syncedAt'
  >[];
};
type Resolution = { adId: string; accountId: string };
type Range = Omit<ReportPeriod, 'buckets'>;
const zero = () => new Prisma.Decimal(0);
const amountOf = (amount: Prisma.Decimal | null) => amount?.toDecimalPlaces(2).toNumber() ?? null;

// Reuse the exact verification boundary used by expenses, including a retained last-good day.
// A retained subtotal is evidence for reconciliation, never a complete KPI or cost numerator.
async function reportMedia(period: ReportPeriod, now: Date): Promise<Media> {
  const parts: Media[] = [];
  for (let from = period.startKey; from <= period.endKey; from = shiftAdDate(from, 92)) {
    const last = shiftAdDate(from, 91);
    const { byAccount, today, accepted, unique, scopedChecks } = await readMediaFacts(
      { from, to: last < period.endKey ? last : period.endKey },
      db,
      now,
    );
    parts.push({ byAccount, today, accepted, unique, scopedChecks });
  }
  return {
    byAccount: parts[0].byAccount,
    today: parts[0].today,
    accepted: parts.flatMap((p) => p.accepted),
    unique: parts.flatMap((p) => p.unique),
    scopedChecks: parts.flatMap((p) => p.scopedChecks),
  };
}

async function adOwners(unresolved: string[]): Promise<Resolution[]> {
  const rows: Resolution[] = [];
  for (let i = 0; i < unresolved.length; i += 1000) {
    const matches = await db.adDimension.findMany({
      where: { adId: { in: unresolved.slice(i, i + 1000) } },
      select: { adId: true, accountId: true },
    });
    rows.push(...matches);
  }
  return rows;
}

const hour = 3_600_000;
// Meta's advertiser-local hour (0–23) cannot identify a repeated DST hour.
function singleClosedDay(period: ReportPeriod) {
  return (
    period.startKey === period.endKey &&
    period.buckets.length === 24 &&
    +period.end - +period.start === 24 * hour
  );
}

async function hourlyMedia(period: ReportPeriod): Promise<Hourly | undefined> {
  if (!singleClosedDay(period)) return;
  const metricDate = new Date(period.startKey);
  const checks = await db.metaAdCoverage.findMany({
    where: { grain: 'HOURLY', metricDate },
    select: { accountId: true, metricDate: true, status: true, rowCount: true, syncedAt: true },
  });
  if (!checks.length) return;
  const rows = await db.adHourlyMetric.findMany({
    where: { metricDate },
    take: 100001,
    select: {
      accountId: true,
      adId: true,
      metricDate: true,
      hour: true,
      currency: true,
      spend: true,
      syncedAt: true,
    },
  });
  return rows.length > 100000 ? undefined : { checks, rows };
}

// Hourly rows are an optional breakdown. Verify them per ad against the
// confirmed expense ledger. They never add spend or make an open day final.
function reconcileHours(
  period: ReportPeriod,
  batch: Media,
  hourly: Hourly,
  selected: string[],
  currency: string,
  facts: Media['accepted'],
) {
  const date = new Date(period.startKey);
  const attempts = latestChecks(hourly.checks);
  const owners = new Set(selected);
  const ads = new Map<string, Prisma.Decimal>();
  const key = (owner: string, ad: string) => JSON.stringify([owner, ad]);
  for (const fact of facts) {
    if (fact.currency === currency && fact._sum.spend != null)
      ads.set(key(adAccountKey(fact.accountId), fact.adId), fact._sum.spend);
  }
  const counts = new Map<string, number>();
  const observed = new Map<string, Prisma.Decimal>();
  const hours = Array.from({ length: 24 }, zero);
  for (const row of hourly.rows) {
    const id = adAccountKey(row.accountId);
    if (!owners.has(id)) continue;
    const check = attempts.get(accountDay(id, date));
    if (!check || +row.syncedAt !== +check.syncedAt || +row.metricDate !== +date) continue;
    if (row.currency !== currency || !Number.isInteger(row.hour) || !hours[row.hour]) return;
    const ad = key(id, row.adId),
      identity = ad + ':' + row.hour;
    if (!ads.has(ad)) return;
    const prior = observed.get(identity);
    if (prior) {
      if (!prior.equals(row.spend)) return;
      continue;
    }
    observed.set(identity, row.spend);
    counts.set(id, (counts.get(id) || 0) + 1);
    ads.set(ad, ads.get(ad)!.sub(row.spend));
    hours[row.hour] = hours[row.hour].add(row.spend);
  }
  for (const id of selected) {
    const check = attempts.get(accountDay(id, date));
    if (!check || check.rowCount !== (counts.get(id) ?? 0)) return;
    const verified = adAttempt(check, batch.byAccount.get(id)?.timezone, batch.today(id));
    if (!['OK', 'COMPLETE'].includes(verified.status)) return;
  }
  if ([...ads.values()].some((remaining) => !remaining.isZero())) return;
  return hours;
}

export async function reportAds(
  user: Actor,
  period: ReportPeriod,
  timezone: string,
  now: Date,
  currency: string,
  people: Acquisition[] | null,
): Promise<ReportAds> {
  requireAdmin(user);
  const unresolved = new Set(
    (people ?? []).flatMap((p) => (p.qualified && p.adId && !p.accountId ? [p.adId] : [])),
  );
  const [batch, owners, hourly] = await Promise.all([
    reportMedia(period, now),
    adOwners([...unresolved]),
    hourlyMedia(period).catch(() => undefined),
  ]);
  return summarizeReportAds(period, timezone, currency, people, batch, owners, hourly);
}

const issue = {
  FAILED: '同步失败',
  PARTIAL: '同步不完整',
  UNKNOWN: '同步待核实',
  MISSING: '缺少同步记录',
  OPEN: '今日未结算',
};
function ownDate(date: string, zone: string) {
  return +localDate(date + 'T00:00', zone);
}

// Take only the already permission-checked first touch from the acquisition cohort.
// No post -> ad inference, no order reattribution, no customer or name sent to a model.
export function summarizeReportAds(
  period: ReportPeriod,
  timezone: string,
  currency: string,
  people: Acquisition[] | null,
  batch: Media,
  dimensions: Resolution[] = [],
  hourly?: Hourly,
): ReportAds {
  const accountCurrencies = new Map<string, Set<string>>();
  const ownerByAd = new Map<string, string | null>();
  const recordOwner = (ad: Resolution) => {
    const owner = adAccountKey(ad.accountId);
    if (!owner) return;
    ownerByAd.set(ad.adId, !ownerByAd.has(ad.adId) || ownerByAd.get(ad.adId) === owner ? owner : null);
  };
  const recordCurrency = (owner: string, code?: string) => {
    const id = adAccountKey(owner);
    const codes = accountCurrencies.get(id) ?? new Set<string>();
    if (code) codes.add(code);
    accountCurrencies.set(id, codes);
  };
  dimensions.forEach(recordOwner);
  batch.byAccount.forEach((a, id) => recordCurrency(id, a.currency));
  batch.scopedChecks.forEach((c) => recordCurrency(c.accountId));
  for (const f of batch.unique) {
    recordCurrency(f.accountId, f.currency);
    recordOwner(f);
  }
  const currencies = [...new Set([...accountCurrencies.values()].flatMap((s) => [...s]))].sort();
  const selected = [...accountCurrencies]
    .filter(([, codes]) => codes.has(currency))
    .map(([id]) => id)
    .sort();
  const daily = new Map<string, Map<string, Prisma.Decimal>>();
  // The daily fact reader deduplicates active rows before appending retained
  // snapshots. A historical account may have a snapshot under both aliases.
  const accepted = distinctFacts(batch.accepted);
  for (const fact of accepted) {
    if (fact.currency !== currency || fact._sum.spend == null) continue;
    const id = adAccountKey(fact.accountId);
    const date = metricKey(fact.metricDate);
    const values = daily.get(id) ?? new Map<string, Prisma.Decimal>();
    values.set(date, (values.get(date) ?? zero()).add(fact._sum.spend));
    daily.set(id, values);
  }

  const totalDays = adDayCount(period.startKey, period.endKey);
  const days = Array.from({ length: totalDays }, (_, i) => shiftAdDate(period.startKey, i));
  const coverage = accountCoverage(selected, batch.scopedChecks, period.startKey, totalDays, batch.today);
  const byDay = new Map<string, { amount: Prisma.Decimal | null; reason: string }>(
    days.map((d) => [d, { amount: null, reason: '' }]),
  );
  const accounts: ReportAds['accounts'] = [];
  const periodEnd = ownDate(shiftAdDate(period.endKey, 1), timezone);
  const partial = +period.end < periodEnd;
  for (const row of coverage) {
    const id = row.accountId,
      meta = batch.byAccount.get(id);
    const zone = meta?.timezone ?? '';
    const gaps = new Map<string, string>();
    for (const g of row.gaps) {
      for (let d = g.from; d <= g.to; d = shiftAdDate(d, 1)) gaps.set(d, issue[g.status]);
    }
    let amount: Prisma.Decimal | null = null;
    let confirmed = 0;
    const reasons = new Set<string>();
    for (const day of days) {
      const target = byDay.get(day)!;
      const cutoff = partial && day === period.endKey;
      const gap = gaps.get(day);
      const sameClock =
        zone === timezone ||
        (zone &&
          ownDate(day, zone) === ownDate(day, timezone) &&
          ownDate(shiftAdDate(day, 1), zone) === ownDate(shiftAdDate(day, 1), timezone));
      const reason =
        accountCurrencies.get(id)!.size > 1
          ? '账户币种有变化'
          : !zone
            ? '账户时区未确认'
            : !sameClock
              ? '账户日界不同'
              : gap || (cutoff ? '日汇总不可分时' : '');
      if (reason) {
        reasons.add(reason);
        target.reason ||= reason;
      }
      if (cutoff) continue;
      if (!gap) confirmed++;
      // Verified zero rows are real zeroes. With missing coverage there is no zero.
      const known = daily.get(id)?.get(day) ?? (gap ? null : zero());
      if (known !== null) {
        amount = (amount ?? zero()).add(known);
        target.amount = (target.amount ?? zero()).add(known);
      }
    }
    accounts.push({
      accountId: id,
      currency,
      name: meta?.name || id,
      timezone: zone,
      amount: amountOf(amount),
      confirmed,
      expected: totalDays,
      reason: [...reasons].join('、'),
    });
  }

  const attributed: ReportAds['people'] = [];
  const denominators = new Map<string, number>();
  const unverified = new Set<string>();
  const hourlyCounts = Array<number>(24).fill(0);
  const unverifiedHours = new Set<number>();
  const seen = new Set<string>();
  let unattributed = 0;
  for (const p of people ?? []) {
    if (!p.qualified || seen.has(p.id)) continue;
    const at = new Date(p.inquiryAt);
    if (!(at >= period.start && at < period.end)) continue;
    seen.add(p.id);
    const day = dayKey(at, timezone);
    if (!p.adId || !p.touchAt || p.estimated || +new Date(p.touchAt) !== +at) {
      unattributed++;
      continue;
    }
    const id = adAccountKey(p.accountId || '') || ownerByAd.get(p.adId);
    const codes = id && accountCurrencies.get(id);
    const index = Math.floor((+at - +period.start) / hour);
    if (!id || !codes || codes.size !== 1) {
      unattributed++;
      unverified.add(day);
      if (hourly) unverifiedHours.add(index);
      continue;
    }
    if (!codes.has(currency)) continue;
    denominators.set(day, (denominators.get(day) ?? 0) + 1);
    if (hourly) hourlyCounts[index]++;
    const query = new URLSearchParams({ accountId: id, from: period.startKey, to: period.endKey });
    attributed.push({
      id: p.id,
      adId: p.adId,
      accountId: id,
      href: '/analytics/ads/' + encodeURIComponent(p.adId) + '?' + query,
    });
  }

  const currencyGap = [...accountCurrencies.values()].some((s) => !s.size);
  const missing = currencyGap
    ? '账户币种未确认'
    : !selected.length
      ? currencies.length
        ? '无该币种消耗，未换汇'
        : '未取得广告数据'
      : '';
  function point(amount: Prisma.Decimal | null, count: number, gap: string, attributedGap: boolean): AdPoint {
    const blocked = !people
      ? '客户来源暂不可用'
      : attributedGap
        ? '归属账户待核对'
        : !count
          ? '无归属有效客户'
          : '';
    return {
      spend: gap ? null : amountOf(amount),
      qualified: people ? count : null,
      cost: gap || blocked || !amount ? null : amountOf(amount.div(count)),
      reason: gap || blocked,
    };
  }
  function aggregate(range: Range): AdPoint & { subtotal: number | null } {
    const expected = adDayCount(range.startKey, range.endKey);
    let gap = missing,
      attributedGap = false;
    let amount: Prisma.Decimal | null = null;
    let count = 0;
    for (let i = 0; i < expected; i++) {
      const key = shiftAdDate(range.startKey, i);
      const data = byDay.get(key);
      gap ||= data?.reason || (data?.amount == null ? '缺少确认消耗' : '');
      if (data?.amount != null) amount = (amount ?? zero()).add(data.amount);
      count += denominators.get(key) ?? 0;
      attributedGap ||= unverified.has(key);
    }
    return { ...point(amount, count, gap, attributedGap), subtotal: amountOf(amount) };
  }
  const total = aggregate(period);
  const hours =
    hourly && total.spend !== null && singleClosedDay(period)
      ? reconcileHours(period, batch, hourly, selected, currency, accepted)
      : undefined;
  return {
    ...total,
    accounts,
    currencies,
    people: attributed,
    unattributed: people ? unattributed : null,
    scope:
      '仅计同币种账户已核实自然日消耗。分母为首次询盘与广告首触时间一致的去重有效客户。未归因含自然获客和待核实来源。保留小计不用于比较。' +
      (hours ? '小时明细已逐条广告核对日账。' : ''),
    points: period.buckets.map((b, i) => {
      if (hours) return point(hours[i], hourlyCounts[i], '', unverifiedHours.has(i));
      if (
        +b.start !== ownDate(b.startKey, timezone) ||
        +b.end !== ownDate(shiftAdDate(b.endKey, 1), timezone)
      ) {
        return {
          spend: null,
          qualified: null,
          cost: null,
          reason:
            b.startKey === b.endKey && byDay.get(b.endKey)?.reason === issue.OPEN
              ? issue.OPEN
              : hourly
                ? '小时消耗未核实'
                : '日汇总不可分时',
        };
      }
      const { spend, qualified, cost, reason } = aggregate(b);
      return { spend, qualified, cost, reason };
    }),
  };
}
