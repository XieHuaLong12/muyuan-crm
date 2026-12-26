import { createHash } from 'node:crypto';
import { Prisma, type AdVerifiedDay } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { HttpError } from '@/lib/auth';
import { dayKey } from '@/lib/time';
import { adAccountAliases, adAccountKey, accountDay, checkedDays, distinctFacts, latestChecks } from '@/lib/ad-account';

type Check = { accountId: string; metricDate: Date; status: string; syncedAt: Date; rowCount?: number };
export type AdSpendFact = {
  accountId: string;
  metricDate: Date;
  adId: string;
  currency: string;
  _max: { syncedAt: Date | null };
  _sum: { spend: Prisma.Decimal | null; impressions: number | null; clicks: number | null; leads: number | null };
};
type Account = { externalId: string; timezone: string; currency: string; name: string };
export const metricKey = (date: Date) => date.toISOString().slice(0, 10);
export const mediaFactKey = (accountId: string, date: string, adId: string, currency: string) =>
  createHash('sha256')
    .update(JSON.stringify(['system', 'META_AD', adAccountKey(accountId), date, adId, currency]))
    .digest('hex');

export function closedAdDay(timezone: string | undefined, now: Date) {
  // 未知账户时区时采用地球上最迟结束的一天，只认无争议的历史日期。
  try {
    if (timezone) return dayKey(now, timezone);
  } catch {
    /* 时区无效，不用服务器时区代替 */
  }
  return dayKey(now, 'Etc/GMT+12');
}

// A completed request made during the account day only describes a partial day.
// A zero-result day explicitly supersedes any unmatched legacy facts.
export function adAttempt<C extends Check>(check: C, timezone: string | undefined, today: string, actualRows?: number): C {
  const date = metricKey(check.metricDate);
  if (date >= today) return { ...check, status: 'OPEN' };
  if (!['OK', 'COMPLETE'].includes(check.status)) return check;
  if (
    (+check.syncedAt - +check.metricDate < 36 * 3600000 && date >= closedAdDay(timezone, check.syncedAt)) ||
    (actualRows !== undefined && check.rowCount && check.rowCount !== actualRows)
  )
    return { ...check, status: 'PARTIAL' };
  return check;
}

const snapshotSchema = z.array(
  z.object({
    adId: z.string().min(1),
    currency: z.string().length(3),
    spend: z.string().regex(/^\d+(?:\.\d{1,2})?$/),
    impressions: z.number().int(),
    clicks: z.number().int(),
    leads: z.number().int(),
  }),
);

/** Keep the latest attempt visible as a gap. A prior verified subtotal can still be
 * shown and reconciled, but can never certify the failed day for a cost comparison. */
