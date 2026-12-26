import type { Prisma, SocialAction } from '@prisma/client';
import { z } from 'zod';
import { type Actor, HttpError } from '@/lib/auth';
import { db } from '@/lib/db';
import { identityKey, sourceInstant } from '@/lib/contact-identity';
import { policyFor } from '@/lib/crm-policy';
import { retryTransaction } from '@/lib/transaction-retry';
import type { SocialActionKind, SocialActionResult } from '@/lib/social-contract';
import { scopedCapabilities, scopedSocialThread } from './social-inbox-service';
import {
  asRecord,
  checkThreadVersion,
  DAY,
  lockAsset,
  outboundRisk,
  platformActions,
  safePostUrl,
  socialThreadScope,
  validNode,
} from './social-policy';
import { SocialGraphError, assetToken, graphItems, recordGraphFailure, requestGraph, socialGet } from './social-graph-service';
import { resumeSocialPurge } from './social-purge-service';
import { confirmSocialAction, recomputeSocialWaiting } from './social-settlement-service';

const id = z.string().trim().min(1).max(191);
const action = z
  .object({
    threadId: id,
    version: z.number().int().positive(),
    authVersion: z.number().int().positive(),
    requestId: z.string().trim().min(8).max(191),
    kind: z.enum(['READ', 'SKIP', 'RESTORE', 'CATEGORIZE', 'PUBLIC', 'INVITE', 'DM', 'VERIFY', 'HIDE', 'UNHIDE', 'LIKE']),
    text: z.string().trim().max(2000).optional(),
    reason: z.string().trim().max(400).optional(),
    category: z.enum(['INQUIRY', 'COMPLAINT', 'SPAM', 'OTHER', 'UNSORTED']).optional(),
    sendKind: z.enum(['manual', 'quick', 'draft']).default('manual'),
    confirmed: z.boolean().optional(),
  })
  .strict();
