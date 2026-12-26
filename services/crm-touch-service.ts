import { Prisma } from '@prisma/client';
import { scope, type Actor } from '@/lib/auth';
import { identityKey } from '@/lib/contact-identity';
import { db } from '@/lib/db';
import { asRecord, socialThreadScope } from './social-policy';

/** A CTWA source may be referenced on a customer, in a social thread or on an ad.
 * Apply the same exclusion to those paths and to CSV. Keep the frozen attribution ledger
 * unchanged. A missing original account is not permission to infer a different number. */
async function restrictedClickKeys(user: Actor | undefined, ids: string[] | undefined, tx: Prisma.TransactionClient) {
  const hidden = new Set<string>();
  for (let start = 0; start < (ids?.length ?? 1); start += 1000) {
    const rows = await tx.$queryRaw<{ provider: string; accountId: string; externalId: string }[]>(Prisma.sql`
      SELECT DISTINCT m.source AS provider,COALESCE(m.providerAccountId,w.accountId) AS accountId,m.sourceMessageId AS externalId
      FROM WhatsAppMessage m
      JOIN Customer c ON c.id=m.customerId AND c.deletedAt IS NULL
      LEFT JOIN CrmInbound i ON i.messageId=m.id
      LEFT JOIN WhatsAppConversation r ON r.id=COALESCE(m.conversationId,i.conversationId)
      LEFT JOIN WhatsAppContact w ON w.id=r.contactId
      LEFT JOIN InboxBusinessPolicy p ON p.accountId=m.providerAccountId AND p.provider=m.source
      LEFT JOIN InboxBusinessPolicy q ON q.accountId=w.accountId AND q.provider=w.provider
      WHERE m.direction='INBOUND' AND m.sourceMessageId IS NOT NULL
        AND COALESCE(m.providerAccountId,w.accountId) IS NOT NULL
        AND (p.mode='REVOKED' OR q.mode='REVOKED' OR m.messageType IN ('DELETED','REVOKED')
          OR i.customerId<>m.customerId OR i.conversationId<>m.conversationId
          OR (COALESCE(m.conversationId,i.conversationId) IS NOT NULL AND (w.customerId IS NULL OR w.customerId<>c.id OR w.status NOT IN ('MANUAL','MATCHED'))))
        AND EXISTS (SELECT 1 FROM CustomerLeadAttribution l WHERE l.customerId=c.id AND l.source='CTWA')
        ${user && user.role !== 'ADMIN' ? Prisma.sql`AND c.ownerId=${user.id}` : Prisma.empty}
        ${ids ? Prisma.sql`AND c.id IN (${Prisma.join(ids.slice(start, start + 1000))})` : Prisma.empty}
    `);
    for (const row of rows) hidden.add('ctwa:' + identityKey(row.provider, row.accountId, row.externalId));
  }
  return hidden;
}

/** A link from a public comment is not proof of access to the underlying DM.
 * Reconstruct each SOCIAL source from the stored local reference and the same
 * immutable key used by attachInquiry. Optional references map to the local message
 * that established the touch. Do not serialize those references or external IDs. */
