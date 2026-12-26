import { z } from 'zod';
import { dayKey, localDate } from './time';

export const dateField = z
  .string()
  .trim()
  .refine((x) => {
    if (!x) return true;
    if (!/^(?:19|20)\d{2}-\d\d-\d\d$/.test(x)) return false;
    const date = new Date(x + 'T00:00:00Z');
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === x;
  }, '日期无效')
  .default('');
export const periodFields = {
  from: dateField,
  to: dateField,
  range: z.enum(['7', '30', '90', 'custom']).catch('30'),
};
export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
export function analysisPeriod(query: { from: string; to: string; range: string }, timezone: string, now: Date) {
  const today = dayKey(now, timezone);
  const to = query.to || today;
  const from = query.from || addDays(to, 1 - (Number(query.range) || 30));
  if (from > to || Date.parse(to) - Date.parse(from) > 365 * 86400000)
    throw new z.ZodError([{ code: 'custom', message: '起始日期不能晚于结束日期，一次最多查询 366 天', path: ['from'] }]);
  const start = localDate(from + 'T00:00', timezone);
  const end = localDate(addDays(to, 1) + 'T00:00', timezone);
  return { from, to, today, timezone, start, end };
}
export function within(at: Date, period: { start: Date; end: Date }) {
  return +at >= +period.start && +at < +period.end;
}
export function percentile(values: number[], p: number) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.max(0, Math.ceil(ordered.length * p) - 1)];
}
export function fraction(numerator: number, denominator: number) {
  return { numerator, denominator, rate: denominator ? Math.round((numerator / denominator) * 1000) / 10 : null };
}
export function uncertainty(hits: number, total: number) {
  if (!total) return null;
  const p = hits / total,
    z = 1.96,
    b = (z * z) / total;
  const mid = (p + b / 2) / (1 + b);
  const spread = (z * Math.sqrt((p * (1 - p) + b / 4) / total)) / (1 + b);
  return [Math.max(0, Math.round((mid - spread) * 1000) / 10), Math.min(100, Math.round((mid + spread) * 1000) / 10)] as const;
}
