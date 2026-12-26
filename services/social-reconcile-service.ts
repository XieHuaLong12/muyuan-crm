import type { Prisma, SocialAsset } from '@prisma/client';
import { type Actor, HttpError, requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { sourceInstant } from '@/lib/contact-identity';
import { retryTransaction } from '@/lib/transaction-retry';
import { asRecord, lockAsset, activeAsset, readAllowed } from './social-policy';
import { socialGet } from './social-graph-service';
import { confirmSocialAction } from './social-settlement-service';

/** The operator supplies an opaque receipt reference, never a target or a successful status. */
export async function reconcileSocialAction(user: Actor, a: SocialAsset, id: string, externalId: string) {
  requireAdmin(user);
  if (!activeAsset(a) || !/^[A-Za-z0-9_:=-]{1,191}$/.test(externalId)) throw new HttpError(400, '请核对账号与平台回执编号');
  const saved = await db.socialAction.findFirst({
    where: {
      id,
      assetId: a.id,
      status: { in: ['PENDING', 'UNKNOWN'] },
      kind: { in: ['PUBLIC', 'DM', 'INVITE', 'HIDE', 'UNHIDE', 'LIKE'] },
      thread: { deletedAt: null },
    },
    include: { thread: { include: { visitor: true } } },
  });
  if (!saved) throw new HttpError(404, '没有可核验的未决发件');
  if (!readAllowed(a, saved.thread.kind === 'DM' ? 'DM' : 'COMMENT') || (saved.kind === 'INVITE' && !readAllowed(a, 'DM'))) {
    throw new HttpError(403, '该项读取权限已停用，需先核验后再对账');
  }
  const ig = a.platform === 'INSTAGRAM',
    comment = saved.kind === 'PUBLIC';
  if (['LIKE', 'HIDE', 'UNHIDE'].includes(saved.kind)) {
    if (externalId !== saved.thread.externalId || saved.thread.kind !== 'COMMENT' || (ig && saved.kind === 'LIKE')) {
      throw new HttpError(409, '请核对原评论编号与账号');
    }
    const field = saved.kind === 'LIKE' ? 'user_likes' : ig ? 'hidden' : 'is_hidden';
    const check = await socialGet(a, externalId, { fields: 'id,from,' + field });
    if (
      check.id !== externalId ||
      asRecord(check.from).id !== saved.thread.visitor.externalId ||
      check[field] !== (saved.kind !== 'UNHIDE')
    ) {
      throw new HttpError(409, '当前平台状态无法核实，保留待核对记录');
    }
    await retryTransaction(() =>
      db.$transaction(async (tx) => {
        await lockAsset(tx, a.id);
        const current = await tx.socialAsset.findFirst({ where: { id: a.id, authVersion: a.authVersion } });
        if (!current || !activeAsset(current)) throw new HttpError(409, '账号状态已变化');
        const changed = await tx.socialAction.updateMany({
          where: {
            id: saved.id,
            status: { in: ['UNKNOWN', 'PENDING'] },
            thread: { deletedAt: null, version: saved.thread.version },
          },
          data: { status: 'DONE', reason: '已确认原平台当前状态，未推断历史操作人或操作时间' },
        });
        if (!changed.count) throw new HttpError(409, '操作或原评论已变化，请重新核对');
        await tx.socialThread.update({
          where: { id: saved.threadId },
          data: {
            version: { increment: 1 },
            ...(saved.kind === 'LIKE' ? {} : { hidden: saved.kind === 'HIDE' }),
          },
        });
        await tx.socialAudit.create({
          data: {
            assetId: a.id,
            actorId: user.id,
            threadId: saved.threadId,
            kind: 'RECONCILE',
            reason: '核对平台当前状态',
            evidence: { operationId: id, field },
          },
        });
      }),
    );
    return { message: '已取得一致的评论状态，未新增任何发送记录' };
  }
  if (!saved.text) throw new HttpError(404, '原发件不可用');
  const fields = comment
    ? ig
      ? 'id,text,from,parent_id,timestamp'
      : 'id,message,from,parent,created_time'
    : 'id,message,from,to,created_time,reply_to';
  const data = await socialGet(a, externalId, { fields });
  const fail = () => new HttpError(409, '回执与账号、收件目标、原文或时间不一致，未更新处理状态');
  const sentAt = sourceInstant(String(data.created_time || data.timestamp));
  if (
    !sentAt ||
    !Number.isFinite(+sentAt) ||
    Math.abs(+sentAt - +saved.createdAt) > 10 * 60_000 ||
    data.id !== externalId ||
    asRecord(data.from).id !== a.externalId ||
    (comment && ig ? data.text : data.message) !== saved.text
  )
    throw fail();
  let recipient: string | undefined;
  if (comment) {
    if ((ig ? data.parent_id : asRecord(data.parent).id) !== saved.thread.externalId) throw fail();
  } else {
    const list = asRecord(data.to).data;
    if (!Array.isArray(list) || list.length !== 1) throw fail();
    const peer = asRecord(list[0]).id;
    if (typeof peer !== 'string' || peer !== saved.thread.visitor.externalId) throw fail();
    if (saved.kind === 'INVITE' && asRecord(data.reply_to).comment_id !== saved.thread.externalId) throw fail();
    recipient = peer;
  }
  await retryTransaction(() =>
    db.$transaction(async (tx) => {
      await lockAsset(tx, a.id);
      const current = await tx.socialAsset.findFirst({ where: { id: a.id, authVersion: a.authVersion } });
      const action = await tx.socialAction.findFirst({
        where: { id: saved.id, status: { in: ['PENDING', 'UNKNOWN'] }, thread: { deletedAt: null } },
      });
      if (!current || !action || !activeAsset(current)) throw new HttpError(409, '授权、内容或回执已经变化，请刷新');
      await confirmSocialAction(tx, action, current, externalId, sentAt, recipient);
      await tx.socialAudit.create({
        data: {
          assetId: a.id,
          actorId: user.id,
          threadId: saved.threadId,
          kind: 'RECONCILE',
          reason: '按平台回执核实未决发件',
          evidence: { operationId: id } as Prisma.InputJsonObject,
        },
      });
    }),
  );
  return { message: '已取得匹配的平台回执，仅结算发送时覆盖的来信' };
}
