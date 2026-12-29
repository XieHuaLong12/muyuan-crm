import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { isWithdrawnWa } from './wa-visibility';
import { identityKey, canonicalPhone } from '@/lib/contact-identity';
import { normalizeWhatsApp } from '@/lib/whatsapp';
import { providerTime } from '@/lib/gupshup';
import { openSecret, sealSecret } from '@/lib/secret';
import { retryTransaction } from '@/lib/transaction-retry';
import { lockIdentity, lockCustomer } from './contact-identity-service';
import { authorizeWaReceipt, WaAccountReview, type WaAccount } from './wa-receipt-account';

type Tx = Prisma.TransactionClient;
type Direction = 'INBOUND' | 'OUTBOUND';
type Event = { account: WaAccount; direction: Direction; phone?: string; message: Record<string, unknown> };
type Sender = { source: string; accountId: string; phone: string; direction?: Direction; id: string };
const provider = 'WA_REVISION';
const kind = 'MESSAGE_CHANGE';
const roomJob = 'ROOM_VERSION';
const ref = z
  .string()
  .min(1)
  .max(191)
  .regex(/^[^\s\u0000-\u001f]+$/u);
const content = z.object({
  type: z.enum(['text', 'image', 'video', 'document']),
  body: z.string().max(16_000),
  mediaId: ref.optional(),
});
type Replacement = z.infer<typeof content>;
const evidence = z.object({
  action: z.enum(['edit', 'revoke']),
  at: z.number().int(),
  fingerprint: z.string().length(64),
  event: z.string().length(64),
  pending: z.string().optional(),
  suppressed: z.boolean().optional(),
});
type Evidence = z.infer<typeof evidence>;
const inaccessible = () => new WaAccountReview('WA_CHANGE_CONFLICT');
const invalid = () => new WaAccountReview('WA_CHANGE_INVALID');
const object = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
function decoded(raw: string) {
  try {
    return object(JSON.parse(raw));
  } catch {
    return {};
  }
}
export const waChangeKey = (s: Sender) =>
  identityKey('wa.change.v1', s.source, s.accountId, normalizeWhatsApp(s.phone), s.direction || 'INBOUND', s.id);
export const waRoomKey = (threadId: string) => identityKey('wa.room.v1', threadId);

/** A target's revision and the version of its room are independent. Editing page 3
 * invalidates a suggestion made on page 1 even if the newest message did not change. */
export async function waRoomRevision(threadId: string | undefined | null, tx: Tx = db) {
  if (!threadId) return 0;
  const marker = await tx.syncJob.findUnique({ where: { id: waRoomKey(threadId) }, select: { processed: true } });
  return marker?.processed || 0;
}
export async function changed(tx: Tx, threadId: string) {
  const id = waRoomKey(threadId),
    completedAt = new Date();
  await tx.syncJob.upsert({
    where: { id },
    create: { id, provider, jobType: roomJob, status: 'OK', processed: 1, completedAt },
    update: { processed: { increment: 1 }, completedAt },
  });
}
async function current(tx: Tx, id: string) {
  const row = await tx.syncJob.findUnique({
    where: { id },
    select: { detail: true, provider: true, jobType: true, status: true },
  });
  if (!row) return;
  const prior = evidence.safeParse(row.detail);
  if (!prior.success || row.provider !== provider || row.jobType !== kind) throw inaccessible();
  return { status: row.status, detail: prior.data };
}
async function remember(tx: Tx, id: string, detail: Evidence, waiting = false) {
  const values = { status: waiting ? 'WAITING' : 'OK', detail, completedAt: waiting ? null : new Date() };
  await tx.syncJob.upsert({
    where: { id },
    create: { id, provider, jobType: kind, processed: 1, ...values },
    update: { ...values, processed: { increment: 1 } },
  });
}
function parseChange(e: Event) {
  const { message, account, direction } = e;
  const action = message.type;
  if (action !== 'edit' && action !== 'revoke') throw invalid();
  const event = ref.safeParse(message.id),
    payload = object(message[action]);
  const target = ref.safeParse(payload.original_message_id);
  const phone =
    typeof e.phone === 'string' && /^\+?[0-9]{6,15}$/.test(e.phone) ? canonicalPhone(e.phone, undefined, true) : null;
  if (
    direction === 'OUTBOUND' &&
    account.display &&
    typeof message.from === 'string' &&
    normalizeWhatsApp(account.display) !== normalizeWhatsApp(message.from)
  )
    throw inaccessible();
  if (
    !event.success ||
    !target.success ||
    !phone ||
    typeof message.timestamp !== 'string' ||
    !/^\d{9,10}$/.test(message.timestamp) ||
    !providerTime(message.timestamp, true)
  )
    throw invalid();
  const at = Number(message.timestamp) * 1000;
  const waId = normalizeWhatsApp(phone);
  const original = { source: account.provider, accountId: account.accountId, direction, phone, id: target.data };
  let next: Replacement | undefined;
  if (action === 'edit') {
    const edited = object(payload.message);
    const type = typeof edited.type === 'string' ? edited.type : '';
    const part = object(edited[type]);
    const parsed = content.safeParse({ type, body: type === 'text' ? part.body : part.caption, mediaId: part.id });
    if (!parsed.success || (type === 'text' && !parsed.data.body.trim())) throw invalid();
    next = parsed.data;
  }
  const change: Evidence = {
    action,
    at,
    event: identityKey(event.data),
    fingerprint: identityKey(action, JSON.stringify(next || {})),
  };
  return {
    change,
    next,
    target: target.data,
    waId,
    key: waChangeKey(original),
    sourceKey: identityKey(account.provider, account.accountId, waId, target.data),
  };
}

