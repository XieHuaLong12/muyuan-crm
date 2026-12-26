import { waRoomRevision } from './wa-message-events';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { HttpError, scope, type Actor } from '@/lib/auth';
import type { MessageScope } from '@/lib/inbox-context';
import { readAllowed } from './social-policy';
import { scopedSocialThread } from './social-inbox-service';
import { allowedWaContacts, withdrawnWa } from './wa-visibility';
import { readableHistoryMessages } from './wa-metric-visibility';
import { businessKey, waAccountForRoom } from './wa-business-service';

export const digest = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
export const staleContext = () =>
  new HttpError(409, '会话内容或权限已经变化，请重新核对。原稿仍可保留。', { code: 'STALE_CONTEXT' });
export type WaScope = Extract<MessageScope, { platform: 'WHATSAPP' }>;
type Tx = Prisma.TransactionClient;
const partySelect = {
  id: true,
  ownerId: true,
  language: true,
  preferredLanguage: true,
  autoTranslate: true,
  whatsappOptInStatus: true,
  submissions: { take: 1, orderBy: { ordinal: 'desc' }, select: { id: true } },
} as const;
type Party = Prisma.CustomerGetPayload<{ select: typeof partySelect }>;
export type RoomContext = {
  input: MessageScope;
  assetId: string;
  threadId: string;
  audience: MessageScope['audience'];
  snapshot: string;
  latest: string | null;
  party: Party | null;
  wa: Prisma.WhatsAppMessageWhereInput | null;
  platform: string;
  key: string;
  post: { id: string; title: string; text: string } | null;
  authVersion: number;
  visitor?: string;
};
export type ContextMessage = {
  id: string;
  direction: string;
  text: string;
  file: string;
  sentAt: Date;
  createdAt: Date;
  revision: string;
  type: string;
};
export async function archiveSelector(user: Actor, customerId: string, id: string, tx: Tx = db) {
  const visible = await readableHistoryMessages(tx, [customerId]);
  const anchor = await tx.whatsAppMessage.findFirst({
    where: { id, customerId, conversationId: null, customer: scope(user), ...visible },
    select: { source: true, providerAccountId: true, waId: true },
  });
  if (!anchor) throw new HttpError(404, '历史记录不存在或已归并到新的会话');
  return { ...visible, customerId, conversationId: null, ...anchor };
}

/** Only server-owned party, account and conversation IDs participate in storage keys.
 * An unassigned form is its own context. Unmapped historical peers never share this key. */
