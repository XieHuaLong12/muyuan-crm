import { visibleInquiryOwners } from './crm-touch-service';
import type { Prisma } from '@prisma/client';
import { formatInTimeZone } from 'date-fns-tz';
import { db } from '@/lib/db';
import { type Actor, requireAdmin, scope } from '@/lib/auth';
import { buyerEvidenceSelect, confirmedBuyer } from '@/lib/analytics-buyer';
import { analysisPeriod, percentile, within } from '@/lib/analytics-period';
import { isQualified } from '@/lib/metrics';
import { readConfig } from '@/lib/outreach';
import { policyFor } from '@/lib/crm-policy';
import { confirmedZone } from '@/lib/sales-window';
import { clockIn } from '@/lib/entry-time';
import { contactTurns, HOUR, type ContactOptions, type Platform } from '@/lib/contact-turns';
import {
  classifyInvite,
  coverage,
  socialFilters,
  summarizeSocial,
  type Interaction,
  type Touch,
  type SocialMetric,
  type Visibility,
  type SocialGroup,
} from '@/lib/social-conversion';
import { assetGaps } from './contact-window-service';
import { asRecord, assetScope, readAllowed, socialHref, strings } from './social-policy';
import { socialThreadScope } from './social-inbox-service';
import { readMediaFacts } from './ad-spend-service';

const assetSelect = {
  id: true,
  name: true,
  createdAt: true,
  platform: true,
  brand: true,
  enabled: true,
  state: true,
  permissions: true,
  subscriptions: true,
  tokenExpiresAt: true,
  evidence: true,
  gapSince: true,
  lastVerifiedAt: true,
  lastCallbackAt: true,
  lastSyncAt: true,
} as const;
type Asset = Prisma.SocialAssetGetPayload<{ select: typeof assetSelect }>;
function visibility(a: Asset, kind: 'DM' | 'COMMENT', now: Date): Visibility {
  const e = asRecord(a.evidence),
    probe = asRecord(e.probe),
    callbacks = asRecord(e.callbacks);
  const date = new Date(String(e.receiveEnabledAt || e.authorizedAt || a.createdAt.toISOString()));
  const field = kind === 'DM' ? 'messages' : a.platform === 'INSTAGRAM' ? 'comments' : 'feed';
  const callback = new Date(String(callbacks[kind] || ''));
  const proof =
    probe.identity === true &&
    probe.subscription === true &&
    probe[kind === 'DM' ? 'dm' : 'comments'] === true &&
    !!a.lastVerifiedAt &&
    a.lastVerifiedAt <= now &&
    Number.isFinite(+callback) &&
    callback <= now;
  const active =
    a.enabled &&
    !!proof &&
    !['REVOKED', 'PENDING', 'REAUTH'].includes(a.state) &&
    (!a.tokenExpiresAt || a.tokenExpiresAt > now) &&
    readAllowed(a, kind) &&
    strings(a.subscriptions).includes(field);
  return { active, from: Number.isFinite(+date) ? date : null, gaps: assetGaps(a, now, kind) };
}
const customerSelect = {
  id: true,
  name: true,
  country: true,
  countryCode: true,
  contactTimezone: true,
  city: true,
  productInterest: true,
  stage: true,
  isQualified: true,
  ...buyerEvidenceSelect,
  intelligence: { select: { humanOverrides: true } },
} as const;
const threadSelect = {
  id: true,
  assetId: true,
  externalId: true,
  parentId: true,
  kind: true,
  source: true,
  category: true,
  adId: true,
  adName: true,
  inquiryId: true,
  ignoredAt: true,
  pendingSince: true,
  visitorId: true,
  visitor: { select: { name: true, status: true, customer: { select: customerSelect } } },
  post: { select: { id: true, kind: true, title: true, externalId: true, adCandidates: true, deletedAt: true } },
  messages: {
    where: { deletedAt: null },
    orderBy: [{ sentAt: 'asc' as const }, { seq: 'asc' as const }],
    select: {
      id: true,
      externalId: true,
      origin: true,
      status: true,
      direction: true,
      adId: true,
      adName: true,
      source: true,
      sentAt: true,
      replyTo: true,
      countsContact: true,
      countsReply: true,
      human: true,
      answeredBy: true,
    },
  },
  actions: {
    where: { kind: 'INVITE', status: 'SENT' },
    select: {
      id: true,
      sentAt: true,
      externalId: true,
      returnThreadId: true,
      returnMessageId: true,
      returnAt: true,
    },
  },
};
type Thread = Prisma.SocialThreadGetPayload<{ select: typeof threadSelect }>;
type Message = Thread['messages'][number];
function interaction(t: Thread, a: Asset, m?: Message): Interaction {
  const c = t.visitor.customer,
    post = t.post;
  const zone = c ? confirmedZone(c) : { timezone: null, basis: 'UNKNOWN' };
  const legacy = t.kind === 'COMMENT' && !m?.source;
  const adId = m?.adId || (legacy ? t.adId : null) || '';
  const source = m?.source || (legacy ? t.source : null) || 'UNKNOWN';
  return {
    threadId: t.id,
    assetId: t.assetId,
    assetName: a.name,
    brand: a.brand,
    platform: a.platform,
    postId: post?.id || '',
    post: post?.deletedAt ? '原帖已删除' : post?.title || post?.externalId || '',
    adId,
    ad: m?.adName || (adId === t.adId ? t.adName : '') || adId,
    traffic: adId ? 'paid' : source === 'ORGANIC' ? 'natural' : 'unknown',
    visitorId: t.visitorId,
    visitorName: t.visitor.name,
    customerId: c?.id || '',
    customerName: c?.name || '',
    country: c?.country || '',
    product: c?.productInterest || '',
    timezone: zone.timezone,
    basis: zone.basis,
    kind: t.kind,
    source,
    candidateCount: strings(post?.adCandidates).length,
    href: socialHref(t.id),
    externalId: t.externalId,
    parentId: t.parentId || '',
  };
}

