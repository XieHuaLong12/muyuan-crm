import { allowedWaMessages } from './wa-visibility';
import { visibleWaHistory } from './wa-metric-visibility';
import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { scope, type Actor } from '@/lib/auth';
import { currentCustomers } from '@/lib/customer-group';
import { COUNTED_MATCHES, DAY, readConfig } from '@/lib/outreach';
import { choiceText } from '@/lib/lead-presentation';
import { buyerEvidenceSelect, confirmedBuyer, type BuyerGroup } from '@/lib/analytics-buyer';
import { fraction } from '@/lib/analytics-period';
import { isQualified } from '@/lib/metrics';
import { policyFor } from '@/lib/crm-policy';
import { contactTurns, outcome } from '@/lib/contact-turns';
import { loadContactEvents } from './contact-window-service';
import { socialEvidence } from './crm-touch-service';
import { liveTouches } from './outreach-script-service';
import type { DashboardQuery } from './outreach-analytics-service';

export type ExposureDetail = {
  customerId: string;
  name: string;
  at: string;
  assignedAt: string | null;
  version: string;
  versionId: string;
  observed: string;
  initial: string;
  grade: string;
  language: string;
  channel: string;
  country: string;
  product: string;
  ad: string;
  match: string;
  reviewed: boolean;
  basis: string;
  state: 'MATURE' | 'PENDING' | 'UNKNOWN';
  reply24: boolean;
  qualified: boolean;
  buyer: BuyerGroup;
  quoted: boolean;
  ordered: boolean;
};

function groupExposure(version: string, people: ExposureDetail[]) {
  const mature = people.filter((p) => p.state === 'MATURE'),
    total = mature.length;
  const measure = (test: (p: ExposureDetail) => boolean) => fraction(mature.filter(test).length, total);
  return {
    version,
    people: people.length,
    mature: total,
    unknown: people.filter((p) => p.state === 'UNKNOWN').length,
    pending: people.filter((p) => p.state === 'PENDING').length,
    reviewed: people.filter((p) => p.reviewed).length,
    changed: people.filter((p) => ['LIGHT', 'HEAVY'].includes(p.match)).length,
    effectiveWholesale: measure((p) => p.qualified && p.buyer === 'WHOLESALE'),
    qualified: measure((p) => p.qualified),
    wholesale: measure((p) => p.buyer === 'WHOLESALE'),
    personal: measure((p) => p.buyer === 'PERSONAL'),
    retail: measure((p) => p.buyer === 'RETAIL'),
    unknownBuyer: measure((p) => p.buyer === 'UNKNOWN'),
    replied: measure((p) => p.reply24),
    quoted: measure((p) => p.quoted),
    ordered: measure((p) => p.ordered),
  };
}
export function compareExposures(people: ExposureDetail[], minimum: number) {
  // Codes can be reused after deletion. Never combine two different immutable script IDs.
  const groups = new Map<string, ExposureDetail[]>();
  for (const p of people) {
    if (!groups.has(p.versionId)) groups.set(p.versionId, []);
    groups.get(p.versionId)!.push(p);
  }
  const rows = [...groups]
    .map(([id, list]) => ({ id, ...groupExposure(list[0].version, list) }))
    .sort((a, b) => a.version.localeCompare(b.version));
  const strata = new Set(
    people
      .filter((p) => p.state === 'MATURE')
      .map((p) => JSON.stringify([p.language, p.grade, p.channel, p.country, p.ad, p.product])),
  );
  const reasons = [];
  if (rows.length < 2) reasons.push('同批可比版本不足两组');
  if (rows.some((r) => r.mature < minimum)) reasons.push('每版至少需 ' + minimum + ' 位成熟客户');
  if (strata.size > 1) reasons.push('语言、等级、渠道、国家、广告或产品构成不同');
  if (rows.some((r) => r.pending)) reasons.push('尚有未满观察窗的客户');
  if (rows.some((r) => r.unknown)) reasons.push('含无法核实的曝光或回复');
  return { rows, reasons, minimum, total: groupExposure('合计', people) };
}

const touchFields = {
  id: true,
  groupKey: true,
  matchType: true,
  scriptId: true,
  script: { select: { code: true } },
  judgeStatus: true,
  humanEdited: true,
  judgedBy: true,
  grade: true,
  sentAt: true,
  channel: true,
  language: true,
} as const;
const channel = (value: string, filter: string) =>
  filter === 'ALL' || (filter === 'TEMPLATE' ? value === 'BOS_TEMPLATE' : ['PHONE', 'BOS_FREE'].includes(value));

