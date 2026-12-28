import { Prisma, type AdHourlyMetric, type MetaAdCoverage } from '@prisma/client';
import { accountDay, adAccountKey, distinctFacts, latestChecks } from '@/lib/ad-account';
import { adAttempt, type AdSpendFact, type verifiedAdBatch } from './ad-spend-service';

const zero = () => new Prisma.Decimal(0);
export type Hourly = {
  checks: Pick<MetaAdCoverage, 'accountId' | 'metricDate' | 'status' | 'rowCount' | 'syncedAt'>[];
  rows: Pick<
    AdHourlyMetric,
    'accountId' | 'metricDate' | 'adId' | 'hour' | 'currency' | 'spend' | 'syncedAt'
  >[];
};
export type Ledger = { total: Prisma.Decimal; perAd: Map<string, Prisma.Decimal>; currency: string };
export function reconcileHours(
  batch: Pick<ReturnType<typeof verifiedAdBatch>, 'byAccount' | 'today'>,
  ledger: Map<string, Ledger>,
  hourly?: Hourly,
) {
  const verified = new Map<string, Prisma.Decimal[]>();
  if (!hourly) return verified;
  const checks = latestChecks(hourly.checks);
  const rows = new Map<string, Hourly['rows']>();
  for (const row of hourly.rows) {
    const key = accountDay(row.accountId, row.metricDate);
    if (+row.syncedAt !== checks.get(key)?.syncedAt.getTime()) continue;
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key)!.push(row);
  }
  // An identical account total is insufficient. Each ad must balance on its
  // own and each advertiser-local hour must be unambiguous.
  days: for (const [key, check] of checks) {
    const id = adAccountKey(check.accountId);
    const zone = batch.byAccount.get(id)?.timezone;
    const daily = ledger.get(key);
    if (!daily || !['OK', 'COMPLETE'].includes(adAttempt(check, zone, batch.today(id)).status)) continue;
    const remaining = new Map(daily.perAd);
    const observed = new Map<string, Prisma.Decimal>();
    const hours = Array.from({ length: 24 }, zero);
    for (const row of rows.get(key) ?? []) {
      if (
        row.currency !== daily.currency ||
        !Number.isInteger(row.hour) ||
        !hours[row.hour] ||
        !remaining.has(row.adId) ||
        row.spend.isNegative()
      )
        continue days;
      const identity = row.adId + ':' + row.hour;
      const prior = observed.get(identity);
      if (prior) {
        if (!prior.equals(row.spend)) continue days;
        continue;
      }
      observed.set(identity, row.spend);
      remaining.set(row.adId, remaining.get(row.adId)!.sub(row.spend));
      hours[row.hour] = hours[row.hour].add(row.spend);
    }
    if (observed.size === check.rowCount && [...remaining.values()].every((v) => v.isZero()))
      verified.set(key, hours);
  }
  return verified;
}

export function buildLedger(accepted: AdSpendFact[]) {
  const ledger = new Map<string, Ledger>();
  for (const f of distinctFacts(accepted)) {
    if (f._sum.spend == null) continue;
    const key = accountDay(f.accountId, f.metricDate);
    const daily = ledger.get(key) ?? { total: zero(), currency: f.currency, perAd: new Map() };
    daily.total = daily.total.add(f._sum.spend);
    daily.perAd.set(f.adId, f._sum.spend);
    ledger.set(key, daily);
  }
  return ledger;
}
