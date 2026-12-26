import type { Prisma } from '@prisma/client';
import { scope, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import { identityKey } from '@/lib/contact-identity';
import { pendingReplies, type WaitingRoom } from './crm-pending-reply-service';
import { socialPending } from './social-inbox-service';

export type QueueVisitor = { id: string; name: string; rooms: WaitingRoom[] };
export const roomHref = (room: WaitingRoom) =>
  room.social?.href ||
  '/messages?customer=' +
    encodeURIComponent(room.customerId) +
    (room.conversationId
      ? '&conversation=' + encodeURIComponent(room.conversationId)
      : room.archive
        ? '&archive=' + encodeURIComponent(room.archive)
        : '');

export function describeRoom(room: WaitingRoom) {
  const social = room.social;
  return {
    kind: social?.kind || ('DM' as const),
    platform: social?.platform || ('WHATSAPP' as const),
    asset: social
      ? [social.platform === 'FACEBOOK' ? 'Facebook' : 'Instagram', social.brand, social.assetName].filter(Boolean).join(' · ')
      : 'WhatsApp · ' + (room.account || '业务号待核对'),
    since: room.since.toISOString(),
    href: roomHref(room),
    gapSince: social?.gapSince?.toISOString() || null,
    needsReview: !social && !room.conversationId,
    category: social?.category || '',
  };
}

/** Keep the WhatsApp adapter WhatsApp-only. Customer-level work queues also include
 * authorized social tasks. A second customer scope is applied for filters/owner changes.
 * Unidentified visitors must never affect distinct customer counts. */
export async function authorizedQueue(user: Actor, base: Prisma.CustomerWhereInput, includeVisitors = false) {
  const where = { AND: [scope(user), base] };
  const [replies, social] = await Promise.all([pendingReplies(where), socialPending(user, undefined, includeVisitors)]);
  const visitors = new Map<string, QueueVisitor>();
  const ids = [...new Set(social.flatMap((s) => (s.customerId ? [s.customerId] : [])))];
  const allowed = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 500) {
    const page = await db.customer.findMany({
      where: { AND: [where, { id: { in: ids.slice(offset, offset + 500) } }] },
      select: { id: true },
    });
    for (const row of page) allowed.add(row.id);
  }
  for (const item of social) {
    const room: WaitingRoom = {
      customerId: item.customerId || '',
      since: item.pendingSince,
      incoming: 1,
      historical: 0,
      social: {
        id: item.id,
        kind: item.kind,
        platform: item.platform,
        assetName: item.assetName,
        brand: item.brand,
        href: item.href,
        category: item.category,
        gapSince: item.gapSince,
      },
    };
    if (item.customerId && allowed.has(item.customerId)) {
      const current = replies.get(item.customerId) || [];
      current.push(room);
      replies.set(item.customerId, current);
    } else if (!item.customerId && includeVisitors) {
      const key = 'visitor:' + identityKey(item.platform, item.assetId, item.visitorId);
      const current = visitors.get(key) || { id: key, name: item.name, rooms: [] as WaitingRoom[] };
      current.rooms.push(room);
      visitors.set(key, current);
    }
  }
  const byAge = (a: WaitingRoom, b: WaitingRoom) => +a.since - +b.since || roomHref(a).localeCompare(roomHref(b));
  for (const rows of replies.values()) rows.sort(byAge);
  for (const v of visitors.values()) v.rooms.sort(byAge);
  return { replies, visitors };
}

export async function authorizedReplies(user: Actor, base: Prisma.CustomerWhereInput) {
  return (await authorizedQueue(user, base)).replies;
}