type ThreadRef = { thread: Thread; message: Message };
function resolveReturns(threads: Thread[], assets: Map<string, Asset>, now: Date) {
  const dm = new Map<string, ThreadRef>(),
    unmatched = new Map<string, Date[]>();
  for (const thread of threads) {
    if (thread.kind !== 'DM' || thread.category === 'SPAM') continue;
    for (const message of thread.messages) {
      if (message.direction !== 'INBOUND' || message.human === false || message.sentAt > now) continue;
      dm.set(message.id, { thread, message });
      if (!message.replyTo || message.human !== true) {
        if (!unmatched.has(thread.visitorId)) unmatched.set(thread.visitorId, []);
        unmatched.get(thread.visitorId)!.push(message.sentAt);
      }
    }
  }
  const used = new Set<string>();
  const references = new Map<string, Thread>();
  const status = new Map<string, ReturnType<typeof classifyInvite>>();
  for (const t of threads) {
    if (t.kind !== 'COMMENT' || t.category === 'SPAM') continue;
    const a = assets.get(t.assetId)!;
    for (const action of t.actions) {
      const at = action.sentAt;
      if (!at || at > now) continue;
      const proof = action.returnMessageId ? dm.get(action.returnMessageId) : null;
      const uncertain = unmatched.get(t.visitorId)?.some((d) => d >= at && +d <= +at + 168 * HOUR) || false;
      const result = classifyInvite(
        { ...action, asset: a.id, sentAt: at },
        now,
        visibility(a, 'DM', now),
        proof
          ? {
              asset: proof.thread.assetId,
              thread: proof.thread.id,
              id: proof.message.id,
              at: proof.message.sentAt,
              human: proof.message.human,
              replyTo: proof.message.replyTo,
            }
          : undefined,
        uncertain,
        used,
      );
      status.set(action.id, result);
      if (result === 'returned' && proof) references.set(proof.message.id, t);
    }
  }
  return { status, references };
}

