import type { Prisma, WhatsAppMessage } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { type Actor, HttpError, scope } from '@/lib/auth';
import { messageScope, rowId } from '@/lib/inbox-context';
import { assertWaMediaReadable, businessKey, waAccountForRoom } from './wa-business-service';
import { allowedWaFiles, isWithdrawnWa } from './wa-visibility';

type Tx = Prisma.TransactionClient;
type Target = { userId: string; businessKey: string; conversationId: string };
export const attachmentTarget = z.object({ actorId: rowId, scope: messageScope }).strict();
export type DraftUpload = { actor: Actor; target: z.infer<typeof attachmentTarget> };

export function parseUpload(user: Actor, customerId: string, value: unknown): DraftUpload | undefined {
  // The legacy profile upload did not have a room. Only explicit composer uploads create a private copy.
  if (value === undefined || value === null) return;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw new HttpError(400, '附件的会话信息无效');
    }
  }
  const target = attachmentTarget.parse(value);
  if (target.actorId !== user.id) throw new HttpError(401, '登录账号已变化，请重新选择附件');
  const selected = target.scope;
  if (
    selected.platform !== 'WHATSAPP' ||
    selected.customerId !== customerId ||
    !selected.conversationId ||
    selected.archive
  )
    throw new HttpError(409, '请在已核对的 WhatsApp 会话中添加附件');
  return { actor: user, target };
}

const confirmed = ['SENT', 'DELIVERED', 'READ'];
const deny = () => new HttpError(403, '文件属于另一份草稿，或会话已无法访问');
const stale = () => new HttpError(409, '文件与当前账号或会话不匹配，请重新选择');

// A restored number is allowed to receive new files, but revoking access invalidates prior unsent copies.
async function retiredAt(tx: Tx, key: string) {
  const last = await tx.inboxOperation.findFirst({
    where: { assetId: key, action: 'ACCOUNT_POLICY', reference: { endsWith: ' → REVOKED' } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  return last?.createdAt;
}

/** Draft save/load must agree on the private owner, the verified business and the exact thread. */
export async function roomFiles(
  customerId: string,
  target: Target,
  tx: Tx = db,
): Promise<Prisma.MediaAssetWhereInput> {
  const [allowed, cutoff] = await Promise.all([
    allowedWaFiles(customerId, tx, { includeDrafts: true }),
    retiredAt(tx, target.businessKey),
  ]);
  return {
    customerId,
    AND: [
      allowed,
      { OR: [{ draftFile: null }, { draftFile: { ...target, createdAt: cutoff ? { gt: cutoff } : undefined } }] },
    ],
  };
}

export async function authorizeMediaDownload(id: string, user: Actor | null) {
  const media = await db.mediaAsset.findFirst({
    where: { id, ...(user ? { customer: scope(user) } : {}) },
    select: {
      customerId: true,
      draftFile: {
        include: {
          message: {
            select: {
              direction: true,
              customerId: true,
              source: true,
              providerAccountId: true,
              conversationId: true,
              mediaUrl: true,
              messageType: true,
              status: true,
              sentById: true,
            },
          },
        },
      },
    },
  });
  if (!media) throw new HttpError(404, '文件不存在或无权访问');
  await assertWaMediaReadable(id);
  const file = media.draftFile;
  if (!file) return;
  const m = file.message;
  if (
    m &&
    (m.customerId !== media.customerId ||
      m.conversationId !== file.conversationId ||
      m.direction !== 'OUTBOUND' ||
      m.sentById !== file.userId ||
      m.mediaUrl !== '/api/whatsapp/media/' + id ||
      businessKey(m.source, m.providerAccountId || '') !== file.businessKey ||
      isWithdrawnWa(m))
  )
    throw deny();
  if (m && confirmed.includes(m.status)) return;
  const cutoff = await retiredAt(db, file.businessKey);
  if (cutoff && file.createdAt <= cutoff) throw deny();
  // The provider may fetch bytes by a valid short-lived signed link only for a bound submission.
  if (!user) {
    if (!m || !['PENDING', 'ENQUEUED', 'UNKNOWN', 'ACCEPTED'].includes(m.status)) throw deny();
    if (await db.inboxBusinessPolicy.count({ where: { key: file.businessKey, mode: { not: 'NORMAL' } } }))
      throw deny();
    return;
  }
  if (user.id !== file.userId) throw deny();
  await waAccountForRoom(user, media.customerId, file.conversationId, file.businessKey);
}

/** Called in bindSend's customer transaction. Any mismatch rolls the pending message back as well. */
export async function bindDraftFile(tx: Tx, user: Actor, m: WhatsAppMessage) {
  const prefix = '/api/whatsapp/media/';
  if (!m.mediaUrl?.startsWith(prefix)) return;
  const mediaId = m.mediaUrl.slice(prefix.length);
  const file = await tx.inboxDraftFile.findUnique({
    where: { mediaId },
    include: {
      media: { select: { customerId: true } },
      message: { select: { status: true } },
    },
  });
  if (!file) return;
  if (
    file.userId !== user.id ||
    file.userId !== m.sentById ||
    file.media.customerId !== m.customerId ||
    m.direction !== 'OUTBOUND' ||
    m.conversationId !== file.conversationId ||
    businessKey(m.source, m.providerAccountId || '') !== file.businessKey
  )
    throw stale();
  const cutoff = await retiredAt(tx, file.businessKey);
  if (cutoff && file.createdAt <= cutoff) throw stale();
  if (file.message && file.message.status !== 'FAILED')
    throw new HttpError(409, '附件已有发送记录，请核对结果后重新选择');
  const result = await tx.inboxDraftFile.updateMany({
    where: { mediaId, messageId: file.messageId },
    data: { messageId: m.id },
  });
  if (!result.count) throw stale();
}
