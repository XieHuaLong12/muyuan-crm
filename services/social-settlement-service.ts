import type { Prisma, SocialAction, SocialAsset, SocialThread } from '@prisma/client';
import { policyFor } from '@/lib/crm-policy';
import { identityKey } from '@/lib/contact-identity';
import { settleSocialFirstContact } from './social-contact-service';
import { asRecord, DAY, receiptKey, resourceKey } from './social-policy';

type Tx = Prisma.TransactionClient;

/** Root comments and private conversations have independent queues. Reading never enters this path. */
export async function recomputeSocialWaiting(tx: Tx, threadId: string) {
  const thread = await tx.socialThread.findUniqueOrThrow({
    where: { id: threadId },
    include: { visitor: { select: { status: true } } },
  });
  const incoming = { threadId, direction: 'INBOUND', deletedAt: null, OR: [{ human: true }, { human: null }] };
  const first = await tx.socialMessage.findFirst({
    where: { ...incoming, answeredBy: null },
    orderBy: [{ sentAt: 'asc' }, { seq: 'asc' }],
  });
  const last = await tx.socialMessage.findFirst({ where: incoming, orderBy: [{ sentAt: 'desc' }, { seq: 'desc' }] });
  const recent = await tx.socialMessage.findFirst({
    where: { threadId, deletedAt: null },
    orderBy: [{ sentAt: 'desc' }, { seq: 'desc' }],
  });
  const pending = thread.deletedAt || thread.ignoredAt || thread.visitor.status === 'IGNORED' ? null : (first?.sentAt ?? null);
  return tx.socialThread.update({
    where: { id: threadId },
    data: {
      pendingSince: pending,
      lastInboundAt: last?.sentAt ?? null,
      lastAt: recent?.sentAt ?? thread.lastAt,
      expiresAt:
        last && (thread.kind === 'DM' || !thread.invitedAt)
          ? new Date(+last.sentAt + (thread.kind === 'DM' ? DAY : 7 * DAY))
          : null,
    },
  });
}

type Confirmed = {
  externalId: string;
  at: Date;
  text: string;
  origin: 'CRM' | 'NATIVE' | 'HISTORY';
  trusted: boolean;
  action?: SocialAction;
  replyTo?: string | null;
  human?: boolean | null;
};
/** Caller holds the asset lock. An automatic program echo cannot claim a customer's unrelated outstanding work. */
export async function confirmSocialOutbound(tx: Tx, thread: SocialThread, asset: SocialAsset, fact: Confirmed) {
  const isDm = thread.kind === 'DM';
  const key = resourceKey(asset.id, fact.externalId, isDm ? 'DM' : 'COMMENT');
  const existing = await tx.socialMessage.findUnique({ where: { key } });
  if (existing && (existing.threadId !== thread.id || existing.direction !== 'OUTBOUND' || existing.deletedAt)) return null;
  const confirmedHistory =
    existing?.origin === 'HISTORY' &&
    fact.origin === 'NATIVE' &&
    fact.trusted &&
    existing.version === 1 &&
    existing.text === fact.text &&
    !existing.countsReply &&
    !existing.countsContact;
  if (existing && !fact.action && !confirmedHistory) return existing;
  const customer = await tx.socialVisitor.findUniqueOrThrow({ where: { id: thread.visitorId }, select: { customerId: true } });
  const snapshot = asRecord(fact.action?.evidence);
  const sameCustomer = !fact.action || snapshot.customerId === customer.customerId;
  const policy = policyFor(await tx.setting.findUniqueOrThrow({ where: { id: 'system' } })).messages.manual!;
  const contact = fact.trusted && isDm && (typeof snapshot.contact === 'boolean' ? snapshot.contact : policy.contact);
  const reply = fact.trusted && (!isDm || (typeof snapshot.reply === 'boolean' ? snapshot.reply : policy.reply));
  const saved = await tx.socialMessage.upsert({
    where: { key },
    create: {
      threadId: thread.id,
      key,
      externalId: fact.externalId,
      direction: 'OUTBOUND',
      origin: fact.origin,
      text: fact.text,
      human: fact.human === undefined ? fact.trusted : fact.human,
      status: 'SENT',
      sentAt: fact.at,
      changedAt: fact.at,
      countsContact: contact,
      countsReply: reply,
      replyTo: fact.replyTo ?? null,
    },
    update: {
      countsContact: contact,
      countsReply: reply,
      origin: fact.origin,
      human: fact.human ?? fact.trusted,
      ...(confirmedHistory ? { sentAt: fact.at, changedAt: fact.at } : {}),
    },
  });
  if (reply) {
    // Native proof has an actual timestamp. CRM proof is deliberately bounded by a pre-dispatch local sequence.
    const revisions = Array.isArray(snapshot.revisions)
      ? snapshot.revisions.flatMap((raw) => {
          const row = asRecord(raw);
          return typeof row.seq === 'number' && typeof row.version === 'number' ? [{ seq: row.seq, version: row.version }] : [];
        })
      : [];
    // An edit during dispatch changes a revision without changing seq. Keep that version waiting for a human.
    const coverage: Prisma.SocialMessageWhereInput = fact.action
      ? { seq: { lte: fact.action.coversThrough ?? 0 }, OR: [{ version: 1 }, ...revisions] }
      : { sentAt: { lte: fact.at }, changedAt: { lte: fact.at } };
    await tx.socialMessage.updateMany({
      where: { threadId: thread.id, direction: 'INBOUND', deletedAt: null, answeredBy: null, ...coverage },
      data: { answeredBy: saved.id },
    });
  }
  if (customer.customerId && contact && sameCustomer) {
    await settleSocialFirstContact(
      tx,
      {
        assetId: asset.id,
        threadId: thread.id,
        visitorId: thread.visitorId,
        customerId: customer.customerId,
        actorId: fact.action?.actorId || 'SOCIAL_NATIVE',
      },
      { at: fact.at, messageId: saved.id },
    );
  }
  await tx.socialThread.update({
    where: { id: thread.id },
    data: {
      version: { increment: 1 },
      ...(reply && (!thread.handledAt || fact.at < thread.handledAt) ? { handledAt: fact.at } : {}),
    },
  });
  await recomputeSocialWaiting(tx, thread.id);
  return saved;
}

