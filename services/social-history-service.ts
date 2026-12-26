import { Prisma, type SocialAsset } from '@prisma/client';
import { z } from 'zod';
import { type Actor, HttpError, requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { retryTransaction } from '@/lib/transaction-retry';
import { asRecord, activeAsset, lockAsset, readAllowed, validNode } from './social-policy';
import { captureGraph, graphCursor, graphItems, socialGet } from './social-graph-service';
import { enqueueSocialChildren, processSocialEvents, replaySocialEvents } from './social-events-service';
import { socialPostKind, type SocialChild } from './social-decode';

const page = z.object({
  edge: z.enum(['CONVERSATIONS', 'FEED', 'COMMENTS', 'REPLIES']),
  node: z.string().max(191).refine(validNode),
  after: z.string().max(4096).nullable().default(null),
  parent: z.string().max(191).optional(),
  post: z.string().max(191).optional(),
});
const progress = z.object({
  queue: z.array(page).max(500),
  at: z.string().datetime(),
  limits: z.boolean(),
  reason: z.string().max(500),
});
type Page = z.infer<typeof page>;
type Kind = 'COMMENT' | 'DM';
const parsed = (a: SocialAsset, kind: Kind) => progress.safeParse(asRecord(a.syncCursor)[kind]);
export function historyStatus(a: SocialAsset, kind: Kind) {
  const stored = parsed(a, kind);
  return {
    kind,
    more: stored.success && !!stored.data.queue.length,
    reason: stored.success ? stored.data.reason : '尚未读取可用历史',
    time: stored.success ? stored.data.at : null,
  };
}
function participant(input: unknown) {
  const obj = asRecord(input);
  const list = Array.isArray(obj.data) ? obj.data : [];
  return list.length === 1 ? asRecord(list[0]) : {};
}
const baseChild = (a: SocialAsset) => ({
  object: a.platform === 'INSTAGRAM' ? 'instagram' : 'page',
  receiver: a.externalId,
  history: true,
});
async function messages(a: SocialAsset, p: Page, queue: Page[], items: SocialChild[]) {
  const data = await socialGet(a, a.pageId + '/conversations', {
    platform: a.platform === 'INSTAGRAM' ? 'instagram' : 'messenger',
    limit: '5',
    ...(p.after ? { after: p.after } : {}),
    fields: 'id,messages.limit(20){id,from,to,created_time,message,reply_to}',
  });
  let incomplete = false;
  for (const thread of graphItems(data)) {
    const page = asRecord(thread.messages);
    if (!Array.isArray(page.data)) {
      incomplete = true;
      continue;
    }
    if (asRecord(page.paging).next) incomplete = true;
    for (const m of graphItems(page)) {
      const sender = asRecord(m.from),
        recipient = participant(m.to);
      if (!m.id || !sender.id || !recipient.id || (sender.id !== a.externalId && recipient.id !== a.externalId)) {
        incomplete = true;
        continue;
      }
      const reply = asRecord(m.reply_to);
      items.push({
        ...baseChild(a),
        at: m.created_time,
        field: 'messaging',
        value: {
          sender,
          recipient,
          timestamp: m.created_time,
          message: {
            mid: m.id,
            text: m.message,
            reply_to: { mid: reply.id ?? reply.mid },
            is_unsupported: !m.message,
          },
        },
      });
    }
  }
  const after = graphCursor(data);
  if (after) queue.push({ ...p, after });
  return incomplete;
}
async function feed(a: SocialAsset, p: Page, queue: Page[], items: SocialChild[]) {
  const ig = a.platform === 'INSTAGRAM';
  const data = await socialGet(a, a.externalId + (ig ? '/media' : '/feed'), {
    fields: ig ? 'id,caption,media_product_type,permalink,timestamp,owner' : 'id,message,permalink_url,created_time,from',
    limit: '5',
    ...(p.after ? { after: p.after } : {}),
  });
  let incomplete = false;
  for (const post of graphItems(data)) {
    if (!validNode(post.id) || asRecord(ig ? post.owner : post.from).id !== a.externalId) {
      incomplete = true;
      continue;
    }
    if (!ig)
      items.push({ ...baseChild(a), at: post.created_time, field: 'feed', value: { ...post, item: 'post', post_id: post.id } });
    else {
      // Instagram media metadata is fetched with comments. No synthetic posts/visitors enter the message queue.
      await cacheInstagramPost(a, post);
    }
    queue.push({ edge: 'COMMENTS', node: post.id, post: post.id, after: null });
  }
  const after = graphCursor(data);
  if (after) queue.push({ ...p, after });
  return incomplete;
}
async function cacheInstagramPost(a: SocialAsset, post: Record<string, unknown>) {
  const { identityKey, sourceInstant } = await import('@/lib/contact-identity');
  const { safePostUrl } = await import('./social-policy');
  const text = typeof post.caption === 'string' ? post.caption.slice(0, 15000) : '';
  const externalId = String(post.id),
    key = identityKey('social-post', a.id, externalId);
  const kind = socialPostKind(post.media_product_type);
  const values = {
    text,
    title: text.slice(0, 191),
    kind,
    url: safePostUrl(post.permalink, a.platform),
    publishedAt: sourceInstant(String(post.timestamp)),
    verifiedAt: new Date(),
  };
  return retryTransaction(() =>
    db.$transaction(async (tx) => {
      await lockAsset(tx, a.id);
      if (!(await tx.socialAsset.count({ where: { id: a.id, authVersion: a.authVersion, enabled: true } })))
        throw new HttpError(409, '授权已变化');
      const existing = await tx.socialPost.findUnique({ where: { key } });
      if (existing?.deletedAt) return;
      const keepKind = existing && (kind === 'UNKNOWN' || (kind === 'POST' && ['AD', 'PROMOTED'].includes(existing.kind)));
      await tx.socialPost.upsert({
        where: { key },
        create: { ...values, key, assetId: a.id, externalId },
        update: { ...values, kind: keepKind ? existing.kind : kind },
      });
      if (existing && existing.text !== text)
        await tx.socialThread.updateMany({
          where: { postId: existing.id },
          data: { version: { increment: 1 }, purgePending: true },
        });
    }),
  );
}
async function comments(a: SocialAsset, p: Page, queue: Page[], items: SocialChild[]) {
  const ig = a.platform === 'INSTAGRAM',
    nested = p.edge === 'REPLIES';
  const fields =
    (ig ? 'id,text,from,media,parent_id,timestamp,hidden' : 'id,message,from,parent,created_time,is_private') +
    (!nested ? (ig ? ',replies.limit(1){id}' : ',comment_count') : '');
  const data = await socialGet(a, p.node + (nested && ig ? '/replies' : '/comments'), {
    fields,
    limit: '25',
    ...(p.after ? { after: p.after } : {}),
    ...(!ig ? { filter: 'toplevel' } : {}),
  });
  let incomplete = false;
  for (const c of graphItems(data)) {
    if (!validNode(c.id)) {
      incomplete = true;
      continue;
    }
    const parent = p.parent || asRecord(c.parent).id || c.parent_id;
    if (ig && asRecord(c.media).id && asRecord(c.media).id !== p.post) {
      incomplete = true;
      continue;
    }
    items.push({
      ...baseChild(a),
      at: ig ? c.timestamp : c.created_time,
      field: ig ? 'comments' : 'feed',
      value: {
        ...c,
        item: 'comment',
        post_id: p.post,
        comment_id: c.id,
        parent_id: parent,
      },
    });
    if (!nested && (Number(c.comment_count) > 0 || arrayNonEmpty(asRecord(c.replies).data))) {
      queue.push({ edge: 'REPLIES', node: c.id, post: p.post, parent: c.id, after: null });
    }
  }
  const after = graphCursor(data);
  if (after) queue.unshift({ ...p, after });
  return incomplete;
}
function arrayNonEmpty(value: unknown) {
  return Array.isArray(value) && value.length > 0;
}

/** One explicit operator request fetches one bounded Graph page. Cursors advance only after durable local ingestion. */
export async function syncSocialHistory(user: Actor, a: SocialAsset, kind: Kind, restart = false) {
  requireAdmin(user);
  if (!activeAsset(a) || !readAllowed(a, kind)) throw new HttpError(403, '账号当前不可读取这类历史');
  const cursor = parsed(a, kind);
  const prior = !restart && cursor.success ? cursor.data : null;
  const queue: Page[] = prior?.queue.length
    ? prior.queue.slice()
    : [{ edge: kind === 'DM' ? 'CONVERSATIONS' : 'FEED', node: a.externalId, after: null }];
  const current = queue.shift()!;
  const items: SocialChild[] = [];
  const limited = await captureGraph(a, 'SYNC_' + kind, () =>
    current.edge === 'CONVERSATIONS'
      ? messages(a, current, queue, items)
      : current.edge === 'FEED'
        ? feed(a, current, queue, items)
        : comments(a, current, queue, items),
  );
  const batch = await enqueueSocialChildren(items, { id: a.id, authVersion: a.authVersion });
  const result = await processSocialEvents(batch.ids);
  if (result.failed) throw new HttpError(409, '部分事件尚未处理，请先重放，游标未推进');
  await replaySocialEvents(a.id);
  const limits = !!(prior?.limits || limited || batch.ignored);
  const message = [
    queue.length ? '仍有历史页待拉取' : '已读取当前 API 可见页',
    limits ? '存在平台不可读内容' : '',
    kind === 'DM' ? '每个会话最多核对最近 20 条详情，长期未活跃请求可能不可见' : '广告专用帖与已删除内容可能不在公开列表中',
  ]
    .filter(Boolean)
    .join('。');
  const now = new Date();
  const next = progress.parse({ queue, at: now.toISOString(), limits, reason: message });
  await retryTransaction(() =>
    db.$transaction(async (tx) => {
      await lockAsset(tx, a.id);
      const fresh = await tx.socialAsset.findFirst({ where: { id: a.id, authVersion: a.authVersion, enabled: true } });
      if (!fresh || !activeAsset(fresh)) throw new HttpError(409, '账号授权已更新，游标未推进');
      if (asRecord(asRecord(a.syncCursor)[kind]).at !== asRecord(asRecord(fresh.syncCursor)[kind]).at) {
        throw new HttpError(409, '其他操作已经推进游标，请刷新查看');
      }
      await tx.socialAsset.update({
        where: { id: a.id },
        data: {
          lastSyncAt: now,
          syncCursor: { ...asRecord(fresh.syncCursor), [kind]: next } as Prisma.InputJsonValue,
        },
      });
      await tx.socialAudit.create({
        data: {
          assetId: a.id,
          actorId: user.id,
          kind: 'HISTORY_' + kind,
          reason: message,
          evidence: { received: batch.accepted, ignored: batch.ignored, remaining: queue.length, partial: limits },
        },
      });
    }),
  );
  return { message: '本页已核对 ' + batch.accepted + ' 个事件。' + message };
}
