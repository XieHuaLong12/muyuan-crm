import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { adDate } from '@/lib/ad-dates';

// Reporting rates are deliberate, dated finance decisions. Never substitute the
// quote calculator's default, today's market rate, or one expense's receipt.
const code = z.string().regex(/^[A-Z]{3}$/);
const rateTable = z
  .array(
    z
      .object({
        from: code,
        to: code,
        date: adDate,
        rate: z
          .string()
          .regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,12})?$/)
          .refine((v) => Number(v) > 0),
        source: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .regex(/^[\p{L}\p{N} ._()（）/-]+$/u),
      })
      .strict(),
  )
  .max(1000);
export type ReportFx = z.infer<typeof rateTable>[number];

export function parseReportFx(raw: string | undefined): ReportFx[] | null {
  if (!raw?.trim()) return [];
  try {
    const rows = rateTable.parse(JSON.parse(raw));
    const seen = new Set<string>();
    for (const r of rows) {
      const key = [r.from, r.to].sort().join('/') + r.date;
      if (r.from === r.to || seen.has(key)) return null;
      seen.add(key);
    }
    return rows;
  } catch {
    return null;
  }
}

export function reportFx(rows: ReportFx[] | null, to: string) {
  const rates = (rows ?? [])
    .filter((r) => r.to === to || r.from === to)
    .sort((a, b) => b.date.localeCompare(a.date));
  const used = new Set<ReportFx>();
  return {
    convert(amount: Prisma.Decimal, from: string, day: string) {
      if (from === to || amount.isZero()) return amount;
      const entry = rates.find((r) => r.date <= day && (r.to === from || r.from === from));
      if (!entry) return null;
      used.add(entry);
      return entry.to === to ? amount.mul(entry.rate) : amount.div(entry.rate);
    },
    issue: rows === null ? '汇率配置无效' : '缺少适用汇率',
    evidence: () => rates.filter((r) => used.has(r)),
  };
}
