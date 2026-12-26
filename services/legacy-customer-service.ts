import type { Prisma, Customer } from '@prisma/client';
import { scope, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import { socialEvidence } from './crm-touch-service';
import { socialThreadScope } from './social-policy';
import { legacyWaRows, visibleLegacyFollowUps } from './wa-legacy-visibility';
import { restrictedWaHistory } from './wa-metric-visibility';

type Tx = Prisma.TransactionClient;

/** The legacy columns are customer-wide snapshots. Removing the inaccessible
 * message rows alone leaves their evidence in summaries, risk and contact dates. */
export async function customerRedactions(user: Actor, ids: string[], tx: Tx = db) {
  const hidden = new Set<string>();
  if (ids.length) {
    const [restricted, social] = await Promise.all([
      restrictedWaHistory(ids, tx),
      tx.socialVisitor.findMany({
        where: { customerId: { in: ids }, threads: { none: socialThreadScope(user) } },
        select: { customerId: true },
        distinct: ['customerId'],
      }),
    ]);
    for (const id of restricted) hidden.add(id);
    for (const row of social) if (row.customerId) hidden.add(row.customerId);
  }
  return hidden;
}

export function legacyCustomerView<T extends Customer>(row: T, restricted: Set<string>): T {
  const safe = { ...row, whatsappOptInEvidence: null, manualFields: null };
  if (!restricted.has(row.id)) return safe;
  return {
    ...safe,
    aiScore: 0,
    aiPriority: 'UNRANKED',
    aiIntent: 'UNKNOWN',
    aiSummary: '',
    aiReason: '',
    aiRisk: '',
    aiNextAction: '',
    aiLastAnalyzedAt: null,
    outreachState: '',
    outreachNext: '',
    outreachDueAt: null,
    replyScriptCode: '',
    bestReplyQuality: '',
    firstReplyAt: null,
    lastWhatsAppAt: null,
    lastInboundAt: null,
    lastOutboundAt: null,
    lastContactAt: null,
    firstContactAt: null,
    firstContactBy: null,
    contactedAt: null,
    waId: null,
    avatarUrl: null,
    sourceDetail: ['FACEBOOK', 'INSTAGRAM', 'WHATSAPP', 'META_CLICK_TO_WHATSAPP'].includes(row.source) ? '' : row.sourceDetail,
    leadGradeReason: row.leadGradeSource === 'AI' ? '' : row.leadGradeReason,
  };
}

/** Scope the ad name and id predicates used by both customer search and CSV
 * export. CTWA attribution is keyed by provider/account/source message. */
export async function visibleLegacyLeads(user: Actor, ids?: string[], tx: Tx = db) {
  return (await socialEvidence(user, ids, tx)).leads;
}

/** The API and old server-rendered workspace share this projection. Only
 * administrators get a message excerpt, never the raw webhook or credentials. */
export async function legacyCustomerDetail(id: string, user: Actor, withMessages = false) {
  const [followUps, allowed, restricted] = await Promise.all([
    visibleLegacyFollowUps(user),
    legacyWaRows(id, user),
    customerRedactions(user, [id]),
  ]);
  const partial = restricted.has(id);
  const customer = await db.customer.findFirst({
    where: { id, ...scope(user) },
    include: {
      owner: { select: { name: true } },
      deals: { orderBy: { dealDate: 'desc' }, include: { order: { select: { id: true, orderNo: true, status: true } } } },
      followUps: { where: followUps, orderBy: { followUpAt: 'desc' } },
      stageHistory: {
        orderBy: { changedAt: 'desc' },
        select: {
          id: true,
          fromStage: true,
          toStage: true,
          changedAt: true,
          changedBy: true,
          note: !partial,
        },
      },
      // The original form answers are part of the customer record. Omit file
      // hashes, provider lead ids and the event key from this presentation.
      submissions: {
        orderBy: { ordinal: 'desc' },
        select: {
          id: true,
          ordinal: true,
          occurredAt: true,
          values: true,
          raw: true,
          filename: true,
          createdAt: true,
          translationPending: true,
        },
      },
      whatsappMessages:
        withMessages && user.role === 'ADMIN'
          ? {
              where: allowed,
              orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
              take: 50,
              select: {
                id: true,
                direction: true,
                content: true,
                messageType: true,
                status: true,
                sentAt: true,
                deliveredAt: true,
                readAt: true,
                fileName: true,
                mimeType: true,
              },
            }
          : false,
      intelligence: partial
        ? false
        : {
            select: {
              id: true,
              customerId: true,
              score: true,
              priority: true,
              intent: true,
              customerType: true,
              productsJson: true,
              quantity: true,
              currentNeed: true,
              mainObjection: true,
              suggestedStage: true,
              nextAction: true,
              reason: true,
              risk: true,
              confidence: true,
              lastMessageAt: true,
              analyzedAt: true,
              updatedAt: true,
            },
          },
    },
  });
  if (!customer) return null;
  const safe = legacyCustomerView(customer, restricted);
  return partial ? { ...safe, intelligence: null } : safe;
}