export function verifiedAdBatch<C extends Check>(
  rows: AdSpendFact[],
  checks: C[],
  accounts: Account[],
  now = new Date(),
  snapshots: AdVerifiedDay[] = [],
  completeAdScope = true,
) {
  const byAccount = new Map(accounts.map((a) => [adAccountKey(a.externalId), a]));
  const ends = new Map<string, string>();
  function today(id: string) {
    const key = adAccountKey(id);
    if (!ends.has(key)) ends.set(key, closedAdDay(byAccount.get(key)?.timezone, now));
    return ends.get(key)!;
  }
  const latest = latestChecks(checks);
  const distinct = distinctFacts(rows);
  const counts = new Map<string, number>();
  if (completeAdScope)
    for (const row of distinct) {
      const key = accountDay(row.accountId, row.metricDate);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  const scopedChecks = [...latest.values()].map((check) =>
    adAttempt(
      check,
      byAccount.get(adAccountKey(check.accountId))?.timezone,
      today(check.accountId),
      completeAdScope ? (counts.get(accountDay(check.accountId, check.metricDate)) ?? 0) : undefined,
    ),
  );
  const verifiedDays = checkedDays(scopedChecks);
  const retained = new Set<string>();
  const retainedAt = new Map<string, Date>();
  const restored: AdSpendFact[] = [];
  for (const snapshot of snapshots) {
    const key = accountDay(snapshot.accountId, snapshot.metricDate),
      attempt = latest.get(key);
    if (
      !attempt ||
      !['FAILED', 'PARTIAL'].includes(attempt.status) ||
      verifiedDays.has(key) ||
      snapshot.syncedAt > attempt.syncedAt ||
      metricKey(snapshot.metricDate) >= today(snapshot.accountId)
    )
      continue;
    if (
      metricKey(snapshot.metricDate) >=
      closedAdDay(byAccount.get(adAccountKey(snapshot.accountId))?.timezone, snapshot.syncedAt)
    )
      continue;
    const parsed = snapshotSchema.safeParse(snapshot.facts);
    if (!parsed.success || parsed.data.length !== snapshot.rowCount) continue;
    retained.add(key);
    retainedAt.set(key, snapshot.syncedAt);
    for (const fact of parsed.data)
      restored.push({
        accountId: snapshot.accountId,
        metricDate: snapshot.metricDate,
        adId: fact.adId,
        currency: fact.currency,
        _max: { syncedAt: snapshot.syncedAt },
        _sum: { spend: new Prisma.Decimal(fact.spend), impressions: fact.impressions, clicks: fact.clicks, leads: fact.leads },
      });
  }
  const unique = distinct
    .filter((row) => {
      const key = accountDay(row.accountId, row.metricDate);
      return !retained.has(key) && !(verifiedDays.has(key) && latest.get(key)?.rowCount === 0);
    })
    .concat(restored);
  const accepted = unique.filter((row) => {
    const key = accountDay(row.accountId, row.metricDate);
    return (verifiedDays.has(key) || retained.has(key)) && row._sum.spend !== null;
  });
  return { scopedChecks, verifiedDays, unique, accepted, byAccount, today, retained, retainedAt };
}

type Reader = Pick<Prisma.TransactionClient, 'adDailyMetric' | 'metaAdCoverage' | 'metaAdAccount' | 'adVerifiedDay'>;
type Input = {
  from: string;
  to: string;
  adAccountId?: string | null;
  adId?: string | null;
  adIds?: string[];
  currency?: string | null;
};
/** 仅供已验证管理员权限的服务调用。日期均为账户自然日。 */
export async function readMediaFacts(input: Input, tx: Reader = db, now = new Date()) {
  const account = input.adAccountId ? { accountId: { in: adAccountAliases(input.adAccountId) } } : {};
  const calendar = { metricDate: { gte: new Date(input.from + 'T00:00:00Z'), lte: new Date(input.to + 'T00:00:00Z') } };
  const [rows, checks, accounts, snapshots] = await Promise.all([
    tx.adDailyMetric.groupBy({
      by: ['adId', 'currency', 'accountId', 'metricDate'],
      // Check all AD facts before filtering. A narrow request must not hide missing rows.
      where: { ...account, ...calendar, grain: 'AD', country: 'ALL', platform: 'ALL' },
      _sum: { spend: true, impressions: true, clicks: true, leads: true },
      _max: { syncedAt: true },
      orderBy: [{ metricDate: 'desc' }, { adId: 'asc' }],
      take: 100001,
    }),
    tx.metaAdCoverage.findMany({
      where: { ...account, ...calendar, grain: 'AD' },
      select: { accountId: true, metricDate: true, syncedAt: true, status: true, rowCount: true },
    }),
    tx.metaAdAccount.findMany({
      where: input.adAccountId ? { externalId: { in: adAccountAliases(input.adAccountId) } } : {},
      orderBy: [{ syncedAt: 'asc' }, { updatedAt: 'asc' }],
      select: { externalId: true, timezone: true, currency: true, name: true },
    }),
    tx.adVerifiedDay.findMany({ where: { ...calendar, ...account } }),
  ]);
  if (rows.length > 100000) throw new HttpError(400, '单次核对超过十万条，请缩小账户或日期范围');
  const all = verifiedAdBatch(rows, checks, accounts, now, snapshots);
  const wanted = input.adIds ? new Set(input.adIds) : null;
  const match = (f: AdSpendFact) =>
    (!input.adId || f.adId === input.adId) &&
    (!input.currency || f.currency === input.currency) &&
    (!wanted || wanted.has(f.adId));
  const batch = { ...all, unique: all.unique.filter(match), accepted: all.accepted.filter(match) };
  const facts = batch.accepted.map((row) => {
    const accountId = adAccountKey(row.accountId),
      date = metricKey(row.metricDate);
    return {
      id: mediaFactKey(accountId, date, row.adId, row.currency),
      adId: row.adId,
      adAccountId: accountId,
      date,
      amount: row._sum.spend!.toFixed(2),
      currency: row.currency,
      syncedAt: row._max.syncedAt?.toISOString() ?? null,
    };
  });
  return { ...batch, facts };
}
export type MediaFact = Awaited<ReturnType<typeof readMediaFacts>>['facts'][number];
