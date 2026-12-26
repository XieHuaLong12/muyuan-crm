import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';

export type WaitingRoom = {
  customerId: string;
  conversationId?: string;
  archive?: string;
  account?: string;
  social?: {
    id:string; kind:'DM'|'COMMENT'; platform:'FACEBOOK'|'INSTAGRAM'; assetName:string;
    brand:string; href:string; category:string; gapSince:Date|null;
  };
  since: Date;
  incoming: number;
  historical: number;
};

type RoomRecord = {
  customerId: string;
  conversationId: string | null;
  firstAt: Date;
  archive: string;
  account: string|null;
  incoming: bigint;
  historical: bigint;
};

export type ReplySnapshot = Map<string, WaitingRoom[]>;

/**
 * Read the same queue for the CRM, chat, alerts and workbench without registering old
 * traffic or creating tasks. The receipt ledger is authoritative per message, not per
 * customer. A receipt in another conversation must never hide an older waiting room.
 * For pre-ledger messages only, use confirmed replies in that room. Where there is no
 * room key, match provider + account + peer, never a guessed destination.
 */
export async function pendingReplies(base: Prisma.CustomerWhereInput): Promise<ReplySnapshot> {
  const candidates = await db.customer.findMany({
    where: { AND: [base, { deletedAt: null, whatsappMessages: { some: { direction: 'INBOUND' } } }] },
    select: { id: true },
  });
  const result: ReplySnapshot = new Map();
  // Only request message aggregates for the scoped customer IDs. Never retrieve chat text.
  for (let offset = 0; offset < candidates.length; offset += 500) {
    const ids = candidates.slice(offset, offset + 500).map((c) => c.id);
    // The ledger can restrict older imported rows, but it cannot turn an
    // unbound import into a sendable conversation. Use the same grouping and
    // owner checks as the inbox, including after a contact moves customers.
    const rooms = await db.$queryRaw<RoomRecord[]>`
      SELECT wi.customerId, wi.conversationId AS conversationId,
             MIN(COALESCE(ci.receivedAt, wi.sentAt)) AS firstAt, MIN(wi.providerAccountId) AS account, MIN(wi.id) AS archive,
             COUNT(*) AS incoming, COUNT(*) - COUNT(ci.messageId) AS historical
      FROM WhatsAppMessage wi
      LEFT JOIN CrmInbound ci ON ci.messageId = wi.id
      LEFT JOIN WhatsAppConversation room ON room.id=COALESCE(ci.conversationId,wi.conversationId)
      LEFT JOIN WhatsAppContact peer ON peer.id=room.contactId
      WHERE NOT EXISTS (SELECT 1 FROM InboxBusinessPolicy blockWa
        WHERE blockWa.mode='REVOKED' AND (
         (blockWa.provider=wi.source AND blockWa.accountId=wi.providerAccountId)
         OR (blockWa.provider=peer.provider AND blockWa.accountId=peer.accountId)
        ))
        AND wi.customerId IN (${Prisma.join(ids)}) AND wi.direction = 'INBOUND'
        AND (ci.messageId IS NULL OR wi.conversationId IS NULL OR ci.conversationId=wi.conversationId)
        AND ((wi.conversationId IS NULL AND ci.messageId IS NULL)
             OR (peer.customerId=wi.customerId AND peer.status IN ('MATCHED','MANUAL')))
        AND wi.messageType NOT IN ('DELETED','REVOKED','EDIT','REVOKE') AND wi.status NOT IN ('DELETED','REVOKED')
        AND (
          (ci.messageId IS NOT NULL AND ci.customerId = wi.customerId AND ci.answeredBy IS NULL)
          OR (ci.messageId IS NULL AND NOT EXISTS (
            SELECT 1 FROM WhatsAppMessage wo
            WHERE wo.customerId = wi.customerId AND wo.direction = 'OUTBOUND'
              AND wo.messageType NOT IN ('EDIT','REVOKE') AND wo.status IN ('SENT', 'DELIVERED', 'READ') AND COALESCE(wo.countsReply, 1) = 1
              AND wo.sentAt > wi.sentAt
              AND (
                (wi.conversationId IS NOT NULL AND wo.conversationId = wi.conversationId)
                OR (wi.conversationId IS NULL AND wo.source = wi.source
                    AND wo.providerAccountId <=> wi.providerAccountId AND wo.waId = wi.waId
                    AND (wo.conversationId IS NULL OR (wi.waId <> '' AND wi.providerAccountId IS NOT NULL)))
              )
          ))
        )
      GROUP BY wi.customerId, wi.conversationId,
        IF(wi.conversationId IS NULL, wi.source, NULL),
        IF(wi.conversationId IS NULL, wi.providerAccountId, NULL),
        IF(wi.conversationId IS NULL, wi.waId, NULL)
      ORDER BY firstAt ASC, wi.customerId ASC, wi.conversationId ASC
    `;
    for (const row of rooms) {
      const list = result.get(row.customerId) ?? [];
      list.push({
        customerId: row.customerId,
        conversationId: row.conversationId ?? undefined,
        ...(!row.conversationId ? {archive:row.archive} : {}),
        since: row.firstAt,
        account: row.account ? (row.account.length > 5 ? '••••'+row.account.slice(-4) : row.account) : undefined,
        incoming: Number(row.incoming),
        historical: Number(row.historical),
      });
      result.set(row.customerId, list);
    }
  }
  return result;
}