function measure(
  threads: Thread[],
  assetMap: Map<string, Asset>,
  opt: ContactOptions,
  owners: Map<string, string>,
  inquiryRefs: Map<string, string>,
) {
  const { status, references } = resolveReturns(threads, assetMap, opt.now);
  const events: Touch[] = [],
    excluded = { spam: 0, own: 0, unknown: 0 };
  const leads = new Map<string, { item: Interaction; customer: NonNullable<Thread['visitor']['customer']>; at: Date }>();
  const include = (at: Date) => within(at, opt.period) && at <= opt.now;
  for (const t of threads) {
    const asset = assetMap.get(t.assetId)!;
    const entry = t.messages.find((m) => m.direction === 'INBOUND' && m.sentAt <= opt.now && m.human !== false);
    if (t.category === 'SPAM') {
      if (entry && include(entry.sentAt)) excluded.spam++;
      continue;
    }
    if (!entry) {
      if (t.messages.some((m) => include(m.sentAt))) excluded.own++;
      continue;
    }
    const base = interaction(t, asset, entry);
    const detail = (message: Message) => {
      const item = interaction(t, asset, message);
      const original = references.get(message.id);
      if (!original || item.adId) return item;
      const parent = interaction(
        original,
        asset,
        original.messages.find((m) => m.direction === 'INBOUND'),
      );
      return {
        ...item,
        postId: parent.postId,
        post: parent.post,
        adId: parent.adId,
        ad: parent.ad,
        traffic: parent.traffic,
        source: 'INVITE',
        candidateCount: parent.candidateCount,
      };
    };
    const record = (
      item: Interaction,
      metric: SocialMetric,
      key: string,
      at: Date,
      label: string,
      minutes?: number,
      target?: string,
    ) => {
      events.push({ ...item, metric, key, at, label, minutes, target });
    };
    const person = (item: Interaction, at: Date) => {
      record(item, 'visitors', item.visitorId, at, '按平台账号下的互动身份去重');
      if (!item.customerId) record(item, 'unlinked', item.visitorId, at, '尚未关联客户');
      else record(item, 'customers', item.customerId, at, '按已关联客户去重');
    };
    const customer = t.visitor.customer;
    if (t.inquiryId && customer && owners.get(t.inquiryId) === customer.id) {
      // A SOCIAL inquiry follows the actual inbound message the reviewer chose.
      // Another thread sharing that inquiry ID must not claim its date or ad.
      const source = inquiryRefs.get(t.inquiryId);
      const ref = source
        ? t.messages.find((m) => m.id === source && m.direction === 'INBOUND' && m.human !== false)
        : t.messages.find((m) => references.has(m.id)) || entry;
      if (ref && include(ref.sentAt)) leads.set(t.inquiryId, { item: detail(ref), customer, at: ref.sentAt });
    }
    if (t.pendingSince && t.pendingSince <= opt.now && t.visitor.status !== 'IGNORED' && !t.ignoredAt) {
      const pending = t.messages.find((m) => m.direction === 'INBOUND' && +m.sentAt === +t.pendingSince!);
      record(
        pending ? detail(pending) : base,
        t.kind === 'COMMENT' ? 'pendingComment' : 'pendingDm',
        t.id,
        t.pendingSince,
        '当前未处理',
        (+opt.now - +t.pendingSince) / 60000,
      );
    }
    if (t.kind === 'COMMENT') {
      const at = entry.sentAt;
      if (include(at)) {
        person(base, at);
        record(base, 'comments', t.id, at, '有效外部评论');
        const reply = t.messages.find(
          (m) =>
            m.direction === 'OUTBOUND' &&
            m.countsReply &&
            ['SENT', 'DELIVERED', 'READ'].includes(m.status) &&
            m.sentAt >= at &&
            m.sentAt <= opt.now,
        );
        if (reply) record(base, 'public', t.id, at, '首次可核实的公开回复', (+reply.sentAt - +at) / 60000);
        else if (t.ignoredAt) record(base, 'skipped', t.id, at, '已标无需公开回复');
      }
      for (const action of t.actions) {
        if (!action.sentAt || !include(action.sentAt)) continue;
        const { sentAt, id } = action;
        record(base, 'invites', id, sentAt, '私邀已确认成功', sentAt >= at ? (+sentAt - +at) / 60000 : undefined);
        const result = status.get(id);
        if (result === 'returned' || result === 'unanswered') {
          record(base, 'mature', id, sentAt, result === 'returned' ? '7 天内回流' : '满 7 天未回流');
          if (result === 'returned')
            record(
              base,
              'returned',
              id,
              sentAt,
              '同账号私信明确回复该次邀请',
              (+action.returnAt! - +sentAt) / 60000,
              socialHref(action.returnThreadId!),
            );
        } else if (result)
          record(
            base,
            result,
            id,
            sentAt,
            result === 'gap' ? '7 天观察窗覆盖不足' : result === 'watching' ? '尚未满 7 天' : '无法确认唯一回流',
          );
      }
      continue;
    }
    const dm = contactTurns(
      {
        reviews: new Map(),
        rooms: [
          {
            id: t.id,
            href: base.href,
            platform: asset.platform as Platform,
            label: asset.name,
            messages: t.messages.map((m) => ({
              id: m.id,
              externalKey: m.externalId,
              content: '',
              messageType: 'TEXT',
              bos: m.origin === 'CRM',
              senderId: null,
              templateName: null,
              direction: m.direction === 'INBOUND' ? 'INBOUND' : 'OUTBOUND',
              sentAt: m.sentAt,
              status: m.status,
              human: m.human,
              countsContact: m.countsContact,
              countsReply: m.countsReply,
              answeredBy: m.answeredBy,
            })),
          },
        ],
      },
      opt,
    );
    excluded.unknown += dm.exclusions.unknown;
    const replies = new Set(dm.events.filter((e) => e.mode === 'replies').map((e) => +e.at));
    const byTime = new Map(t.messages.filter((m) => m.direction === 'INBOUND' && m.human === true).map((m) => [+m.sentAt, m]));
    for (const e of dm.events) {
      if (!['inbound', 'replies', 'speed'].includes(e.mode)) continue;
      const msg = byTime.get(+e.at);
      if (!msg) continue;
      const item = detail(msg);
      if (e.mode === 'inbound') {
        person(item, e.at);
        record(item, 'dm', t.id, e.at, '按私信会话去重');
        record(item, 'incoming', msg.id, e.at, '收到私信组');
        if (!replies.has(+e.at) && !references.has(msg.id) && !msg.replyTo) record(item, 'proactive', msg.id, e.at, '主动咨询');
      }
      if (e.mode === 'replies') record(item, 'replies', msg.id, e.at, '有效私信触达后的首组真人回复', e.minutes);
      if (e.mode === 'speed')
        record(item, 'speed', msg.id, e.at, e.minutes === undefined ? '尚未完成' : '首次合规响应', e.minutes);
    }
  }
  return { events, excluded, leads };
}

