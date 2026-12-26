// Only numeric Meta IDs have an act_ alias. Other vendors' identifiers stay opaque.
export function adAccountKey(id: string) {
  if (typeof id!=='string') return '';
  return id.trim().replace(/^act_(?=\d+$)/i, '');
}
export function adAccountAliases(id: string) {
  const key = adAccountKey(id);
  return /^\d+$/.test(key) ? [key, 'act_' + key] : [key];
}
export const accountDay = (accountId: string, date: Date) =>
  JSON.stringify([adAccountKey(accountId), date.toISOString().slice(0, 10)]);

type Check = { accountId: string; metricDate: Date; status: string; syncedAt: Date };
const ok = (r: Check) => r.status === 'OK' || r.status === 'COMPLETE';
export function latestChecks<T extends Check>(rows: T[]) {
  const days = new Map<string, T>();
  for (const row of rows) {
    const key = accountDay(row.accountId, row.metricDate);
    const prev = days.get(key);
    // On a tie, a failed or partial sync takes precedence over a successful one.
    if (!prev || row.syncedAt > prev.syncedAt || (+row.syncedAt === +prev.syncedAt && !ok(row))) days.set(key, row);
  }
  return days;
}
export function checkedDays(rows: Check[]) {
  return new Map([...latestChecks(rows)].filter(([, r]) => ok(r)));
}

// Each input row is already scoped to the requested grain, breakdown and date.
// A legacy prefixed fact may coexist with the current copy. Count it only once.
export function distinctFacts<
  T extends { accountId: string; metricDate: Date; adId: string; currency: string; _max: { syncedAt: Date | null } },
>(rows: T[]) {
  const unique = new Map<string, T>();
  for (const row of rows) {
    const key = JSON.stringify([accountDay(row.accountId, row.metricDate), row.adId, row.currency]);
    const prev = unique.get(key);
    const at = row._max.syncedAt?.getTime() ?? 0;
    const last = prev?._max.syncedAt?.getTime() ?? 0;
    if (!prev || at > last || (at === last && adAccountKey(row.accountId) === row.accountId)) unique.set(key, row);
  }
  return [...unique.values()];
}
