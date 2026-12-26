import { authorizedReplies } from './crm-queue-service';
import { db } from '@/lib/db';
import { scope, type Actor } from '@/lib/auth';
import { identityKey } from '@/lib/contact-identity';
import { workRows, workFilters } from './crm-work-service';

type Work = Awaited<ReturnType<typeof workRows>> extends Map<string, infer R> ? R : never;
function warning(id: string, owner: string, w?: Work) {
  if (!w?.timing?.level || !w.since || !(w.contact || w.reply)) return;
  const kind = (w.reply ? 'CRM_REPLY_' : 'CRM_START_') + w.timing.level;
  return {
    id: identityKey('crm', id, owner, kind, w.since.toISOString(), w.replyHref || w.conversationId || '').slice(0, 36),
    kind,
  };
}
// Runs on the existing workflow safety pass. sentAt excludes these in-app entries from push delivery.
export async function syncWarnings(user: Actor, now = new Date()) {
  const setting = await db.setting.findUniqueOrThrow({ where: { id: 'system' } });
  const base = { ...scope(user), pendingAssignment: false };
  const replies = await authorizedReplies(user,base);
  const { contact, reply } = await workFilters(setting.timezone, [], now, base, replies);
  let cursor = '',
    added = 0;
  for (;;) {
    const rows = await db.customer.findMany({
      where: { ...base, id: { gt: cursor }, OR: [contact, reply] },
      orderBy: { id: 'asc' },
      select: { id: true, ownerId: true },
      take: 200,
    });
    if (!rows.length) break;
    cursor = rows.at(-1)!.id;
    const items = await workRows(
      base,
      rows.map((r) => r.id),
      now, setting, replies,
    );
    const data = rows.flatMap((r) => {
      const key = warning(r.id, r.ownerId, items.get(r.id));
      return key ? [{ ...key, customerId: r.id, recipientId: r.ownerId, sentAt: now }] : [];
    });
    if (data.length) added += (await db.leadAlert.createMany({ data, skipDuplicates: true })).count;
  }
  return added;
}
export async function activeWarnings(user: Actor, now: Date, since: Date) {
  const base = { ...scope(user), ownerId: user.id, pendingAssignment: false };
  const rows = await db.leadAlert.findMany({
    where: { recipientId: user.id, kind: { startsWith: 'CRM_' }, createdAt: { gte: since }, customer: base },
    include: { customer: { select: { name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  if (!rows.length) return [];
  const work = await workRows(
    base,
    rows.map((r) => r.customerId),
    now, undefined, await authorizedReplies(user,{...base,id:{in:rows.map(r=>r.customerId)}}),
  );
  return rows.flatMap((a) => {
    const w = work.get(a.customerId),
      key = warning(a.customerId, user.id, w);
    return w && key?.id === a.id
      ? [
          {
            id: 'work:' + a.id,
            kind: 'TASK_OVERDUE' as const,
            urgent: false,
            ring: 'none' as const,
            at: a.createdAt.toISOString(),
            title: (w.reply ? '待回复' : '未联系') + ' · ' + w.timing!.level + ' 级预警',
            body: a.customer.name + ' · 工作时间 ' + w.timing!.working + ' 分钟',
            href: w.reply
              ? w.replyHref || '/messages?customer=' + encodeURIComponent(a.customerId) + (w.conversationId ? '&conversation=' + encodeURIComponent(w.conversationId) : '')
              : '/customers/' + a.customerId,
          },
        ]
      : [];
  });
}