async function conversions(result: ReturnType<typeof measure>, user: Actor, now: Date) {
  const all = [...result.leads.keys()];
  for (let index = 0; index < all.length; index += 250) {
    const leads = await db.customerLeadAttribution.findMany({
      where: { id: { in: all.slice(index, index + 250) }, status: 'MATCHED', customer: { is: scope(user) } },
      select: { id: true, customerId: true, leadKey: true, adId: true, occurredAt: true },
    });
    const ids = [...new Set(leads.flatMap((l) => (l.customerId ? [l.customerId] : [])))];
    if (!ids.length) continue;
    const [orders, quotes] = await Promise.all([
      db.order.findMany({
        where: {
          customerId: { in: ids },
          customer: scope(user),
          status: { not: 'CANCELLED' },
          orderDate: { lte: now },
          attribution: { is: { status: 'ATTRIBUTED', lastLeadKey: { in: leads.map((l) => l.leadKey) } } },
        },
        select: {
          id: true,
          orderDate: true,
          customerId: true,
          orderNo: true,
          attribution: { select: { lastLeadKey: true, adId: true } },
        },
      }),
      db.quotation.findMany({
        where: { customerId: { in: ids }, customer: scope(user), status: 'SENT', sentAt: { lte: now } },
        select: { id: true, customerId: true, sentAt: true, quoteNumber: true },
        orderBy: { sentAt: 'asc' },
      }),
    ]);
    for (const lead of leads) {
      const { item, customer, at } = result.leads.get(lead.id)!;
      if (lead.customerId !== customer.id) continue;
      const evidence = lead.occurredAt && lead.occurredAt > at ? lead.occurredAt : at;
      const add = (metric: SocialMetric, key: string, label: string, target?: string) => {
        result.events.push({ ...item, metric, key, at: evidence, label, target });
      };
      add('inquiries', lead.id, '已关联询盘 ' + lead.leadKey);
      if (isQualified(customer)) {
        add('validInquiries', lead.id, '询盘客户当前有效');
        add('qualified', customer.id, '已关联且有效的独立客户');
        if (confirmedBuyer(customer) === 'WHOLESALE') add('wholesale', customer.id, '人工确认批发且当前有效');
      }
      const quote = quotes.find((q) => q.customerId === customer.id && q.sentAt && q.sentAt >= evidence);
      if (quote)
        add('quoted', customer.id, '询盘后正式报价 ' + quote.quoteNumber, '/products/quotes/' + encodeURIComponent(quote.id));
      for (const order of orders.filter(
        (o) => o.customerId === customer.id && o.orderDate >= evidence && o.attribution?.lastLeadKey === lead.leadKey,
      )) {
        if (item.adId && order.attribution?.adId !== item.adId) continue;
        add('orders', order.id, '冻结订单来源 ' + order.orderNo, '/orders/detail/' + encodeURIComponent(order.id));
      }
    }
  }
}

