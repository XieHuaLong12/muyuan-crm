import { visibleInquiryOwners } from './crm-touch-service';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type {
  SocialCategory,
  SocialCommentGroup,
  SocialCommentPage,
  SocialHealth,
  SocialList,
  SocialMessage,
  SocialPlatform,
  SocialReference,
  SocialThread,
  SocialThreadRow,
} from '@/lib/social-contract';
import { db } from '@/lib/db';
import { type Actor, HttpError } from '@/lib/auth';
import {
  actionCapabilities,
  assetScope,
  checkThreadVersion,
  graphEnabled,
  health,
  readAllowed,
  safePostUrl,
  socialHref,
  socialThreadScope,
  strings,
} from './social-policy';

export { socialThreadScope };
type Tx = Prisma.TransactionClient;
const id = z.string().trim().min(1).max(191);
const page = z.object({ cursor: id.optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
const filters = page.extend({
  assetId: id.optional(),
  platform: z.enum(['INSTAGRAM', 'FACEBOOK']).optional(),
  brand: id.optional(),
  postId: id.optional(),
  q: z.string().trim().max(160).optional(),
  kind: z.enum(['DM', 'COMMENT']).optional(),
  status: z
    .string()
    .max(100)
    .optional()
    .transform((v) => (v ? v.split(',') : []))
    .pipe(z.array(z.enum(['PENDING', 'UNREAD', 'VISITOR', 'DONE', 'IGNORED'])).max(5)),
  category: z.enum(['INQUIRY', 'COMPLAINT', 'SPAM', 'OTHER', 'UNSORTED']).optional(),
  highIntent: z.enum(['0', '1']).optional(),
  ownerId: z.string().trim().max(191).optional(),
  tagId: z.string().trim().max(191).optional(),
  grades: z
    .string()
    .trim()
    .max(40)
    .optional()
    .transform((v) => (v ? v.split(',') : []))
    .pipe(z.array(z.enum(['A', 'B', 'C', 'D', 'none'])).max(5)),
  follow: z.enum(['0', '1']).optional(),
  sort: z.enum(['OLDEST', 'LATEST', 'EXPIRING']).default('OLDEST'),
  group: z.enum(['POST', 'THREAD']).optional(),
});
const visibleFields = {
  asset: {
    select: {
      id: true,
      name: true,
      brand: true,
      platform: true,
      state: true,
      authVersion: true,
      reason: true,
      tokenExpiresAt: true,
      writeEnabled: true,
      lastSyncAt: true,
      gapSince: true,
    },
  },
  visitor: {
    select: { id: true, name: true, status: true, customerId: true, customer: { select: { name: true, remarkName: true } } },
  },
  post: { select: { title: true, kind: true, deletedAt: true } },
} as const;
type Row = Prisma.SocialThreadGetPayload<{ include: typeof visibleFields }>;
const displayName = (thread: Row) =>
  thread.visitor.customer?.remarkName || thread.visitor.customer?.name || thread.visitor.name || '匿名访客';
const category = (c: string) => c as SocialCategory;
const platform = (p: string) => p as SocialPlatform;
const kind = (v: string) => (v === 'COMMENT' ? ('COMMENT' as const) : ('DM' as const));
const preview = (m: { text: string; mediaKind: string | null } | undefined) =>
  m ? (m.text || (m.mediaKind ? '[媒体]' : '[消息内容受限]')).slice(0, 240) : '暂无可用消息';
function row(thread: Row, text: string, unread: boolean): SocialThreadRow {
  return {
    id: thread.id,
    kind: kind(thread.kind),
    assetId: thread.assetId,
    assetName: thread.asset.name,
    brand: thread.asset.brand,
    platform: platform(thread.asset.platform),
    assetState: health(thread.asset).state,
    visitorId: thread.visitorId,
    name: displayName(thread),
    customerId: thread.visitor.customerId,
    postId: thread.postId,
    postTitle: thread.post?.deletedAt ? '原帖已删除' : thread.post?.title || null,
    category: category(thread.category),
    version: thread.version,
    authVersion: thread.asset.authVersion,
    preview: text,
    unread,
    pendingSince: thread.pendingSince?.toISOString() ?? null,
    lastAt: thread.lastAt.toISOString(),
    expiresAt: thread.expiresAt?.toISOString() ?? null,
    ignored: !!thread.ignoredAt || thread.visitor.status === 'IGNORED',
    visitorStatus: thread.visitor.status,
    threadIgnored: !!thread.ignoredAt,
    invited: !!thread.invitedAt,
    adId: thread.adId,
    href: socialHref(thread.id),
  };
}
export async function socialHealth(user: Actor, tx: Tx = db): Promise<SocialHealth[]> {
  const items = await tx.socialAsset.findMany({
    where: {
      AND: [assetScope(user), ...(user.role === 'ADMIN' ? [] : [{ enabled: true, state: { notIn: ['REVOKED', 'PENDING'] } }])],
    },
    select: visibleFields.asset.select,
    orderBy: [{ brand: 'asc' }, { name: 'asc' }, { id: 'asc' }],
  });
  return items.map((a) => health(a));
}

export function socialListConditions(user: Actor, input: unknown) {
  const f = filters.parse(input);
  const terms: Prisma.SocialThreadWhereInput[] = [socialThreadScope(user)];
  if (f.assetId) terms.push({ assetId: f.assetId });
  if (f.brand || f.platform) terms.push({ asset: { brand: f.brand, platform: f.platform } });
  if (f.postId) terms.push({ postId: f.postId });
  if (f.category) terms.push({ category: f.category });
  if (f.highIntent === '1')
    terms.push({ OR: [{ category: 'INQUIRY' }, { visitor: { customer: { leadGrade: { in: ['A', 'B'] } } } }] });
  if (f.ownerId) terms.push({ visitor: { customer: { ownerId: f.ownerId === 'mine' ? user.id : f.ownerId } } });
  if (f.tagId) terms.push({ visitor: { customer: { tagLinks: { some: { tagId: f.tagId } } } } });
  if (f.grades.length) {
    const letters = f.grades.filter((g) => g !== 'none');
    terms.push({
      visitor: {
        customer: {
          OR: [
            ...(letters.length ? [{ leadGrade: { in: letters } }] : []),
            ...(f.grades.includes('none') ? [{ leadGrade: { notIn: ['A', 'B', 'C', 'D'] } }] : []),
          ],
        },
      },
    });
  }
  if (f.follow === '1')
    terms.push({
      visitor: {
        customer: {
          tasks: {
            some: {
              type: 'FOLLOW_UP',
              status: { not: 'DONE' },
              deletedAt: null,
              OR: [{ automationKey: null }, { automationKey: { startsWith: 'follow:' } }],
            },
          },
        },
      },
    });
  const pending = { pendingSince: { not: null } };
  const unread = { readStates: { none: { userId: user.id, version: { gt: 0 } } } };
  const ignored = { OR: [{ ignoredAt: { not: null } }, { visitor: { status: 'IGNORED' } }] };
  for (const s of f.status) {
    terms.push(
      s === 'PENDING'
        ? pending
        : s === 'UNREAD'
          ? unread
          : s === 'VISITOR'
            ? { visitor: { customerId: null } }
            : s === 'IGNORED'
              ? ignored
              : { pendingSince: null },
    );
  }
  if (f.q) {
    const contains = { contains: f.q };
    terms.push({
      OR: [
        { asset: { OR: [{ name: contains }, { brand: contains }] } },
        { visitor: { name: contains } },
        {
          visitor: {
            customer: {
              OR: [
                { name: contains },
                { remarkName: contains },
                { companyName: contains },
                { country: contains },
                { whatsapp: contains },
                { phone: contains },
                { tagLinks: { some: { tag: { name: contains } } } },
              ],
            },
          },
        },
        { post: { deletedAt: null, title: contains } },
        { adName: contains },
        { adId: contains },
        { messages: { some: { OR: [{ text: contains }, { adName: contains }, { adId: contains }], deletedAt: null } } },
      ],
    });
  }
  const where = { AND: terms };
  const selected = { AND: [where, { kind: f.kind }] };
  return { f, where, selected, unread };
}

// Read only identifiers while collecting groups. A busy post is excluded on the next scan,
// so thousands of replies under it do not have to cross the DB boundary to render one row.
async function postsPage(
  tx: Tx,
  selected: Prisma.SocialThreadWhereInput,
  orderBy: Prisma.SocialThreadOrderByWithRelationInput[],
  limit: number,
  cursor?: string,
) {
  const ids: string[] = [],
    seen = new Set<string>(),
    groups = new Map<string, string>();
  const pageSize = Math.max(64, limit + 1);
  let matched = !cursor,
    last: string | undefined,
    justScanned: string[] = [];
  if (cursor && !(await tx.socialThread.count({ where: { AND: [selected, { id: cursor }] } })))
    throw new HttpError(409, '列表已更新，请从第一页重新查看');
  while (ids.length <= limit) {
    const where: Prisma.SocialThreadWhereInput = justScanned.length
      ? { AND: [selected, { OR: [{ id: last }, { postId: null }, { postId: { notIn: justScanned } }] }] }
      : selected;
    const batch: { id: string; postId: string | null }[] = await tx.socialThread.findMany({
      where,
      orderBy,
      take: pageSize,
      select: { id: true, postId: true },
      ...(last ? { cursor: { id: last }, skip: 1 } : {}),
    });
    for (const row of batch) {
      if (row.postId && seen.has(row.postId)) continue;
      if (row.postId) seen.add(row.postId);
      if (!matched) {
        matched = row.id === cursor;
        continue;
      }
      ids.push(row.id);
      if (row.postId) groups.set(row.postId, row.id);
      if (ids.length > limit) break;
    }
    if (batch.length < pageSize) break;
    last = batch.at(-1)!.id;
    justScanned = [...new Set(batch.flatMap((row) => (row.postId ? [row.postId] : [])))];
  }
  if (!matched) throw new HttpError(409, '列表已更新，请从第一页重新查看');
  const buckets = new Map<string, { postCount: number; pendingCount: number }>();
  if (groups.size) {
    const counts = await tx.socialThread.groupBy({
      by: ['postId'],
      where: { AND: [selected, { postId: { in: [...groups.keys()] } }] },
      _count: { _all: true, pendingSince: true },
    });
    for (const row of counts)
      if (row.postId) {
        const id = groups.get(row.postId);
        if (id) buckets.set(id, { postCount: row._count._all, pendingCount: row._count.pendingSince });
      }
  }
  return { ids, buckets };
}

export async function listSocialThreads(user: Actor, input: unknown): Promise<SocialList> {
  const { f, where, selected, unread } = socialListConditions(user, input);
  const orderBy: Prisma.SocialThreadOrderByWithRelationInput[] = [
    ...(f.sort === 'OLDEST'
      ? [{ pendingSince: { sort: 'asc' as const, nulls: 'last' as const } }]
      : f.sort === 'EXPIRING'
        ? [{ expiresAt: { sort: 'asc' as const, nulls: 'last' as const } }]
        : []),
    { lastAt: 'desc' },
    { id: 'asc' },
  ];
  return db.$transaction(async (tx) => {
    // Aggregate over scoped rows, never infer customers or counts from the current page.
    const assets = await socialHealth(user, tx);
    const counts = await tx.socialThread.groupBy({ by: ['kind'], where, _count: { _all: true, pendingSince: true } });
    const unreadCount = await tx.socialThread.count({ where: { AND: [where, unread] } });
    const visitors = await tx.socialVisitor.count({ where: { customerId: null, threads: { some: where } } });
    const customers = await tx.customer.count({ where: { socialVisitors: { some: { threads: { some: where } } } } });
    const num = (k: string) => counts.find((r) => r.kind === k)?._count;
    const dm = num('DM'),
      comments = num('COMMENT');
    const summary = {
      total: (dm?._all ?? 0) + (comments?._all ?? 0),
      dm: dm?._all ?? 0,
      comments: comments?._all ?? 0,
      pendingDm: dm?.pendingSince ?? 0,
      pendingComments: comments?.pendingSince ?? 0,
      visitors,
      customers,
      unread: unreadCount,
    };
    const byPost = f.group === 'POST' && f.kind !== 'DM';
    const groups = byPost ? await postsPage(tx, selected, orderBy, f.limit, f.cursor) : null;
    if (!byPost && f.cursor && !(await tx.socialThread.count({ where: { AND: [selected, { id: f.cursor }] } }))) {
      throw new HttpError(409, '列表已更新，请从第一页重新查看');
    }
    const threads = await tx.socialThread.findMany({
      where: { ...selected, ...(groups ? { id: { in: groups.ids } } : {}) },
      orderBy,
      take: f.limit + 1,
      ...(!byPost && f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}),
      include: {
        ...visibleFields,
        readStates: { where: { userId: user.id, version: { gt: 0 } }, select: { id: true } },
        messages: {
          where: { deletedAt: null },
          orderBy: [{ sentAt: 'desc' }, { seq: 'desc' }],
          take: 1,
          select: { text: true, mediaKind: true },
        },
      },
    });
    const items = threads
      .slice(0, f.limit)
      .map((t) => ({ ...row(t, preview(t.messages[0]), !t.readStates.length), ...groups?.buckets.get(t.id) }));
    return { assets, items, counts: summary, nextCursor: threads.length > f.limit ? (items.at(-1)?.id ?? null) : null };
  });
}

export async function scopedSocialThread(tx: Tx, user: Actor, threadId: string) {
  const t = await tx.socialThread.findFirst({
    where: { AND: [socialThreadScope(user), { id: threadId }] },
    include: {
      asset: { include: { grants: { where: { userId: user.id, revokedAt: null } } } },
      visitor: { include: { customer: { select: { id: true, name: true, remarkName: true, ownerId: true } } } },
      post: true,
      readStates: { where: { userId: user.id, version: { gt: 0 } }, select: { id: true } },
    },
  });
  if (!t) {
    // Explain a tombstone only if this actor still has access to the originating asset and visitor.
    const deleted = await tx.socialThread.findFirst({
      where: {
        ...socialThreadScope(user),
        id: threadId,
        deletedAt: { not: null },
        post: { deletedAt: { not: null } },
      },
      select: { id: true },
    });
    if (deleted) throw new HttpError(404, '原帖已删除，评论、原文和附件不再展示');
    throw new HttpError(404, '会话不可用或授权已变化');
  }
  return t;
}
export async function scopedCapabilities(
  tx: Tx,
  user: Actor,
  t: Awaited<ReturnType<typeof scopedSocialThread>>,
  now = new Date(),
  excludeActionId?: string,
) {
  const member = user.role === 'ADMIN' || t.asset.grants.some((g) => g.canWrite);
  const canReview = user.role === 'ADMIN' || t.asset.grants.some((g) => g.canWrite && g.canReviewVisitors);
  const blocked = t.visitor.customerId
    ? !!(await tx.crmChannel.count({
        where: {
          customerId: t.visitor.customerId,
          kind: t.asset.platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook',
          source: { not: 'SOCIAL_UNLINKED' },
          OR: [{ blocked: true }, { valid: false }, { available: false }],
        },
      }))
    : false;
  const pending = await tx.socialAction.findMany({
    where: {
      threadId: t.id,
      status: { in: ['PENDING', 'UNKNOWN'] },
      ...(excludeActionId ? { id: { not: excludeActionId } } : {}),
    },
    select: { kind: true },
  });
  return {
    canReview,
    capabilities: actionCapabilities(t, { canWrite: member, blocked, unsettled: pending.map((x) => x.kind), now }),
  };
}

const visibleMessage = {
  id: true,
  version: true,
  text: true,
  direction: true,
  sentAt: true,
  status: true,
  deletedAt: true,
  reference: true,
  mediaKind: true,
  source: true,
  adId: true,
  adName: true,
} as const;
const presentMessage = (
  m: Prisma.SocialMessageGetPayload<{ select: typeof visibleMessage }>,
  available: boolean,
): SocialMessage => ({
  id: m.id,
  version: m.version,
  text: m.deletedAt ? '' : m.text,
  direction: m.direction === 'INBOUND' ? 'INBOUND' : 'OUTBOUND',
  sentAt: m.sentAt.toISOString(),
  status: m.status,
  deleted: !!m.deletedAt,
  reference: m.deletedAt ? null : m.reference,
  source: m.deletedAt ? null : m.source,
  adId: m.deletedAt ? null : m.adId,
  adName: m.deletedAt ? null : m.adName,
  media:
    m.deletedAt || !m.mediaKind
      ? null
      : {
          kind: m.mediaKind,
          available,
          reason: available ? '' : '媒体地址不可用或已失效，请到原平台查看',
          url: available ? '/api/inbox/social/media/' + encodeURIComponent(m.id) : null,
        },
});
type ContextThread = Awaited<ReturnType<typeof scopedSocialThread>>;
const contextFields = {
  id: true,
  kind: true,
  visitor: { select: { name: true } },
  pendingSince: true,
  messages: {
    where: { direction: 'INBOUND', deletedAt: null },
    select: { text: true, mediaKind: true, sentAt: true },
    orderBy: { sentAt: 'desc' },
    take: 1,
  },
} as const;
type ContextRow = Prisma.SocialThreadGetPayload<{ select: typeof contextFields }>;
function reference(r: ContextRow): SocialReference {
  const m = r.messages[0];
  return {
    id: r.id,
    name: r.visitor.name || '匿名访客',
    text: preview(m),
    href: socialHref(r.id),
    sentAt: m?.sentAt.toISOString() ?? null,
    pending: !!r.pendingSince,
  };
}
async function contextReference(tx: Tx, user: Actor, assetId: string, where: Prisma.SocialThreadWhereInput) {
  const item = await tx.socialThread.findFirst({
    where: { AND: [socialThreadScope(user), { assetId }, where] },
    select: contextFields,
  });
  return item ? reference(item) : null;
}
const contextQuery = z
  .object({
    group: z.enum(['REPLIES', 'OTHER']),
    cursor: id.optional(),
    limit: z.coerce.number().int().min(1).max(30).default(8),
    version: z.coerce.number().int().positive(),
    authVersion: z.coerce.number().int().positive(),
  })
  .strict();
function contextFilter(user: Actor, t: ContextThread, group: SocialCommentGroup): Prisma.SocialThreadWhereInput {
  if (t.kind !== 'COMMENT' || !t.postId || t.post?.deletedAt) throw new HttpError(404, '未取得可核对的原帖');
  const rows: Prisma.SocialThreadWhereInput =
    group === 'REPLIES'
      ? { parentId: t.externalId }
      : {
          OR: [{ parentId: null }, { parentId: { not: t.externalId } }],
          ...(t.parentId ? { externalId: { not: t.parentId } } : {}),
        };
  return { AND: [socialThreadScope(user), { assetId: t.assetId, kind: 'COMMENT', postId: t.postId, id: { not: t.id } }, rows] };
}
async function commentsPage(
  tx: Tx,
  user: Actor,
  t: ContextThread,
  group: SocialCommentGroup,
  limit: number,
  cursor?: string,
): Promise<SocialCommentPage> {
  const where = contextFilter(user, t, group);
  if (cursor && !(await tx.socialThread.count({ where: { AND: [where, { id: cursor }] } })))
    throw new HttpError(409, '原帖或楼层已变化，请重新展开');
  const [rows, count] = await Promise.all([
    tx.socialThread.findMany({
      where,
      select: contextFields,
      orderBy: [{ lastInboundAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    }),
    tx.socialThread.count({ where }),
  ]);
  const items = rows.slice(0, limit).map(reference);
  return {
    items,
    count,
    nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
    version: t.version,
    authVersion: t.asset.authVersion,
  };
}
export async function socialComments(user: Actor, threadId: string, input: unknown): Promise<SocialCommentPage> {
  const q = contextQuery.parse(input);
  return db.$transaction(async (tx) => {
    const t = await scopedSocialThread(tx, user, id.parse(threadId));
    checkThreadVersion(t, q);
    return commentsPage(tx, user, t, q.group, q.limit, q.cursor);
  });
}
export async function socialThread(user: Actor, threadId: string, input: unknown = {}): Promise<SocialThread> {
  const f = page.parse(input);
  return db.$transaction(async (tx) => {
    const t = await scopedSocialThread(tx, user, id.parse(threadId));
    const { canReview, capabilities } = await scopedCapabilities(tx, user, t);
    if (f.cursor && !(await tx.socialMessage.count({ where: { id: f.cursor, threadId: t.id } })))
      throw new HttpError(404, '消息定位已失效');
    const list = await tx.socialMessage.findMany({
      where: { threadId: t.id },
      select: { ...visibleMessage, sealedMedia: true },
      orderBy: [{ sentAt: 'desc' }, { seq: 'desc' }],
      ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}),
      take: f.limit + 1,
    });
    const actions = await tx.socialAction.findMany({
      where: { threadId: t.id, kind: { not: 'READ' } },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    const from =
      t.kind === 'DM'
        ? await tx.socialAction.findFirst({
            where: { returnThreadId: t.id, assetId: t.assetId, kind: 'INVITE', status: 'SENT' },
            orderBy: { returnAt: 'desc' },
          })
        : null;
    const target = from?.threadId || actions.find((a) => a.kind === 'INVITE' && a.returnThreadId)?.returnThreadId;
    // Parent and invitation are exact lookups. They cannot be pushed off screen by a popular post's first page.
    const comment = t.kind === 'COMMENT',
      withPost = comment && !!t.postId && !t.post?.deletedAt;
    const [parent, related, children, otherCount, currentComment, owner] = await Promise.all([
      withPost && t.parentId
        ? contextReference(tx, user, t.assetId, { kind: 'COMMENT', postId: t.postId, externalId: t.parentId })
        : null,
      target ? contextReference(tx, user, t.assetId, { id: target }) : null,
      withPost ? commentsPage(tx, user, t, 'REPLIES', 5) : null,
      withPost ? tx.socialThread.count({ where: contextFilter(user, t, 'OTHER') }) : 0,
      comment ? contextReference(tx, user, t.assetId, { id: t.id }) : null,
      t.inquiryId && t.visitor.customerId ? visibleInquiryOwners(user, [t.inquiryId], tx) : null,
    ]);
    const messages = list
      .slice(0, f.limit)
      .map((m) => presentMessage(m, graphEnabled() && !!m.sealedMedia))
      .reverse();
    const item = row(t, preview(list.find((m) => !m.deletedAt)), !t.readStates.length);
    return {
      ...item,
      messages,
      nextCursor: list.length > f.limit ? (messages[0]?.id ?? null) : null,
      capabilities,
      post: !t.post
        ? null
        : {
            externalId: t.post.externalId,
            kind: t.post.kind,
            title: t.post.deletedAt ? '原帖已删除' : t.post.title,
            text: t.post.deletedAt ? '' : t.post.text,
            url: t.post.deletedAt ? null : safePostUrl(t.post.url, t.asset.platform),
            publishedAt: t.post.publishedAt?.toISOString() ?? null,
            deleted: !!t.post.deletedAt,
            adCandidates: strings(t.post.adCandidates),
          },
      commentId: comment ? t.externalId : null,
      currentComment,
      hasParent: !!t.parentId,
      parent,
      related,
      contextVersion: t.post?.updatedAt.toISOString() || '',
      handledAt: t.handledAt?.toISOString() ?? null,
      replyCount: children?.count ?? 0,
      replies: children?.items ?? [],
      repliesNextCursor: children?.nextCursor ?? null,
      otherCount,
      postPreviewAllowed: withPost && graphEnabled() && t.post?.kind !== 'LIVE',
      actions: actions.map((a) => ({
        id: a.id,
        kind: a.kind as SocialThread['actions'][number]['kind'],
        status: a.status as SocialThread['actions'][number]['status'],
        reason: a.reason,
        at: (a.sentAt ?? a.createdAt).toISOString(),
        text: a.kind === 'INVITE' && a.status === 'SENT' && readAllowed(t.asset, 'DM') ? a.text : null,
      })),
      source:
        !t.adId && strings(t.post?.adCandidates).length && ['UNKNOWN', 'REEL'].includes(t.source) ? 'UNATTRIBUTED' : t.source,
      gapSince: t.asset.gapSince?.toISOString() ?? null,
      hidden: t.hidden,
      canIdentify: canReview,
      inquiryId: t.inquiryId && owner?.get(t.inquiryId) === t.visitor.customerId ? t.inquiryId : null,
    };
  });
}

export type SocialTask = {
  id: string;
  customerId: string | null;
  kind: 'DM' | 'COMMENT';
  platform: SocialPlatform;
  assetId: string;
  assetName: string;
  brand: string;
  visitorId: string;
  name: string;
  pendingSince: Date;
  preview: string;
  href: string;
  gapSince: Date | null;
  category: SocialCategory;
};
export async function socialPending(user: Actor, customerIds?: string[], includeVisitors = true): Promise<SocialTask[]> {
  if (!customerIds?.length && customerIds && !includeVisitors) return [];
  const scope = socialThreadScope(user);
  const selected: Prisma.SocialThreadWhereInput[] = [];
  if (includeVisitors) selected.push({ visitor: { customerId: null } });
  selected.push({ visitor: { customerId: customerIds ? { in: customerIds } : { not: null } } });
  const rows = await db.socialThread.findMany({
    where: { AND: [scope, { pendingSince: { not: null }, OR: selected, visitor: { status: { not: 'IGNORED' } } }] },
    include: {
      ...visibleFields,
      messages: {
        where: { direction: 'INBOUND', deletedAt: null },
        orderBy: [{ sentAt: 'desc' }, { seq: 'desc' }],
        take: 1,
        select: { text: true, mediaKind: true },
      },
    },
    orderBy: [{ pendingSince: 'asc' }, { id: 'asc' }],
  });
  return rows.map((t) => ({
    id: t.id,
    customerId: t.visitor.customerId,
    kind: kind(t.kind),
    platform: platform(t.asset.platform),
    assetId: t.assetId,
    assetName: t.asset.name,
    brand: t.asset.brand,
    visitorId: t.visitorId,
    name: displayName(t),
    pendingSince: t.pendingSince!,
    preview: preview(t.messages[0]),
    href: socialHref(t.id),
    gapSince: t.asset.gapSince,
    category: category(t.category),
  }));
}
export async function socialTimeline(user: Actor, customerId: string) {
  const thread: Prisma.SocialThreadWhereInput = {
    AND: [socialThreadScope(user), { visitor: { customerId: id.parse(customerId) } }],
  };
  const [items, invites] = await Promise.all([
    db.socialMessage.findMany({
      where: { thread, deletedAt: null },
      select: { id: true, text: true, direction: true, sentAt: true, thread: { select: { id: true, kind: true } } },
      orderBy: { sentAt: 'desc' },
      take: 100,
    }),
    db.socialAction.findMany({
      where: { thread, kind: 'INVITE', status: 'SENT', sentAt: { not: null } },
      select: { id: true, sentAt: true, threadId: true, text: true, asset: { select: { platform: true, permissions: true } } },
      orderBy: { sentAt: 'desc' },
      take: 100,
    }),
  ]);
  return [
    ...items.map((m) => ({
      id: m.id,
      kind: kind(m.thread.kind),
      at: m.sentAt,
      title: (m.direction === 'INBOUND' ? '收到' : '已回复') + (m.thread.kind === 'DM' ? '私信' : '评论'),
      text: m.text,
      href: socialHref(m.thread.id),
    })),
    ...invites
      .filter((a) => readAllowed(a.asset, 'DM'))
      .map((a) => ({
        id: a.id,
        kind: 'INVITE' as const,
        at: a.sentAt!,
        title: '私下邀请',
        text: a.text || '',
        href: socialHref(a.threadId),
      })),
  ].sort((a, b) => +b.at - +a.at);
}
export async function socialPromiseSource(user: Actor, customerId: string, messageId: string, tx: Tx = db) {
  const m = await tx.socialMessage.findFirst({
    where: {
      id: id.parse(messageId),
      deletedAt: null,
      thread: { AND: [socialThreadScope(user), { visitor: { customerId: id.parse(customerId) } }] },
    },
    select: { text: true, sentAt: true, threadId: true },
  });
  if (!m?.text.trim()) throw new HttpError(404, '原消息已撤回、无文字或不可访问');
  return { text: m.text, at: m.sentAt, href: socialHref(m.threadId) };
}
