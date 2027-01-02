import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { scope, type Actor, HttpError } from '@/lib/auth';
import { messagePreview } from '@/lib/message-preview';
import type { SocialThreadRow } from '@/lib/social-contract';
import { inboxSort, rowId } from '@/lib/inbox-context';
import { inboxQuery } from './inbox-service';
import { listSocialThreads, socialListConditions, socialHealth } from './social-inbox-service';
import { pendingReplies } from './crm-pending-reply-service';
import { businessKey, waBusinesses, waProjection, maskAccount } from './wa-business-service';
import { allowedUnmatched, isWithdrawnWa } from './wa-visibility';
import { readableHistoryMessages } from './wa-metric-visibility';
import { tagsOf } from './customer-tag-service';

const id = rowId.optional();
export const roomQuery = inboxQuery.extend({
  platform: z.enum(['FACEBOOK', 'INSTAGRAM', 'WHATSAPP']).optional(),
  assetId: id,
  brand: id,
  kind: z.enum(['DM', 'COMMENT']).optional(),
  postId: id,
  status: z
    .string()
    .max(100)
    .default('')
    .transform((s) => (s ? s.split(',') : []))
    .pipe(z.array(z.enum(['PENDING', 'UNREAD', 'VISITOR', 'DONE', 'IGNORED'])).max(5)),
  category: z.enum(['INQUIRY', 'COMPLAINT', 'SPAM', 'OTHER', 'UNSORTED']).optional(),
  highIntent: z.enum(['0', '1']).optional(),
  group: z.enum(['THREAD', 'POST']).default('THREAD'),
  sort: inboxSort,
  waAfter: id,
  socialAfter: id,
  limit: z.coerce.number().int().min(1).max(60).default(30),
});
type Query = z.infer<typeof roomQuery>;
type RoomStat = {
  id: string;
  customerId: string;
  conversationId: string | null;
  anchor: string;
  lastAt: Date;
  inboundAt: Date | null;
  provider: string;
  accountId: string | null;
  unread: bigint | number;
  newest: string | null;
};
/** A single row per authenticated conversation, or per legacy provider / account / peer.
 * Live ledgers clear only the messages covered by an acknowledged reply. A failed or
 * still queued message is never evidence. This same projection feeds notifications. */