export async function visibleInquiryOwners(
  user: Actor,
  inquiryIds: string[],
  tx: Prisma.TransactionClient = db,
  references?: Map<string, string>,
) {
  const owners = new Map<string, string>();
  const ids = [...new Set(inquiryIds)];
  for (let start = 0; start < ids.length; start += 2000) {
    const leads = await tx.customerLeadAttribution.findMany({
      where: { id: { in: ids.slice(start, start + 2000) }, customer: scope(user), status: 'MATCHED' },
      select: { id: true, source: true, customerId: true, leadKey: true, answers: true },
    });
    const clickKeys = await restrictedClickKeys(
      user,
      [
        ...new Set(
          leads.flatMap((l) => (l.customerId && (l.source === 'CTWA' || l.leadKey.startsWith('ctwa:')) ? [l.customerId] : [])),
        ),
      ],
      tx,
    );
    const sources = leads.flatMap((lead) => {
      if (!lead.customerId || clickKeys.has(lead.leadKey)) return [];
      if (lead.source !== 'SOCIAL' && !lead.leadKey.startsWith('social:')) {
        owners.set(lead.id, lead.customerId);
        return [];
      }
      const { reference, interaction } = asRecord(lead.answers);
      if (
        lead.source !== 'SOCIAL' ||
        typeof reference !== 'string' ||
        !reference ||
        reference.length > 191 ||
        (interaction !== 'COMMENT' && interaction !== 'DM')
      )
        return [];
      return [{ id: lead.id, customerId: lead.customerId, leadKey: lead.leadKey, reference, interaction }];
    });
    if (!sources.length) continue;
    const messages = await tx.socialMessage.findMany({
      where: {
        id: { in: sources.map((s) => s.reference) },
        direction: 'INBOUND',
        deletedAt: null,
        thread: { AND: [socialThreadScope(user), { purgePending: false, asset: { purgePending: false } }] },
      },
      select: {
        id: true,
        threadId: true,
        thread: { select: { kind: true, assetId: true, visitor: { select: { customerId: true, assetId: true } } } },
      },
    });
    const refs = new Map(messages.map((m) => [m.id, m]));
    for (const s of sources) {
      const m = refs.get(s.reference);
      if (
        !m ||
        m.thread.kind !== s.interaction ||
        m.thread.visitor.customerId !== s.customerId ||
        m.thread.visitor.assetId !== m.thread.assetId ||
        s.leadKey !== 'social:' + identityKey(m.thread.assetId, m.threadId, m.id)
      )
        continue;
      owners.set(s.id, s.customerId);
      references?.set(s.id, m.id);
    }
  }
  return owners;
}

/**
 * Social contact labels and linked ads are backed by restricted assets. Customer
 * ownership by itself does not grant access to the asset. The link keys are read
 * from *currently* visible threads, never from a cached task, audit or summary.
 */
export async function socialEvidence(user: Actor | undefined, ids?: string[], tx: Prisma.TransactionClient = db) {
  const rows =
    user && (!ids || ids.length)
      ? await tx.socialThread.findMany({
          where: { AND: [socialThreadScope(user), { visitor: { customerId: ids ? { in: ids } : { not: null } } }] },
          select: { visitor: { select: { key: true, customerId: true } }, inquiryId: true },
        })
      : [];
  const normalized = [...new Set(rows.map((t) => 'social:' + t.visitor.key))];
  const owners = user
    ? await visibleInquiryOwners(
        user,
        rows.flatMap((t) => (t.inquiryId ? [t.inquiryId] : [])),
        tx,
      )
    : new Map<string, string>();
  const inquiries = [
    ...new Set(rows.flatMap((t) => (t.inquiryId && owners.get(t.inquiryId) === t.visitor.customerId ? [t.inquiryId] : []))),
  ];
  const clickKeys = await restrictedClickKeys(user, ids, tx);
  const leads: Prisma.CustomerLeadAttributionWhereInput = {
    ...(clickKeys.size ? { leadKey: { notIn: [...clickKeys] } } : {}),
    OR: [
      { source: { not: 'SOCIAL' }, NOT: { leadKey: { startsWith: 'social:' } } },
      { source: 'SOCIAL', id: { in: inquiries } },
    ],
  };
  const channels: Prisma.CrmChannelWhereInput = {
    OR: [
      { source: { notIn: ['SOCIAL_REVIEW', 'SOCIAL_UNLINKED'] }, NOT: { normalized: { startsWith: 'social:' } } },
      { source: 'SOCIAL_REVIEW', normalized: { in: normalized } },
    ],
  };
  const contacts: Prisma.ContactIdentityWhereInput = {
    OR: [{ kind: { not: 'SOCIAL' } }, { kind: 'SOCIAL', normalized: { in: normalized }, source: 'SOCIAL_REVIEW' }],
  };
  return { leads, channels, contacts };
}
