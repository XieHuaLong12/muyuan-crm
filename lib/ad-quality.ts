import { adAccountKey, accountDay, latestChecks } from './ad-account';
import { shiftAdDate } from './ad-dates';

type Check = { accountId: string; metricDate: Date; status: string; syncedAt: Date };
type Gap = { from: string; to: string; status: 'FAILED' | 'PARTIAL' | 'UNKNOWN' | 'MISSING' | 'OPEN' };

// This reads one grain at a time. A successful zero-row day is covered, while
// a date without a coverage row may still have spend from an older import.
export function accountCoverage(accountIds: string[], checks: Check[], from: string, days: number,today?:(id:string)=>string) {
  const latest = latestChecks(checks);
  const dates = Array.from({ length: days }, (_, i) => shiftAdDate(from, i));
  return [...new Set(accountIds.map(adAccountKey))].map(accountId => {
    const gaps: Gap[] = [];
    let confirmed = 0;
    for (const [index, date] of dates.entries()) {
      const check = latest.get(accountDay(accountId, new Date(date)));
      const state = today && date>=today(accountId) ? 'OPEN' : check?.status;
      if (state === 'OK' || state === 'COMPLETE') {
        confirmed++;
        continue;
      }
      const status = state==='OPEN'?'OPEN': !check ? 'MISSING' : state === 'PARTIAL' || state === 'FAILED' ? state : 'UNKNOWN';
      const prev = gaps.at(-1);
      if (prev && prev.status === status && prev.to === dates[index - 1]) prev.to = date;
      else gaps.push({ from: date, to: date, status });
    }
    return { accountId, confirmed, total: days, gaps };
  });
}

// The Meta connector can only check the configured account's completed dates.
// Keep live/future dates visible in the report, outside the recovery range.
export function historyRange(accountId: string, gap: Pick<Gap, 'from' | 'to'>,
  configured: { accountId: string; today: string } | null) {
  if (!configured || !accountId || adAccountKey(accountId) !== adAccountKey(configured.accountId) ||
      gap.from >= configured.today || gap.from < '2000-01-01' || gap.to < gap.from) return null;
  return { from: gap.from, to: gap.to >= configured.today ? shiftAdDate(configured.today, -1) : gap.to };
}
