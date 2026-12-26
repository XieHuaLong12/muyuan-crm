import { allowedWaMessages } from './wa-visibility';
import { readableHistoryMessages, visibleWaHistory } from './wa-metric-visibility';
import { socialEvidence } from './crm-touch-service';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { requireAdmin, scope, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import { buyerEvidenceSelect, confirmedBuyer } from '@/lib/analytics-buyer';
import { analysisPeriod, addDays } from '@/lib/analytics-period';
import { localDate } from '@/lib/time';
import { QUALIFIED } from '@/lib/metrics';
import { TERMINAL_STAGES } from '@/lib/constants';
import { contactTurns, type ContactOptions, type ContactRoom, type Platform } from '@/lib/contact-turns';
import { contactFilters, aggregateContacts, type ContactPerson, type Fact } from '@/lib/contact-report';
import { readConfig } from '@/lib/outreach';
import { confirmedZone } from '@/lib/sales-window';
import { policyFor } from '@/lib/crm-policy';
import { socialThreadScope } from './social-inbox-service';
import { socialHref } from './social-policy';
import { authorizedReplies, describeRoom } from './crm-queue-service';

const customerFields = {
  id: true,
  name: true,
  contactTimezone: true,
  country: true,
  countryCode: true,
  city: true,
  leadGrade: true,
  stage: true,
  inquiryAt: true,
  manualContactAt: true,
  ownerId: true,
  pendingAssignment: true,
  owner: { select: { name: true } },
  ...buyerEvidenceSelect,
  intelligence: { select: { humanOverrides: true } },
} as const;

export function assetGaps(asset: { evidence: unknown; gapSince: Date | null }, now: Date, kind: 'DM' | 'COMMENT' = 'DM') {
  const evidence = asset.evidence as { gaps?: unknown; readGaps?: Record<string, unknown> } | null;
  const raw = evidence?.gaps;
  const gaps: { from: Date; to: Date }[] = [];
  if (Array.isArray(raw))
    for (const gap of raw) {
      if (gap?.kind && gap.kind !== kind) continue;
      const from = new Date(gap?.from),
        to = new Date(gap?.to);
      if (Number.isFinite(+from) && Number.isFinite(+to) && from < to) gaps.push({ from, to });
    }
  const open = evidence?.readGaps?.[kind];
  if (typeof open === 'string' && Number.isFinite(Date.parse(open))) gaps.push({ from: new Date(open), to: now });
  if (asset.gapSince) gaps.push({ from: asset.gapSince, to: now });
  return gaps;
}

export async function loadContactEvents(
  user: Actor, ids: string[], now: Date, report?: { since: Date; restricted: Set<string> },
) {
  // A report page only needs contacts after acquisition. Keep mixed-history reviews
  // out of the batch, and discard detached WA messages as well as withdrawn rows.
  const [allowed, history] = await Promise.all([
    report ? readableHistoryMessages(db, ids) : allowedWaMessages(),
    report ? { id: { notIn: [...report.restricted] } } : visibleWaHistory(),
  ]);
  const dates = { ...(report ? { gte: report.since } : {}), lte: now };
  const [wa, reviews, social, forms] = await Promise.all([
    db.whatsAppMessage.findMany({
      where: { ...allowed, customerId: { in: ids }, sentAt: dates, direction: { in: ['INBOUND', 'OUTBOUND'] } },
      select: {
        id: true,
        customerId: true,
        sentAt: true,
        direction: true,
        content: true,
        messageType: true,
        requestId: true,
        sentById: true,
        countsContact: true,
        countsReply: true,
        status: true,
        waMessageId: true,
        providerMessageId: true,
        conversationId: true,
        providerAccountId: true,
        source: true,
        waId: true,
        inboundItem: { select: { answeredBy: true, conversationId: true } },
      },
      orderBy: [{ customerId: 'asc' }, { sentAt: 'asc' }, { id: 'asc' }],
    }),
    db.outreachReply.findMany({
      where: { customerId: { in: ids }, customer: history, receivedAt: dates },
      select: { groupKey: true, quality: true, judgeStatus: true, judgedBy: true, needsHuman: true, humanEdited: true },
    }),
    db.socialThread.findMany({
      where: { AND: [socialThreadScope(user), { visitor: { customerId: { in: ids } }, category: { not: 'SPAM' } }] },
      select: {
        id: true,
        kind: true,
        visitor: { select: { customerId: true } },
        asset: { select: { platform: true, name: true, gapSince: true, evidence: true } },
        messages: {
          where: { deletedAt: null, sentAt: dates },
          select: {
            id: true,
            externalId: true,
            origin: true,
            direction: true,
            sentAt: true,
            human: true,
            status: true,
            countsReply: true,
            countsContact: true,
            answeredBy: true,
          },
          orderBy: [{ sentAt: 'asc' }, { seq: 'asc' }],
        },
      },
    }),
    db.customerLeadAttribution.findMany({
      where: {
        customerId: { in: ids },
        source: { not: 'SOCIAL' },
        status: 'MATCHED',
        occurredAt: dates,
        formId: { not: null },
      },
      select: { customerId: true, occurredAt: true, platform: true, formId: true },
    }),
  ]);
  const rooms = new Map<string, Map<string, ContactRoom>>();
  const comments = new Map<string, { at: Date; platform: Platform; href: string; label: string }[]>();
  const entries = new Map<string, { at: Date; platform: Platform; href: string }[]>();
  const review = new Map(reviews.map((r) => [r.groupKey, r]));
  const get = (id: string) => {
    if (!rooms.has(id)) rooms.set(id, new Map());
    return rooms.get(id)!;
  };
  for (const m of wa) {
    const threads = get(m.customerId),
      cid = m.inboundItem?.conversationId || m.conversationId;
    const account = m.providerAccountId,
      peer = m.waId;
    const key = cid ? 'wa:' + cid : JSON.stringify([m.source, account, peer]);
    if (!threads.has(key))
      threads.set(key, {
        id: key,
        platform: 'WHATSAPP',
        href:
          '/messages?customer=' + encodeURIComponent(m.customerId) + (cid ? '&conversation=' + encodeURIComponent(cid) : ''),
        label: 'WhatsApp · ' + (account ? '••••' + account.slice(-4) : '业务号待核对'),
        messages: [],
        unpaired: !cid && (!account || !peer),
      });
    threads.get(key)!.messages.push({
      id: m.id,
      direction: m.direction === 'INBOUND' ? 'INBOUND' : 'OUTBOUND',
      sentAt: m.sentAt,
      content: m.content,
      messageType: m.messageType,
      bos: !!m.requestId,
      templateName: null,
      senderId: m.sentById,
      status: m.status,
      externalKey: m.waMessageId || m.providerMessageId,
      countsContact: m.countsContact,
      countsReply: m.countsReply,
      answeredBy: m.inboundItem?.answeredBy,
    });
  }
  for (const t of social) {
    const id = t.visitor.customerId;
    if (!id) continue;
    const href = socialHref(t.id),
      platform = t.asset.platform as Platform,
      label = t.asset.name;
    if (t.kind === 'COMMENT') {
      const original = t.messages.find((m) => m.direction === 'INBOUND' && m.human !== false);
      if (original) {
        if (!comments.has(id)) comments.set(id, []);
        comments.get(id)!.push({ at: original.sentAt, platform, href, label });
      }
      continue;
    }
    if (t.kind !== 'DM') continue;
    get(id).set('social:' + t.id, {
      id: t.id,
      platform,
      href,
      label,
      gap: assetGaps(t.asset, now),
      messages: t.messages.map((m) => ({
        id: m.id,
        externalKey: m.externalId,
        direction: m.direction === 'INBOUND' ? 'INBOUND' : 'OUTBOUND',
        sentAt: m.sentAt,
        content: '',
        messageType: 'TEXT',
        bos: m.origin === 'CRM',
        templateName: null,
        senderId: null,
        status: m.status,
        countsContact: m.countsContact,
        countsReply: m.countsReply,
        answeredBy: m.answeredBy,
        human: m.human,
      })),
    });
  }
  for (const f of forms) {
    if (!f.customerId || !f.occurredAt || !f.formId) continue;
    if (!entries.has(f.customerId)) entries.set(f.customerId, []);
    const platform = /^(instagram|ig)$/i.test(f.platform || '')
      ? 'INSTAGRAM'
      : /^(facebook|fb)$/i.test(f.platform || '')
        ? 'FACEBOOK'
        : 'MANUAL';
    entries.get(f.customerId)!.push({ at: f.occurredAt, platform, href: '/customers/' + encodeURIComponent(f.customerId) });
  }
  // Do not pass provider IDs, raw material, or asset credentials beyond this boundary.
  return (id: string) => ({
    rooms: [...get(id).values()],
    reviews: review,
    comments: comments.get(id),
    forms: entries.get(id),
  });
}

export async function contactWindowReport(user: Actor, input: unknown = {}, now = new Date()) {
  requireAdmin(user);
  const q = contactFilters.parse(input);
  const settings = await db.setting.findUniqueOrThrow({
    where: { id: 'system' },
    select: { timezone: true, crmPolicy: true, workStartHour: true, workEndHour: true, outreachConfig: true },
  });
  const { timezone } = settings;
  const period = analysisPeriod(q, timezone, now);
  const days = Math.round((Date.parse(period.to) - Date.parse(period.from)) / 86400000) + 1;
  const previous = addDays(period.from, -days);
  const policy = policyFor(settings);
  const opt: ContactOptions = {
    period: { start: localDate(previous + 'T00:00', timezone), end: period.end },
    now,
    groupMinutes: readConfig(settings.outreachConfig).groupMinutes,
    calendar: policy.reply,
    contact: policy.contact,
  };
  const adEvidence = q.adId ? (await socialEvidence(user)).leads : {};
  const where: Prisma.CustomerWhereInput = {
    AND: [
      scope(user),
      ...(q.segment === 'qualified' ? [QUALIFIED, { leadGrade: { in: ['A', 'B'] } }] : []),
      ...(q.owner === 'pool' ? [{ pendingAssignment: true }] : q.owner ? [{ ownerId: q.owner, pendingAssignment: false }] : []),
      ...(q.grade ? [{ leadGrade: q.grade }] : []),
      ...(q.country ? [{ country: q.country }] : []),
      ...(q.product ? [{ productInterest: { contains: q.product } }] : []),
      ...(q.source ? [{ source: q.source }] : []),
      ...(q.adId ? [{ leadAttributions: { some: { ...adEvidence, adId: q.adId, status: 'MATCHED' } } }] : []),
    ],
  };
  const [owners, countries, sources, queue] = await Promise.all([
    db.user.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    db.customer.groupBy({ by: ['country'], where: { ...scope(user), country: { not: '' } }, orderBy: { country: 'asc' } }),
    db.customer.groupBy({ by: ['source'], where: scope(user), orderBy: { source: 'asc' } }),
    authorizedReplies(user, where),
  ]);
  const facts: Fact[] = [];
  const exclusions = { system: 0, duplicate: 0, automation: 0, unknown: 0, unconfirmed: 0 };
  let after = '',
    customers = 0;
  for (;;) {
    const batch = await db.customer.findMany({
      where: { AND: [where, ...(after ? [{ id: { gt: after } }] : [])] },
      orderBy: { id: 'asc' },
      take: 250,
      select: customerFields,
    });
    if (!batch.length) break;
    after = batch.at(-1)!.id;
    const people = batch.filter((c) => !q.buyer || confirmedBuyer(c) === q.buyer);
    if (!people.length) continue;
    const events = await loadContactEvents(
      user,
      people.map((c) => c.id),
      now,
    );
    for (const c of people) {
      customers++;
      const person: ContactPerson = {
        id: c.id,
        name: c.name,
        country: c.country,
        grade: c.leadGrade,
        buyer: confirmedBuyer(c),
        ...confirmedZone(c),
        owner: c.pendingAssignment ? 'pool' : c.ownerId,
        ownerName: c.pendingAssignment ? '待分配' : c.owner.name,
      };
      const result = contactTurns(
        {
          ...events(c.id),
          manualAt: c.manualContactAt,
          manualHref: '/customers/' + encodeURIComponent(c.id),
          inquiryAt: c.inquiryAt,
        },
        opt,
      );
      for (const event of result.events) facts.push({ ...event, person });
      for (const key of Object.keys(exclusions) as (keyof typeof exclusions)[]) exclusions[key] += result.exclusions[key];
      const rooms = queue.get(c.id) || [];
      for (const room of rooms) {
        const meta = describeRoom(room);
        facts.push({
          mode: 'queue',
          person,
          at: room.since,
          platform: meta.platform,
          label: meta.asset,
          href: meta.href,
          age: Math.max(0, (+now - +room.since) / 60000),
          evidence: meta.kind === 'COMMENT' ? '待处理评论' : '待回复私信',
        });
      }
      const last = result.latest;
      if (last?.mode === 'outgoing' && !rooms.length && !(TERMINAL_STAGES as readonly string[]).includes(c.stage)) {
        const age = (+now - +last.at) / 60000;
        facts.push({ ...last, person, mode: age >= 72 * 60 ? 'quiet' : 'theirs', age });
      }
    }
  }
  const minSample = z.coerce.number().int().min(20).max(10000).catch(20).parse(process.env.CRM_WINDOW_MIN_SAMPLE);
  const colorMin = z.coerce.number().int().min(3).max(100).catch(3).parse(process.env.CRM_WINDOW_COLOR_MIN);
  return {
    query: { ...q, from: period.from, to: period.to },
    timezone,
    customers,
    previous,
    now: now.toISOString(),
    groupMinutes: opt.groupMinutes,
    exclusions,
    options: { owners, countries: countries.map((c) => c.country), sources: sources.map((c) => c.source) },
    minSample,
    colorMin,
    calendar: q.mode === 'firstwait' ? opt.contact : opt.calendar,
    ...aggregateContacts(facts, q, period, timezone, now, minSample),
  };
}
export type WindowReport = Awaited<ReturnType<typeof contactWindowReport>>;