function dimension(row: Interaction, by: SocialGroup) {
  switch (by) {
    case 'platform':
      return { id: row.platform, name: row.platform === 'FACEBOOK' ? 'Facebook' : 'Instagram' };
    case 'asset':
      return { id: row.assetId, name: row.assetName };
    case 'post':
      return { id: row.postId || '~none', name: row.post || '未关联帖子' };
    case 'ad':
      return { id: row.adId || '~none', name: row.ad || '未核实广告来源' };
  }
}
function bucket(row: Interaction & { at: Date }, clock: string, zone: string) {
  const tz = clock === 'local' ? row.timezone : clock === 'beijing' ? 'Asia/Shanghai' : zone;
  if (!tz) return -1;
  const { weekday, hour } = clockIn(row.at, tz);
  return weekday * 24 + hour;
}

export async function socialAnalytics(user: Actor, input: unknown = {}, now = new Date()) {
  requireAdmin(user);
  const q = socialFilters.parse(input);
  const setting = await db.setting.findUniqueOrThrow({
    where: { id: 'system' },
    select: { timezone: true, crmPolicy: true, workStartHour: true, workEndHour: true, outreachConfig: true },
  });
  const timezone = setting.timezone,
    period = analysisPeriod(q, timezone, now);
  const options = policyFor(setting);
  const opt: ContactOptions = {
    now,
    period,
    calendar: options.reply,
    contact: options.contact,
    groupMinutes: readConfig(setting.outreachConfig).groupMinutes,
  };
  const assets = await db.socialAsset.findMany({ where: assetScope(user), select: assetSelect, orderBy: { name: 'asc' } });
  const selected = assets.filter(
    (a) => (!q.asset || q.asset === a.id) && (!q.brand || q.brand === a.brand) && (!q.platform || q.platform === a.platform),
  );
  const coverageEnd = new Date(Math.min(+now, +period.end));
  const status = selected.map((a) => {
    const dm = coverage(visibility(a, 'DM', now), period.start, coverageEnd);
    const comments = coverage(visibility(a, 'COMMENT', now), period.start, coverageEnd);
    return {
      id: a.id,
      name: a.name,
      platform: a.platform,
      brand: a.brand,
      state: a.state,
      dm,
      comments,
      gap: a.gapSince?.toISOString() || null,
      lastSync: a.lastSyncAt?.toISOString() || null,
      lastCallback: a.lastCallbackAt?.toISOString() || null,
    };
  });
  const map = new Map(selected.map((a) => [a.id, a]));
  const scoped = socialThreadScope(user);
  const threads: Thread[] = [];
  let after = '';
  while (selected.length) {
    const batch: Thread[] = await db.socialThread.findMany({
      where: {
        AND: [
          scoped,
          {
            assetId: { in: [...map.keys()] },
            ...(after ? { id: { gt: after } } : {}),
            OR: [
              { pendingSince: { not: null } },
              { actions: { some: { kind: 'INVITE', status: 'SENT', sentAt: { gte: period.start, lt: period.end } } } },
              {
                messages: {
                  some: {
                    direction: 'INBOUND',
                    deletedAt: null,
                    sentAt: { gte: period.start, lt: new Date(+period.end + 168 * HOUR) },
                  },
                },
              },
            ],
          },
        ],
      },
      select: threadSelect,
      take: 200,
      orderBy: { id: 'asc' },
    });
    threads.push(...batch);
    if (batch.length < 200) break;
    after = batch.at(-1)!.id;
  }
  const inquiryRefs = new Map<string, string>();
  const owners = await visibleInquiryOwners(
    user,
    threads.flatMap((t) => (t.inquiryId ? [t.inquiryId] : [])),
    db,
    inquiryRefs,
  );
  const result = measure(threads, map, opt, owners, inquiryRefs);
  await conversions(result, user, now);
  const rows = result.events.filter(
    (r) =>
      (!q.country || q.country === r.country) &&
      (!q.product || r.product.toLocaleLowerCase().includes(q.product.toLocaleLowerCase())) &&
      (!q.adId || q.adId === r.adId) &&
      (!q.post || q.post === r.postId) &&
      (!q.traffic || q.traffic === r.traffic),
  );
  const summary = summarizeSocial(rows);
  const groups = new Map<string, { id: string; name: string; rows: Touch[] }>();
  for (const row of rows) {
    const category = dimension(row, q.group);
    if (!groups.has(category.id)) groups.set(category.id, { ...category, rows: [] });
    groups.get(category.id)!.rows.push(row);
  }
  // A media fact belongs to the ad, never a visitor, a post, or a nested reply.
  const adIds = [...new Set(rows.flatMap((r) => (r.adId ? [r.adId] : [])))];
  const spending = new Map<string, Map<string, Prisma.Decimal>>();
  if (q.group === 'ad' && adIds.length && !q.country && !q.product && !q.post && !q.asset && !q.brand && !q.platform) {
    // The media adapter validates whole days first and applies adIds in memory.
    // Passing the full set once avoids reloading every day for each 500-ad slice.
    const batch = await readMediaFacts({ from: period.from, to: period.to, adIds }, db, now);
    for (const fact of batch.accepted) {
      if (!spending.has(fact.adId)) spending.set(fact.adId, new Map());
      const row = spending.get(fact.adId)!;
      const amount = fact._sum.spend!;
      row.set(fact.currency, row.get(fact.currency)?.plus(amount) || amount);
    }
  }
  const breakdown = [...groups.values()]
    .map((group) => ({
      id: group.id,
      name: group.name,
      ...summarizeSocial(group.rows),
      spend: [...(spending.get(group.id) || [])].map(([currency, value]) => ({ currency, amount: value.toFixed(2) })),
      assets: [...new Set(group.rows.map((r) => r.assetName))],
    }))
    .sort((a, b) => b.totals.comments - a.totals.comments || b.totals.dm - a.totals.dm || a.id.localeCompare(b.id));
  const filtered = q.dimension ? groups.get(q.dimension)?.rows || [] : rows;
  const heat = new Map<number, Touch[]>();
  for (const row of filtered.filter((r) => r.metric === q.heat)) {
    const key = bucket(row, q.clock, timezone);
    if (!heat.has(key)) heat.set(key, []);
    heat.get(key)!.push(row);
  }
  const cells = [...heat.entries()].map(([key, events]) => ({
    key,
    count: events.length,
    customers: new Set(events.flatMap((e) => (e.customerId ? [e.customerId] : []))).size,
    median: percentile(
      events.flatMap((e) => (e.minutes === undefined ? [] : [e.minutes])),
      0.5,
    ),
  }));
  const unique = new Map<string, Touch>();
  for (const r of filtered) {
    if (q.metric !== r.metric || (q.slot !== '' && Number(q.slot) !== bucket(r, q.clock, timezone))) continue;
    if (!unique.has(r.key) || unique.get(r.key)!.at > r.at) unique.set(r.key, r);
  }
  const ordered = [...unique.values()].sort((a, b) => +b.at - +a.at || a.key.localeCompare(b.key));
  const pages = Math.max(1, Math.ceil(ordered.length / 25)),
    page = Math.min(q.page, pages);
  const list = ordered.slice((page - 1) * 25, page * 25).map((r) => ({
    ...r,
    at: r.at.toISOString(),
    time: formatInTimeZone(r.at, timezone, 'yyyy-MM-dd HH:mm'),
    local: r.timezone ? formatInTimeZone(r.at, r.timezone, 'yyyy-MM-dd HH:mm') : null,
  }));
  const complete = status.length > 0 && status.every((s) => s.dm.complete && s.comments.complete);
  const optionsFor = (by: 'post' | 'ad') => [
    ...new Map(
      result.events
        .map((r) => dimension(r, by))
        .filter((d) => d.id !== '~none')
        .map((d) => [d.id, d.name]),
    ),
  ];
  return {
    timezone,
    query: { ...q, from: period.from, to: period.to },
    now: now.toISOString(),
    groupMinutes: opt.groupMinutes,
    summary,
    breakdown,
    excluded: result.excluded,
    status,
    complete,
    cells,
    current: q.dimension ? groups.get(q.dimension)?.name || '分组暂无记录' : '',
    total: ordered.length,
    list,
    page,
    pages,
    options: {
      assets: assets.map((a) => ({ id: a.id, name: a.name, platform: a.platform, brand: a.brand })),
      posts: optionsFor('post'),
      ads: optionsFor('ad'),
      countries: [...new Set(result.events.map((r) => r.country).filter(Boolean))].sort(),
    },
  };
}
export type SocialReport = Awaited<ReturnType<typeof socialAnalytics>>;
