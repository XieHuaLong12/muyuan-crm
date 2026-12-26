import type { CustomerDemandField, Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { HttpError, scope, type Actor } from '@/lib/auth';
import { taskScope } from '@/lib/task-scope';
import { blockedHistoryMessages, readableHistoryMessages, restrictedWaHistory } from './wa-metric-visibility';
import { businessKey } from './wa-business-service';
import { socialThreadScope } from './social-policy';

type Tx = Prisma.TransactionClient;

/** Keep imported rows with no canonical conversation. A linked room must still belong to this customer. */
export async function legacyWaRows(customerId: string, user?: Actor, tx: Tx = db): Promise<Prisma.WhatsAppMessageWhereInput> {
  return {
    customerId,
    customer: user ? scope(user) : { deletedAt: null },
    ...(await readableHistoryMessages(tx, [customerId])),
    OR: [{ conversationId: null }, { conversation: { contact: { customerId, status: { in: ['MANUAL', 'MATCHED'] } } } }],
  };
}

/** Incremental analysis stores a whole-customer cursor. A partial rebuild would overwrite the
 * original summary and permanently lose messages before that cursor if access later returned. */
export async function requireFullWaHistory(user: Actor, customerId: string, tx: Tx = db) {
  const owned = await tx.customer.count({ where: { id: customerId, ...scope(user) } });
  if (!owned) throw new HttpError(404, '客户不存在或无权访问');
  if ((await restrictedWaHistory([customerId], tx)).size)
    throw new HttpError(403, '部分来源已撤回、停用或归属有变化，暂不可使用合并分析');
}

/** Combines with role and ownership filters. This clause alone never grants access. */
export async function visibleLegacyTaskSource(tx: Tx = db): Promise<Prisma.TaskWhereInput> {
  const blocked = await blockedHistoryMessages(tx);
  return { NOT: { AND: [{ source: 'AI' }, { customer: { is: { whatsappMessages: { some: blocked } } } }] } };
}
export async function visibleLegacyTasks(user: Actor, tx: Tx = db): Promise<Prisma.TaskWhereInput> {
  return { ...taskScope(user), ...(await visibleLegacyTaskSource(tx)) };
}

/** Confirmed handovers keep private quotations. WA operation keys are SHA-256 business
 * identifiers. A social handover additionally requires live DM access to the same customer.
 * V4.1 notes have no immutable list of source ids, so suppress older notes after a withdrawal
 * on that thread. No follow-up or audit marker is deleted. */
export async function visibleLegacyFollowUps(user?: Actor, tx: Tx = db): Promise<Prisma.FollowUpWhereInput> {
  const markers = await tx.inboxOperation.findMany({
    where: { action: 'HANDOVER' },
    select: { assetId: true, threadId: true, reference: true, audience: true, createdAt: true },
  });
  if (!markers.length) return {};
  const hidden = new Set(markers.filter((m) => m.audience !== 'DM').map((m) => m.reference));
  const isWa = (m: (typeof markers)[number]) => /^[a-f0-9]{64}$/.test(m.assetId);
  const wa = markers.filter(isWa);
  const social = markers.filter((m) => !isWa(m));
  const notes = await tx.followUp.findMany({
    where: { id: { in: markers.map((m) => m.reference) } },
    select: { id: true, customerId: true },
  });
  const owners = new Map(notes.map((n) => [n.id, n.customerId]));
  if (wa.length) {
    const ids = [...new Set(wa.map((m) => m.threadId))];
    const customers = [...new Set(wa.flatMap((m) => owners.get(m.reference) || []))];
    const [policies, blocked, rooms, anchors] = await Promise.all([
      tx.inboxBusinessPolicy.findMany({ where: { mode: 'REVOKED' }, select: { key: true } }),
      blockedHistoryMessages(tx, customers),
      tx.whatsAppConversation.findMany({
        where: { id: { in: ids }, contact: { status: { in: ['MANUAL', 'MATCHED'] } } },
        select: { id: true, contact: { select: { customerId: true, provider: true, accountId: true } } },
      }),
      tx.whatsAppMessage.findMany({
        where: { id: { in: ids }, conversationId: null },
        select: { id: true, customerId: true, source: true, providerAccountId: true, waId: true },
      }),
    ]);
    const disabled = new Set(policies.map((p) => p.key));
    const byId = new Map(rooms.map((r) => [r.id, r.contact]));
    const archives = new Map(anchors.map((m) => [m.id, m]));
    const archivedKey = (m: (typeof anchors)[number]) => JSON.stringify([m.customerId, m.source, m.providerAccountId, m.waId]);
    const damaged = await tx.whatsAppMessage.findMany({
      where: {
        AND: [blocked, { OR: [{ conversationId: { in: ids } }, { conversationId: null, customerId: { in: customers } }] }],
      },
      select: {
        id: true,
        customerId: true,
        conversationId: true,
        source: true,
        providerAccountId: true,
        waId: true,
        messageType: true,
        updatedAt: true,
      },
    });
    const invalid = new Map<string, number>();
    for (const m of damaged) {
      const key = m.conversationId ?? archivedKey(m);
      invalid.set(key, Math.max(invalid.get(key) ?? 0, m.messageType === 'DELETED' ? +m.updatedAt : Infinity));
    }
    for (const m of wa) {
      const room = byId.get(m.threadId),
        old = archives.get(m.threadId);
      const asset = room
        ? businessKey(room.provider, room.accountId)
        : old
          ? businessKey(old.source, old.providerAccountId || 'archive')
          : null;
      const last = invalid.get(old ? archivedKey(old) : m.threadId);
      if (
        disabled.has(m.assetId) ||
        m.assetId !== asset ||
        (room?.customerId ?? old?.customerId) !== owners.get(m.reference) ||
        (last && last >= +m.createdAt)
      )
        hidden.add(m.reference);
    }
  }
  if (social.length) {
    const threads = user
      ? await tx.socialThread.findMany({
          where: {
            AND: [
              socialThreadScope(user),
              {
                id: { in: social.map((m) => m.threadId) },
                kind: 'DM',
                purgePending: false,
                visitor: { customerId: { not: null } },
                asset: { purgePending: false },
                messages: { some: { deletedAt: null } },
              },
            ],
          },
          select: {
            id: true,
            assetId: true,
            visitor: { select: { customerId: true } },
            messages: {
              where: { deletedAt: { not: null } },
              orderBy: { deletedAt: 'desc' },
              take: 1,
              select: { deletedAt: true },
            },
          },
        })
      : [];
    const viewed = new Map(threads.map((t) => [t.id, t]));
    for (const m of social) {
      const thread = viewed.get(m.threadId),
        withdrawn = thread?.messages[0]?.deletedAt;
      if (
        !thread ||
        thread.assetId !== m.assetId ||
        thread.visitor.customerId !== owners.get(m.reference) ||
        (withdrawn && withdrawn >= m.createdAt)
      )
        hidden.add(m.reference);
    }
  }
  return hidden.size ? { id: { notIn: [...hidden] } } : {};
}

const normalized = (s: string) => s.trim().toLowerCase().replace(/\s+/gu, ' ');

/** V3 demand rows have no message id. When a customer has inaccessible history, show a machine
 * field only if its own dated quote can be matched to a still-visible inbound. Human-entered
 * corrections remain CRM facts. Any stale quotation retained alongside them must be hidden. */
export async function visibleDemandFields(customerId: string, tx: Tx = db, all?: CustomerDemandField[]) {
  const rows = all ?? (await tx.customerDemandField.findMany({ where: { customerId } }));
  if (!rows.length || !(await restrictedWaHistory([customerId], tx)).size) return rows;
  const dates = rows.flatMap((row) => (row.evidence && row.evidenceAt ? [row.evidenceAt] : []));
  const allowed = dates.length
    ? await tx.whatsAppMessage.findMany({
        where: {
          ...(await legacyWaRows(customerId, undefined, tx)),
          direction: 'INBOUND',
          messageType: 'TEXT',
          sentAt: { in: dates },
        },
        select: { content: true, sentAt: true },
      })
    : [];
  return rows.flatMap((row) => {
    const quote = normalized(row.evidence);
    if (quote && row.evidenceAt && allowed.some((m) => +m.sentAt === +row.evidenceAt! && normalized(m.content).includes(quote)))
      return [row];
    return row.source === 'HUMAN' ? [{ ...row, evidence: '', evidenceAt: null }] : [];
  });
}
