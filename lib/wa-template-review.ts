import { mattressKind } from './wa-template';

// Earliest possible exposure (merge of #110). Production may have switched later.
// Templates created before the correction did not store the actual submitted array.
export const reviewStart = new Date('2026-12-28T15:27:26+08:00');

export function legacyBinding(row: { raw: string; sentAt: Date; sendTemplateId: string | null }) {
  if (row.sentAt < reviewStart) return null;
  try {
    const t = JSON.parse(row.raw)?.template;
    if (typeof t?.name !== 'string' || mattressKind(t.name) !== 'business' || t.parameterBinding != null) return null;
    if (!t.id || (row.sendTemplateId && row.sendTemplateId !== t.id)) return null;
    return t.name.slice(0, 2) as string;
  } catch {
    return null;
  }
}

export function summarizeReview(rows: { customerId: string; status: string }[]) {
  const outcomes = new Map<string, number>();
  for (const { customerId, status } of rows) {
    const score = status === 'READ' || status === 'DELIVERED' ? 2 : status === 'FAILED' ? 0 : 1;
    outcomes.set(customerId, Math.max(score, outcomes.get(customerId) ?? 0));
  }
  const values = [...outcomes.values()];
  return {
    customers: values.length, reached: values.filter(v => v === 2).length,
    unverified: values.filter(v => v === 1).length, failedOnly: values.filter(v => v === 0).length,
  };
}
