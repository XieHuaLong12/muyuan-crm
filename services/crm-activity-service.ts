import { visibleLegacyTaskSource, visibleLegacyFollowUps } from './wa-legacy-visibility';
import { socialEvidence } from './crm-touch-service';
import { z } from 'zod';
import { db } from '@/lib/db';
import { type Actor, HttpError, scope } from '@/lib/auth';
import { choiceText } from '@/lib/lead-presentation';
import { stages } from '@/lib/constants';
import { quotationAmount } from '@/lib/quotation-amount';
import { allowedWaMessages } from './wa-visibility';
import { requiredPermissions, socialHref, socialThreadScope } from './social-policy';
import { quoteResults } from './crm-quote-result-service';

const id = z.string().trim().min(1).max(191);
const request = z.object({
  customerId: id,
  category: z.enum(['all', 'lead', 'chat', 'work', 'sale']).default('all'),
  cursor: z.string().trim().max(1200).optional(),
  limit: z.coerce.number().int().min(1).max(40).default(20),
});
const key = z.object({ at: z.string().datetime(), source: id, id });
type Event = z.infer<typeof key> & { title: string; text: string; href: string; detail?: string };
function cursorOf(value?: string) {
  if (!value) return;
  try {
    return key.parse(JSON.parse(Buffer.from(value, 'base64url').toString()));
  } catch {
    throw new HttpError(400, '时间线游标无效，请从第一页读取');
  }
}
const stage = (name: string | null) => (name ? stages[name as keyof typeof stages] || name : '建档');
function needs(text: string) {
  try {
    const v = JSON.parse(text);
    return [v.productInterest, v.productModel, v.quantity, v.purchaseTimeline]
      .filter(Boolean)
      .map((t) => choiceText(String(t)))
      .join(' · ');
  } catch {
    return '原始数据格式异常，查看留资记录核对';
  }
}

/** Every feed uses the same keyset (time, source, id). Taking N+1 per feed is enough
 * to merge a page with no per-row queries or skipped ties, even for bulk imports. */
