import { z } from 'zod';
import { canonicalPhone } from './contact-identity';
import { receiptError } from './wa-receipt-error';

const eventTime = z.union([z.number().finite().positive(), z.string().regex(/^\d{1,16}$/)]);
const messageId = z.string().min(1).max(191).regex(/^\S+$/);
export const v3StatusSchema = z.object({
  id: messageId.nullish(), meta_msg_id: messageId.nullish(),
  gs_id: messageId.nullish(), gsId: messageId.nullish(),
  status: z.string().max(24).optional(), type: z.string().max(40).optional(),
  timestamp: eventTime.nullish(), errors: z.unknown().optional(), error: z.unknown().optional(),
});

// https://partner-docs.gupshup.io/docs/events — "Failed (internal)" has only a
// gs_id. No incoming message or echo is allowed through this fallback.
const internalFailure = z.object({
  object: z.literal('whatsapp_business_account'), gs_app_id: z.undefined(), app: z.undefined(),
  entry: z.array(z.object({changes: z.array(z.object({
    field: z.literal('messages'), value: z.object({
      messaging_product: z.literal('whatsapp'), metadata: z.undefined(), messages: z.undefined(),
      message_echoes: z.undefined(), contacts: z.undefined(),
      statuses: z.array(z.object({
        id: z.undefined(), meta_msg_id: z.undefined(), gs_id: messageId, gsId: z.undefined(),
        status: z.literal('failed'), timestamp: eventTime,
        errors: z.array(z.object({ code: z.union([z.number().int(), z.string().min(1).max(32)]) })).min(1),
      })).min(1).max(100),
    }),
  })).min(1).max(100)})).min(1).max(100),
});
export function isUnlabelledGupshupFailure(input: unknown) {
  return internalFailure.safeParse(input).success;
}

const statusOnly = z.object({
  metadata: z.undefined(), messages: z.undefined(), message_echoes: z.undefined(), contacts: z.undefined(),
  statuses: z.array(v3StatusSchema).min(1).max(100),
});
export function isGupshupStatusOnly(value: unknown) {
  const parsed = statusOnly.safeParse(value);
  return parsed.success && parsed.data.statuses.every(s =>
    (s.type === 'set-callback' && !s.status) ||
    (!!s.gs_id && (!s.gsId || s.gs_id === s.gsId) && (s.status === 'enqueued' || s.status === 'failed')));
}

const envelope = z.object({
  app: z.string().optional(), timestamp: eventTime.optional(),
  type: z.string(), payload: z.record(z.unknown()).optional(),
});
const inbound = z.object({
  id: z.string().min(1).max(191), source: z.string().optional(), type: z.string().min(1),
  sender: z.object({ phone: z.string().optional(), name: z.string().optional() }).optional(),
  referral: z.record(z.unknown()).optional(),
  payload: z.record(z.unknown()),
});
const field = (data: Record<string, unknown>, key: string) => typeof data[key] === 'string' ? data[key] as string : '';

export const gupshupSource = () => canonicalPhone(process.env.GUPSHUP_SOURCE_NUMBER || process.env.GUPSHUP_SOURCE, undefined, true);
export function singleGupshupApp() {
  const source = gupshupSource();
  const alternate = process.env.GUPSHUP_SOURCE?.trim();
  if (!source || (alternate && canonicalPhone(alternate, undefined, true) !== source)) return null;
  return process.env.GUPSHUP_APP_NAME?.trim() && process.env.GUPSHUP_APP_ID?.trim() || null;
}
export function providerTime(value: unknown, seconds = false): Date | null {
  const n = Number(value), ms = seconds ? n * 1000 : n;
  // Missing/invalid/future provider times never manufacture an open window.
  return value != null && Number.isFinite(ms) && ms >= 946684800000 && ms <= Date.now() + 60_000 ? new Date(Math.min(ms, Date.now())) : null;
}

