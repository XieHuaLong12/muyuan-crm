import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { HttpError, requireAdmin, scope, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import { identityKey } from '@/lib/contact-identity';
import { currentCustomers } from '@/lib/customer-group';
import { gupshupSource } from '@/lib/gupshup';
import { analysisPeriod } from '@/lib/analytics-period';
import { policyFor } from '@/lib/crm-policy';
import { DAY, readConfig } from '@/lib/outreach';
import {
  confirmed, receipt, replyEvidence, summarizeTemplates, templateEntry, templateFilter, unresolved, watchKeys,
  type TemplateAnalyticsData, type TemplateRecord, type WatchItem,
} from '@/lib/template-analytics';
import { businessKey, maskAccount } from './wa-business-service';
import { visibleWaHistory } from './wa-metric-visibility';
import { templatesConfigured } from './whatsapp-template-service';
import { analysisCatalog } from './template-analytics-catalog';
import { socialThreadScope } from './social-policy';
import { loadContactEvents } from './contact-window-service';

const WATCH = 'wa-template-analysis';
const CATALOG = 'wa-template-catalog';
const directory = z.object({ connection: z.string(), items: z.array(templateEntry) });
const idFor = (account: string, id: string, language: string) =>
  identityKey('gupshup', account, id, language.toLowerCase().replace(/-/g, '_'));
const preference = (userId: string, view: string) => db.userViewPreference.findUnique({
  where: { userId_view: { userId, view } }, select: { columns: true, updatedAt: true },
});
const save = (userId: string, view: string, columns: Prisma.InputJsonValue) =>
  db.userViewPreference.upsert({
    where: { userId_view: { userId, view } }, create: { userId, view, columns }, update: { columns },
    select: { updatedAt: true },
  });

async function connectionFor(user: Actor) {
  if (user.role !== 'ADMIN' || !templatesConfigured()) return null;
  const account = gupshupSource();
  if (!account) return null;
  const key = businessKey('gupshup', account);
  const policy = await db.inboxBusinessPolicy.findUnique({ where: { key }, select: { mode: true, version: true } });
  if (policy?.mode === 'REVOKED') return null;
  return { account, stamp: identityKey(key, process.env.GUPSHUP_APP_ID!.trim(), String(policy?.version ?? 0)) };
}

async function sync(user: Actor) {
  requireAdmin(user);
  const connection = await connectionFor(user);
  if (!connection) throw new HttpError(409, '请先连接可用的 Gupshup 业务号');
  const rows = await analysisCatalog();
  if ((await connectionFor(user))?.stamp !== connection.stamp) throw new HttpError(409, '业务号已变更，请重新同步');
  const items = rows.map(({ id, name, language, type, status }) => templateEntry.parse({
    key: idFor(connection.account, id, language), name, language, type, status, account: maskAccount(connection.account),
  }));
  await save(user.id, CATALOG, { connection: connection.stamp, items });
}

const sentSnapshot = z.object({
  id: z.string().trim().min(1).max(191).optional(), language: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(200),
  type: z.enum(['TEXT', 'IMAGE']).optional(), imageUrl: z.string().nullish(),
});

// Never match a script assignment or a piece of message text. The send ledger is authoritative.
export function sentTemplate(m: { raw: string; sendTemplateId: string | null; providerAccountId: string | null }) {
  if (!m.providerAccountId?.trim()) return null;
  let entry: unknown;
  try { entry = JSON.parse(m.raw)?.template; } catch { return null; }
  const snapshot = sentSnapshot.safeParse(entry);
  if (!snapshot.success) return null;
  const { name, language, type, imageUrl, id } = snapshot.data;
  const actual = m.sendTemplateId?.trim() ?? id;
  if (!actual || (id && actual !== id)) return null;
  // Original CRM only sends text. Its mattress picker records imageUrl on image sends.
  // Never serialize media URLs, rendered body, raw payload or customer numbers into this report.
  return {
    key: idFor(m.providerAccountId, actual, language), name, language, type: type ?? (imageUrl ? 'IMAGE' : 'TEXT'),
    account: maskAccount(m.providerAccountId), status: 'HISTORY',
  } satisfies WatchItem;
}

const templates: Prisma.WhatsAppMessageWhereInput = {
  source: 'gupshup', direction: 'OUTBOUND', messageType: 'TEMPLATE', requestId: { not: null },
  providerAccountId: { not: null }, OR: [{ countsContact: true }, { countsContact: null }],
};
const identity = { id: true, raw: true, sendTemplateId: true, providerAccountId: true } as const;
const order = [{ sentAt: 'asc' }, { id: 'asc' }] satisfies Prisma.WhatsAppMessageOrderByWithRelationInput[];

// 语言在发送快照内，同一平台 ID 可能有多种语言。流式读取有权限的快照，
// 只保留每种身份的最新有效描述与筛选期间的候选客户 ID，不能让残缺的新记录遮住旧记录。
async function history(base: Prisma.CustomerWhereInput, watched: Set<string>, start: Date, end: Date, now: Date) {
  const catalog = new Map<string, WatchItem>();
  const latest = new Map<string, number>();
  const candidates = new Set<string>();
  let after = '';
  for (;;) {
    const batch = await db.whatsAppMessage.findMany({
      where: { ...templates, customer: base, sentAt: { lte: now }, id: { gt: after } },
      orderBy: { id: 'asc' }, take: 500, select: { ...identity, sentAt: true, customerId: true },
    });
    for (const message of batch) {
      const item = sentTemplate(message);
      if (!item) continue;
      if ((latest.get(item.key) ?? -Infinity) <= +message.sentAt) {
        catalog.set(item.key, item);
        latest.set(item.key, +message.sentAt);
      }
      if (watched.has(item.key) && message.sentAt >= start && message.sentAt < end) candidates.add(message.customerId);
    }
    if (batch.length < 500) break;
    after = batch[batch.length - 1].id;
  }
  return { catalog, candidates: [...candidates] };
}

// 只取已有私信的首发时刻，不向页面返回社交账号、联系人或正文。
async function socialFirst(user: Actor, customerIds: string[], until: Date) {
  const rows = await db.socialThread.findMany({
    where: { AND: [socialThreadScope(user), { kind: 'DM', category: { not: 'SPAM' }, visitor: { customerId: { in: customerIds } } }] },
    select: {
      visitor: { select: { customerId: true } },
      messages: {
        where: { direction: 'OUTBOUND', countsContact: true, deletedAt: null, status: { in: confirmed }, sentAt: { lt: until } },
        orderBy: { sentAt: 'asc' }, take: 1, select: { sentAt: true },
      },
    },
  });
  const first = new Map<string, number>();
  for (const row of rows) {
    const id = row.visitor.customerId, at = row.messages[0]?.sentAt;
    if (id && at) first.set(id, Math.min(first.get(id) ?? Infinity, +at));
  }
  return first;
}

type Change = { action: 'save'; keys: unknown } | { action: 'sync' };
export async function templateAnalytics(
  user: Actor, input: unknown = {}, change?: Change, now = new Date(),
): Promise<TemplateAnalyticsData> {
  const query = templateFilter.parse(input);
  const settings = await db.setting.findUniqueOrThrow({
    where: { id: 'system' },
    select: { timezone: true, crmPolicy: true, workStartHour: true, workEndHour: true, outreachConfig: true },
  });
  const period = analysisPeriod(query, settings.timezone, now);
  if (change?.action === 'sync') await sync(user);
  const base: Prisma.CustomerWhereInput = {
    AND: [scope(user), currentCustomers, { historyState: null }, await visibleWaHistory()],
  };
  const [watch, cached, connection] = await Promise.all([
    preference(user.id, WATCH), preference(user.id, CATALOG), connectionFor(user),
  ]);
  const keys = new Set(change?.action === 'save'
    ? watchKeys.parse(change.keys) : watchKeys.catch([]).parse(watch?.columns));
  const { catalog, candidates } = await history(base, keys, period.start, period.end, now);
  const saved = directory.safeParse(cached?.columns);
  const live = connection && saved.success && saved.data.connection === connection.stamp ? saved.data.items : null;
  if (live) for (const item of live) {
    const previous = catalog.get(item.key);
    catalog.set(item.key, item.type === 'UNKNOWN' && previous ? { ...item, type: previous.type } : item);
  }
  const selected = [...keys].filter(key => catalog.has(key));
  if (change?.action === 'save') {
    if (selected.length !== keys.size) throw new HttpError(409, '可见的模板已变化，请刷新后重新选择');
    await save(user.id, WATCH, selected);
  }

  const buckets = new Map(selected.map(key => [key, [] as TemplateRecord[]]));
  const policy = policyFor(settings);
  const opt = { now, period, calendar: policy.reply, contact: policy.contact,
    groupMinutes: readConfig(settings.outreachConfig).groupMinutes };
  const attempts = { ...templates, sentAt: { gte: period.start, lt: period.end, lte: now } };
  const progressEnd = new Date(Math.min(+now, +period.end + 30 * DAY));
  for (let offset = 0; offset < candidates.length; offset += 250) {
    const batch = candidates.slice(offset, offset + 250);
    const [customers, social, reversals] = await Promise.all([db.customer.findMany({
      where: { AND: [base, { id: { in: batch } }] },
      select: {
        id: true, name: true, leadGrade: true, country: true, firstContactAt: true, manualContactAt: true, contactedAt: true,
        outreachExposure: { select: { groupKey: true, firstAt: true, grade: true, country: true } },
        outreachTouches: {
          where: { code: 'T0', cycle: 0, judgeStatus: { not: 'VOID' } }, orderBy: order, take: 2,
          select: { groupKey: true, grade: true, repliedAt: true, replyQuality: true, sentAt: true },
        },
        // Establish the first successful outbound before filtering by date, provider or watch list.
        whatsappMessages: {
          where: { direction: 'OUTBOUND', status: { in: confirmed }, OR: [{ countsContact: true }, { countsContact: null }] },
          orderBy: order, take: 1, select: { id: true, sentAt: true },
        },
        quotations: { where: { status: 'SENT', sentAt: { lte: progressEnd } }, select: { sentAt: true } },
        orders: { where: { status: { not: 'CANCELLED' }, orderDate: { gte: period.start, lte: progressEnd } }, select: { orderDate: true } },
      },
    }), socialFirst(user, batch, period.end), db.whatsAppMessage.findMany({
      where: { customerId: { in: batch }, customer: base, direction: 'OUTBOUND', status: 'FAILED', confirmedAt: { not: null } },
      select: { id: true, customerId: true, sentAt: true },
    })]);
    if (!customers.length) continue;
    // 成功后被平台撤回的首联可能还保存在客户快照，不能据此排除后续首次成功的重试。
    const reversedIds = new Set(reversals.map(r => r.id));
    const reversedTimes = new Set(reversals.map(r => r.customerId + ':' + +r.sentAt));
    const byId = new Map(customers.map(c => [c.id, c]));
    const messages = await db.whatsAppMessage.findMany({
      where: { ...attempts, customerId: { in: [...byId.keys()] }, customer: base },
      orderBy: order,
      select: { ...identity, customerId: true, sentAt: true, status: true, readAt: true, deliveredAt: true, conversationId: true },
    });
    const eligible = messages.flatMap(message => {
      const m = { ...message, status: message.status.toUpperCase() };
      const c = byId.get(m.customerId);
      const item = sentTemplate(m);
      if (!item || !buckets.has(item.key) || !c) return [];
      const first = c.whatsappMessages[0];
      const exposure = c.outreachExposure && !reversedIds.has(c.outreachExposure.groupKey) ? c.outreachExposure : null;
      const touches = c.outreachTouches.filter(t => !reversedIds.has(t.groupKey));
      const touch = touches[0];
      const sent = confirmed.includes(m.status);
      if (sent ? first?.id !== m.id : first && first.sentAt <= m.sentAt) return [];
      // Social replies and sent quotations can establish first contact outside WhatsApp.
      const prior = [c.firstContactAt, c.contactedAt].some(at =>
        at && at < m.sentAt && !reversedTimes.has(c.id + ':' + +at));
      if (prior || (social.get(c.id) ?? Infinity) < +m.sentAt ||
          c.quotations.some(q => q.sentAt && q.sentAt < m.sentAt) ||
          (c.manualContactAt && c.manualContactAt < m.sentAt) ||
          (exposure && exposure.firstAt < m.sentAt && exposure.groupKey !== m.id) ||
          (touch && touch.sentAt < m.sentAt && touch.groupKey !== m.id)) return [];
      const grade = exposure?.grade || touch?.grade || c.leadGrade;
      if (query.grade !== 'ALL' && grade !== query.grade) return [];
      const conflict = (exposure && exposure.groupKey !== m.id) || (touch && touch.groupKey !== m.id) || touches.length > 1;
      return [{ c, m, key: item.key, grade, country: exposure?.country || c.country, touch, sent, conflict }];
    });
    const measurable = eligible.filter(row => row.sent && !row.conflict);
    const stamps = measurable.map(row => +row.m.sentAt);
    const events = measurable.length ? await loadContactEvents(
      user, measurable.map(row => row.c.id), new Date(Math.min(+now, Math.max(...stamps) + DAY)),
      { since: new Date(Math.min(...stamps)), restricted: new Set() },
    ) : null;
    for (const { c, m, key, grade, country, touch, sent, conflict } of eligible) {
      const data = sent && !conflict ? events?.(c.id) : null;
      const result = !sent ? unresolved(m.status === 'FAILED' ? 'failed' : 'queued')
        : data ? replyEvidence(m, data.rooms, data.reviews, opt, touch) : unresolved('unknown');
      const within30 = (when: Date | null) => !!when && when >= m.sentAt && +when <= +m.sentAt + 30 * DAY;
      buckets.get(key)!.push({
        ...result, ...receipt(m), at: m.sentAt.toISOString(), status: m.status,
        name: c.name, customerId: c.id, grade, country,
        href: '/messages?customer=' + encodeURIComponent(c.id) + (m.conversationId ? '&conversation=' + encodeURIComponent(m.conversationId) : ''),
        quoted: sent && c.quotations.some(q => within30(q.sentAt)), ordered: sent && c.orders.some(o => within30(o.orderDate)),
      });
    }
  }
  const lines = selected.map(key => {
    const rows = buckets.get(key)!.sort((a, b) => b.at.localeCompare(a.at));
    return { ...catalog.get(key)!, metrics: summarizeTemplates(rows), truncated: rows.length > 100, records: rows.slice(0, 100) };
  });
  return {
    query, from: period.from, to: period.to, timezone: period.timezone, asOf: now.toISOString(), selected, lines,
    catalog: [...catalog.values()].sort((a, b) => a.name.localeCompare(b.name)),
    canSync: !!connection, syncedAt: live ? cached!.updatedAt.toISOString() : null,
    overall: summarizeTemplates([...buckets.values()].flat()),
  };
}