/** Only the text/caption changes. A callback may not substitute an attachment, its
 * original download endpoint, an attribution, an account or the opening timestamp. */
function replace(raw: Record<string, unknown>, originalType: string, next: Replacement) {
  const media = object(raw[next.type]);
  if (originalType.toLowerCase() !== next.type || (next.mediaId && media.id && next.mediaId !== media.id)) throw inaccessible();
  const field = next.type === 'text' ? 'body' : 'caption';
  const value = next.body || { image: '[图片]', video: '[视频]', document: '[文件]', text: '' }[next.type];
  return { text: value, raw: { ...raw, [next.type]: { ...media, [field]: next.body } } };
}
type Original = Sender & { messageType: string; content: string; raw: unknown; providerOccurredAt?: Date | null };
/** Serialize this with normal receipt insertion under lockIdentity. Do not reveal a
 * revoked original even briefly if its control event was delivered first. */
export async function beforeWaOriginal<T extends Original>(tx: Tx, input: T): Promise<T | null> {
  const key = waChangeKey(input);
  const prior = await current(tx, key);
  if (!prior) return input;
  const { detail } = prior;
  if (detail.suppressed) return null;
  if (prior.status !== 'WAITING') return input;
  if (input.providerOccurredAt && +input.providerOccurredAt > detail.at) throw inaccessible();
  if (detail.action === 'revoke') {
    await remember(tx, key, { ...detail, suppressed: true });
    return null;
  }
  let edit: Replacement;
  try {
    edit = content.parse(JSON.parse(openSecret(detail.pending || '')));
  } catch {
    throw inaccessible();
  }
  const replacement = replace(object(input.raw), input.messageType, edit);
  await remember(tx, key, { action: detail.action, at: detail.at, fingerprint: detail.fingerprint, event: detail.event });
  return { ...input, content: replacement.text, raw: replacement.raw };
}

export const isWaChange = (type: unknown) => typeof type === 'string' && ['edit', 'revoke'].includes(type.trim().toLowerCase());
export const hasWaChange = (m: Record<string, unknown>) =>
  isWaChange(m.type) || Object.hasOwn(m, 'edit') || Object.hasOwn(m, 'revoke');
export const isWaStop = (text: string) => /^(stop|unsubscribe|不要联系|请勿联系|停止联系|退订)[.!。！\s]*$/i.test(text.trim());

/** The regular signed webhook envelope remains the audit record. No event body,
 * external ID or contact phone is used as a public marker or returned to a client. */
