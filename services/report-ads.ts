import { Prisma } from '@prisma/client';
import { accountDay, adAccountKey, latestChecks } from '@/lib/ad-account';
import { adDayCount, shiftAdDate } from '@/lib/ad-dates';
import { parseReportFx, reportFx, type ReportFx } from './report-ad-fx';
import { requireAdmin, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import type { ReportPeriod } from '@/lib/report-contract';
import { dayKey, localDate } from '@/lib/time';
import { buildLedger, reconcileHours, type Hourly } from './ad-hour-reconciliation';
import { readMediaFacts } from './ad-spend-service';
import { adsEnv, configuredAdIds } from './meta-ads-service';
import type { ReportPerson } from './report-sales';

type Acquisition = Pick<
  ReportPerson,
  'id' | 'inquiryAt' | 'estimated' | 'qualified' | 'adId' | 'accountId' | 'ownerStatus' | 'touchAt'
>;
type AdPoint = {
  spend: number | null;
  cost: number | null;
  qualified: number | null;
  reason: string;
};
export type ReportAds = AdPoint & {
  subtotal: number | null;
  native: { currency: string; amount: number }[];
  fx: ReportFx[];
  conflicts: number;
  corrected: number;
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
    retained: number | null;
    converted: number | null;
    aligned: number | null;
    required: string;
    through: string | null;
    connection: string;
    from: string;
    to: string;
    expected: number;
    reason: string;
  }[];
  people: { id: string; adId: string; accountId: string; href: string }[];
};

type Media = Pick<
  Awaited<ReturnType<typeof readMediaFacts>>,
  'accepted' | 'unique' | 'scopedChecks' | 'byAccount' | 'today' | 'retained'
>;
type Resolution = { adId: string; accountId: string };
type Range = Omit<ReportPeriod, 'buckets'>;
const zero = () => new Prisma.Decimal(0);
const amountOf = (amount: Prisma.Decimal | null) => amount?.toDecimalPlaces(2).toNumber() ?? null;

// Reuse the exact verification boundary used by expenses, including a retained last-good day.
// A retained subtotal is evidence for reconciliation, never a complete KPI or cost numerator.
async function reportMedia(period: ReportPeriod, now: Date): Promise<Media> {
  const parts: Media[] = [];
  const end = shiftAdDate(period.endKey, 2);
  for (let from = shiftAdDate(period.startKey, -2); from <= end; from = shiftAdDate(from, 92)) {
    const last = shiftAdDate(from, 91);
    const { byAccount, today, accepted, unique, scopedChecks, retained } = await readMediaFacts(
      { from, to: last < end ? last : end },
      db,
      now,
    );
    parts.push({ byAccount, today, accepted, unique, scopedChecks, retained });
  }
  return {
    byAccount: parts[0].byAccount,
    retained: new Set(parts.flatMap((p) => [...p.retained])),
    today: parts[0].today,
    accepted: parts.flatMap((p) => p.accepted),
    unique: parts.flatMap((p) => p.unique),
    scopedChecks: parts.flatMap((p) => p.scopedChecks),
  };
}

