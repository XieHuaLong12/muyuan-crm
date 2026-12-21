import { z } from 'zod';
import { sourceInstant } from '@/lib/contact-identity';

export const SOURCE_REVIEW = 'META_SOURCE_REVIEW';

export type LeadgenEvent = {
  leadgenId: string; pageId: string; formId: string;
  adId?: string; createdTime?: number | string; entryPageId?: string;
};

const webhookPayload = z.object({
  entry: z.array(z.object({
    id: z.string().optional(),
    changes: z.array(z.object({ field: z.string(), value: z.unknown() })).default([]),
  })).default([]),
});
const leadgenValue = z.object({
  leadgen_id: z.string().min(1),
  page_id: z.string().optional(),
  form_id: z.string().optional(),
  created_time: z.union([z.number(), z.string()]).nullish(),
  ad_id: z.string().nullish(),
});

export function extractLeadgenEvents(body: unknown): LeadgenEvent[] {
  const out: LeadgenEvent[] = [];
  for (const entry of webhookPayload.parse(body).entry) {
    for (const change of entry.changes) {
      if (change.field !== 'leadgen') continue;
      const v = leadgenValue.parse(change.value);
      const pageId = v.page_id || entry.id || '';
      out.push({
        leadgenId: v.leadgen_id, pageId, formId: v.form_id || '',
        ...(entry.id && entry.id !== pageId && { entryPageId: entry.id }),
        ...(v.ad_id && { adId: v.ad_id }),
        ...(v.created_time != null && { createdTime: v.created_time }),
      });
    }
  }
  return out;
}

/** Older retries nested a whole webhook batch in rawPayload.webhook. Read only the matching signed change. */
export function leadReceipts(leadgenId: string, ...payloads: unknown[]) {
  const unique = new Map<string, LeadgenEvent>();
  for (let raw of payloads) {
    while (raw && typeof raw === 'object' && 'webhook' in raw) raw = raw.webhook;
    if (!raw || typeof raw !== 'object' || !('entry' in raw)) continue;
    for (const row of extractLeadgenEvents(raw)) {
      if (row.leadgenId === leadgenId) unique.set(JSON.stringify(row), row);
    }
  }
  return [...unique.values()];
}

/** Keep enough signed evidence for retries without copying other leads or unrelated Page changes. */
export function receiptPayload(receipts: LeadgenEvent[]) {
  return { entry: receipts.map(r => ({
    id: r.entryPageId || r.pageId,
    changes: [{ field: 'leadgen', value: {
      leadgen_id: r.leadgenId, page_id: r.pageId, form_id: r.formId,
      ...(r.adId && { ad_id: r.adId }), ...(r.createdTime != null && { created_time: r.createdTime }),
    } }],
  })) };
}

export function leadSourceInstant(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const raw = String(value).trim();
  if (/^[1-9]\d{9}(?:\d{3})?$/.test(raw)) return new Date(Number(raw) * (raw.length === 10 ? 1000 : 1));
  // Date.parse silently rolls a February 30th into March.
  const day = raw.slice(0, 10);
  const date = new Date(day + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day) ? sourceInstant(raw) : null;
}

type GraphSource = { id: string; form_id?: string; page_id?: string; ad_id?: string | null; created_time?: string | number | null };
type PriorSource = { leadgenId: string; pageId: string; formId: string; adId: string | null; metaCreatedAt: Date | null };
type RecordedSource = { leadId: string | null; formId: string | null; adId: string | null; occurredAt: Date | null };

const distinct = (values: (string | undefined | null)[]) => [...new Set(values.filter((v): v is string => !!v))];

/** Compare IDs as strings. A seconds-only receipt can describe the same instant as a more precise Graph time. */
export function resolveLeadSource(input: {
  event: LeadgenEvent; receipts: LeadgenEvent[]; graph: GraphSource; stored?: PriorSource; recorded?: RecordedSource | null;
  configuredPageId?: string; formPageId?: string; polledFormId?: string;
}) {
  const { event, graph, stored, recorded } = input;
  const matching = input.receipts.filter(r => r.leadgenId === event.leadgenId);
  const ids = distinct([event.leadgenId, graph.id, stored?.leadgenId, recorded?.leadId]);
  const pages = distinct([input.configuredPageId, input.formPageId, event.pageId, stored?.pageId, graph.page_id,
    ...matching.flatMap(r => [r.pageId, r.entryPageId])]);
  const forms = distinct([graph.form_id, event.formId, input.polledFormId, stored?.formId, recorded?.formId, ...matching.map(r => r.formId)]);
  const conflicts: string[] = [];
  if (ids.length !== 1 || !graph.id) conflicts.push('leadgen_id');
  if (pages.length > 1) conflicts.push('page_id');
  if (forms.length > 1) conflicts.push('form_id');
  const identityConflict = conflicts.length > 0;
  // A form-endpoint poll proves the form even if its individual rows omit form_id.
  // The stored event and ledger may both originate from that same receipt. Neither proves its own form.
  const boundForm = graph.form_id || input.polledFormId || (input.formPageId && event.formId);
  const verified = matching.filter(r => r.pageId && r.formId && r.formId === boundForm);
  const ads = distinct([graph.ad_id, stored?.adId, recorded?.adId, ...verified.map(r => r.adId)]);
  if (ads.length > 1 || ads.some(id => !/^[a-zA-Z0-9_-]{1,191}$/.test(id))) conflicts.push('ad_id');
  const times = [leadSourceInstant(graph.created_time), stored?.metaCreatedAt, recorded?.occurredAt,
    ...verified.map(r => leadSourceInstant(r.createdTime))].filter((v): v is Date => !!v);
  if (new Set(times.map(d => Math.floor(d.getTime() / 1000))).size > 1 ||
      new Set(times.filter(d => d.getMilliseconds() !== 0).map(d => d.getTime())).size > 1) conflicts.push('created_time');
  const reason = conflicts.length ? SOURCE_REVIEW + '：' + conflicts.join('、') + ' 不一致，待人工核对' : '';
  return {
    identityConflict, reason, pageId: pages[0] || '', formId: forms[0] || '',
    adId: identityConflict || conflicts.includes('ad_id') ? null : ads[0] || null,
    occurredAt: identityConflict || conflicts.includes('created_time') ? null : times[0] || null,
    review: reason ? { conflicts, ids, pages, forms, ads, times: distinct(times.map(t => t.toISOString())) } : null,
  };
}