export async function applyWaChange(e: Event) {
  const { account, direction } = e;
  const { change, next, target, waId, key, sourceKey } = parseChange(e);
  const revoke = change.action === 'revoke';
  const result = await retryTransaction(() =>
    db.$transaction(
      async (tx) => {
        await lockIdentity(tx);
        await authorizeWaReceipt(account, tx);
        const prev = await current(tx, key);
        if (prev) {
          const prior = prev.detail;
          if (
            prior.action === 'revoke' ||
            (!revoke && (prior.at > change.at || (prior.at === change.at && prior.fingerprint === change.fingerprint)))
          ) {
            return { duplicate: true, waiting: prev.status === 'WAITING' };
          }
          if (
            !revoke &&
            (prior.at === change.at ||
              (prior.event === change.event &&
                prior.fingerprint !== change.fingerprint &&
                change.event !== identityKey(target)))
          )
            throw inaccessible();
        }
        const [matches, unmatched] = await Promise.all([
          tx.whatsAppMessage.findMany({
            where: {
              source: account.provider,
              waId,
              direction,
              AND: [
                {
                  OR: [
                    { providerAccountId: account.accountId },
                    {
                      providerAccountId: null,
                      conversation: {
                        contact: { provider: account.provider, accountId: account.accountId },
                      },
                    },
                  ],
                },
                { OR: [{ sourceKey }, { waMessageId: target }, { sourceMessageId: target }] },
              ],
            },
            take: 2,
            include: { conversation: { select: { contact: { select: { accountId: true, provider: true } } } } },
          }),
          tx.whatsAppUnmatchedMessage.findUnique({ where: { sourceKey } }),
        ]);
        const row = matches[0],
          peer = row?.conversation?.contact;
        if (
          matches.length > 1 ||
          (row &&
            ((row.sourceMessageId !== target && row.waMessageId !== target) ||
              row.source !== account.provider ||
              row.waId !== waId ||
              row.direction !== direction ||
              (row.providerAccountId !== null && row.providerAccountId !== account.accountId) ||
              (peer && (peer.provider !== account.provider || peer.accountId !== account.accountId)) ||
              (row.providerOccurredAt && +row.providerOccurredAt > change.at)))
        )
          throw inaccessible();
        if (
          unmatched &&
          (unmatched.sourceMessageId !== target ||
            unmatched.provider !== account.provider ||
            unmatched.providerAccountId !== account.accountId ||
            unmatched.direction.toUpperCase() !== direction ||
            unmatched.conversationId !== waId ||
            (row && unmatched.customerId !== row.customerId))
        )
          throw inaccessible();
        if (!row && !unmatched) {
          await remember(tx, key, { ...change, ...(next ? { pending: sealSecret(JSON.stringify(next)) } : {}) }, true);
          return { duplicate: false, waiting: true };
        }
        if (row) {
          await lockCustomer(tx, row.customerId);
          if (isWithdrawnWa(row)) return { duplicate: true, waiting: false };
          const update = next ? replace(decoded(row.raw), row.messageType, next) : null;
          // Keep the local file reference solely for the access-denial check on old
          // direct and signed URLs. All projections hide the URL and filename.
          const retained = row.mediaUrl?.startsWith('/api/whatsapp/media/') ? row.mediaUrl : null;
          await tx.whatsAppMessage.update({
            where: { id: row.id },
            data: update
              ? {
                  content: update.text,
                  raw: JSON.stringify(update.raw),
                  attachmentMetadata: null,
                }
              : {
                  messageType: 'DELETED',
                  content: '[消息已撤回]',
                  raw: '{}',
                  attachmentMetadata: null,
                  mediaUrl: retained,
                  mimeType: null,
                  fileName: null,
                },
          });
          await tx.messageTranslation.deleteMany({ where: { messageId: row.id } });
          await tx.inboxTranslation.deleteMany({ where: { messageId: row.id } });
          if (revoke) await tx.inboxAnnotation.deleteMany({ where: { messageId: row.id } });
          const roomId =
            row.conversationId ||
            (
              await tx.whatsAppMessage.aggregate({
                where: {
                  customerId: row.customerId,
                  conversationId: null,
                  source: row.source,
                  providerAccountId: row.providerAccountId,
                  waId: row.waId,
                },
                _min: { id: true },
              })
            )._min.id;
          if (roomId) await changed(tx, roomId);
          if (direction === 'INBOUND' && update && isWaStop(update.text)) {
            await tx.customer.update({
              where: { id: row.customerId },
              data: { whatsappOptInStatus: 'OPTED_OUT', whatsappOptOutAt: new Date(change.at) },
            });
            await tx.identityAudit.create({
              data: {
                entityType: 'WHATSAPP_CONSENT',
                entityId: row.customerId,
                actorId: 'SYSTEM',
                reason: '客户编辑来信后明确退订',
                detail: { messageId: row.id, provider: account.provider },
              },
            });
          }
        }
        if (unmatched) {
          const data = decoded(unmatched.attachments);
          const update = next ? replace(object(data.raw), String(data.messageType || ''), next) : null;
          await tx.whatsAppUnmatchedMessage.update({
            where: { id: unmatched.id },
            data: update
              ? {
                  content: update.text,
                  attachments: JSON.stringify({ ...data, raw: update.raw }),
                }
              : {
                  content: '[消息已撤回]',
                  attachments: '{}',
                  ...(unmatched.status === 'PENDING' ? { status: 'REVOKED' } : {}),
                },
          });
        }
        await remember(tx, key, change);
        return { duplicate: false, waiting: false, workflow: revoke && direction === 'INBOUND' ? row?.customerId : undefined };
      },
      { maxWait: 10000, timeout: 30000 },
    ),
  );
  if (result.waiting) throw new WaAccountReview('WA_CHANGE_PENDING');
  if ('workflow' in result && result.workflow) await (await import('./workflow-service')).syncCustomerWorkflow(result.workflow);
  return result.duplicate;
}