/** Mature T0 experiments count customers. The original touch diagnostics remain available for
 * follow-ups and nonstandard sends, including pre-upgrade records without a frozen exposure. */
export async function outreachExperiment(user: Actor, q: DashboardQuery, now: Date) {
  const days = Number(q.observe);
  const start = q.range === 'all' ? null : new Date(+now - Number(q.range) * DAY);
  const period = { ...(start ? { gte: start } : {}), lte: now };
  const base: Prisma.CustomerWhereInput = {
    AND: [scope(user), currentCustomers, { historyState: null }, await visibleWaHistory()],
  };
  const t0: Prisma.OutreachTouchWhereInput = { code: 'T0', cycle: 0, judgeStatus: { not: 'VOID' }, AND: [liveTouches] };
  const [settings, visibility, failures] = await Promise.all([
    db.setting.findUniqueOrThrow({
      where: { id: 'system' },
      select: { timezone: true, crmPolicy: true, workStartHour: true, workEndHour: true, outreachConfig: true },
    }),
    socialEvidence(user),
    db.whatsAppMessage.findMany({
      where: {
        ...(await allowedWaMessages()),
        status: 'FAILED',
        direction: 'OUTBOUND',
        sentAt: period,
        customer: {
          AND: [
            base,
            {
              outreachAssignments: {
                some: {
                  position: 'T0',
                  cycle: 0,
                  ...(q.grade === 'ALL' ? {} : { grade: q.grade }),
                  ...(q.language === 'ALL' ? {} : { language: q.language }),
                },
              },
            },
          ],
        },
        ...(q.channel === 'ALL'
          ? {}
          : q.channel === 'TEMPLATE'
            ? { messageType: 'TEMPLATE' }
            : { messageType: { not: 'TEMPLATE' } }),
      },
      select: {
        id: true,
        sentAt: true,
        customerId: true,
        messageType: true,
        customer: {
          select: {
            name: true,
            outreachExposure: { select: { firstAt: true } },
            outreachAssignments: {
              where: { position: 'T0', cycle: 0 },
              select: { assignedAt: true, script: { select: { code: true } } },
            },
            outreachTouches: { where: t0, select: { sentAt: true }, orderBy: { sentAt: 'asc' }, take: 1 },
          },
        },
      },
      orderBy: { sentAt: 'desc' },
    }),
  ]);
  const config = readConfig(settings.outreachConfig),
    policy = policyFor(settings);
  const attempts = failures.flatMap((f) => {
    const assignment = f.customer.outreachAssignments[0];
    const first = f.customer.outreachExposure?.firstAt || f.customer.outreachTouches[0]?.sentAt;
    if (!assignment || assignment.assignedAt > f.sentAt || (first && first < f.sentAt)) return [];
    return [
      {
        id: f.id,
        customerId: f.customerId,
        name: f.customer.name,
        at: f.sentAt.toISOString(),
        assigned: assignment.script.code,
        template: f.messageType === 'TEMPLATE',
      },
    ];
  });
  const people: ExposureDetail[] = [];
  let after = '';
  for (;;) {
    const batch = await db.customer.findMany({
      where: {
        AND: [base, { outreachTouches: { some: { ...t0, sentAt: period } } }, ...(after ? [{ id: { gt: after } }] : [])],
      },
      select: {
        id: true,
        name: true,
        stage: true,
        isQualified: true,
        country: true,
        productInterest: true,
        ...buyerEvidenceSelect,
        intelligence: { select: { humanOverrides: true } },
        outreachExposure: true,
        outreachTouches: { where: t0, select: touchFields, orderBy: [{ sentAt: 'asc' }, { id: 'asc' }], take: 2 },
        quotations: { where: { status: 'SENT', sentAt: { lte: now } }, select: { sentAt: true } },
        orders: { where: { status: { not: 'CANCELLED' }, orderDate: { lte: now } }, select: { orderDate: true } },
      },
      orderBy: { id: 'asc' },
      take: 250,
    });
    if (!batch.length) break;
    after = batch.at(-1)!.id;
    const selected = batch.filter((c) => {
      const t = c.outreachTouches[0],
        e = c.outreachExposure;
      const at = e?.firstAt || t.sentAt;
      return (
        (!start || at >= start) &&
        at <= now &&
        (q.grade === 'ALL' || (e?.grade || t.grade) === q.grade) &&
        (q.language === 'ALL' || (e?.language || t.language) === q.language) &&
        channel(e?.channel || t.channel, q.channel)
      );
    });
    if (!selected.length) continue;
    const [events, leads] = await Promise.all([
      loadContactEvents(
        user,
        selected.map((c) => c.id),
        now,
      ),
      db.customerLeadAttribution.findMany({
        where: {
          id: {
            in: selected.flatMap((c) => (c.outreachExposure?.leadAttributionId ? [c.outreachExposure.leadAttributionId] : [])),
          },
          customer: base,
          ...visibility.leads,
        },
        select: { id: true, customerId: true },
      }),
    ]);
    const owners = new Map(leads.map((l) => [l.id, l.customerId]));
    for (const c of selected) {
      const t = c.outreachTouches[0],
        e = c.outreachExposure;
      const at = e?.firstAt || t.sentAt;
      const end = +at + days * DAY;
      const inWindow = (time: Date | null) => !!time && time >= at && +time <= end;
      const data = events(c.id),
        room = data.rooms.find((r) => r.platform === 'WHATSAPP' && r.messages.some((m) => m.id === t.groupKey));
      const prior = data.rooms.some((r) =>
        r.messages.some(
          (m) =>
            m.direction === 'OUTBOUND' &&
            m.countsContact !== false &&
            m.sentAt < at &&
            ['SENT', 'DELIVERED', 'READ'].includes(m.status),
        ),
      );
      const first = room
        ? contactTurns(
            { rooms: [room], reviews: data.reviews },
            {
              now,
              skipTiming: true,
              period: { start: at, end: new Date(end + 1) },
              calendar: policy.reply,
              contact: policy.contact,
              groupMinutes: config.groupMinutes,
            },
          ).first
        : undefined;
      const reply = first ? outcome(first, 24, now) : 'unknown';
      const invalid = !e
        ? '历史触达缺首次曝光快照'
        : e.groupKey !== t.groupKey || c.outreachTouches.length > 1
          ? '首次触达归属待复核'
          : +e.recordedAt - +e.firstAt > DAY
            ? '历史同步，无法确认当时客户结构'
            : !e.assignedScriptId || !e.assignedAt || e.assignedAt > at
              ? '缺首联前固定分组'
              : !e.grade || !e.language
                ? '缺发送等级或语言'
                : t.judgeStatus !== 'DONE'
                  ? '话术待复核'
                  : !(COUNTED_MATCHES as readonly string[]).includes(t.matchType)
                    ? '非标准话术或大幅改写'
                    : t.scriptId !== e.assignedScriptId
                      ? '实际版本与分配不符'
                      : prior
                        ? '有更早的触达记录'
                        : !first || +first.at !== +at || reply === 'unknown'
                          ? '会话或真人回复证据不完整'
                          : '';
      const state = invalid ? 'UNKNOWN' : end > +now ? 'PENDING' : 'MATURE';
      people.push({
        customerId: c.id,
        name: c.name || '未命名客户',
        at: at.toISOString(),
        assignedAt: e?.assignedAt?.toISOString() || null,
        version: e?.assignedCode || t.script?.code || '未分组',
        versionId: e?.assignedScriptId || t.scriptId || '',
        observed: t.script?.code || '未识别',
        initial: e?.observedCode || '未识别',
        match: t.matchType,
        grade: e?.grade || t.grade,
        language: e?.language || t.language,
        channel: e?.channel || t.channel,
        country: e?.country ?? c.country,
        product: choiceText(e?.product ?? c.productInterest),
        ad: e?.leadAttributionId && owners.get(e.leadAttributionId) === c.id ? e.adId || '' : '',
        reviewed: t.humanEdited || t.judgedBy === 'HUMAN',
        basis: invalid || (state === 'PENDING' ? '未满 ' + days + ' 天' : '已满 ' + days + ' 天'),
        state,
        reply24: reply === 'hit',
        qualified: isQualified(c),
        buyer: confirmedBuyer(c),
        quoted: c.quotations.some((v) => inWindow(v.sentAt)),
        ordered: c.orders.some((v) => inWindow(v.orderDate)),
      });
    }
  }
  people.sort((a, b) => b.at.localeCompare(a.at));
  return { days, people, attempts, ...compareExposures(people, Math.max(20, config.minSample)) };
}
export type Experiment = Awaited<ReturnType<typeof outreachExperiment>>;
