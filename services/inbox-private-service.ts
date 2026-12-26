import { roomFiles } from './inbox-file-service';
import { db } from '@/lib/db';

/** Withdrawn content and revoked assets must also disappear from secondary materializations.
 * Keep the content-free activity counts for audit, never retain the draft or translation there. */
export async function purgeInboxPrivate(where: { assetId: string; threadId?: string }) {
  if (!where.assetId) throw new Error('缺少要清理的账号');
  await db.$transaction([
    db.inboxDraft.deleteMany({ where }),
    db.inboxTranslation.deleteMany({ where }),
    db.inboxAnnotation.deleteMany({ where }),
    db.inboxPreference.deleteMany({ where }),
  ]);
}

import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { HttpError, scope as authorizedCustomer, type Actor } from '@/lib/auth';
import { languageHint } from '@/lib/inbox-guard';
import { sealSecret, openSecret } from '@/lib/secret';
import {
  emptyDraft,
  languageInput,
  messageScope,
  rowId,
  signature,
  type PrivateRoom,
  type RoomSearch,
} from '@/lib/inbox-context';
import {
  digest,
  roomContext,
  roomMessages,
  singleMessageScope,
  scopedMessage,
  staleContext,
  type RoomContext,
} from './inbox-context-service';
import { readTranslations } from './inbox-translation-service';

const version = z.number().int().min(0);
const payload = z
  .object({
    text: z.string().max(4096),
    original: z.string().max(4096),
    kind: z.enum(['quick', 'draft', 'manual']),
    attachments: z.array(rowId).max(6),
  })
  .strict();
const action = z.discriminatedUnion('op', [
  z.object({ op: z.literal('load'), ids: z.array(rowId).max(300).default([]) }),
  z.object({ op: z.literal('save'), version, draft: payload, snapshot: signature }),
  z.object({ op: z.literal('annotate'), messageId: rowId, version, note: z.string().trim().max(1800), starred: z.boolean() }),
  z.object({ op: z.literal('preference'), language: languageInput.optional(), autoTranslate: z.boolean().optional() }),
  z.object({ op: z.literal('read'), through: rowId }),
  z.object({ op: z.literal('insert'), requestId: z.string().uuid(), snapshot: signature }),
  z.object({
    op: z.literal('search'),
    q: z.string().trim().max(128).default(''),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    kind: z.enum(['ANY', 'QUOTE', 'FILE', 'STAR']).default('ANY'),
    before: rowId.optional(),
  }),
]);
export const privateInput = z.object({ scope: messageScope, actorId: rowId, action });
type Action = z.infer<typeof action>;
type Tx = Prisma.TransactionClient;
const conflict = () => new HttpError(409, '另一窗口已更新记录，请核对新版本。未覆盖你的文字。', { code: 'CONFLICT' });
const draftId = (ctx: RoomContext) => digest('draft', ctx.key, ctx.audience);
const noteId = (ctx: RoomContext, id: string) => digest('note', ctx.key, id);

async function loadRoom(user: Actor, ctx: RoomContext, ids: string[]): Promise<PrivateRoom> {
  const { assetId, threadId, key, snapshot } = ctx;
  const [data, preference, messages, recent] = await Promise.all([
    db.inboxDraft.findUnique({ where: { key: draftId(ctx) } }),
    db.inboxPreference.findUnique({ where: { key } }),
    roomMessages(ctx, { ids, take: 300 }),
    roomMessages(ctx, { take: 10 }),
  ]);
  const draft = data?.ciphertext ? payload.parse(JSON.parse(openSecret(data.ciphertext))) : emptyDraft;
  const [notes, translations, attachments] = await Promise.all([
    db.inboxAnnotation.findMany({
      where: { userId: user.id, threadId, assetId, key: { in: messages.map((m) => noteId(ctx, m.id)) } },
      select: { messageId: true, note: true, starred: true, version: true },
    }),
    readTranslations(ctx, messages),
    draft.attachments.length && ctx.party
      ? db.mediaAsset.findMany({
          where: {
            customerId: ctx.party.id,
            AND: [await roomFiles(ctx.party.id, { userId: user.id, businessKey: assetId, conversationId: threadId })],
            id: { in: draft.attachments },
          },
          select: { id: true, fileName: true, mimeType: true, size: true },
        })
      : [],
  ]);
  if (attachments.length !== draft.attachments.length)
    draft.attachments = draft.attachments.filter((id) => attachments.some((a) => a.id === id));
  const hint = languageHint(
    recent
      .filter((m) => m.direction === 'INBOUND')
      .map((m) => m.text)
      .slice(0, 3),
  );
  const suggested = hint || ctx.party?.preferredLanguage || ctx.party?.language || '';
  const source = hint ? '当前会话' : suggested ? '客户档案' : '识别不确定，请手选';
  const auto = preference?.autoTranslate ?? (ctx.platform === 'WHATSAPP' && !!ctx.party?.autoTranslate);
  return {
    snapshot,
    latest: ctx.latest,
    draft,
    version: data?.version || 0,
    stale: !!(data?.ciphertext && snapshot !== data.snapshot),
    attachments,
    notes: notes.map(({ messageId, note, ...n }) => ({ id: messageId, note: openSecret(note), ...n })),
    translations,
    preference: {
      language: preference?.language || '',
      suggested,
      source,
      autoTranslate: auto,
      since: preference?.autoTranslate ? preference.updatedAt.toISOString() : null,
    },
  };
}

