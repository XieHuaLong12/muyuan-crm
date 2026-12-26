import { z } from 'zod';
import { adAccountAliases, latestChecks } from '@/lib/ad-account';
import { HttpError, requireAdmin, type Actor } from '@/lib/auth';
import { adDate, adDayCount, shiftAdDate } from '@/lib/ad-dates';
import { db } from '@/lib/db';
import { dayKey } from '@/lib/time';
import { adsEnv, syncAds } from './meta-ads-service';
import { META_SYNC_DAYS } from './meta-sync-rows';

const grains = ['AD', 'PLATFORM', 'COUNTRY', 'HOURLY'] as const;
const rangeSchema = z.object({ from: adDate, to: adDate }).strict()
  .refine(r => r.from <= r.to, '开始日期不能晚于结束日期')
  .refine(r => adDayCount(r.from, r.to) <= 366, '每次最多核对 366 天');

export async function adHistoryAccount() {
  const { accountId } = adsEnv();
  if (!accountId) throw new HttpError(409, '请先配置 Meta 广告账户');
  const account = await db.metaAdAccount.findFirst({
    where: { externalId: { in: [accountId, 'act_' + accountId] } }, orderBy: [{ syncedAt: 'desc' }, { updatedAt: 'desc' }],
    select: { timezone: true },
  });
  if (!account?.timezone) throw new HttpError(409, '请先在设置中同步广告账户及其时区');
  try {
    return { accountId, timezone: account.timezone, today: dayKey(new Date(), account.timezone) };
  } catch {
    throw new HttpError(409, '广告账户时区无效，请在设置中重新同步');
  }
}

async function historyWindow(input: unknown, user: Actor) {
  requireAdmin(user);
  const range = rangeSchema.parse(input);
  const account = await adHistoryAccount();
  if (range.to >= account.today) throw new HttpError(400, '仅支持广告账户时区下已结束的自然日');
  return { ...range, ...account };
}

export async function adHistoryCoverage(input: unknown, user: Actor) {
  const request = await historyWindow(input, user);
  const { accountId, from, to } = request;
  const recordings = await db.metaAdCoverage.findMany({
    where: { accountId: { in: adAccountAliases(accountId) }, metricDate: { gte: new Date(from), lte: new Date(to) }, grain: { in: [...grains] } },
    select: { accountId: true, grain: true, metricDate: true, status: true, rowCount: true, syncedAt: true },
  });
  const byDay = new Map(grains.flatMap(grain =>
    [...latestChecks(recordings.filter(r => r.grain === grain)).values()]
      .map(row => [row.metricDate.toISOString().slice(0, 10) + grain, row] as const)));
  const days = Array.from({ length: adDayCount(from, to) }, (_, i) => {
    const date = shiftAdDate(from, i);
    const results = grains.map(grain => {
      const row = byDay.get(date + grain);
      return { grain, status: row?.status === 'COMPLETE' ? 'OK' : row?.status ?? 'UNKNOWN', rowCount: row?.rowCount ?? null, syncedAt: row?.syncedAt.toISOString() ?? null };
    });
    return { date, complete: results.every(g => g.status === 'OK'), results };
  });
  return { ...request, days, incompleteDays: days.filter(d => !d.complete).length };
}
export type AdHistoryCoverage = Awaited<ReturnType<typeof adHistoryCoverage>>;

// A request completes one bounded slice. The caller resumes at nextFrom and can retry a failed slice independently.
export async function syncAdHistory(input: unknown, user: Actor) {
  const { from, to, accountId, timezone } = await historyWindow(input, user);
  const last = adDayCount(from, to) > META_SYNC_DAYS ? shiftAdDate(from, META_SYNC_DAYS - 1) : to;
  const result = await syncAds({ from, to: last });
  const data = {
    accountId, timezone, from, to: last, status: result.status, runId: result.runId,
    nextFrom: result.ok && last < to ? shiftAdDate(last, 1) : null,
    retryFrom: result.ok ? null : from,
  };
  return result.ok ? { success: true, data } : { success: false, data, error: result.error || '广告历史同步未完成' };
}
