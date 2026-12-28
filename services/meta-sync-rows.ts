import { z } from 'zod';
import { pagedGraphGet } from '@/lib/meta-graph';
import { adDate, adDayCount, shiftAdDate } from '@/lib/ad-dates';
import { dayKey } from '@/lib/time';

export const META_SYNC_DAYS = 30;
export type MetaSyncRange = { from: string; to: string };
export const META_AD_ATTRIBUTION = 'impression:unified_adset';

/** Meta's last_30d excludes today. Compute calendar offsets after resolving the account's day. */
export function defaultMetaRange(timezone: string, now = new Date()): MetaSyncRange {
  if (timezone) {
    try {
      const today = dayKey(now, timezone);
      return { from: shiftAdDate(today, -META_SYNC_DAYS), to: shiftAdDate(today, -1) };
    } catch { /* An invalid timezone must not silently use the server's calendar. */ }
  }
  throw new Error('Meta 广告账户时区缺失或无效，请指定同步日期');
}

export function metaInsightParams({ from, to }: MetaSyncRange) {
  if (!adDate.safeParse(from).success || !adDate.safeParse(to).success || from > to || adDayCount(from, to) > META_SYNC_DAYS) {
    throw new Error(`单次 Meta 同步需要有效的账户日期，最多 ${META_SYNC_DAYS} 天`);
  }
  return {
    time_range: JSON.stringify({ since: from, until: to }),
    time_increment: '1', action_report_time: 'impression', use_unified_attribution_setting: 'true',
  };
}

const count = z.string().regex(/^\d+$/).refine(v => Number(v) <= 2147483647);
const amount = z.string().regex(/^\d+(?:\.\d+)?$/);
export const metricDay = adDate;
export const insightFields = z.object({
  date_start: metricDay,
  spend: amount.refine(v => Number(v) < 1e12),
  account_currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  impressions: count,
  clicks: count,
  actions: z.array(z.object({
    action_type: z.string().min(1),
    value: amount.refine(v => Number(v) <= 2147483647),
  })).nullish(),
});
export const dailyFields = insightFields.extend({ reach: count.optional() });

/** Only one lead action per row, since Meta can return both forms of the same total. */
export function leadCountFromActions(actions: z.infer<typeof insightFields>['actions']): number {
  const picked = actions?.find(a => a.action_type === 'lead')
    ?? actions?.find(a => a.action_type === 'onsite_conversion.lead_grouped');
  const value = Number(picked?.value);
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

export const adRateLimited = (error = '') =>
  /HTTP 429\b|\bcode (?:4|17|32|613|800\d\d)\b/.test(error);

/** One request budget per account. Stop asking that account for more pages
 * or dimensions after a rate limit or expired token. */
export type AdReadScope = { accountId: string; currency: string; blocked?: string };
export function accountRow(scope?: AdReadScope) {
  return z.string().optional().refine(id => !scope || id === undefined || id.replace(/^act_/i, '') === scope.accountId,
    '广告账户 ID 不匹配');
}

/** Finish paging and validate one whole breakdown before writing any row from it. Other breakdowns are independent. */
export async function readMetaRows<T>(
  grain: string, path: string, token: string, params: Record<string, string>,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>, scope?: AdReadScope,
) {
  if (scope?.blocked) return { ok: false as const, failed: 1, field: null, error: `${grain}: ${scope.blocked}` };
  const page = await pagedGraphGet<unknown>(path, token, { limit: '500', ...params })
    .catch(() => ({ rows: [], error: 'GRAPH_INVALID_PAGE' }));
  if (scope && page.error && (adRateLimited(page.error) || page.error.includes('TOKEN_EXPIRED'))) scope.blocked = page.error;
  if (page.error) return { ok: false as const, failed: 1, field: null, error: `${grain}: ${page.error}` };
  const rows = z.array(schema).safeParse(page.rows);
  if (!rows.success) {
    const failed = new Set(rows.error.issues.map(issue => issue.path[0])).size;
    const field = rows.error.issues[0]?.path.slice(1).join('.') || 'row';
    if (field === 'account_currency' || field === 'account_id') {
      return { ok: false as const, failed, field, error: `${grain}: 账户 ID 或币种不一致，未写入该维度` };
    }
    return { ok: false as const, failed, field, error: `${grain}: 返回数据格式错误（${field}，${failed} 行）` };
  }
  return { ok: true as const, rows: rows.data };
}

export async function syncMetaRows<T>(
  grain: string, path: string, token: string, params: Record<string, string>,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>, write: (row: T) => Promise<void>, scope?: AdReadScope,
) {
  const result = await readMetaRows(grain, path, token, params, schema, scope);
  if (!result.ok) return { grain, succeeded: 0, failed: result.failed, error: result.error };
  let succeeded = 0, failed = 0;
  for (const row of result.rows) {
    try { await write(row); succeeded++; }
    catch { failed++; }
  }
  return { grain, succeeded, failed, error: failed ? `${grain}: ${failed} 行写入失败` : '' };
}

export function summarizeMetaRows(results: { error: string; succeeded: number }[]) {
  const errors = results.map(result => result.error).filter(Boolean);
  const status = !errors.length ? 'OK' : results.some(r => !r.error || r.succeeded > 0) ? 'PARTIAL' : 'FAILED';
  return { status, errors } as const;
}
