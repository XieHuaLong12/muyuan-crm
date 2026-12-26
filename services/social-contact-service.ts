import type { Prisma } from '@prisma/client';
import { lockCustomer } from './contact-identity-service';
import { recordFirstContact, resolveRule } from './workflow-service';
import { asRecord } from './social-policy';

type Tx = Prisma.TransactionClient;
type Assignment = { assetId: string; visitorId: string; customerId: string; threadId: string; actorId: string };

/** Save precisely the automated tasks changed by this identity. Manual follow-ups are never marked complete. */
export async function settleSocialFirstContact(tx: Tx, link: Assignment, sent?: { at: Date; messageId: string }) {
  await lockCustomer(tx, link.customerId);
  const customer = await tx.customer.findFirst({
    where: { id: link.customerId, deletedAt: null },
    select: { firstContactAt: true, firstContactBy: true },
  });
  if (!customer) return;
  const prefix = 'first-contact:' + link.customerId + ':';
  const open = await tx.task.findMany({
    where: { customerId: link.customerId, automationKey: { startsWith: prefix }, status: { not: 'DONE' }, deletedAt: null },
    select: { id: true, status: true, reminders: { where: { status: 'PENDING' }, select: { id: true } } },
  });
  if (sent) await recordFirstContact(tx, link.customerId, sent.at, link.actorId);
  else if (open.length) await resolveRule(tx, link.customerId, prefix);
  if (!sent && !open.length) return;
  const changed = open.length
    ? await tx.task.findMany({
        where: { id: { in: open.map((t) => t.id) }, status: 'DONE' },
        select: { id: true, updatedAt: true },
      })
    : [];
  const tasks = changed.flatMap((t) => {
    const source = open.find((o) => o.id === t.id);
    return source
      ? [{ id: t.id, status: source.status, at: t.updatedAt.toISOString(), reminders: source.reminders.map((r) => r.id) }]
      : [];
  });
  await tx.socialAudit.create({
    data: {
      ...link,
      kind: sent ? 'FIRST_CONTACT' : 'HOLD_FIRST_CONTACT',
      reason: sent ? '按已核实的私信记录联系' : '已转入私信待回复',
      evidence: {
        at: sent?.at.toISOString() ?? null,
        messageId: sent?.messageId ?? null,
        priorAt: customer.firstContactAt?.toISOString() ?? null,
        priorActor: customer.firstContactBy,
        tasks,
      },
    },
  });
}

/** Caller already locked the customer. Revert only a fact this visitor supplied, keeping later independent evidence. */
export async function undoSocialFirstContact(tx: Tx, visitorId: string, customerId: string) {
  const user = await tx.customer.findUniqueOrThrow({
    where: { id: customerId },
    select: {
      firstContactAt: true,
      firstContactBy: true,
      manualContactAt: true,
      contactedAt: true,
      lastOutboundAt: true,
      lastFollowUpAt: true,
      stage: true,
      ownerId: true,
      historyState: true,
      firstContactDueAt: true,
    },
  });
  const entries = await tx.socialAudit.findMany({
    where: {
      customerId,
      kind: { in: ['FIRST_CONTACT', 'HOLD_FIRST_CONTACT'] },
    },
    select: { visitorId: true, actorId: true, evidence: true },
    orderBy: { createdAt: 'desc' },
  });
  const affected = entries.filter((x) => x.visitorId === visitorId);
  const anchor = affected.find(
    (x) =>
      user.firstContactAt && x.actorId === user.firstContactBy && asRecord(x.evidence).at === user.firstContactAt.toISOString(),
  );
  if (user.firstContactAt && !anchor) return;
  if (anchor) {
    const previous = asRecord(anchor.evidence);
    const [whatsapp, social, followup, quote] = await Promise.all([
      tx.whatsAppMessage.findFirst({
        where: { customerId, direction: 'OUTBOUND', countsContact: { not: false }, confirmedAt: { not: null }, failedAt: null },
        orderBy: { sentAt: 'asc' },
        select: { sentAt: true, sentById: true },
      }),
      tx.socialMessage.findFirst({
        where: {
          thread: { visitor: { customerId, id: { not: visitorId } } },
          direction: 'OUTBOUND',
          countsContact: true,
          deletedAt: null,
        },
        orderBy: { sentAt: 'asc' },
        select: { id: true, sentAt: true },
      }),
      tx.followUp.findFirst({
        where: { customerId },
        orderBy: { followUpAt: 'asc' },
        select: { followUpAt: true, createdBy: true },
      }),
      tx.quotation.findFirst({
        where: { customerId, sentAt: { not: null } },
        orderBy: { sentAt: 'asc' },
        select: { sentAt: true, createdBy: true },
      }),
    ]);
    const otherEntries = entries.find((x) => social && asRecord(x.evidence).messageId === social.id);
    const alternatives = [
      { at: whatsapp?.sentAt, actor: whatsapp?.sentById },
      { at: social?.sentAt, actor: otherEntries?.actorId },
      { at: followup?.followUpAt, actor: followup?.createdBy },
      { at: quote?.sentAt, actor: quote?.createdBy },
      ...[user.manualContactAt, user.contactedAt, user.lastOutboundAt, user.lastFollowUpAt].map((at) => ({ at, actor: null })),
    ];
    if (typeof previous.priorAt === 'string' && !entries.some((x) => asRecord(x.evidence).at === previous.priorAt)) {
      alternatives.push({
        at: new Date(previous.priorAt),
        actor: typeof previous.priorActor === 'string' ? previous.priorActor : null,
      });
    }
    const earliest = alternatives.filter((x) => x.at).sort((a, b) => +a.at! - +b.at!)[0];
    const changed = await tx.customer.updateMany({
      where: { id: customerId, firstContactAt: user.firstContactAt, firstContactBy: user.firstContactBy },
      data: { firstContactAt: earliest?.at ?? null, firstContactBy: earliest?.actor ?? null },
    });
    if (!changed.count || earliest) return;
  }
  if (
    user.historyState ||
    !user.firstContactDueAt ||
    user.manualContactAt ||
    user.contactedAt ||
    user.lastOutboundAt ||
    user.lastFollowUpAt ||
    ['LOST', 'INVALID', 'PAUSED', 'WON'].includes(user.stage)
  )
    return;
  if (
    (await tx.socialThread.count({
      where: { kind: 'DM', visitor: { customerId, id: { not: visitorId } }, pendingSince: { not: null }, deletedAt: null },
    })) ||
    (await tx.crmInbound.count({ where: { customerId, answeredBy: null } }))
  )
    return;
  for (const row of affected) {
    const tasks = asRecord(row.evidence).tasks;
    if (!Array.isArray(tasks)) continue;
    for (const raw of tasks) {
      const t = asRecord(raw);
      if (typeof t.id !== 'string' || typeof t.at !== 'string' || typeof t.status !== 'string') continue;
      const restored = await tx.task.updateMany({
        where: {
          id: t.id,
          customerId,
          createdBy: user.ownerId,
          deletedAt: null,
          status: 'DONE',
          automationKey: { startsWith: 'first-contact:' + customerId + ':' },
          updatedAt: new Date(t.at),
        },
        data: { status: t.status, completedAt: null },
      });
      if (restored.count && Array.isArray(t.reminders))
        await tx.reminder.updateMany({
          where: {
            taskId: t.id,
            id: { in: t.reminders.filter((id): id is string => typeof id === 'string') },
            status: 'DISMISSED',
          },
          data: { status: 'PENDING' },
        });
      if (restored.count) return;
    }
  }
}