async function searchRoom(user: Actor, ctx: RoomContext, f: Extract<Action, { op: 'search' }>): Promise<RoomSearch> {
  const stars = await db.inboxAnnotation.findMany({
    where: { userId: user.id, threadId: ctx.threadId, assetId: ctx.assetId, starred: true },
    select: { key: true, messageId: true },
  });
  const ids = new Set(stars.filter((s) => s.key === noteId(ctx, s.messageId)).map((s) => s.messageId));
  if (f.from && f.to && Date.parse(f.from) >= Date.parse(f.to)) throw new HttpError(400, '请核对起止日期');
  const rows = await roomMessages(ctx, {
    ids: f.kind === 'STAR' ? [...ids] : undefined,
    take: 31,
    before: f.before,
    kind: f.kind === 'STAR' ? 'ANY' : f.kind,
    from: f.from ? new Date(f.from) : undefined,
    to: f.to ? new Date(f.to) : undefined,
    query: f.q,
  });
  const items = rows.slice(0, 30).map(({ id, text, file, direction, sentAt }) => ({
    id,
    text: text.slice(0, 320),
    file,
    direction,
    at: sentAt.toISOString(),
    starred: ids.has(id),
  }));
  return { items, next: rows.length > 30 ? items.at(-1)!.id : null };
}

/** Serialize write receipts with asset invalidation and customer reassignment. The caller's previous
 * snapshot is retained on a stale draft, so saving a draft never endorses an unreviewed new message. */
export async function writeRoom<T>(user: Actor, scope: RoomContext['input'], write: (tx: Tx, c: RoomContext) => Promise<T>) {
  return db
    .$transaction(
      async (tx) => {
        if (scope.platform === 'SOCIAL') {
          await tx.$queryRaw`SELECT id FROM SocialAsset WHERE id=${scope.assetId} FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM SocialThread WHERE id=${scope.threadId} FOR UPDATE`;
        } else {
          await tx.$queryRaw`SELECT id FROM Customer WHERE id=${scope.customerId} FOR UPDATE`;
          if (scope.businessKey)
            await tx.$queryRaw`SELECT \`key\` FROM InboxBusinessPolicy WHERE \`key\`=${scope.businessKey} FOR UPDATE`;
        }
        const ctx = await roomContext(user, scope, tx);
        if (scope.platform === 'WHATSAPP' && !scope.businessKey) {
          await tx.$queryRaw`SELECT \`key\` FROM InboxBusinessPolicy WHERE \`key\`=${ctx.assetId} FOR UPDATE`;
          const policy = await tx.inboxBusinessPolicy.findUnique({ where: { key: ctx.assetId } });
          if (policy?.mode === 'REVOKED' || (policy?.version ?? 0) !== ctx.authVersion) throw staleContext();
        }
        return write(tx, ctx);
      },
      { isolationLevel: 'ReadCommitted' },
    )
    .catch((e) => {
      if (e?.code === 'P2002') throw conflict();
      throw e;
    });
}

