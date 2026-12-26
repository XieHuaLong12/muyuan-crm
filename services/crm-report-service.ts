import { restrictedWaHistory } from './wa-metric-visibility';
import { choiceText } from '@/lib/lead-presentation';
import { adAccountKey } from '@/lib/ad-account';
import { advertisingAccounts } from './meta-ad-history-service';
import { db } from '@/lib/db';
import { requireAdmin, scope, type Actor } from '@/lib/auth';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { inquiryIn, isQualified } from '@/lib/metrics';
import { dayKey } from '@/lib/time';
import { firstContact, isGoodGrade } from '@/lib/analytics';
import { inquiryDate } from '@/lib/customer-date';
import { sources } from '@/lib/constants';
import { cockpitSelection, periodPair, trendBuckets } from '@/lib/business-cockpit';
import { firstEvent, lossEvidence, stageProgress } from '@/lib/customer-progress';
import { buyerEvidenceSelect, confirmedBuyer } from '@/lib/analytics-buyer';
import { policyFor } from '@/lib/crm-policy';
import { readConfig } from '@/lib/outreach';
import { contactTurns, type ContactOptions } from '@/lib/contact-turns';
import { loadContactEvents } from './contact-window-service';
import { revisitCandidates } from './crm-revisit-service';
import { socialEvidence } from './crm-touch-service';
import { authorizedReplies } from './crm-queue-service';
import { workRows } from './crm-work-service';
export async function adOptions(user: Actor) {
  requireAdmin(user);
  const [accounts, series, owners] = await Promise.all([
    advertisingAccounts(user),
    db.adDimension.findMany({
      select: { accountId: true, campaignId: true, campaignName: true },
      distinct: ['accountId', 'campaignId'],
      orderBy: { campaignName: 'asc' },
    }),
    db.user.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  return {
    owners,
    accounts: accounts.map((a) => ({ ...a, externalId: a.accountId })),
    series: [
      ...new Map(
        series.map((s) => [
          JSON.stringify([adAccountKey(s.accountId), s.campaignId]),
          { ...s, accountId: adAccountKey(s.accountId) },
        ]),
      ).values(),
    ],
  };
}

const text = (n: number) => z.string().trim().max(n).catch('');
const profileFilters = z.object({
  owner: text(191),
  country: text(100),
  source: text(60),
  product: text(100),
  range: text(20),
  startDate: text(10),
  endDate: text(10),
  grade: z.enum(['', 'A', 'B', 'C', 'D', 'none', 'AB', 'effective']).catch(''),
  scope: z.enum(['', 'ads']).catch(''),
  buyer: z.enum(['', 'WHOLESALE', 'PERSONAL', 'RETAIL', 'BUSINESS', 'UNKNOWN']).catch(''),
});
const fallbackSource = (source: string) => sources[source as keyof typeof sources] || source || '来源待核对';
const previousFields = {
  ...buyerEvidenceSelect,
  intelligence: { select: { humanOverrides: true } },
  leadGrade: true,
  stage: true,
  isQualified: true,
} as const;

export async function profileStats(user: Actor, input: unknown = {}, now = new Date()) {
  requireAdmin(user);
  const filters = profileFilters.parse(input);
  const [settings, evidence, owners] = await Promise.all([
    db.setting.findUniqueOrThrow({
      where: { id: 'system' },
      select: {
        timezone: true,
        crmPolicy: true,
        workStartHour: true,
        workEndHour: true,
        outreachConfig: true,
      },
    }),
    socialEvidence(user),
    db.user.findMany({ select: { id: true, name: true, isActive: true }, orderBy: { name: 'asc' } }),
  ]);
  const { timezone } = settings;
  const selected = cockpitSelection(filters, timezone, now);
  const { current, previous } = periodPair(selected, now);
  const { owner, source, country, grade, product, buyer } = filters;
  const onlyAds = filters.scope === 'ads';
  const base = scope(user);
  const matched = { ...evidence.leads, status: 'MATCHED' };
  const common: Prisma.CustomerWhereInput = {
    AND: [
      base,
      ...(owner === 'pool' ? [{ pendingAssignment: true }] : owner ? [{ ownerId: owner, pendingAssignment: false }] : []),
      ...(source ? [{ source }] : []),
      ...(country ? [{ country }] : []),
      ...(product ? [{ productInterest: { contains: product } }] : []),
      ...(onlyAds ? [{ leadAttributions: { some: { ...matched, adId: { not: null } } } }] : []),
      ...(grade === 'AB' || grade === 'effective'
        ? [{ leadGrade: { in: ['A', 'B'] } }]
        : grade
          ? [{ leadGrade: grade === 'none' ? '' : grade }]
          : []),
    ],
  };
  const where: Prisma.CustomerWhereInput = { AND: [common, inquiryIn(current)] };
  const optionScope = { AND: [base, inquiryIn(current)] };
  const [queue, revisit, countries, channels, previousRows] = await Promise.all([
    authorizedReplies(user, where),
    revisitCandidates(user, where, timezone, now),
    db.customer.groupBy({ by: ['country'], where: optionScope, orderBy: { country: 'asc' } }),
    db.customer.groupBy({ by: ['source'], where: optionScope, orderBy: { source: 'asc' } }),
    db.customer.findMany({ where: { AND: [common, inquiryIn(previous)] }, select: previousFields }),
  ]);
  const policy = policyFor(settings);
  const opt: ContactOptions = {
    now,
    skipTiming: true,
    period: { start: current.start, end: new Date(+now + 1) },
    groupMinutes: readConfig(settings.outreachConfig).groupMinutes,
    calendar: policy.reply,
    contact: policy.contact,
  };
  const keep = (c: Prisma.CustomerGetPayload<{ select: typeof previousFields }>) =>
    (!buyer || confirmedBuyer(c) === buyer) && (grade !== 'effective' || isQualified(c));
  const previousMatched = previousRows.filter(keep);
  const previousAB = previousMatched.filter((c) => isGoodGrade(c.leadGrade));
  const rows = [];
  let after = '';
  for (;;) {
    const batch = await db.customer.findMany({
      where: { AND: [where, ...(after ? [{ id: { gt: after } }] : [])] },
      orderBy: { id: 'asc' },
      take: 250,
      select: {
        ...previousFields,
        id: true,
        name: true,
        country: true,
        source: true,
        productInterest: true,
        quantity: true,
        owner: { select: { name: true } },
        pendingAssignment: true,
        inquiryAt: true,
        createdAt: true,
        firstContactDueAt: true,
        firstContactAt: true,
        contactedAt: true,
        manualContactAt: true,
        assignedAt: true,
        lastOutboundAt: true,
        lastFollowUpAt: true,
        invalidReason: true,
        lostAt: true,
        whatsappOptInStatus: true,
        whatsappOptOutAt: true,
        bestReplyQuality: true,
        outreachState: true,
        nextFollowUpAt: true,
        crmChannels: { where: { blocked: true }, take: 1, select: { id: true } },
        tagLinks: {
          where: { tag: { name: { in: ['禁联', '拒绝联系', '拒绝', '退订', '不要联系'] } } },
          take: 1,
          select: { createdAt: true },
        },
        tasks: {
          where: { deletedAt: null, status: { not: 'DONE' }, type: { in: ['FOLLOW_UP', 'SAMPLE'] } },
          take: 1,
          select: { id: true },
        },
        leadAttributions: {
          where: matched,
          orderBy: [{ occurredAt: 'asc' }, { leadKey: 'asc' }],
          take: 1,
          select: { adName: true, platform: true, source: true },
        },
        stageHistory: {
          where: { changedAt: { lte: now } },
          orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
          select: { fromStage: true, toStage: true, changedAt: true },
        },
        quotations: { where: { status: 'SENT', sentAt: { lte: now } }, select: { sentAt: true } },
        orders: { where: { status: { not: 'CANCELLED' }, orderDate: { lte: now } }, select: { orderDate: true } },
        deals: {
          where: { dealDate: { lte: now }, OR: [{ order: null }, { order: { status: { not: 'CANCELLED' } } }] },
          select: { dealDate: true },
          take: 1,
        },
        workflowEvents: { where: { kind: 'SAMPLE_SENT', happenedAt: { lte: now } }, select: { happenedAt: true } },
      },
    });
    if (!batch.length) break;
    after = batch.at(-1)!.id;
    const people = batch.filter(keep);
    if (!people.length) continue;
    const ids = people.map((c) => c.id);
    const [work, messages, restricted] = await Promise.all([
      workRows(base, ids, now, settings, queue, user),
      loadContactEvents(user, ids, now),
      restrictedWaHistory(ids),
    ]);
    for (const record of people) {
      const mixed = restricted.has(record.id);
      const c = mixed ? { ...record, firstContactAt: null, contactedAt: null, lastOutboundAt: null } : record;
      const inquiry = inquiryDate(c),
        w = work.get(c.id),
        first = c.leadAttributions[0];
      const turns = contactTurns({ ...messages(c.id), manualAt: c.manualContactAt }, opt);
      const contactAt = firstEvent(inquiry, now, [turns.first?.at, c.firstContactAt, c.contactedAt, c.manualContactAt]);
      const confirmed = c.demandFields.filter((f) => f.confirmedAt && f.confirmedAt <= now);
      const events = {
        contact: contactAt,
        replied: firstEvent(
          inquiry,
          now,
          turns.events.filter((m) => m.mode === 'replies' && +m.at - (m.minutes || 0) * 60000 >= +inquiry).map((m) => m.at),
        ),
        verified: firstEvent(
          inquiry,
          now,
          confirmed.map((f) => f.confirmedAt),
        ),
        quoted: firstEvent(
          inquiry,
          now,
          c.quotations.map((q) => q.sentAt),
        ),
        sample: firstEvent(
          inquiry,
          now,
          c.workflowEvents.map((e) => e.happenedAt),
        ),
        ordered: firstEvent(
          inquiry,
          now,
          c.orders.map((o) => o.orderDate),
        ),
      };
      const buyerGroup = confirmedBuyer(c);
      const qualified = isQualified(c);
      const fresh =
        !mixed &&
        w?.contact &&
        !contactAt &&
        !c.lastOutboundAt &&
        !c.lastFollowUpAt &&
        !c.nextFollowUpAt &&
        !c.tasks.length &&
        !c.tagLinks.length &&
        !c.crmChannels.length &&
        c.bestReplyQuality !== 'REJECT' &&
        c.whatsappOptInStatus !== 'OPTED_OUT' &&
        !c.whatsappOptOutAt &&
        c.outreachState !== 'STOPPED';
      const high = fresh && (c.leadGrade === 'A' || (isGoodGrade(c.leadGrade) && buyerGroup === 'WHOLESALE'));
      const visit = !mixed && !w?.reply ? revisit.get(c.id) : undefined;
      const action = visit
        ? { kind: visit.group === 'quote' ? 'quote' : 'revisit', reason: visit.basis, at: visit.at, task: visit.action }
        : high
          ? {
              kind: 'first',
              reason: c.leadGrade === 'A' ? 'A 级新客尚无首联记录' : 'B 级且已人工核实批发，尚无首联记录',
              at: inquiry.toISOString(),
              task: '核对联系人、当地时间与授权后准备首联。',
            }
          : null;
      const deadline = firstContact({ ...c, firstContactAt: contactAt ? new Date(contactAt) : c.firstContactAt }, now);
      rows.push({
        id: c.id,
        name: c.name || '未命名客户',
        country: c.country || '未知',
        owner: c.pendingAssignment ? '待分配' : c.owner.name,
        product: choiceText(c.productInterest) || '未填写',
        need: [choiceText(c.productInterest), c.quantity].filter(Boolean).join(' · '),
        source: first?.adName || first?.platform || fallbackSource(c.source),
        channel: fallbackSource(c.source),
        stage: c.stage,
        grade: c.leadGrade || '未评级',
        buyer: buyerGroup,
        qualified,
        contacted: !!(contactAt || c.firstContactAt || c.contactedAt || c.manualContactAt),
        verified: !!confirmed.length,
        won: !!c.deals.length,
        deadline,
        action,
        inquiry: +inquiry,
        estimated: !c.inquiryAt,
        day: dayKey(inquiry, timezone),
        events,
        loss: lossEvidence(c.stageHistory, c.lostAt, c.invalidReason, c.intelligence?.humanOverrides, now),
        progress: stageProgress(c.stage, c.stageHistory, now),
        work: w ? { ...w, since: w.since?.toISOString() } : undefined,
      });
    }
  }
  return {
    rows,
    filters,
    onlyAds,
    timezone,
    now: +now,
    start: selected.startKey,
    end: selected.endKey,
    range: selected.range,
    options: {
      owners: owners.filter((o) => o.isActive || o.id === owner),
      countries: countries.map((r) => r.country).filter(Boolean),
      channels: channels.map((r) => ({ key: r.source, label: fallbackSource(r.source) })),
    },
    previous: { total: previousMatched.length, ab: previousAB.length, effective: previousAB.filter(isQualified).length },
    buckets: trendBuckets({ ...selected, trendStartKey: selected.startKey }),
  };
}
export type ProfileStats = Awaited<ReturnType<typeof profileStats>>;