export async function waStats(user: Actor, filters: Prisma.Sql = Prisma.empty, match?: Prisma.Sql) {
  return db.$queryRaw<RoomStat[]>(waStatsSql(user, filters, match));
}
export function waStatsSql(user: Actor, filters: Prisma.Sql, match?: Prisma.Sql, onlyUnread = false) {
  // Evaluate matches on the same visible rows as preview and unread counts.
  // An older match selects the room, not just the matching message as its preview.
  // Group by the complete identity tuple before counting unseen messages.
  // A fixed-width timestamp (20 digits + delimiter) breaks ties by id, keeping
  // the preview stable without independently sorting every window. A confirmed
  // outbound may settle pre-ledger history only. Keep both reads user-specific.
  const search = match ? Prisma.sql`, CASE WHEN ${match} THEN 1 ELSE 0 END AS hit` : Prisma.empty;
  return Prisma.sql`
    WITH visible_wa AS (
      SELECT m.customerId,m.id,m.conversationId,m.sentAt,m.direction,m.source,
        IF(m.conversationId IS NULL,m.source,NULL) AS oldProvider,
        IF(m.conversationId IS NULL,m.providerAccountId,NULL) AS oldAccount,
        IF(m.conversationId IS NULL,m.waId,NULL) AS oldPeer,
        COALESCE(ct.provider,m.source) AS provider,COALESCE(ct.accountId,m.providerAccountId) AS accountId,
        conv.lastCustomerMessageAt AS inboundAt,readState.readAt AS legacyRead,
        ci.messageId AS registered,ci.answeredBy,
        CASE WHEN m.direction='OUTBOUND' AND m.status IN ('SENT','DELIVERED','READ') AND COALESCE(m.countsReply,1)=1
          THEN m.sentAt END AS answered ${search}
      FROM WhatsAppMessage m
      ${onlyUnread ? unreadCandidates : Prisma.empty}
      JOIN Customer c ON c.id=m.customerId
      LEFT JOIN WhatsAppConversation conv ON conv.id=m.conversationId
      LEFT JOIN WhatsAppContact ct ON ct.id=conv.contactId
      LEFT JOIN WhatsAppReadState readState ON readState.customerId=m.customerId AND readState.userId=${user.id}
      LEFT JOIN CrmInbound ci ON ci.messageId=m.id
      LEFT JOIN InboxBusinessPolicy pol ON pol.provider=COALESCE(ct.provider,m.source) AND pol.accountId=COALESCE(ct.accountId,m.providerAccountId)
      WHERE m.messageType NOT IN ('DELETED','REVOKED','EDIT','REVOKE') AND m.status NOT IN ('DELETED','REVOKED')
        AND c.deletedAt IS NULL ${user.role === 'ADMIN' ? Prisma.empty : Prisma.sql`AND c.ownerId=${user.id}`}
        AND (m.conversationId IS NULL OR (ct.customerId=c.id AND ct.status IN ('MATCHED','MANUAL')))
        AND (ci.messageId IS NULL OR (ci.customerId=m.customerId AND (
          (m.conversationId IS NOT NULL AND m.conversationId=ci.conversationId)
          OR (m.conversationId IS NULL AND EXISTS (
            SELECT 1 FROM WhatsAppConversation ic
            JOIN WhatsAppContact ip ON ip.id=ic.contactId
            LEFT JOIN InboxBusinessPolicy ib ON ib.provider=ip.provider AND ib.accountId=ip.accountId
            WHERE ic.id=ci.conversationId AND ip.customerId=m.customerId AND ip.status IN ('MATCHED','MANUAL')
              AND (ib.mode IS NULL OR ib.mode<>'REVOKED')
          ))
        )))
        AND (pol.mode IS NULL OR pol.mode<>'REVOKED')
        AND NOT EXISTS (SELECT 1 FROM InboxBusinessPolicy rawPolicy WHERE rawPolicy.mode='REVOKED'
          AND rawPolicy.provider=m.source AND rawPolicy.accountId=m.providerAccountId) ${filters}
    ), room_summary AS (
      SELECT customerId,conversationId,oldProvider,oldAccount,oldPeer, MIN(id) AS anchor,
        MAX(sentAt) AS lastAt,MAX(inboundAt) AS inboundAt,MAX(provider) AS provider,MAX(accountId) AS accountId,
        SUBSTRING(MAX(CONCAT(DATE_FORMAT(sentAt,'%Y%m%d%H%i%s%f'),'|',id)),22) AS id,
        MAX(answered) AS answered, MAX(legacyRead) AS lastRead
      FROM visible_wa GROUP BY customerId,conversationId,oldProvider,oldAccount,oldPeer
      ${match ? Prisma.sql`HAVING MAX(hit)=1` : Prisma.empty}
    )
    SELECT a.anchor,a.customerId,a.conversationId,a.id,a.lastAt,a.inboundAt,a.provider,a.accountId,
      SUM(CASE WHEN u.id IS NULL THEN 0 ELSE 1 END) AS unread, MAX(CONCAT(DATE_FORMAT(u.sentAt,'%Y%m%d%H%i%s%f'),'|',u.id)) AS newest
    FROM room_summary a
    LEFT JOIN (SELECT threadId,MAX(readAt) AS seen FROM InboxPreference WHERE userId=${user.id} GROUP BY threadId) p
        ON p.threadId=COALESCE(a.conversationId,a.anchor)
    LEFT JOIN visible_wa u ON u.customerId=a.customerId AND u.conversationId<=>a.conversationId
      AND u.oldProvider<=>a.oldProvider AND u.oldAccount<=>a.oldAccount AND u.oldPeer<=>a.oldPeer
      AND u.direction='INBOUND' AND u.source IN ('cloud_api','gupshup')
      AND u.sentAt>GREATEST(COALESCE(a.lastRead,TIMESTAMP('1970-01-01 00:00:00')),COALESCE(p.seen,TIMESTAMP('1970-01-01 00:00:00')))
      AND (CASE WHEN u.registered IS NULL THEN a.answered IS NULL OR u.sentAt>a.answered ELSE u.answeredBy IS NULL END)
    GROUP BY a.anchor,a.customerId,a.conversationId,a.id,a.lastAt,a.inboundAt,a.provider,a.accountId`;
}