export async function salesActivity(user: Actor, input: unknown) {
  const { customerId, category, cursor, limit } = request.parse(input);
  const person = await db.customer.findFirst({ where: { id: customerId, ...scope(user) }, select: { id: true } });
  if (!person) throw new HttpError(404, '客户不存在或无权查看');
  const before = cursorOf(cursor);
  const take = limit + 1;
  const bound = (source: string, column: string) => {
    if (!before) return {};
    const date = new Date(before.at);
    if (before.source === source) return { OR: [{ [column]: { lt: date } }, { [column]: date, id: { lt: before.id } }] };
    return { [column]: source < before.source ? { lte: date } : { lt: date } };
  };
  const rows: Event[] = [];
  const add = (source: string, id: string, at: Date, title: string, text: string, href = '', detail?: string) => {
    rows.push({ source, id, at: at.toISOString(), title, text, href, ...(detail ? { detail } : {}) });
  };
  const base = { customerId, customer: scope(user) };
  const waVisible = await allowedWaMessages();
  const privateAssets = ['FACEBOOK', 'INSTAGRAM'].map((platform) => ({
    platform,
    AND: requiredPermissions(platform, 'DM').map((p) => ({ permissions: { array_contains: p } })),
  }));
  const thread = { AND: [socialThreadScope(user), { visitor: { customerId } }] };
  const customerHref = '/customers/' + encodeURIComponent(customerId);
  const roomHref = (m: { id: string; conversationId: string | null }) =>
    '/messages?' +
    new URLSearchParams({
      customer: customerId,
      message: m.id,
      ...(m.conversationId ? { conversation: m.conversationId } : { archive: m.id }),
    });
  const active = (group: string) => category === 'all' || category === group;
  await Promise.all([
    active('lead') &&
      (async () => {
        const evidence = await socialEvidence(user, [customerId]);
        const [leads, missing, forms] = await Promise.all([
          db.customerLeadAttribution.findMany({
            where: { ...base, AND: [evidence.leads], occurredAt: { not: null }, ...bound('lead', 'occurredAt') },
            take,
            orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
          }),
          db.customerLeadAttribution.findMany({
            where: { ...base, AND: [evidence.leads], occurredAt: null, ...bound('unknown', 'createdAt') },
            take,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          }),
          db.leadSubmission.findMany({
            where: { ...base, ...bound('form', 'occurredAt') },
            take,
            orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
            select: { id: true, ordinal: true, occurredAt: true, values: true },
          }),
        ]);
        for (const l of [...leads, ...missing]) {
          const manual = l.source === 'MANUAL';
          const data = l.answers as { channel?: string; description?: string } | null;
          add(
            l.occurredAt ? 'lead' : 'unknown',
            l.id,
            l.occurredAt || l.createdAt,
            (manual ? '人工标记' : l.adId && l.status === 'MATCHED' ? '广告触点' : '来源待核对') +
              (!l.occurredAt ? ' · 记录时间' : ''),
            [l.platform, l.formName, l.campaignName, l.adsetName, l.adName || l.adId, manual ? data?.description : '']
              .filter(Boolean)
              .join(' · ') || l.source,
            user.role === 'ADMIN' && l.adId && l.status === 'MATCHED'
              ? '/analytics/ads/' +
                  encodeURIComponent(l.adId) +
                  (l.accountId ? '?accountId=' + encodeURIComponent(l.accountId) : '')
              : '',
          );
        }
        for (const f of forms)
          add(
            'form',
            f.id,
            f.occurredAt,
            '第 ' + f.ordinal + ' 次询盘',
            needs(f.values),
            customerHref + '?tab=records&submission=' + encodeURIComponent(f.id) + '#submission-' + encodeURIComponent(f.id),
          );
      })(),
    active('chat') &&
      (async () => {
        const [wa, messages, invites] = await Promise.all([
          db.whatsAppMessage.findMany({
            where: { ...base, ...waVisible, ...bound('wa', 'sentAt') },
            take,
            orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
            select: {
              id: true,
              conversationId: true,
              direction: true,
              content: true,
              status: true,
              sentAt: true,
              messageType: true,
            },
          }),
          db.socialMessage.findMany({
            where: { thread, deletedAt: null, ...bound('social', 'sentAt') },
            take,
            orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
            select: {
              id: true,
              text: true,
              sentAt: true,
              direction: true,
              status: true,
              thread: { select: { id: true, kind: true, asset: { select: { name: true, platform: true } } } },
            },
          }),
          db.socialAction.findMany({
            where: {
              thread,
              asset: { OR: privateAssets },
              kind: 'INVITE',
              status: 'SENT',
              sentAt: { not: null },
              ...bound('invite', 'sentAt'),
            },
            take,
            orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
            select: { id: true, sentAt: true, text: true, threadId: true },
          }),
        ]);
        for (const m of wa)
          add(
            'wa',
            m.id,
            m.sentAt,
            'WhatsApp · ' + (m.direction === 'INBOUND' ? '收到' : m.status),
            m.content || m.messageType,
            roomHref(m),
          );
        for (const m of messages)
          add(
            'social',
            m.id,
            m.sentAt,
            [
              m.thread.asset.platform,
              m.thread.asset.name,
              m.thread.kind === 'COMMENT' ? '评论' : '私信',
              m.direction === 'INBOUND' ? '收到' : m.status,
            ].join(' · '),
            m.text || '媒体消息',
            socialHref(m.thread.id),
          );
        for (const m of invites) add('invite', m.id, m.sentAt!, '私下邀请', m.text || '', socialHref(m.threadId));
      })(),
    active('work') &&
      (async () => {
        const [follows, tasks, history, samples] = await Promise.all([
          db.followUp.findMany({
            where: { ...base, AND: await visibleLegacyFollowUps(user), ...bound('note', 'followUpAt') },
            take,
            orderBy: [{ followUpAt: 'desc' }, { id: 'desc' }],
          }),
          db.task.findMany({
            where: {
              ...base,
              AND: await visibleLegacyTaskSource(),
              type: { in: ['FOLLOW_UP', 'SAMPLE'] },
              ...bound('task', 'createdAt'),
            },
            take,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          }),
          db.stageHistory.findMany({
            where: { ...base, ...bound('stage', 'changedAt') },
            take,
            orderBy: [{ changedAt: 'desc' }, { id: 'desc' }],
          }),
          db.workflowEvent.findMany({
            where: { ...base, kind: 'SAMPLE_SENT', ...bound('sample', 'happenedAt') },
            take,
            orderBy: [{ happenedAt: 'desc' }, { id: 'desc' }],
            select: { id: true, happenedAt: true, description: true },
          }),
        ]);
        for (const sample of samples)
          add('sample', sample.id, sample.happenedAt, '登记寄样', sample.description, customerHref + '?tab=follow');
        for (const f of follows) add('note', f.id, f.followUpAt, '跟进记录', f.content);
        for (const h of history) add('stage', h.id, h.changedAt, stage(h.fromStage) + ' → ' + stage(h.toStage), h.note);
        const promises = tasks.filter((t) => t.source === 'PROMISE');
        const refs = promises.length
          ? await db.identityAudit.findMany({
              where: {
                entityType: 'CRM_WORK',
                entityId: customerId,
                reason: 'promise',
                OR: promises.map((p) => ({ detail: { path: '$.taskId', equals: p.id } })),
              },
              select: { detail: true },
            })
          : [];
        const byTask = new Map(
          refs.map((r) => {
            const value = r.detail as { taskId: string; source: string; messageId: string };
            return [value.taskId, value];
          }),
        );
        const ids = (source: string) => [...byTask.values()].filter((m) => m.source === source).map((m) => m.messageId);
        const [wa, social] = await Promise.all([
          refs.length
            ? db.whatsAppMessage.findMany({
                where: { ...base, ...waVisible, id: { in: ids('whatsapp') } },
                select: { id: true, conversationId: true },
              })
            : [],
          refs.length
            ? db.socialMessage.findMany({
                where: { thread, deletedAt: null, id: { in: ids('social') } },
                select: { id: true, threadId: true },
              })
            : [],
        ]);
        for (const t of tasks) {
          const ref = byTask.get(t.id);
          const m = ref && wa.find((v) => v.id === ref.messageId),
            s = ref && social.find((v) => v.id === ref.messageId);
          const status = t.deletedAt ? '已取消' : t.status === 'DONE' ? '已完成' : '待处理';
          const kind = t.source === 'PROMISE' ? '承诺' : t.type === 'SAMPLE' ? '样品' : '跟进计划';
          add(
            'task',
            t.id,
            t.createdAt,
            kind + ' · ' + status,
            t.title,
            m ? roomHref(m) : s ? socialHref(s.threadId) : '',
            ref && !m && !s ? '原消息已撤回或无权查看' : '',
          );
        }
      })(),
    active('sale') &&
      (async () => {
        const [quotes, sent, orders, deals, zone, decisions] = await Promise.all([
          db.quotation.findMany({
            where: { ...base, ...bound('quote', 'createdAt') },
            take,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          }),
          db.quotation.findMany({
            where: { ...base, sentAt: { not: null }, ...bound('sent', 'sentAt') },
            take,
            orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
          }),
          db.order.findMany({
            where: { ...base, ...bound('order', 'orderDate') },
            take,
            orderBy: [{ orderDate: 'desc' }, { id: 'desc' }],
          }),
          db.deal.findMany({
            where: { ...base, order: null, ...bound('deal', 'dealDate') },
            take,
            orderBy: [{ dealDate: 'desc' }, { id: 'desc' }],
          }),
          db.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { timezone: true } }),
          db.identityAudit.findMany({
            where: { entityType: 'CRM_QUOTE', toCustomerId: customerId, ...bound('decision', 'createdAt') },
            take,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { id: true, entityId: true, reason: true, createdAt: true, detail: true },
          }),
        ]);
        const labels: Record<string, string> = {
          ACCEPTED: '已接受',
          WITHDRAWN: '已撤销',
          EXPIRED: '已失效',
          RESTORED: '已更正',
        };
        for (const d of decisions) {
          const action = (d.detail as { action?: string } | null)?.action || '';
          if (Object.hasOwn(labels, action))
            add('decision', d.id, d.createdAt, '报价 · ' + labels[action], d.reason, '/products/quotes/' + d.entityId);
        }
        const state = await quoteResults(quotes, zone.timezone);
        for (const q of quotes)
          add(
            'quote',
            q.id,
            q.createdAt,
            '报价 ' + q.quoteNumber + ' · ' + state.get(q.id)!.label,
            [q.product, q.currency + ' ' + quotationAmount(q).toFixed(2), q.incoterm, q.destination]
              .filter(Boolean)
              .join(' · '),
            '/products/quotes/' + q.id,
          );
        for (const q of sent) add('sent', q.id, q.sentAt!, '登记报价已发', q.quoteNumber, '/products/quotes/' + q.id);
        for (const o of orders)
          add(
            'order',
            o.id,
            o.orderDate,
            (o.status === 'CANCELLED' ? '订单已取消' : '订单') + ' · ' + o.orderNo,
            o.sourceAmount ? o.currency + ' ' + o.sourceAmount.toFixed(2) : 'CNY ' + o.amountRMB.toFixed(2),
            '/orders/detail/' + o.id,
          );
        for (const d of deals)
          add(
            'deal',
            d.id,
            d.dealDate,
            '历史成交 ' + d.orderNumber,
            d.currency + ' ' + d.dealAmount.toFixed(2),
            customerHref + '?tab=records#sales-orders',
          );
      })(),
  ]);
  rows.sort(
    (a, b) =>
      Date.parse(b.at) - Date.parse(a.at) ||
      (a.source === b.source ? (a.id === b.id ? 0 : a.id > b.id ? -1 : 1) : a.source > b.source ? -1 : 1),
  );
  const page = rows.slice(0, limit);
  const next = rows.length > limit ? Buffer.from(JSON.stringify(key.parse(page.at(-1)))).toString('base64url') : null;
  return { rows: page, next };
}
export type SalesActivity = Awaited<ReturnType<typeof salesActivity>>;