export async function roomContext(user: Actor, input: MessageScope, tx: Tx = db): Promise<RoomContext> {
  const { audience } = input;
  if (input.platform === 'SOCIAL') {
    const t = await scopedSocialThread(tx, user, input.threadId);
    if (t.assetId !== input.assetId || t.purgePending || t.asset.purgePending || t.post?.deletedAt)
      throw new HttpError(403, '原帖或账号已失效');
    if ((t.kind === 'DM') !== (audience === 'DM')) throw new HttpError(409, '消息受众与当前会话不一致');
    if (audience === 'INVITE' && !readAllowed(t.asset, 'DM')) throw new HttpError(403, '当前账号无私信读取权限');
    const { assetId, id: threadId, visitorId } = t;
    const key = digest(user.id, t.asset.platform, assetId, threadId, visitorId);
    const last = await tx.socialMessage.findFirst({
      where: { threadId, deletedAt: null },
      orderBy: [{ sentAt: 'desc' }, { seq: 'desc' }],
      select: { id: true, version: true },
    });
    const party =
      t.visitor.customerId && audience === 'DM'
        ? await tx.customer.findFirst({ where: { id: t.visitor.customerId, ...scope(user) }, select: partySelect })
        : null;
    const post = t.post ? { id: t.post.id, title: t.post.title, text: t.post.text } : null;
    return {
      input,
      assetId,
      threadId,
      audience,
      party,
      post,
      wa: null,
      platform: t.asset.platform,
      key,
      latest: last?.id ?? null,
      authVersion: t.asset.authVersion,
      visitor: visitorId,
      snapshot: digest(key, audience, t.version, t.asset.authVersion, t.visitor.customerId, last, post),
    };
  }
  const { customerId, conversationId, businessKey: selected, archive } = input;
  const party = await tx.customer.findFirst({ where: { id: customerId, ...scope(user) }, select: partySelect });
  if (!party) throw new HttpError(404, '客户不可访问');
  if (archive && (conversationId || selected)) throw new HttpError(409, '历史记录不能指定其他业务号');
  let assetId: string,
    threadId: string,
    wa: Prisma.WhatsAppMessageWhereInput | null = null,
    authVersion = 0;
  if (archive) {
    const condition = await archiveSelector(user, customerId, archive, tx);
    assetId = businessKey(condition.source, condition.providerAccountId || 'archive');
    const policy = await tx.inboxBusinessPolicy.findUnique({ where: { key: assetId } });
    if (policy?.mode === 'REVOKED') throw new HttpError(403, '此业务号已停用');
    authVersion = policy?.version || 0;
    wa = condition;
    threadId = (await tx.whatsAppMessage.aggregate({ where: condition, _min: { id: true } }))._min.id || archive;
  } else {
    const account = await waAccountForRoom(user, customerId, conversationId, selected, tx);
    assetId = account?.key || digest('unassigned', customerId);
    authVersion = account?.version || 0;
    threadId = conversationId || digest('first', customerId, assetId);
    if (conversationId) wa = { customerId, conversationId, ...(await readableHistoryMessages(tx, [customerId])) };
    else if (
      await tx.whatsAppConversation.findFirst({
        where: {
          contact: {
            customerId,
            status: { in: ['MANUAL', 'MATCHED'] },
            ...(account ? { accountId: account.accountId, provider: account.provider } : {}),
          },
        },
        select: { id: true },
      })
    )
      throw new HttpError(409, '已有会话，请从会话列表中核对具体业务号');
  }
  const revision = wa ? await waRoomRevision(threadId, tx) : 0;
  const last = wa
    ? await tx.whatsAppMessage.findFirst({
        where: wa,
        orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
        select: { id: true, content: true, source: true, providerAccountId: true },
      })
    : null;
  const key = digest(user.id, 'WHATSAPP', assetId, threadId, customerId);
  return {
    input,
    assetId,
    threadId,
    audience,
    party,
    post: null,
    platform: 'WHATSAPP',
    wa,
    key,
    authVersion,
    latest: last?.id ?? null,
    snapshot: digest(
      key,
      audience,
      authVersion,
      party.ownerId,
      party.whatsappOptInStatus,
      last,
      ...(revision ? [revision] : []),
      !last ? party.submissions[0]?.id : null,
    ),
  };
}

export async function recheck(user: Actor, context: RoomContext, tx: Tx = db) {
  const current = await roomContext(user, context.input, tx);
  if (current.snapshot !== context.snapshot) throw staleContext();
  return current;
}