export async function ownUnread(user: Actor) {
  return (await waStats(user, Prisma.sql`AND c.ownerId=${user.id}`)).filter((r) => Number(r.unread) > 0);
}
// The periodic badge needs neither the last preview nor the last activity date.
// Keep every legacy message for its stable MIN(id) anchor, and the entire direct
// conversation if even one inbound lacks a ledger row (outbounds can settle it).
// Other inbound messages use only their own ledger pointer. UNION de-duplicates
// overlapping cases. Scope, withdrawals, authorization and read state still run
// in waStatsSql. Never use this subset to render the inbox list.
const unreadCandidates = Prisma.sql`
  JOIN (
    SELECT archived.id FROM WhatsAppMessage archived WHERE archived.conversationId IS NULL
    UNION
    SELECT openItem.messageId FROM CrmInbound openItem WHERE openItem.answeredBy IS NULL
    UNION
    SELECT related.id FROM WhatsAppMessage related
    WHERE related.conversationId IN (
      SELECT incoming.conversationId FROM WhatsAppMessage incoming
      LEFT JOIN CrmInbound ledger ON ledger.messageId=incoming.id
      WHERE incoming.conversationId IS NOT NULL AND incoming.direction='INBOUND'
        AND incoming.source IN ('cloud_api','gupshup') AND ledger.messageId IS NULL
    )
  ) candidate ON candidate.id=m.id`;

type NoticeRoom = Pick<RoomStat, 'customerId' | 'newest'>;

/** The inbox badge covers the viewer's whole unfiltered inbox. Only the owner
 * receives a new-message alert. Do not look up anyone else's message bodies. */
export async function inboxUnreadSnapshot(user: Actor): Promise<{ total: number; personal: NoticeRoom[] }> {
  const stats = waStatsSql(user, Prisma.empty, undefined, true);
  const rows = await db.$queryRaw<(NoticeRoom & { ownerId: string | null })[]>(Prisma.sql`
    SELECT r.customerId, r.newest, c.ownerId FROM (${stats}) r
    JOIN Customer c ON c.id=r.customerId WHERE r.unread>0`);
  return { total: rows.length, personal: rows.filter((r) => r.ownerId === user.id) };
}