// Receipt times are unrelated to the customer service window. Gupshup uses
// numeric milliseconds for internal events and commonly string seconds for DLRs.
function receiptTime(value: unknown) {
  return providerTime(value, true) || providerTime(value);
}

export function parseV3Status(input: unknown) {
  const result = v3StatusSchema.safeParse(input);
  if (!result.success) return null;
  const s = result.data;
  if (s.gsId && s.gs_id && s.gs_id !== s.gsId) return null;
  const status = s.status?.toUpperCase();
  const gsId = s.gs_id || s.gsId || (s.meta_msg_id || status !== 'FAILED' && status !== 'ENQUEUED' ? s.id : undefined) || undefined;
  const id = s.meta_msg_id || s.id || (status === 'FAILED' || status === 'ENQUEUED' ? gsId : undefined);
  if (!id || !status || !statusPredecessors(status).length) return null;
  return { id, gsId, status, occurredAt: receiptTime(s.timestamp),
    ...(status === 'FAILED' ? receiptError(s) : {failureCode: null, failureReason: null}) };
}

export function parseGupshup(input: unknown) {
  const event = envelope.parse(input);
  if (event.type === 'message') {
    const message = inbound.parse(event.payload);
    const phone = message.source || message.sender?.phone || '';
    const payload = message.payload;
    // V2 files carry their name in `name`; older payloads used `filename`.
    const fileName = field(payload, 'filename') || field(payload, 'name') || null;
    const content = field(payload, 'text') || field(payload, 'caption') || field(payload, 'title') ||
      fileName || `[${message.type.toUpperCase()}]`;
    return { kind: 'message' as const, id: message.id, phone, name: message.sender?.name || '',
      content, referral: message.referral || null, providerOccurredAt: providerTime(event.timestamp),
      mediaUrl: field(payload,'url') || null, mimeType: field(payload,'contentType') || field(payload,'content-type') || null, fileName,
      messageType: message.type === 'file' ? 'DOCUMENT' : message.type.toUpperCase(), sentAt: providerTime(event.timestamp) || new Date(), raw: message };
  }
  if (event.type === 'message-event') {
    const data = z.object({ id: messageId, gsId: messageId.optional(), type: z.string().max(24) }).parse(event.payload);
    const details = event.payload?.payload as Record<string, unknown> | undefined;
    const status = data.type.toUpperCase();
    const native = status === 'ENQUEUED' ? messageId.safeParse(details?.whatsappMessageId) : null;
    return { kind: 'status' as const, id: native?.success ? native.data : data.id,
      gsId: data.gsId || (native?.success ? data.id : undefined), status,
      occurredAt: receiptTime(details?.ts) || receiptTime(event.timestamp),
      ...(status === 'FAILED' ? receiptError(event.payload) : {failureCode: null, failureReason: null}) };
  }
  return { kind: 'ignored' as const };
}

/** Retain the V2 envelope; only unwrap explicitly documented body/Cloud wrappers. */
export function normalizeProviderEnvelope(input: Record<string, unknown>): Record<string, unknown> {
  const body = input.body;
  if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  const payload = input.payload;
  if (!input.type && payload && typeof payload === 'object' && !Array.isArray(payload) &&
    (payload as Record<string,unknown>).object === 'whatsapp_business_account') return payload as Record<string, unknown>;
  return input;
}

// Late or repeated receipts must not regress delivered/read messages.
export function statusPredecessors(status: string): string[] {
  const pending = ['PENDING', 'UNKNOWN', 'ENQUEUED'];
  if (status === 'ENQUEUED') return ['PENDING', 'UNKNOWN'];
  if (status === 'SENT') return [...pending, 'sent', 'SENT'];
  if (status === 'DELIVERED') return [...pending, 'SENT', 'sent', 'delivered', 'DELIVERED'];
  if (status === 'READ') return [...pending, 'SENT', 'sent', 'DELIVERED', 'delivered', 'read', 'READ'];
  if (status === 'FAILED') return [...pending, 'SENT', 'sent', 'failed', 'FAILED'];
  return [];
}
