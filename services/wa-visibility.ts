import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';

type Tx = Prisma.TransactionClient;

// Historical imports can carry withdrawal flags in either column. Old raw
// edit/revoke placeholders are control records, never independent buyer messages.
const hiddenTypes = ['DELETED', 'REVOKED', 'REVOKE', 'EDIT'];
const hiddenStatus = ['DELETED', 'REVOKED'];
export const withdrawnWa: Prisma.WhatsAppMessageWhereInput = {
  OR: [{ messageType: { in: hiddenTypes } }, { status: { in: hiddenStatus } }],
};
export const isWithdrawnWa = (m: { messageType: string; status: string }) =>
  hiddenTypes.includes(m.messageType.toUpperCase()) || hiddenStatus.includes(m.status.toUpperCase());
const revoked = (tx: Tx) =>
  tx.inboxBusinessPolicy.findMany({ where: { mode: 'REVOKED' }, select: { provider: true, accountId: true } });

/** A business can be recorded on the original row, on the canonical contact or both.
 * Honour a revocation on either path. Keep records with no identity read-only. */
export async function revokedWaMessages(tx: Tx = db): Promise<Prisma.WhatsAppMessageWhereInput | null> {
  const keys = await revoked(tx);
  // Older imports can have only the CRM inbound pointer. A revoked business on
  // that room must not turn into an unrestricted archive when the direct FK is absent.
  const fallback = keys.length
    ? await tx.$queryRaw<{ messageId: string }[]>(Prisma.sql`
    SELECT i.messageId FROM InboxBusinessPolicy p
    JOIN WhatsAppContact c ON c.provider=p.provider AND c.accountId=p.accountId
    JOIN WhatsAppConversation r ON r.contactId=c.id
    JOIN CrmInbound i ON i.conversationId=r.id
    JOIN WhatsAppMessage m ON m.id=i.messageId
    WHERE p.mode='REVOKED' AND (m.conversationId IS NULL OR m.conversationId<>i.conversationId)
  `)
    : [];
  return keys.length
    ? {
        OR: [
          ...(fallback.length ? [{ id: { in: fallback.map((r) => r.messageId) } }] : []),
          // An explicit NOT NULL keeps SQL's three-valued NOT from dropping unrelated
          // historical records without a provider id. Canonical contacts still apply.
          ...keys.map((k) => ({ source: k.provider, providerAccountId: { not: null, equals: k.accountId } })),
          { conversation: { contact: { OR: keys } } },
        ],
      }
    : null;
}
export async function allowedWaMessages(tx: Tx = db): Promise<Prisma.WhatsAppMessageWhereInput> {
  const blocked = await revokedWaMessages(tx);
  return { NOT: { OR: [withdrawnWa, ...(blocked ? [blocked] : [])] } };
}
export async function allowedUnmatched(tx: Tx = db): Promise<Prisma.WhatsAppUnmatchedMessageWhereInput> {
  const keys = await revoked(tx);
  return keys.length
    ? {
        NOT: {
          OR: [
            ...keys.flatMap((k) => [
              { provider: k.provider, providerAccountId: { not: null, equals: k.accountId } },
              { provider: k.provider, providerAccountId: null, accountPhone: k.accountId },
            ]),
            { canonicalConversation: { contact: { OR: keys } } },
          ],
        },
      }
    : {};
}
export async function allowedWaContacts(tx: Tx = db): Promise<Prisma.WhatsAppContactWhereInput> {
  const keys = await revoked(tx);
  return keys.length ? { NOT: { OR: keys } } : {};
}

/** Legacy media has no message FK. New private files are not part of the shared
 * customer profile until a positive delivery event confirms the bound send. */
export const sharedWaFiles: Prisma.MediaAssetWhereInput = {
  OR: [
    { draftFile: null },
    { draftFile: { message: { direction: 'OUTBOUND', status: { in: ['SENT', 'DELIVERED', 'READ'] }, NOT: withdrawnWa } } },
  ],
};
export async function allowedWaFiles(
  customerId: string,
  tx: Tx = db,
  options: { includeDrafts?: boolean } = {},
): Promise<Prisma.MediaAssetWhereInput> {
  const blocked = await revokedWaMessages(tx);
  const path = '/api/whatsapp/media/';
  const rows = await tx.whatsAppMessage.findMany({
    where: { customerId, mediaUrl: { startsWith: path }, OR: [withdrawnWa, ...(blocked ? [blocked] : [])] },
    select: { mediaUrl: true },
  });
  const ids = rows.flatMap((r) => (r.mediaUrl ? [r.mediaUrl.slice(path.length)] : []));
  return {
    ...(options.includeDrafts ? {} : sharedWaFiles),
    ...(ids.length ? { id: { notIn: ids } } : {}),
  };
}
