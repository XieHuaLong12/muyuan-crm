import { z } from 'zod';
import { pagedGraphGet } from '@/lib/meta-graph';

const count = z.string().regex(/^\d+$/).refine(v => Number(v) <= 2147483647);
const amount = z.string().regex(/^\d+(?:\.\d+)?$/);
export const metricDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
});
export const insightFields = z.object({
  date_start: metricDay,
  spend: amount.refine(v => Number(v) < 1e12),
  account_currency: z.string().length(3),
  impressions: count,
  clicks: count,
  actions: z.array(z.object({
    action_type: z.string().min(1),
    value: amount.refine(v => Number(v) <= 2147483647),
  })).optional(),
});
export const dailyFields = insightFields.extend({ reach: count.optional() });

/** Only one lead action per row, since Meta can return both forms of the same total. */
export function leadCountFromActions(actions: z.infer<typeof insightFields>['actions']): number {
  const picked = actions?.find(a => a.action_type === 'lead')
    ?? actions?.find(a => a.action_type === 'onsite_conversion.lead_grouped');
  const value = Number(picked?.value);
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

/** Finish paging and validate one whole breakdown before writing any row from it. Other breakdowns are independent. */
export async function syncMetaRows<T>(
  grain: string, path: string, token: string, params: Record<string, string>,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>, write: (row: T) => Promise<void>,
) {
  const page = await pagedGraphGet<unknown>(path, token, { limit: '500', ...params })
    .catch(() => ({ rows: [], error: 'GRAPH_INVALID_PAGE' }));
  if (page.error) return { grain, succeeded: 0, failed: 1, error: `${grain}: ${page.error}` };
  const rows = z.array(schema).safeParse(page.rows);
  if (!rows.success) {
    const failed = new Set(rows.error.issues.map(issue => issue.path[0])).size;
    const field = rows.error.issues[0]?.path.slice(1).join('.') || 'row';
    return { grain, succeeded: 0, failed, error: `${grain}: 返回数据格式错误（${field}，${failed} 行）` };
  }
  let succeeded = 0, failed = 0;
  for (const row of rows.data) {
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
