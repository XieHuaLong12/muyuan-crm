import { z } from 'zod';

// These are calendar labels in the ad account's timezone, independent of the server's timezone.
export const adDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
  .refine(value => {
    const day = Date.parse(value + 'T00:00:00Z');
    return Number.isFinite(day) && value >= '2000-01-01' && new Date(day).toISOString().slice(0, 10) === value;
  }, '请选择有效的广告日期');

const dayMs = 86_400_000;
export function adDayCount(from: string, to: string) {
  return (Date.parse(to) - Date.parse(from)) / dayMs + 1;
}

export function shiftAdDate(value: string, days: number) {
  return new Date(Date.parse(value) + days * dayMs).toISOString().slice(0, 10);
}