type Input = z.infer<typeof action>;
type Tx = Prisma.TransactionClient;
type Thread = Awaited<ReturnType<typeof scopedSocialThread>>;
type Prepared = { thread: Thread; record: SocialAction };
const result = (saved: SocialAction): SocialActionResult => ({
  id: saved.id,
  kind: saved.kind as SocialActionKind,
  status: saved.status as SocialActionResult['status'],
  reason: saved.reason,
});
function validate(v: Input) {
  if (platformActions.has(v.kind) && v.confirmed !== true) throw new HttpError(400, '请先核对发送账号、目标和可见范围并确认');
  if (v.kind === 'PUBLIC' || v.kind === 'INVITE' || v.kind === 'DM') {
    const issue = outboundRisk(v.kind, v.text || '');
    if (issue) throw new HttpError(400, issue);
    if (v.kind === 'PUBLIC' && (v.text?.length || 0) > 1000) throw new HttpError(400, '公开回复过长，请精简后再试');
  } else if (v.text) throw new HttpError(400, '此动作不接受发送内容');
  if ((v.kind === 'SKIP' || v.kind === 'RESTORE') && !v.reason) throw new HttpError(400, '请填写处理原因');
  if (v.kind === 'CATEGORIZE' && !v.category) throw new HttpError(400, '请选择分类');
}
async function guard(tx: Tx, user: Actor, v: Input, t: Thread, ignoreOperation?: string) {
  checkThreadVersion(t, v);
  const { capabilities } = await scopedCapabilities(tx, user, t, new Date(), ignoreOperation);
  const permitted = capabilities[v.kind];
  if (!permitted.allowed) throw new HttpError(409, permitted.reason);
  if (v.kind === 'VERIFY' && t.asset.platform === 'INSTAGRAM' && !v.confirmed)
    throw new HttpError(400, '请先在原平台确认未私邀过此评论者且对方可以接收');
}
async function prepare(tx: Tx, user: Actor, v: Input, assetId: string): Promise<Prepared | SocialActionResult> {
  await lockAsset(tx, assetId);
  const t = await scopedSocialThread(tx, user, v.threadId);
  const requestKey = identityKey('social-operation', user.id, v.requestId);
  const inputHash = identityKey(JSON.stringify(v));
  const known = await tx.socialAction.findUnique({ where: { requestKey } });
  if (known) {
    if (known.inputHash !== inputHash || known.threadId !== t.id) throw new HttpError(409, '操作编号已用于另一请求');
    return result(known);
  }
  await guard(tx, user, v, t);
  const now = new Date();
  if (v.kind === 'READ') {
    const read = await tx.socialReadState.upsert({
      where: { threadId_userId: { userId: user.id, threadId: t.id } },
      create: { threadId: t.id, userId: user.id, version: t.version },
      update: { readAt: now, version: t.version },
    });
    return { id: read.id, kind: 'READ', status: 'DONE', reason: '' };
  }
  const needsGraph = platformActions.has(v.kind) || v.kind === 'VERIFY';
  const lockKey = needsGraph
    ? identityKey('social-lock', t.id, v.kind, v.kind === 'INVITE' ? 'once' : String(t.version))
    : null;
  if (lockKey && (await tx.socialAction.count({ where: { lockKey } })))
    throw new HttpError(409, '此操作已提交，请先核对处理结果');
  const boundary = await tx.socialMessage.aggregate({
    where: { threadId: t.id, direction: 'INBOUND', deletedAt: null },
    _max: { seq: true },
  });
  const revisions =
    v.kind === 'DM' || v.kind === 'PUBLIC'
      ? await tx.socialMessage.findMany({
          where: { threadId: t.id, direction: 'INBOUND', deletedAt: null, answeredBy: null, version: { gt: 1 } },
          select: { seq: true, version: true },
        })
      : [];
  const rule = policyFor(await tx.setting.findUniqueOrThrow({ where: { id: 'system' } })).messages[v.sendKind]!;
  const record = await tx.socialAction.create({
    data: {
      requestKey,
      inputHash,
      lockKey,
      actorId: user.id,
      assetId: t.assetId,
      threadId: t.id,
      authVersion: t.asset.authVersion,
      version: t.version,
      coversThrough: boundary._max.seq,
      kind: v.kind,
      text: v.text || null,
      status: needsGraph ? 'PENDING' : 'DONE',
      reason: v.reason || '',
      evidence: {
        customerId: t.visitor.customerId,
        contact: rule.contact,
        reply: rule.reply,
        revisions,
        category: v.category ?? null,
        priorCategory: t.category,
        sendKind: v.sendKind,
        confirmed: v.confirmed === true,
        expiresAt: t.expiresAt?.toISOString() ?? null,
        verifiedAt: t.inviteCheckedAt?.toISOString() ?? null,
      },
    },
  });
  if (needsGraph) return { record, thread: t };
  if (v.kind === 'SKIP') {
    await tx.socialMessage.updateMany({
      where: { threadId: t.id, direction: 'INBOUND', deletedAt: null, answeredBy: null },
      data: { answeredBy: 'ignore:' + record.id },
    });
  } else if (v.kind === 'RESTORE') {
    const last = await tx.socialAction.findFirst({
      where: { threadId: t.id, kind: 'SKIP', status: 'DONE' },
      orderBy: { createdAt: 'desc' },
    });
    if (last)
      await tx.socialMessage.updateMany({
        where: { threadId: t.id, answeredBy: 'ignore:' + last.id },
        data: { answeredBy: null },
      });
  }
  await tx.socialThread.update({
    where: { id: t.id },
    data: {
      version: { increment: 1 },
      ...(v.kind === 'SKIP' ? { ignoredAt: now } : v.kind === 'RESTORE' ? { ignoredAt: null } : { category: v.category }),
    },
  });
  if (v.kind !== 'CATEGORIZE') await recomputeSocialWaiting(tx, t.id);
  return result(record);
}
function mismatch(message = '平台返回的目标与当前互动不一致，请核对原帖') {
  return new HttpError(409, message);
}
async function commentProof(t: Thread, v: Input) {
  const a = t.asset,
    ig = a.platform === 'INSTAGRAM';
  if (!t.post || t.post.deletedAt || !validNode(t.post.externalId) || !validNode(t.externalId))
    throw mismatch('原帖不可用，请回到原平台核对');
  const node = await socialGet(a, t.externalId, {
    fields: ig
      ? 'id,from,text,media,parent_id,timestamp,hidden'
      : 'id,from,message,parent,created_time,is_private,can_reply_privately,can_comment,user_likes',
  });
  const time = sourceInstant(String(ig ? node.timestamp : node.created_time));
  const body = ig ? node.text : node.message;
  const parent = ig ? node.parent_id : asRecord(node.parent).id;
  if (
    node.id !== t.externalId ||
    asRecord(node.from).id !== t.visitor.externalId ||
    !time ||
    (parent === t.post.externalId ? null : parent || null) !== t.parentId ||
    (ig && asRecord(node.media).id !== t.post.externalId)
  )
    throw mismatch();
  if (!ig && node.is_private !== false) throw mismatch('无法核实为公开评论，请在主页后台核对可见性');
  const original = await db.socialMessage.findFirst({
    where: { threadId: t.id, direction: 'INBOUND', deletedAt: null },
    orderBy: { sentAt: 'asc' },
    select: { text: true },
  });
  if (!original || typeof body !== 'string' || original.text !== body) throw mismatch('评论已变化，需先同步原文再处理');
  const post = await socialGet(a, t.post.externalId, {
    fields: ig
      ? 'id,owner,media_product_type,is_comment_enabled,caption,timestamp,permalink'
      : 'id,from,created_time,message,permalink_url',
  });
  if (post.id !== t.post.externalId || asRecord(ig ? post.owner : post.from).id !== a.externalId) throw mismatch();
  const content = ig ? post.caption : post.message;
  if (v.kind !== 'VERIFY' && t.post.text && typeof content === 'string' && content.slice(0, 15000) !== t.post.text) {
    throw mismatch('原帖内容已变化，请核验原帖，重新检查回复内容');
  }
  const url = safePostUrl(ig ? post.permalink : post.permalink_url, a.platform);
  const postTime = sourceInstant(String(ig ? post.timestamp : post.created_time));
  const hidden = ig ? node.hidden === true : t.hidden;
  const visible = ig ? post.is_comment_enabled === true : node.can_comment === true;
  const expiry = +time + 7 * DAY;
  let reason = '';
  if (Date.now() >= expiry || +time > Date.now()) reason = '平台评论时间不在 7 天私邀期内';
  else if (asRecord(node.from).id === a.externalId || t.inviteReason === '不能私邀其他主页')
    reason = '不支持向主页自身或其他主页私邀';
  else if (hidden) reason = '评论当前已隐藏';
  else if (!ig && node.can_reply_privately !== true) reason = '主页未取得平台返回的私邀资格，可能已在原平台处理';
  else if (ig && !['FEED', 'REELS', 'STORY', 'AD', 'ADS'].includes(String(post.media_product_type)))
    reason = '未核实媒体类型或直播状态';
  else if (t.invitedAt) reason = '已使用本条评论的私邀机会';
  if (v.kind === 'INVITE' && reason) throw mismatch(reason);
  if (v.kind === 'PUBLIC' && (!visible || hidden)) throw mismatch('平台未允许回复此评论');
  if (v.kind === 'LIKE' && node.user_likes !== false) throw mismatch('已点赞或未取得点赞状态');
  if (v.kind === 'HIDE' && hidden) throw mismatch('评论已隐藏');
  if (v.kind === 'UNHIDE' && !hidden) throw mismatch('评论当前未隐藏');
  const evidence = {
    checkedAt: new Date().toISOString(),
    commentAt: time.toISOString(),
    privateDeadline: new Date(expiry).toISOString(),
    postId: t.post.id,
    authorKey: t.visitor.key,
    visible,
    hidden,
    eligible: !reason,
    basis: ig ? 'IG_COMMENT_MEDIA_AND_OPERATOR_CHECK' : 'PAGE_CAN_REPLY_PRIVATELY',
    version: a.apiVersion,
  };
  return {
    reason,
    time,
    hidden,
    postTime,
    url,
    evidence,
    content: typeof content === 'string' ? content.slice(0, 15000) : null,
  };
}
async function verifyComment({ record, thread: t }: Prepared, v: Input, user: Actor) {
  const proof = await commentProof(t, v);
  const changed = proof.content !== null && proof.content !== t.post?.text;
  const outcome = await retryTransaction(() =>
    db.$transaction(async (tx) => {
      await lockAsset(tx, t.assetId);
      const current = await scopedSocialThread(tx, user, t.id);
      await guard(tx, user, v, current, record.id);
      const now = new Date();
      await tx.socialThread.update({
        where: { id: t.id },
        data: {
          invitationEligible: !proof.reason,
          inviteReason: proof.reason || null,
          inviteCheckedAt: now,
          lastInboundAt: proof.time,
          expiresAt: new Date(+proof.time + 7 * DAY),
          hidden: proof.hidden,
          version: { increment: 1 },
        },
      });
      await tx.socialMessage.updateMany({
        where: { threadId: t.id, direction: 'INBOUND', deletedAt: null },
        data: { sentAt: proof.time },
      });
      if (t.postId)
        await tx.socialPost.update({
          where: { id: t.postId },
          data: {
            ...(proof.content !== null ? { title: proof.content.slice(0, 191), text: proof.content } : {}),
            ...(proof.url ? { url: proof.url } : {}),
            ...(proof.postTime ? { publishedAt: proof.postTime } : {}),
            verifiedAt: now,
          },
        });
      if (changed && t.postId)
        await tx.socialThread.updateMany({
          where: { postId: t.postId, deletedAt: null },
          data: {
            version: { increment: 1 },
            purgePending: true,
          },
        });
      await recomputeSocialWaiting(tx, t.id);
      const saved = await tx.socialAction.update({
        where: { id: record.id },
        data: {
          status: 'DONE',
          reason: proof.reason || '已核对当前评论，资格将在 5 分钟后重新验证',
          evidence: { ...asRecord(record.evidence), verification: proof.evidence } as Prisma.InputJsonValue,
        },
      });
      return result(saved);
    }),
  );
  if (changed) await resumeSocialPurge(t.assetId);
  return outcome;
}
async function checkDm(t: Thread) {
  const rows = graphItems(
    await socialGet(t.asset, t.asset.pageId + '/conversations', {
      platform: t.asset.platform === 'INSTAGRAM' ? 'instagram' : 'messenger',
      fields: 'id,is_owner',
      user_id: t.visitor.externalId,
      limit: '2',
    }),
  );
  if (rows.length !== 1 || rows[0].is_owner !== true) throw mismatch('当前应用不具备可核实的会话响应权，请前往原平台核对');
}
async function send({ thread: t, record }: Prepared, v: Input, user: Actor) {
  const proof = t.kind === 'COMMENT' ? await commentProof(t, v) : null;
  if (!proof) await checkDm(t);
  // Do not hold a database transaction across a network call. Re-check actor, target, deadline, and grants after the read.
  const current = await db.$transaction(async (tx) => {
    await lockAsset(tx, t.assetId);
    const actor = await tx.user.findFirst({ where: { id: user.id, isActive: true, role: user.role } });
    if (!actor) throw new HttpError(403, '当前用户权限已变化');
    const refreshed = await scopedSocialThread(tx, user, t.id);
    await guard(tx, user, v, refreshed, record.id);
    const reserved = await tx.socialAction.updateMany({
      where: { id: record.id, status: 'PENDING' },
      data: {
        evidence: {
          ...asRecord(record.evidence),
          verification: proof?.evidence ?? {
            checkedAt: new Date().toISOString(),
            basis: 'CONVERSATION_OWNER',
            version: refreshed.asset.apiVersion,
            lastInboundAt: refreshed.lastInboundAt?.toISOString() ?? null,
          },
        } as Prisma.InputJsonValue,
      },
    });
    if (!reserved.count) throw new HttpError(409, '操作已撤销或已核对');
    return refreshed;
  });
  const a = current.asset,
    ig = a.platform === 'INSTAGRAM';
  let path: string, body: Record<string, unknown>;
  if (v.kind === 'PUBLIC') {
    path = current.externalId + (ig ? '/replies' : '/comments');
    body = { message: v.text };
  } else if (v.kind === 'DM' || v.kind === 'INVITE') {
    path = (v.kind === 'INVITE' ? a.externalId : a.pageId) + '/messages';
    body = {
      recipient: v.kind === 'INVITE' ? { comment_id: current.externalId } : { id: current.visitor.externalId },
      message: { text: v.text, ...(!ig && v.kind === 'DM' ? { metadata: 'muyuan:' + record.id } : {}) },
      ...(!ig && v.kind === 'DM' ? { messaging_type: 'RESPONSE' } : {}),
    };
  } else if (v.kind === 'LIKE') {
    path = current.externalId + '/likes';
    body = {};
  } else {
    path = current.externalId;
    body = ig ? { hide: v.kind === 'HIDE' } : { is_hidden: v.kind === 'HIDE' };
  }
  const response = await requestGraph(a.apiVersion, assetToken(a), path, { body, externalWrite: true });
  const mid = v.kind === 'PUBLIC' ? response.id : response.message_id;
  const emits = v.kind === 'PUBLIC' || v.kind === 'DM' || v.kind === 'INVITE';
  const recipient = typeof response.recipient_id === 'string' ? response.recipient_id : null;
  if (
    (emits && (typeof mid !== 'string' || !mid || mid.length > 512)) ||
    (!emits && response.success !== true && response.id !== current.externalId) ||
    (v.kind === 'DM' && recipient !== current.visitor.externalId) ||
    (v.kind === 'INVITE' && !recipient)
  ) {
    throw new SocialGraphError('RESPONSE', '平台未返回可核实的目标回执，需核对原平台', true);
  }
  const at = new Date();
  return retryTransaction(() =>
    db.$transaction(async (tx) => {
      await lockAsset(tx, t.assetId);
      const saved = await tx.socialAction.findUniqueOrThrow({ where: { id: record.id } });
      if (saved.status === 'SENT') return result(saved);
      const actual = await tx.socialAsset.findUniqueOrThrow({ where: { id: a.id } });
      const thread = await tx.socialThread.findUniqueOrThrow({ where: { id: t.id } });
      if (actual.authVersion !== a.authVersion || !actual.enabled || thread.deletedAt) {
        return result(
          await tx.socialAction.update({
            where: { id: saved.id },
            data: {
              status: 'UNKNOWN',
              reason: '回执到达时授权或内容已变化，需核查原平台',
              externalId: typeof mid === 'string' ? mid : null,
            },
          }),
        );
      }
      if (emits) return result(await confirmSocialAction(tx, saved, actual, mid as string, at, recipient ?? undefined));
      await tx.socialThread.update({
        where: { id: t.id },
        data: {
          version: { increment: 1 },
          ...(v.kind === 'LIKE' ? {} : { hidden: v.kind === 'HIDE' }),
        },
      });
      const evidence = asRecord(actual.evidence);
      await tx.socialAsset.update({
        where: { id: t.assetId },
        data: {
          evidence: {
            ...evidence,
            sent: { ...asRecord(evidence.sent), [v.kind]: at.toISOString() },
          } as Prisma.InputJsonValue,
        },
      });
      return result(await tx.socialAction.update({ where: { id: saved.id }, data: { status: 'DONE', sentAt: at } }));
    }),
  );
}
export async function runSocialAction(user: Actor, input: unknown): Promise<SocialActionResult> {
  const v = action.parse(input);
  validate(v);
  const ref = await db.socialThread.findFirst({
    where: { AND: [socialThreadScope(user), { id: v.threadId }] },
    select: { assetId: true },
  });
  if (!ref) throw new HttpError(404, '会话不存在或已撤权');
  const prepared = await retryTransaction(() => db.$transaction((tx) => prepare(tx, user, v, ref.assetId)));
  if (!('record' in prepared)) return prepared;
  try {
    return v.kind === 'VERIFY' ? await verifyComment(prepared, v, user) : await send(prepared, v, user);
  } catch (error) {
    const unknown =
      v.kind !== 'VERIFY' && (error instanceof SocialGraphError ? error.uncertain : !(error instanceof HttpError));
    const message =
      error instanceof HttpError ? error.message : unknown ? '结果未确认，请先在原平台核对，禁止重复发送' : '核验失败，请重试';
    const saved = await db.$transaction(async (tx) => {
      await tx.socialAction.updateMany({
        where: { id: prepared.record.id, status: 'PENDING' },
        data: {
          status: unknown ? 'UNKNOWN' : 'FAILED',
          reason: message,
          ...(unknown ? {} : { lockKey: null }),
        },
      });
      return tx.socialAction.findUniqueOrThrow({ where: { id: prepared.record.id } });
    });
    if (error instanceof SocialGraphError) await recordGraphFailure(prepared.thread.asset, error, v.kind);
    return result(saved);
  }
}
