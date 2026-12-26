import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { revokedWaMessages, withdrawnWa } from './wa-visibility';

type Tx = Prisma.TransactionClient;

/** A CRM reassignment may leave historical rows on the old customer. Prisma cannot
 * compare columns from two models in a relation filter. Read only the conflicting
 * row IDs, using the conversation and customer keys. A legacy import without either
 * room pointer is legitimate. Never treat a conflicting inbound pointer as such. */
async function detached(ids: string[] | undefined, tx: Tx): Promise<{ id: string }[]> {
  if (ids && !ids.length) return [];
  if (ids && ids.length > 5000) {
    const rows: { id: string }[] = [];
    for (let i = 0; i < ids.length; i += 5000) rows.push(...(await detached(ids.slice(i, i + 5000), tx)));
    return rows;
  }
  const bound = ids ? Prisma.sql`AND m.customerId IN (${Prisma.join(ids)})` : Prisma.empty;
  return tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT m.id FROM WhatsAppMessage m
    JOIN WhatsAppConversation r ON r.id=m.conversationId
    JOIN WhatsAppContact c ON c.id=r.contactId
    WHERE (c.customerId IS NULL OR c.customerId<>m.customerId OR c.status NOT IN ('MATCHED','MANUAL')) ${bound}
    UNION ALL
    SELECT m.id FROM CrmInbound i
    JOIN WhatsAppMessage m ON m.id=i.messageId
    LEFT JOIN WhatsAppConversation r ON r.id=i.conversationId
    LEFT JOIN WhatsAppContact c ON c.id=r.contactId
    WHERE (i.customerId<>m.customerId OR (m.conversationId IS NOT NULL AND m.conversationId<>i.conversationId)
      OR (m.conversationId IS NULL AND (c.customerId IS NULL OR c.customerId<>m.customerId OR c.status NOT IN ('MATCHED','MANUAL'))))
    ${bound}
  `);
}

/** A chat transcript may keep a sanitized withdrawal marker. It must never
 * keep messages attached to a different customer or a disconnected business. */
export async function inaccessibleWaRows(tx: Tx = db, ids?: string[]): Promise<Prisma.WhatsAppMessageWhereInput[]> {
  const [blocked, stale] = await Promise.all([revokedWaMessages(tx), detached(ids, tx)]);
  const denied: Prisma.WhatsAppMessageWhereInput[] = [];
  if (blocked) denied.push(blocked);
  if (stale.length) denied.push({ id: { in: [...new Set(stale.map((r) => r.id))] } });
  return denied;
}

export async function blockedHistoryMessages(tx: Tx = db, ids?: string[]): Promise<Prisma.WhatsAppMessageWhereInput> {
  // A cached summary, translated copy or search match must not reveal tombstones or control events.
  return { OR: [withdrawnWa, ...(await inaccessibleWaRows(tx, ids))] };
}
export async function readableHistoryMessages(tx: Tx = db, ids?: string[]): Promise<Prisma.WhatsAppMessageWhereInput> {
  return { NOT: await blockedHistoryMessages(tx, ids) };
}

/**
 * Old reply reviews, AI verdicts and outreach touches can contain text merged from
 * different accounts. The groupKey only references the first message. Do not
 * display or regenerate a mixed snapshot from an incomplete set of source rows.
 * Live conversation metrics still filter individual WhatsApp messages.
 */
export async function visibleWaHistory(tx: Tx = db): Promise<Prisma.CustomerWhereInput> {
  return { whatsappMessages: { none: await blockedHistoryMessages(tx) } };
}

export async function restrictedWaHistory(ids: string[], tx: Tx = db) {
  const restricted = new Set<string>();
  const keys = [...new Set(ids)];
  for (let start = 0; start < keys.length; start += 5000) {
    const batch = keys.slice(start, start + 5000);
    const blocked = await blockedHistoryMessages(tx, batch);
    const rows = await tx.whatsAppMessage.groupBy({
      by: ['customerId'],
      where: { customerId: { in: batch }, ...blocked },
    });
    for (const row of rows) restricted.add(row.customerId);
  }
  return restricted;
}