/** Store evidence of an invitation separately. No first contact, public handling, or implicit DM permission. */
export async function confirmSocialAction(
  tx: Tx,
  action: SocialAction,
  asset: SocialAsset,
  externalId: string,
  at: Date,
  recipientId?: string,
) {
  const thread = await tx.socialThread.findUniqueOrThrow({ where: { id: action.threadId } });
  if (action.status === 'SENT') return action;
  const prior = asRecord(action.evidence);
  const recipient = recipientId ? identityKey('social-invite-recipient', asset.id, recipientId) : null;
  const evidence = asRecord(asset.evidence);
  await tx.socialAsset.update({
    where: { id: asset.id },
    data: {
      evidence: {
        ...evidence,
        sent: { ...asRecord(evidence.sent), [action.kind]: at.toISOString() },
      } as Prisma.InputJsonValue,
    },
  });
  const saved = await tx.socialAction.update({
    where: { id: action.id },
    data: {
      status: 'SENT',
      reason: '',
      externalId,
      sentAt: at,
      receiptKey: receiptKey(asset.id, externalId),
      ...(recipient ? { evidence: { ...prior, recipient } as Prisma.InputJsonValue } : {}),
    },
  });
  if (action.kind === 'INVITE') {
    await tx.socialThread.update({
      where: { id: thread.id },
      data: { invitedAt: at, invitationEligible: false, expiresAt: null, version: { increment: 1 } },
    });
    const matched = await tx.socialMessage.findFirst({
      where: {
        thread: { assetId: asset.id, kind: 'DM' },
        direction: 'INBOUND',
        human: true,
        deletedAt: null,
        sentAt: { gte: at },
        replyTo: externalId,
      },
      orderBy: { sentAt: 'asc' },
      include: { thread: { include: { visitor: true } } },
    });
    if (matched) await matchSocialReturn(tx, asset, matched.thread, matched);
  } else if (action.kind === 'PUBLIC' || action.kind === 'DM') {
    await confirmSocialOutbound(tx, thread, asset, {
      externalId,
      at,
      text: action.text || '',
      origin: 'CRM',
      trusted: true,
      action,
      replyTo: action.kind === 'PUBLIC' ? thread.externalId : null,
    });
  }
  return saved;
}

/** The same name, a nearby timestamp, or even the same person are not enough to credit a return. */
export async function matchSocialReturn(
  tx: Tx,
  asset: SocialAsset,
  thread: SocialThread & { visitor: { externalId: string } },
  message: { id: string; replyTo: string | null; sentAt: Date; human: boolean | null },
) {
  if (!message.replyTo || message.human !== true || thread.kind !== 'DM') return;
  const invite = await tx.socialAction.findUnique({
    where: { receiptKey: receiptKey(asset.id, message.replyTo) },
    include: { thread: true },
  });
  if (
    !invite ||
    invite.assetId !== asset.id ||
    invite.kind !== 'INVITE' ||
    invite.status !== 'SENT' ||
    !invite.sentAt ||
    message.sentAt < invite.sentAt ||
    invite.returnMessageId ||
    invite.thread.deletedAt
  )
    return;
  const target = asRecord(invite.evidence).recipient;
  if (
    target
      ? target !== identityKey('social-invite-recipient', asset.id, thread.visitor.externalId)
      : thread.visitorId !== invite.thread.visitorId
  )
    return;
  await tx.socialAction.updateMany({
    where: { id: invite.id, returnMessageId: null },
    data: {
      returnAt: message.sentAt,
      returnThreadId: thread.id,
      returnMessageId: message.id,
    },
  });
  await tx.socialThread.update({ where: { id: thread.id }, data: { source: 'INVITE' } });
}
