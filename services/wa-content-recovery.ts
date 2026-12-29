import type { Prisma, WhatsAppMessage, WhatsAppUnmatchedMessage } from '@prisma/client';
import { identityKey, canonicalPhone } from '@/lib/contact-identity';
import { normalizeWhatsApp } from '@/lib/whatsapp';
import { sealSecret } from '@/lib/secret';
import { lockCustomer } from './contact-identity-service';
import { recordCtwaAttribution } from './ctwa-attribution-service';
import { changed, hasWaChange, isWaStop, waChangeKey } from './wa-message-events';
import { MEDIA_MESSAGE_TYPES } from './whatsapp-media-service';
import type { WaAccount } from './wa-receipt-account';

type Tx = Prisma.TransactionClient;
type Json = Record<string, unknown>;
export type Incoming = {
  id: string; phone: string; name: string; content: string; messageType: string; sentAt: Date; raw: unknown;
  providerOccurredAt?: Date | null; referral?: Json | null; account: WaAccount; accountId: string;
  source: 'cloud_api' | 'gupshup'; direction?: 'INBOUND' | 'OUTBOUND'; sender?: string;
  mediaUrl?: string | null; mimeType?: string | null; fileName?: string | null;
};
function obj(data: unknown): Json {
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Json : {};
}
function decode(text: string) {
  try { return obj(JSON.parse(text)); } catch { return {}; }
}
export function unavailable(raw: unknown) {
  const m = obj(raw);
  return m.type === 'unsupported' && !hasWaChange(m) && Array.isArray(m.errors) &&
    m.errors.some(e => String(obj(e).code) === '131060');
}
export const adReferral = (i: Incoming) => i.direction !== 'OUTBOUND' && i.referral?.source_type === 'ad' &&
  typeof i.referral.source_id === 'string' && /^[a-zA-Z0-9_.:-]{1,191}$/.test(i.referral.source_id) &&
  !!i.accountId && i.accountId !== 'primary';

// A second delivery is allowed to fill a temporary placeholder only. Never infer
// identity from a timestamp, a phone suffix, the ad copy or a lead form.
export function completeInbound(i: Incoming) {
  const m = obj(i.raw);
  if (i.direction !== 'INBOUND' || i.source !== i.account.provider || i.accountId !== i.account.accountId ||
      !i.providerOccurredAt || !i.id || m.id !== i.id || m.from !== i.phone || !/^\+?\d{6,15}$/.test(i.phone) ||
      !canonicalPhone(i.phone, undefined, true) || hasWaChange(m) || (m.errors && !(Array.isArray(m.errors) && !m.errors.length)) || typeof m.type !== 'string' ||
      m.type.toUpperCase() !== i.messageType || !i.content.trim() || Buffer.byteLength(i.content) > 65535) return false;
  const part = obj(m[m.type]);
  if (m.type === 'text') return part.body === i.content && i.content.trim() !== '[UNSUPPORTED]';
  if (MEDIA_MESSAGE_TYPES.has(i.messageType)) return typeof part.id === 'string' && !!part.id.trim();
  if (m.type === 'button') return part.text === i.content;
  if (m.type === 'interactive') return [obj(part.button_reply).title, obj(part.list_reply).title].includes(i.content);
  return false;
}
export const recoveryKey = (i: Incoming) => identityKey(i.source, i.accountId, normalizeWhatsApp(i.phone), i.id);
function originalMatches(raw: Json, i: Incoming) {
  return unavailable(raw) && raw.id === i.id && typeof raw.from === 'string' &&
    normalizeWhatsApp(raw.from) === normalizeWhatsApp(i.phone);
}
type Target = WhatsAppMessage & { conversation: { contact: { provider: string; accountId: string } } | null };
export function matchesPlaceholder(row: Target, i: Incoming) {
  const contact = row.conversation?.contact;
  return row.direction === 'INBOUND' && row.status === 'RECEIVED' && row.source === i.source &&
    row.providerAccountId === i.accountId && row.waId === normalizeWhatsApp(i.phone) &&
    row.sourceKey === recoveryKey(i) && row.sourceMessageId === i.id && (!row.waMessageId || row.waMessageId === i.id) &&
    row.messageType === 'UNSUPPORTED' && row.content === '[UNSUPPORTED]' && !row.mediaUrl &&
    contact?.provider === i.source && contact.accountId === i.accountId && originalMatches(decode(row.raw), i);
}
function mirrorData(item: WhatsAppUnmatchedMessage, i: Incoming) {
  const old = decode(item.attachments);
  if (item.sourceKey !== recoveryKey(i) || item.provider !== i.source || item.providerAccountId !== i.accountId ||
      item.direction.toUpperCase() !== 'INBOUND' || item.sourceMessageId !== i.id ||
      item.conversationId !== normalizeWhatsApp(i.phone) || item.content !== '[UNSUPPORTED]' ||
      old.messageType !== 'UNSUPPORTED' || !originalMatches(obj(old.raw), i)) return null;
  const attachments = JSON.stringify({ ...old, messageType: i.messageType, raw: i.raw,
    mediaUrl: i.mediaUrl?.startsWith('https://') ? i.mediaUrl : null, mimeType: i.mimeType, fileName: i.fileName });
  return Buffer.byteLength(attachments) <= 65535 ? { content: i.content, attachments } : null;
}
export async function fillPending(tx: Tx, item: WhatsAppUnmatchedMessage, i: Incoming) {
  if (item.status !== 'PENDING' || item.customerId || !completeInbound(i)) return false;
  const data = mirrorData(item, i);
  if (!data || await tx.syncJob.findUnique({ where: { id: waChangeKey(i) }, select: { id: true } })) return false;
  await tx.whatsAppUnmatchedMessage.update({ where: { id: item.id }, data });
  if (item.canonicalConversationId) await changed(tx, item.canonicalConversationId);
  return true;
}