export async function inboxPrivate(user: Actor, raw: unknown) {
  const { scope, actorId, action: a } = privateInput.parse(raw);
  if (user.id !== actorId) throw new HttpError(401, '登录账号已变化，请刷新后重试');
  if (a.op === 'load') return loadRoom(user, await roomContext(user, scope), a.ids);
  if (a.op === 'search') return searchRoom(user, await roomContext(user, scope), a);
  return writeRoom(user, scope, async (tx, ctx) => {
    const { assetId, threadId, audience, snapshot, key } = ctx;
    const owner = { userId: user.id, assetId, threadId };
    if (a.op === 'save') {
      if (a.draft.attachments.length) {
        if (
          !ctx.wa ||
          !ctx.party ||
          (await tx.mediaAsset.count({
            where: {
              id: { in: a.draft.attachments },
              customerId: ctx.party.id,
              AND: [await roomFiles(ctx.party.id, { userId: user.id, businessKey: assetId, conversationId: threadId }, tx)],
            },
          })) !== a.draft.attachments.length
        )
          throw new HttpError(409, '附件不在当前客户，或当前会话不支持附件');
      }
      const data = {
        snapshot: a.snapshot,
        ciphertext: a.draft.text || a.draft.attachments.length ? sealSecret(JSON.stringify(a.draft)) : '',
      };
      const id = draftId(ctx);
      if (a.version === 0) await tx.inboxDraft.create({ data: { ...owner, audience, key: id, ...data } });
      else if (
        !(
          await tx.inboxDraft.updateMany({
            where: { key: id, version: a.version },
            data: { ...data, version: { increment: 1 } },
          })
        ).count
      )
        throw conflict();
      return { version: a.version + 1, stale: a.snapshot !== snapshot, snapshot };
    }
    if (a.op === 'annotate') {
      await scopedMessage(ctx, a.messageId, tx);
      const id = noteId(ctx, a.messageId),
        data = { starred: a.starred, note: sealSecret(a.note) };
      if (!a.version) await tx.inboxAnnotation.create({ data: { ...owner, key: id, messageId: a.messageId, ...data } });
      else if (
        !(
          await tx.inboxAnnotation.updateMany({
            where: { key: id, version: a.version },
            data: { ...data, version: { increment: 1 } },
          })
        ).count
      )
        throw conflict();
      return { id: a.messageId, starred: a.starred, note: a.note, version: a.version + 1 };
    }
    if (a.op === 'insert') {
      if (snapshot !== a.snapshot) throw staleContext();
      const ref = { ...owner, audience, snapshot, reference: a.requestId };
      if (!(await tx.inboxOperation.findFirst({ where: { ...ref, action: 'GENERATE' } })))
        throw new HttpError(404, '建议不存在或已过期');
      const key = digest('insert', ctx.key, a.requestId);
      await tx.inboxOperation.upsert({ where: { key }, create: { ...ref, key, action: 'INSERT' }, update: {} });
      return { recorded: true };
    }
    if (a.op === 'read') {
      if (scope.platform !== 'WHATSAPP') throw new HttpError(400, '请按平台会话标记已读');
      const message = await scopedMessage(ctx, a.through, tx);
      const stored = await tx.inboxPreference.findUnique({ where: { key } });
      if (!stored?.readAt || stored.readAt < message.sentAt)
        await tx.inboxPreference.upsert({
          where: { key },
          create: { key, ...owner, readAt: message.sentAt },
          update: { readAt: message.sentAt },
        });
      return { read: true };
    }
    const pref = { autoTranslate: a.autoTranslate, language: a.language };
    await tx.inboxPreference.upsert({ where: { key }, create: { ...owner, key, ...pref }, update: pref });
    return { saved: true };
  });
}

const legacyRead = z
  .object({
    customerId: rowId,
    conversationId: rowId.optional(),
    readAt: z.string().datetime({ offset: true }),
  })
  .strict();

/** Older clients send only a timestamp. Resolve it to a real, authorized inbound and
 * then use the current room's monotonic cursor. Never create a new customer-wide read. */
export async function readLegacyWa(user: Actor, raw: unknown) {
  const { customerId, conversationId, readAt } = legacyRead.parse(raw);
  const customer = authorizedCustomer(user);
  if (!(await db.customer.count({ where: { ...customer, id: customerId } }))) throw new HttpError(404, '客户不可访问');
  const visible = await singleMessageScope(customerId, user, conversationId);
  const message = await db.whatsAppMessage.findFirst({
    where: {
      ...visible,
      customerId,
      customer,
      direction: 'INBOUND',
      sentAt: { lte: new Date(Math.min(+new Date(readAt), Date.now())) },
    },
    select: { id: true, conversationId: true },
    orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
  });
  if (!message) throw new HttpError(409, '指定时间之前没有可读的来信，请核对会话');
  const scope = {
    platform: 'WHATSAPP',
    audience: 'DM',
    customerId,
    ...(message.conversationId ? { conversationId: message.conversationId } : { archive: message.id }),
  };
  return inboxPrivate(user, { actorId: user.id, scope, action: { op: 'read', through: message.id } });
}