export type MatchFilter = {
  ids?: string[];
  before?: string;
  take: number;
  query?: string;
  from?: Date;
  to?: Date;
  kind?: 'FILE' | 'QUOTE' | 'ANY';
};
// Returned texts are always from this one conversation. No joins against notes, visitor profiles or
// quoted private material. Cursor lookup is separately constrained to the original scope.
export async function roomMessages(ctx: RoomContext, f: MatchFilter, tx: Tx = db): Promise<ContextMessage[]> {
  if (f.ids && !f.ids.length) return [];
  const common = { id: f.ids ? { in: f.ids } : undefined, sentAt: { gte: f.from, lt: f.to } };
  const words = ['报价', 'quote', 'quotation', 'invoice', 'proforma', 'FOB', 'CIF', 'EXW', 'USD', 'EUR', 'RMB', '价格'];
  const paging = { take: f.take, ...(f.before ? { cursor: { id: f.before }, skip: 1 } : {}) };
  if (ctx.input.platform === 'SOCIAL') {
    const scope = { threadId: ctx.threadId, deletedAt: null };
    if (f.before && !(await tx.socialMessage.findFirst({ where: { ...scope, id: f.before }, select: { id: true } })))
      throw new HttpError(400, '无效的搜索位置');
    const rows = await tx.socialMessage.findMany({
      where: {
        ...scope,
        ...common,
        text: f.query ? { contains: f.query } : undefined,
        ...(f.kind === 'FILE'
          ? { mediaKind: { not: null } }
          : f.kind === 'QUOTE'
            ? { OR: words.map((w) => ({ text: { contains: w } })) }
            : {}),
      },
      orderBy: [{ sentAt: 'desc' }, { seq: 'desc' }],
      ...paging,
      select: { id: true, direction: true, text: true, mediaKind: true, sentAt: true, createdAt: true, version: true },
    });
    return rows.map(({ mediaKind, version, ...r }) => ({
      ...r,
      file: mediaKind || '',
      type: mediaKind || 'TEXT',
      revision: digest(r.id, version, r.text),
    }));
  }
  if (!ctx.wa) return [];
  if (f.before && !(await tx.whatsAppMessage.findFirst({ where: { ...ctx.wa, id: f.before }, select: { id: true } })))
    throw new HttpError(400, '无效的搜索位置');
  const search: Prisma.WhatsAppMessageWhereInput[] = [{ NOT: withdrawnWa }];
  if (f.query) search.push({ OR: [{ content: { contains: f.query } }, { fileName: { contains: f.query } }] });
  if (f.kind === 'FILE')
    search.push({
      OR: [
        { fileName: { not: null } },
        { mediaUrl: { not: null } },
        { messageType: { in: ['IMAGE', 'VIDEO', 'DOCUMENT', 'FILE', 'AUDIO'] } },
      ],
    });
  if (f.kind === 'QUOTE')
    search.push({ OR: words.flatMap((w) => [{ content: { contains: w } }, { fileName: { contains: w } }]) });
  const rows = await tx.whatsAppMessage.findMany({
    where: { ...ctx.wa, ...common, AND: search },
    orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
    ...paging,
    select: { id: true, direction: true, content: true, fileName: true, sentAt: true, createdAt: true, messageType: true },
  });
  return rows.map(({ fileName, messageType, content, ...r }) => ({
    ...r,
    text: content,
    file: fileName || '',
    type: messageType,
    revision: digest(r.id, content),
  }));
}

export async function scopedMessage(ctx: RoomContext, id: string, tx: Tx = db) {
  const [m] = await roomMessages(ctx, { ids: [id], take: 1 }, tx);
  if (!m) throw new HttpError(404, '消息不存在、已撤回或不在当前会话');
  return m;
}

/** V3 non-inbox callers may omit the room only when every visible message has one unambiguous
 * business identity. Never infer a language by mixing two numbers or two legacy peers. */
export async function singleMessageScope(
  customerId: string,
  user?: Actor,
  conversationId?: string,
): Promise<Prisma.WhatsAppMessageWhereInput> {
  const customer = await db.customer.findFirst({
    where: { id: customerId, ...(user ? scope(user) : { deletedAt: null }) },
    select: { id: true },
  });
  if (!customer) throw new HttpError(404, '客户不可访问');
  const visible = await readableHistoryMessages(db, [customerId]);
  if (conversationId) {
    if (!user) throw new HttpError(403, '缺少会话授权');
    await waAccountForRoom(user, customerId, conversationId);
    return { conversationId, ...visible };
  }
  const groups = await db.whatsAppMessage.groupBy({
    by: ['conversationId', 'providerAccountId', 'source', 'waId'],
    where: { ...visible, customerId },
    _count: true,
  });
  const rooms = new Set(groups.map((r) => r.conversationId || digest(r.source, r.providerAccountId, r.waId)));
  if (rooms.size > 1) throw new HttpError(409, '存在多个会话，请先选择具体业务号');
  const first = groups[0];
  if (!first) return { conversationId: null, ...visible };
  if (first.conversationId) {
    if (user) await waAccountForRoom(user, customerId, first.conversationId);
    else if (
      !(await db.whatsAppConversation.findFirst({
        where: {
          id: first.conversationId,
          contact: { customerId, ...(await allowedWaContacts()), status: { in: ['MANUAL', 'MATCHED'] } },
        },
        select: { id: true },
      }))
    )
      throw new HttpError(403, '会话已停用或归属发生变化');
    return { conversationId: first.conversationId, ...visible };
  }
  if (first.providerAccountId) {
    const policy = await db.inboxBusinessPolicy.findUnique({
      where: { key: businessKey(first.source, first.providerAccountId) },
    });
    if (policy?.mode === 'REVOKED') throw new HttpError(403, '业务号已停用');
  }
  return {
    ...visible,
    conversationId: null,
    source: first.source,
    providerAccountId: first.providerAccountId,
    waId: first.waId,
  };
}