// Call only after the identity lock and business authorization. Do not insert
// another message, move the reply cursor, extend the window or replay automation.
export async function fillPlaceholder(tx: Tx, i: Incoming, history?: { actorId: string; receiptId: string; targetId: string }) {
  if (!completeInbound(i)) return null;
  const sourceKey = recoveryKey(i);
  const row = await tx.whatsAppMessage.findUnique({ where: { sourceKey }, include: {
    conversation: { select: { contact: { select: { provider: true, accountId: true } } } },
    customer: { select: { deletedAt: true } },
  } });
  if (!row || !row.conversationId || row.customer.deletedAt || !matchesPlaceholder(row, i) ||
      (history && row.id !== history.targetId) ||
      await tx.syncJob.findUnique({ where: { id: waChangeKey(i) }, select: { id: true } })) return null;
  await lockCustomer(tx, row.customerId);
  const mirror = await tx.whatsAppUnmatchedMessage.findUnique({ where: { sourceKey } });
  const data = mirror && mirrorData(mirror, i);
  if (mirror && (!data || mirror.status !== 'IMPORTED' || mirror.customerId !== row.customerId ||
      mirror.canonicalConversationId !== row.conversationId)) return null;

  if (history) {
    const old = { content: row.content, messageType: row.messageType, raw: row.raw, mediaUrl: row.mediaUrl,
      mimeType: row.mimeType, fileName: row.fileName, attachmentMetadata: row.attachmentMetadata,
      aiProcessedAt: row.aiProcessedAt, updatedAt: row.updatedAt, mirror: mirror && {
        id: mirror.id, content: mirror.content, attachments: mirror.attachments, updatedAt: mirror.updatedAt } };
    await tx.syncJob.create({ data: { provider: 'WA_RECOVERY', jobType: 'INBOUND_BACKUP', status: 'OK',
      actorId: history.actorId, processed: 1, succeeded: 1, completedAt: new Date(),
      detail: { targetId: row.id, receiptId: history.receiptId, accountId: i.accountId,
        after: identityKey(i.messageType, i.content), before: sealSecret(JSON.stringify(old)) } } });
  }
  await tx.whatsAppMessage.update({ where: { id: row.id, messageType: 'UNSUPPORTED', content: '[UNSUPPORTED]' },
    data: { content: i.content, messageType: i.messageType, raw: JSON.stringify(i.raw),
      mediaUrl: i.mediaUrl?.startsWith('https://') ? i.mediaUrl : null, mimeType: i.mimeType ?? null,
      fileName: i.fileName ?? null, attachmentMetadata: null, aiProcessedAt: null } });
  if (mirror && data) await tx.whatsAppUnmatchedMessage.update({ where: { id: mirror.id }, data });
  await tx.messageTranslation.deleteMany({ where: { messageId: row.id } });
  await tx.inboxTranslation.deleteMany({ where: { messageId: row.id } });
  await changed(tx, row.conversationId);
  const at = row.providerOccurredAt || row.sentAt;
  if (adReferral(i) && i.referral) await recordCtwaAttribution(tx, {
    provider: i.source, accountId: i.accountId, messageId: i.id, customerId: row.customerId,
    phoneRaw: i.phone, phoneE164: canonicalPhone(i.phone, undefined, true), at,
    referral: i.referral, status: 'MATCHED', historical: !!history,
  });
  if (isWaStop(i.content)) {
    await tx.customer.update({ where: { id: row.customerId }, data: { whatsappOptInStatus: 'OPTED_OUT', whatsappOptOutAt: at } });
    await tx.identityAudit.create({ data: { entityType: 'WHATSAPP_CONSENT', entityId: row.customerId,
      actorId: history?.actorId || 'SYSTEM', reason: '补全来信后识别到明确退订', detail: { messageId: row.id } } });
  }
  return row.id;
}