const hour = 3_600_000;
async function hourlyMedia(
  period: ReportPeriod,
  timezone: string,
  batch: Media,
): Promise<Hourly | undefined> {
  // Only fetch the account days that must be split at a report (or chart) boundary.
  const dates = new Set<number>();
  const zones = new Set([...batch.byAccount.values()].map((a) => a.timezone));
  for (const zone of zones) {
    if (!validZone(zone)) continue;
    if (zone === timezone && period.buckets.length < 2 && +period.end - +period.start === 24 * hour) continue;
    for (const edge of [period.start, ...period.buckets.map((b) => b.end), period.end]) {
      const key = dayKey(edge, zone);
      if (+edge !== midnight(key, zone)) dates.add(Date.parse(key));
    }
  }
  if (!dates.size) return;
  const metricDate = { in: [...dates].map((t) => new Date(t)) };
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

function validZone(zone: string) {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
function midnight(day: string, zone: string) {
  return +localDate(day + 'T00:00', zone);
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
  const batch = await reportMedia(period, now);
  const listed = new Set(configuredAdIds());
  for (const id of listed) {
    if (!batch.byAccount.has(id))
      batch.byAccount.set(id, { externalId: id, timezone: '', currency: '', name: id });
  }
  const hourly = await hourlyMedia(period, timezone, batch).catch(() => undefined);
  const result = summarizeReportAds(
    period,
    timezone,
    currency,
    people,
    batch,
    [],
    hourly,
    parseReportFx(process.env.REPORT_AD_FX_RATES),
  );
  for (const a of result.accounts) {
    a.connection = !listed.has(a.accountId)
      ? '未加入同步'
      : adsEnv(a.accountId).missing.length
        ? '待配置凭据'
        : '已配置凭据';
  }
  return result;
}

function joinReasons(reasons: Set<string>) {
  return [...reasons]
    .filter((r) => r !== '账户日界不同' || !reasons.has('账户日界不同，分时未对齐'))
    .join('、');
}
const issue = {
  FAILED: '同步失败',
  PARTIAL: '同步不完整',
  UNKNOWN: '同步待核实',
  MISSING: '缺少同步记录',
  OPEN: '今日未结算',
};

export function summarizeReportAds(
  period: ReportPeriod,
  timezone: string,
  currency: string,
  people: Acquisition[] | null,
  batch: Media,
  dimensions: Resolution[] = [],
  hourly?: Hourly,
  rates: ReportFx[] | null = [],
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
  const ledger = buildLedger(batch.accepted);
  for (const f of batch.accepted) {
    recordCurrency(f.accountId, f.currency);
    recordOwner(f);
  }
  // Legacy imports without account metadata or coverage are gaps too.
  for (const row of batch.unique) {
    const date = row.metricDate.toISOString().slice(0, 10);
    if (
      date >= period.startKey &&
      date <= period.endKey &&
      !batch.byAccount.has(adAccountKey(row.accountId))
    ) {
      recordCurrency(row.accountId, row.currency);
    }
  }
  const checks = latestChecks(batch.scopedChecks);
  const hours = reconcileHours(batch, ledger, hourly);
  const fx = reportFx(rates, currency);
  const currencies = [...new Set([...accountCurrencies.values()].flatMap((s) => [...s]))].sort();
  const selected = [...accountCurrencies.keys()].sort();
  const days = adDayCount(period.startKey, period.endKey);
  const native = new Map<string, Prisma.Decimal>();
  const accounts: ReportAds['accounts'] = [];
  let subtotal: Prisma.Decimal | null = null;
  const contexts = selected.map((id) => {
    const meta = batch.byAccount.get(id);
    const zone = meta?.timezone ?? '';
    const codes = accountCurrencies.get(id)!;
    const code = codes.size === 1 ? [...codes][0] : '';
    const reason = !code
      ? codes.size
        ? '账户币种有变化'
        : '账户币种未确认'
      : !validZone(zone)
        ? '账户时区未确认'
        : '';
    const today = batch.today(id);
    function gap(day: string, key: string) {
      if (day >= today) return issue.OPEN;
      const check = checks.get(key);
      if (!check) return issue.MISSING;
      if (check.status === 'OK' || check.status === 'COMPLETE') return '';
      return issue[check.status as keyof typeof issue] || issue.UNKNOWN;
    }
    // These amounts use the account's own calendar labels, not report-time
    // boundaries. Never roll failed attempts into a confirmed native subtotal.
    let amount: Prisma.Decimal | null = null,
      retained: Prisma.Decimal | null = null;
    let converted: Prisma.Decimal | null = null,
      missingRate = false;
    let confirmed = 0,
      through: string | null = null;
    const reasons = new Set<string>();
    if (reason) reasons.add(reason);
    for (let i = 0; i < days; i++) {
      const day = shiftAdDate(period.startKey, i);
      const key = accountDay(id, new Date(day));
      const problem = gap(day, key);
      const value = ledger.get(key)?.total ?? zero();
      if (problem) {
        reasons.add(problem);
        if (code && batch.retained.has(key)) retained = (retained ?? zero()).add(value);
        continue;
      }
      if (!code || (day === period.endKey && +period.end < midnight(shiftAdDate(day, 1), timezone))) continue;
      confirmed++;
      through = day;
      amount = (amount ?? zero()).add(value);
      const normalized = fx.convert(value, code, day);
      if (normalized === null) missingRate = true;
      else converted = (converted ?? zero()).add(normalized);
    }
    if (amount !== null) native.set(code, (native.get(code) ?? zero()).add(amount));
    if (missingRate) reasons.add(fx.issue);
    if (!missingRate && converted !== null) subtotal = (subtotal ?? zero()).add(converted);
    if (code === currency && retained !== null) subtotal = (subtotal ?? zero()).add(retained);
    const account: ReportAds['accounts'][number] = {
      accountId: id,
      name: meta?.name || id,
      timezone: zone,
      currency: code,
      amount: amountOf(amount),
      retained: amountOf(retained),
      converted: missingRate ? null : amountOf(converted),
      aligned: null,
      confirmed,
      expected: days,
      through,
      required: '',
      reason: '',
      connection: '',
      from: period.startKey,
      to: period.endKey,
    };
    accounts.push(account);
    return { id, account, zone, code, reason, gap, reasons };
  });

  const attributed: ReportAds['people'] = [];
  const seen = new Set<string>();
  const resolved: number[] = [],
    unverified: number[] = [];
  let unattributed = 0,
    conflicts = 0,
    corrected = 0;
  for (const p of people ?? []) {
    if (!p.qualified || seen.has(p.id)) continue;
    const at = new Date(p.inquiryAt);
    if (!(at >= period.start && at < period.end)) continue;
    seen.add(p.id);
    if (!p.adId || !p.touchAt || p.estimated || +new Date(p.touchAt) !== +at) {
      unattributed++;
      continue;
    }
    // An explicit conflict or a missing owner in the global ledger may never be
    // resolved by evidence scoped down to one report window.
    const id =
      p.ownerStatus === 'CONFLICT' || p.ownerStatus === 'MISSING'
        ? null
        : adAccountKey(p.accountId || '') || ownerByAd.get(p.adId);
    if (!id || accountCurrencies.get(id)?.size !== 1) {
      if (p.ownerStatus === 'CONFLICT') conflicts++;
      unattributed++;
      unverified.push(+at);
      continue;
    }
    if (p.ownerStatus === 'CORRECTED') corrected++;
    resolved.push(+at);
    const query = new URLSearchParams({ accountId: id, from: period.startKey, to: period.endKey });
    attributed.push({
      id: p.id,
      adId: p.adId,
      accountId: id,
      href: '/analytics/ads/' + encodeURIComponent(p.adId) + '?' + query,
    });
  }

  function aggregate(range: Range, overall = false): AdPoint {
    let sum = zero();
    const issues = new Set<string>();
    if (!contexts.length) issues.add('未取得广告数据');
    for (const { account, id, zone, code, reason, gap, reasons } of contexts) {
      if (reason) {
        issues.add(reason);
        if (overall) account.reason = joinReasons(reasons);
        continue;
      }
      const first = dayKey(range.start, zone);
      const last = dayKey(+range.end > +range.start ? new Date(+range.end - 1) : range.start, zone);
      if (overall) {
        account.from = first;
        account.to = last;
        account.required = first === last ? first : first + ' 至 ' + last;
      }
      const failures = new Set<string>();
      let amount = zero();
      for (let day = first; day <= last; day = shiftAdDate(day, 1)) {
        const key = accountDay(id, new Date(day));
        const problem = gap(day, key);
        const start = midnight(day, zone),
          end = midnight(shiftAdDate(day, 1), zone);
        const from = (Math.max(+range.start, start) - start) / hour;
        const to = (Math.min(+range.end, end) - start) / hour;
        const split = from !== 0 || to * hour !== end - start;
        const offset = zone !== timezone && midnight(day, timezone) !== start;
        if (problem) {
          if (split && offset) failures.add('账户日界不同');
          failures.add(problem);
          continue;
        }
        let value = ledger.get(key)?.total ?? zero();
        if (split) {
          const hourlyDay = hours.get(key);
          const exact =
            end - start === 24 * hour && Number.isInteger(from) && Number.isInteger(to) && to > from;
          if (exact && hourlyDay) {
            value = hourlyDay.slice(from, to).reduce((n, v) => n.add(v), zero());
          } else if (!(offset && value.isZero() && checks.get(key)?.rowCount === 0 && to > from)) {
            failures.add(
              offset ? '账户日界不同，分时未对齐' : hourly && exact ? '小时消耗未核实' : '日汇总不可分时',
            );
            continue;
          }
        }
        const converted = fx.convert(value, code, day);
        if (converted == null) failures.add(fx.issue);
        else amount = amount.add(converted);
      }
      for (const msg of failures) {
        issues.add(msg);
        if (overall) reasons.add(msg);
      }
      if (overall) {
        account.reason = joinReasons(reasons);
        if (!failures.size) account.aligned = amountOf(amount);
      }
      sum = sum.add(amount);
    }
    const inRange = (v: number) => v >= +range.start && v < +range.end;
    const count = resolved.filter(inRange).length;
    const blocked = !people
      ? '客户来源暂不可用'
      : unverified.some(inRange)
        ? '归属账户待核对'
        : !count
          ? '无归属有效客户'
          : '';
    if (overall && issues.size) for (const a of contexts) for (const msg of a.reasons) issues.add(msg);
    return {
      spend: issues.size ? null : amountOf(sum),
      cost: issues.size || blocked ? null : amountOf(sum.div(count)),
      qualified: people ? count : null,
      reason:
        joinReasons(issues) + (issues.size && blocked === '归属账户待核对' ? '、' + blocked : '') || blocked,
    };
  }
  // Recompute the complete interval directly. Internal chart boundaries can lack
  // hourly data even when both edges and every full day are verifiable.
  const total = aggregate(period, true);
  const points = period.buckets.map((b) => aggregate(b));
  return {
    ...total,
    accounts,
    currencies,
    people: attributed,
    conflicts,
    corrected,
    points,
    subtotal: amountOf(subtotal),
    native: [...native]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, n]) => ({ currency, amount: amountOf(n)! })),
    fx: fx.evidence(),
    unattributed: people ? unattributed : null,
    scope:
      '按报表时区对齐起止时刻。跨日边界仅采用逐广告核对日账后的整点数据。原币小计按账户当地同名日期，排除未结算及失败日，不用于比较。按消耗日生效汇率折算，分母只计首次询盘与广告首触一致的去重有效客户。',
  };
}
