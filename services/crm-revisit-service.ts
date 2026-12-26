import { visibleLegacyTaskSource } from './wa-legacy-visibility';
import { allowedWaMessages } from './wa-visibility';
import type { Prisma } from '@prisma/client';
import { scope, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import { STALE_QUOTE_DAYS } from '@/lib/metrics';
import { revisitGroups, REPEAT_DAYS, type RevisitKey, type RevisitItem } from '@/lib/sales-revisit';
import { socialThreadScope } from './social-policy';
import { quoteResults } from './crm-quote-result-service';

export async function lastSocial(user: Actor, ids: string[], inboundOnly = false) {
  const byCustomer = new Map<string, Date>();
  if (!ids.length) return byCustomer;
  const rows = await db.socialThread.findMany({
    where: { AND: [socialThreadScope(user), { visitor: { customerId: { in: ids } }, deletedAt: null, ignoredAt: null }] },
    select: {
      visitor: { select: { customerId: true } },
      messages: {
        where: { deletedAt: null, ...(inboundOnly ? { direction: 'INBOUND' } : {}) },
        orderBy: { sentAt: 'desc' },
        take: 1,
        select: { sentAt: true },
      },
    },
  });
  for (const t of rows) {
    const id = t.visitor.customerId,
      when = t.messages[0]?.sentAt;
    if (id && when && +(byCustomer.get(id) ?? 0) < +when) byCustomer.set(id, when);
  }
  return byCustomer;
}

const days = (count: number) => count * 86_400_000;
const later = (...dates: (Date | null | undefined)[]) =>
  dates.reduce<Date | null>((a, b) => (b && (!a || +a < +b) ? b : a), null);
const stock = { name: { in: ['等待补货', '待补货', '补货提醒'] } };
const rejects = { name: { in: ['禁联', '拒绝联系', '拒绝', '退订', '不要联系'] } };

/** Only actual evidence is eligible. A reminder is never created simply by listing people.
 * Examine a bounded batch per query. Source/feedback details are only used for owned records. */
export async function revisitCandidates(user: Actor, base: Prisma.CustomerWhereInput, zone: string, now = new Date()) {
  const visible = await allowedWaMessages();
  const quoteCutoff = new Date(+now - days(STALE_QUOTE_DAYS));
  const repeatCutoff = new Date(+now - days(REPEAT_DAYS));
  const where: Prisma.CustomerWhereInput = {
    AND: [
      scope(user),
      base,
      {
        stage: { notIn: ['LOST', 'INVALID'] },
        outreachState: { not: 'STOPPED' },
        bestReplyQuality: { not: 'REJECT' },
        whatsappOptInStatus: { not: 'OPTED_OUT' },
        whatsappOptOutAt: null,
        crmChannels: { none: { blocked: true } },
        tagLinks: { none: { tag: rejects } },
        tasks: {
          none: {
            AND: await visibleLegacyTaskSource(),
            deletedAt: null,
            status: { not: 'DONE' },
            type: { in: ['FOLLOW_UP', 'SAMPLE'] },
          },
        },
        OR: [
          { tagLinks: { some: { tag: stock } } },
          { quotations: { some: { status: 'SENT', sentAt: { lte: quoteCutoff } } } },
          { workflowEvents: { some: { kind: 'SAMPLE_SENT', expectedAt: { lte: now } } } },
          { orders: { some: { status: { not: 'CANCELLED' }, orderDate: { lte: repeatCutoff } } } },
          { deals: { some: { dealDate: { lte: repeatCutoff } } } },
        ],
      },
    ],
  };
  const result = new Map<string, RevisitItem>();
  let after = '';
  for (;;) {
    const rows = await db.customer.findMany({
      where: { AND: [where, after ? { id: { gt: after } } : {}] },
      orderBy: { id: 'asc' },
      take: 300,
      select: {
        id: true,
        stage: true,
        lastInboundAt: true,
        lastOutboundAt: true,
        lastFollowUpAt: true,
        nextFollowUpAt: true,
        tagLinks: { where: { tag: stock }, select: { createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
        tasks: {
          where: { source: 'PROMISE', deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { title: true },
        },
        quotations: {
          where: { status: 'SENT', sentAt: { not: null } },
          orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { id: true, status: true, quoteNumber: true, updatedAt: true, validUntil: true, sentAt: true },
        },
        workflowEvents: {
          where: { kind: 'SAMPLE_SENT' },
          orderBy: { happenedAt: 'desc' },
          take: 1,
          select: { expectedAt: true, happenedAt: true },
        },
        orders: {
          where: { status: { not: 'CANCELLED' } },
          orderBy: { orderDate: 'desc' },
          take: 1,
          select: { orderDate: true },
        },
        deals: { orderBy: { dealDate: 'desc' }, take: 1, select: { dealDate: true } },
        whatsappMessages: {
          where: { ...visible, direction: 'INBOUND' },
          orderBy: { sentAt: 'desc' },
          take: 1,
          select: { sentAt: true },
        },
      },
    });
    if (!rows.length) break;
    const [social, outcomes] = await Promise.all([
      lastSocial(
        user,
        rows.map((c) => c.id),
        true,
      ),
      quoteResults(
        rows.flatMap((c) => c.quotations),
        zone,
        now,
      ),
    ]);
    for (const c of rows) {
      const quote = c.quotations[0],
        sample = c.workflowEvents[0];
      const inbound = later(c.lastInboundAt, c.whatsappMessages[0]?.sentAt, social.get(c.id));
      const order = later(c.orders[0]?.orderDate, c.deals[0]?.dealDate);
      const last = later(inbound, c.lastOutboundAt, c.lastFollowUpAt);
      if (c.nextFollowUpAt || (last && last > quoteCutoff)) continue;
      const keep = (group: RevisitKey, at: Date, basis: string) =>
        result.set(c.id, {
          group,
          basis,
          at: at.toISOString(),
          lastPromise: c.tasks[0]?.title || '',
          action: revisitGroups[group].action,
        });
      if (c.tagLinks[0]) {
        keep('stock', c.tagLinks[0].createdAt, '人工标记等待补货');
      } else if (
        sample?.expectedAt &&
        sample.expectedAt <= now &&
        (!inbound || +inbound < +sample.happenedAt) &&
        (!order || +order < +sample.happenedAt) &&
        (!quote?.sentAt || +quote.sentAt < +sample.happenedAt)
      ) {
        keep('sample', sample.expectedAt, '样品预计签收日已过，未找到后续来信');
      } else if (
        quote?.sentAt &&
        quote.sentAt <= quoteCutoff &&
        (!inbound || +inbound < +quote.sentAt) &&
        (!order || +order < +quote.sentAt) &&
        outcomes.get(quote.id)?.state === 'SENT'
      ) {
        keep('quote', quote.sentAt, '报价 ' + quote.quoteNumber + ' 已发满 ' + STALE_QUOTE_DAYS + ' 天，无后续来信');
      } else if (order && order <= repeatCutoff && (!quote?.sentAt || quote.sentAt < order)) {
        keep('repeat', order, '最近成交已满 ' + REPEAT_DAYS + ' 天');
      }
    }
    if (rows.length < 300) break;
    after = rows.at(-1)!.id;
  }
  return result;
}