export async function ownMessages(user: Actor, since: Date, unread?: NoticeRoom[]) {
  const rooms = unread || (await ownUnread(user));
  const ids = rooms.flatMap((r) => (r.newest ? [r.newest.slice(r.newest.indexOf('|') + 1)] : []));
  if (!ids.length) return [];
  const rows = await db.whatsAppMessage.findMany({
    where: {
      ...(await readableHistoryMessages(db, [...new Set(rooms.map((r) => r.customerId))])),
      id: { in: ids },
      customer: { ...scope(user), ownerId: user.id },
      sentAt: { gte: since },
    },
    orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
    take: 20,
    select: {
      id: true,
      customerId: true,
      conversationId: true,
      customer: { select: { name: true } },
      content: true,
      messageType: true,
      sentAt: true,
    },
  });
  return rows.map(({ customer, ...m }) => ({ ...m, name: customer.name }));
}
function searchMatch(query: string) {
  if (!query) return;
  const like = '%' + query.replace(/[\\%_]/g, (x) => '\\' + x) + '%';
  return Prisma.sql`(c.name LIKE ${like} OR c.companyName LIKE ${like} OR c.remarkName LIKE ${like}
    OR c.phone LIKE ${like} OR c.whatsapp LIKE ${like} OR c.country LIKE ${like} OR c.email LIKE ${like}
    OR EXISTS (SELECT 1 FROM CustomerTagLink tl JOIN CustomerTag tag ON tag.id=tl.tagId WHERE tl.customerId=c.id AND tag.name LIKE ${like})
    OR m.\`text\` LIKE ${like})`;
}
function constraints(user: Actor, q: Query) {
  const owner = q.ownerId === 'mine' ? user.id : q.ownerId;
  const grades = q.grades.split(',').filter(Boolean);
  return Prisma.sql`
    ${owner && user.role === 'ADMIN' ? Prisma.sql`AND c.ownerId=${owner}` : Prisma.empty}
    ${q.tagId ? Prisma.sql`AND EXISTS (SELECT 1 FROM CustomerTagLink g WHERE g.customerId=c.id AND g.tagId=${q.tagId})` : Prisma.empty}
    ${grades.length ? Prisma.sql`AND (CASE WHEN c.leadGrade IN ('A','B','C','D') THEN c.leadGrade ELSE 'none' END) IN (${Prisma.join(grades)})` : Prisma.empty}
    ${q.highIntent === '1' ? Prisma.sql`AND c.leadGrade IN ('A','B')` : Prisma.empty}
    ${
      q.filter === 'follow'
        ? Prisma.sql`AND EXISTS (SELECT 1 FROM Task t WHERE t.customerId=c.id AND t.type='FOLLOW_UP'
      AND t.deletedAt IS NULL AND t.status<>'DONE' AND (t.automationKey IS NULL OR t.automationKey LIKE 'follow:%'))`
        : Prisma.empty
    }`;
}
type Timing = {
  id: string;
  lastAt: string;
  pendingSince: string | null;
  expiresAt: string | null;
  platform: string;
};
function compare(q: Query, a: Timing, b: Timing) {
  const stamp = (r: Timing) => (q.sort === 'OLDEST' ? r.pendingSince : q.sort === 'EXPIRING' ? r.expiresAt : null);
  const x = stamp(a),
    y = stamp(b);
  if (x !== y) return !x ? 1 : !y ? -1 : Date.parse(x) - Date.parse(y);
  return Date.parse(b.lastAt) - Date.parse(a.lastAt) || a.platform.localeCompare(b.platform) || a.id.localeCompare(b.id);
}
const emptyCounts = {
  total: 0,
  dm: 0,
  comments: 0,
  pendingDm: 0,
  pendingComments: 0,
  visitors: 0,
  customers: 0,
  unread: 0,
};
export async function unifiedRooms(user: Actor, input: unknown) {
  const f = roomQuery.parse(input),
    status = new Set(f.status);
  if (f.filter === 'awaiting') status.add('PENDING');
  if (f.filter === 'unread') status.add('UNREAD');
  const wantsSocial = f.platform !== 'WHATSAPP';
  const wantsWa =
    (!f.platform || f.platform === 'WHATSAPP') && !f.postId && !f.category && !status.has('VISITOR') && !status.has('IGNORED');
  const socialQuery = {
    platform: f.platform === 'WHATSAPP' ? undefined : f.platform,
    assetId: f.assetId,
    brand: f.brand,
    postId: f.postId,
    q: f.q,
    kind: f.kind,
    status: [...status].join(','),
    category: f.category,
    highIntent: f.highIntent,
    sort: f.sort,
    group: f.group,
    cursor: f.socialAfter,
    limit: f.limit + 1,
    ownerId: f.ownerId || undefined,
    tagId: f.tagId || undefined,
    grades: f.grades || undefined,
    follow: f.filter === 'follow' ? '1' : undefined,
  };
  const [assets, stats, pending, social, sales, unmatchedTotal] = await Promise.all([
    waBusinesses(user),
    wantsWa ? waStats(user, constraints(user, f), searchMatch(f.q)) : [],
    wantsWa ? pendingReplies(scope(user)) : new Map<string, import('./crm-pending-reply-service').WaitingRoom[]>(),
    wantsSocial
      ? listSocialThreads(user, socialQuery)
      : socialHealth(user).then((assets) => ({
          assets,
          items: [] as SocialThreadRow[],
          nextCursor: null,
          counts: emptyCounts,
        })),
    user.role === 'ADMIN'
      ? db.user.findMany({
          where: { isActive: true },
          select: { id: true, name: true, role: true },
          orderBy: { name: 'asc' },
        })
      : [],
    user.role === 'ADMIN'
      ? allowedUnmatched().then(allowed => db.whatsAppUnmatchedMessage.count({
          where: { ...allowed, status: 'PENDING', provider: { in: ['gupshup', 'cloud_api'] } },
        }))
      : 0,
  ]);
  const names = new Map(assets.map((a) => [a.key, a]));
  // A legacy waiting group may start after an older, settled message. Match both anchor
  // records by the server-only peer tuple. Never expose a WhatsApp ID in list cursors.
  const anchors = [
    ...new Set([
      ...stats.filter((r) => !r.conversationId).map((r) => r.anchor),
      ...[...pending.values()].flatMap((rooms) => rooms.flatMap((r) => (r.archive ? [r.archive] : []))),
    ]),
  ];
  const peers = new Map<string, string>();
  for (let i = 0; i < anchors.length; i += 500) {
    const records = await db.whatsAppMessage.findMany({
      where: { id: { in: anchors.slice(i, i + 500) }, customer: scope(user), conversationId: null },
      select: { id: true, customerId: true, source: true, providerAccountId: true, waId: true },
    });
    for (const row of records) peers.set(row.id, JSON.stringify([row.customerId, row.source, row.providerAccountId, row.waId]));
  }
  const history = stats
    .flatMap((s) => {
      const key = businessKey(s.provider, s.accountId || 'archive'),
        asset = names.get(key);
      if ((f.assetId && f.assetId !== key) || (f.brand && asset?.brand !== f.brand) || asset?.mode === 'REVOKED') return [];
      const group = pending.get(s.customerId) ?? [];
      const waiting = group.find((r) =>
        s.conversationId
          ? r.conversationId === s.conversationId
          : !!r.archive && peers.has(s.anchor) && peers.get(r.archive) === peers.get(s.anchor),
      );
      const unread = Number(s.unread);
      if ((status.has('PENDING') && !waiting) || (status.has('DONE') && waiting) || (status.has('UNREAD') && !unread)) return [];
      const archive = s.conversationId ? null : s.anchor;
      const expiry = s.inboundAt ? new Date(s.inboundAt.getTime() + 86400000) : null;
      return [
        {
          id: s.conversationId || s.anchor,
          messageId: s.id,
          customerId: s.customerId,
          assetId: key,
          platform: 'WHATSAPP' as const,
          kind: 'DM' as const,
          conversationId: s.conversationId,
          archive,
          assetName: asset?.alias || '历史 WhatsApp ' + maskAccount(s.accountId || ''),
          brand: asset?.brand || '',
          canSend: !!s.conversationId && !!asset?.canSend,
          unread: !!unread,
          unreadCount: unread,
          pendingSince: waiting?.since.toISOString() || null,
          lastAt: s.lastAt.toISOString(),
          expiresAt: expiry?.toISOString() || null,
          href:
            '/messages?customer=' +
            encodeURIComponent(s.customerId) +
            (archive ? '&archive=' + encodeURIComponent(archive) : '&conversation=' + encodeURIComponent(s.conversationId!)),
        },
      ];
    })
    .sort((a, b) => compare(f, a, b));
  const customerIds = [...new Set(history.map((h) => h.customerId))];
  let duplicates = 0;
  if (customerIds.length && social.counts.customers) {
    const { where } = socialListConditions(user, socialQuery);
    for (let i = 0; i < customerIds.length; i += 500)
      duplicates += await db.customer.count({
        where: {
          ...scope(user),
          id: { in: customerIds.slice(i, i + 500) },
          socialVisitors: { some: { threads: { some: where } } },
        },
      });
  }
  const counts = {
    ...social.counts,
    total: social.counts.total + history.length,
    dm: social.counts.dm + history.length,
    customers: social.counts.customers + customerIds.length - duplicates,
    unread: social.counts.unread + history.filter((h) => h.unread).length,
    pendingDm: social.counts.pendingDm + history.filter((h) => h.pendingSince).length,
  };
  const start = f.waAfter ? history.findIndex((r) => r.id === f.waAfter) + 1 : 0;
  if (f.waAfter && !start) throw new HttpError(409, '列表已更新，请从第一页重新查看');
  const portion = f.kind === 'COMMENT' ? [] : history.slice(start, start + f.limit + 1);
  const pageCustomers = [...new Set(portion.map(r => r.customerId))];
  const [details, latest, tags] = await Promise.all([
    db.customer.findMany({
      where: { ...scope(user), id: { in: pageCustomers } },
      select: {
        id: true,
        name: true,
        remarkName: true,
        companyName: true,
        country: true,
        leadGrade: true,
        stage: true,
        owner: { select: { name: true } },
      },
    }),
    readableHistoryMessages(db, pageCustomers).then(allowed => db.whatsAppMessage.findMany({
      where: {
        ...allowed,
        id: { in: portion.map((r) => r.messageId) },
        customer: scope(user),
      },
      select: {
        id: true,
        customerId: true,
        content: true,
        messageType: true,
        fileName: true,
        direction: true,
        status: true,
      },
    })),
    tagsOf(pageCustomers),
  ]);
  const waRows = portion.flatMap((r) => {
    const c = details.find((x) => x.id === r.customerId),
      m = latest.find((x) => x.id === r.messageId && x.customerId === r.customerId);
    if (!c || !m) return [];
    return [
      {
        ...r,
        name: c.remarkName || c.name,
        company: c.companyName,
        country: c.country,
        grade: c.leadGrade,
        owner: c.owner.name,
        stage: c.stage,
        tags: tags.get(c.id) || [],
        preview: (m.direction === 'OUTBOUND' ? '我方 · ' : '') + messagePreview(m),
        status: m.status,
        outbound: m.direction === 'OUTBOUND' && !isWithdrawnWa(m),
      },
    ];
  });
  const merged = [...waRows, ...social.items].sort((a, b) => compare(f, a, b));
  const items = merged.slice(0, f.limit);
  const next =
    merged.length > f.limit || social.nextCursor
      ? {
          waAfter: items.filter((r) => r.platform === 'WHATSAPP').at(-1)?.id || f.waAfter,
          socialAfter: items.filter((r) => r.platform !== 'WHATSAPP').at(-1)?.id || f.socialAfter,
        }
      : null;
  return {
    items,
    next,
    counts,
    sales,
    unmatchedTotal,
    socialAssets: social.assets,
    businesses: waProjection(assets),
  };
}
