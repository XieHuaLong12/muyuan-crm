import { afterResponse } from '@/lib/after-response';
import { asRecord } from './social-policy';
import { enqueueSocialWebhook, processSocialEvents } from './social-events-service';
import { acceptWebhookReceipt, processWebhookReceipt } from './webhook-receipt-service';

// Preserve malformed lead fields for normal validation/retry, without copying unrelated
// changes, entry.messaging, raw headers, visitor data or attachment URLs into a SyncJob.
function leadsOnly(payload: Record<string, unknown>) {
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  return {
    entry: entries.flatMap((raw) => {
      const entry = asRecord(raw);
      const changes = (Array.isArray(entry.changes) ? entry.changes : []).flatMap((part) => {
        const change = asRecord(part);
        if (change.field !== 'leadgen') return [];
        const value = asRecord(change.value);
        const keys = ['leadgen_id', 'page_id', 'form_id', 'created_time', 'ad_id'];
        const fields = Object.fromEntries(
          keys.filter((k) => ['string', 'number'].includes(typeof value[k])).map((k) => [k, value[k]]),
        );
        return [{ field: 'leadgen', value: fields }];
      });
      return changes.length ? [{ ...(typeof entry.id === 'string' ? { id: entry.id } : {}), changes }] : [];
    }),
  };
}

/** Only call after verifying the complete signed request. Both paths are durable before ACK.
 * Failure in either one must not suppress the other. A provider retry is idempotent at ingestion. */
export async function acceptSocialAndLeadCallback(payload: Record<string, unknown>) {
  const leads = leadsOnly(payload);
  const completed = await Promise.allSettled([
    enqueueSocialWebhook(payload).then((batch) => {
      if (batch.ids.length) afterResponse(() => processSocialEvents(batch.ids));
    }),
    leads.entry.length
      ? acceptWebhookReceipt(leads, 'META_LEADS').then((id) => {
          afterResponse(() => processWebhookReceipt(id));
        })
      : Promise.resolve(),
  ]);
  const failed = completed.find((item) => item.status === 'rejected');
  if (failed) throw failed.reason;
}
