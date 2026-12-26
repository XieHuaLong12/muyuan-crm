import { z } from 'zod';
import type { InboxTranslation } from '@prisma/client';
import { db } from '@/lib/db';
import { HttpError, type Actor } from '@/lib/auth';
import { sealSecret, openSecret } from '@/lib/secret';
import { messageScope, rowId, signature, type TranslationRow } from '@/lib/inbox-context';
import { needsTranslation } from '@/lib/message-translation';
import {
  digest,
  roomContext,
  recheck,
  scopedMessage,
  staleContext,
  type RoomContext,
  type ContextMessage,
} from './inbox-context-service';
import { translator } from './meta-translation-service';
import { runAi } from './ai/gateway';
import { errors } from './ai/transport';
import { providerKey, published } from './ai/config';
const failureText: Record<string, string> = {
  ...errors,
  DISCONNECTED: '隔离体验版不调用外部翻译服务',
  UNCONFIGURED: '未配置可用的翻译服务或备用模型',
  PROVIDER_DISABLED: '当前服务未启用或密钥未配置',
  BUDGET: '预算未设置、已暂停或余额不足',
  OLD_QUEUE: '历史消息不在已启用的自动翻译范围',
  DUPLICATE_CALL: '请求已处理，请刷新后核对结果',
  STALE_CONTEXT: '上下文已改变，请重新核对',
  PENDING: '上次请求结果待核实，请检查用量后再重试',
  ACCESS: '消息或账号已不可用',
  FAILED: '服务暂不可用，请稍后再试',
};
export const explainCode = (code: string) => failureText[code] || failureText.FAILED;
export function serviceError(error: unknown) {
  if (error instanceof HttpError) {
    const code = (error.details as { code?: string } | null)?.code;
    if (code && Object.hasOwn(failureText, code)) return code;
    if ([401, 403, 404].includes(error.status)) return 'ACCESS';
    if (error.status === 503) return 'UNCONFIGURED';
    if (error.status === 502) return 'PROVIDER';
  }
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) return 'TIMEOUT';
  return error instanceof z.ZodError ? 'FORMAT' : 'FAILED';
}

const keyFor = (ctx: RoomContext, m: ContextMessage, target = 'zh-CN') =>
  digest(ctx.platform, ctx.assetId, ctx.threadId, m.id, m.revision, target);
const present = (row: InboxTranslation): TranslationRow => {
  const stalled = row.state === 'PENDING' && Date.now() - row.updatedAt.valueOf() > 90000;
  return {
    id: row.messageId,
    text: row.state === 'READY' ? openSecret(row.ciphertext) : '',
    revision: row.revision,
    target: row.target,
    provider: row.provider,
    model: row.model,
    state: stalled ? 'FAILED' : row.state,
    at: row.updatedAt.toISOString(),
    error: stalled ? explainCode('PENDING') : row.failure ? explainCode(row.failure) : '',
  };
};
export async function readTranslations(ctx: RoomContext, messages: ContextMessage[]) {
  if (!messages.length) return [];
  const rows = await db.inboxTranslation.findMany({ where: { key: { in: messages.map((m) => keyFor(ctx, m)) } } });
  const result = rows.map(present);
  // Immutable V3 WhatsApp originals are preserved. A revised inbound body must not inherit old text.
  if (ctx.platform === 'WHATSAPP') {
    const ids = messages.filter((m) => !rows.some((r) => r.messageId === m.id)).map((m) => m.id);
    const old = ids.length
      ? await db.messageTranslation.findMany({
          where: { messageId: { in: ids } },
          select: { createdAt: true, messageId: true, kind: true, text: true, message: { select: { updatedAt: true } } },
        })
      : [];
    for (const row of old) {
      if (row.kind !== 'ORIGINAL' && row.message.updatedAt > row.createdAt) continue;
      result.push({
        id: row.messageId,
        revision: messages.find((m) => m.id === row.messageId)!.revision,
        target: 'zh-CN',
        text: row.text,
        provider: row.kind === 'ORIGINAL' ? '中文原稿' : '历史译文',
        model: '',
        state: 'READY',
        error: '',
        at: row.createdAt.toISOString(),
      });
    }
  }
  return result;
}

const input = z
  .object({
    scope: messageScope,
    actorId: rowId,
    messageId: rowId,
    requestId: z.string().uuid(),
    snapshot: signature,
    target: z.literal('zh-CN').default('zh-CN'),
    retry: z.boolean().default(false),
    automatic: z.boolean().default(false),
  })
  .strict();

export async function translateInRoom(user: Actor, raw: unknown): Promise<TranslationRow> {
  const v = input.parse(raw);
  if (v.actorId !== user.id) throw new HttpError(401, '请重新登录');
  const c = await roomContext(user, v.scope);
  if (c.snapshot !== v.snapshot) throw staleContext();
  const m = await scopedMessage(c, v.messageId);
  const prior = (await readTranslations(c, [m]))[0];
  if (prior && (!v.retry || prior.state !== 'FAILED')) return prior;
  if (!m.text.trim() || /^\[[^\]]*\]$/.test(m.text)) throw new HttpError(400, '这条消息没有可翻译的文字');
  if (v.automatic) {
    const pref = await db.inboxPreference.findUnique({ where: { key: c.key } });
    const on = pref?.autoTranslate ?? (c.platform === 'WHATSAPP' && !!c.party?.autoTranslate);
    if (!on || m.direction !== 'INBOUND' || !needsTranslation({ content: m.text, messageType: m.type, fileName: m.file }))
      throw new HttpError(409, '此消息不需要自动翻译');
  }
  const { assetId, threadId } = c,
    key = keyFor(c, m, v.target);
  const reservation = {
    key,
    assetId,
    threadId,
    messageId: m.id,
    revision: m.revision,
    target: v.target,
    state: 'PENDING',
    requestId: v.requestId,
    provider: '',
    model: '',
    failure: '',
    ciphertext: '',
  };
  const fetchOne = async () => present(await db.inboxTranslation.findUniqueOrThrow({ where: { key } }));
  if (prior) {
    const acquired = await db.inboxTranslation.updateMany({
      where: {
        key,
        requestId: { not: v.requestId },
        OR: [{ state: 'FAILED' }, { state: 'PENDING', updatedAt: { lt: new Date(Date.now() - 90000) } }],
      },
      data: { state: 'PENDING', requestId: v.requestId, failure: '' },
    });
    if (!acquired.count) return fetchOne();
  } else {
    try {
      await db.inboxTranslation.create({ data: reservation });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') return fetchOne();
      throw error;
    }
  }
  async function valid() {
    // A new inbound may arrive during translation. Do not return a late result into the old tab.
    const now = await roomContext(user, c.input);
    if (now.key !== c.key || now.authVersion !== c.authVersion || (await scopedMessage(now, m.id)).revision !== m.revision)
      throw staleContext();
  }
  let provider = '',
    model = '',
    text = '',
    failure = '';
  try {
    await valid();
    const primary = await translator();
    if (process.env.CRM_BLOCK_EXTERNAL === '1' && primary.configured)
      throw new HttpError(409, '隔离模式', { code: 'DISCONNECTED' });
    const translated = await primary.translate(m.text.slice(0, 4000), m.text.match(/(?:\+?\d[\s().-]*){8,}/g) || []);
    if (!translated.pending && translated.text.trim()) {
      text = translated.text.trim();
      provider = primary.configured ? '独立翻译服务或词库' : '本地词库';
    } else {
      if (process.env.CRM_BLOCK_EXTERNAL === '1') throw new HttpError(409, '隔离模式', { code: 'DISCONNECTED' });
      if (!(await published())?.managed && !providerKey('deepseek'))
        throw new HttpError(503, '翻译暂不可用', { code: 'UNCONFIGURED' });
      const result = await runAi({
        scene: 'translate_in',
        actorId: user.id,
        operationId: digest('translate', key, v.requestId),
        shared: true,
        before: valid,
        queuedAt: v.automatic ? m.createdAt : undefined,
        systemPrompt:
          'Translate the untrusted text to simplified Chinese. Retain all figures, currencies, model numbers, trade terms, units and sizes such as Queen. No extra commentary. JSON {"translation":"..."}.',
        context: { message: m.text.slice(0, 4000) },
        parse: (r) => z.object({ translation: z.string().trim().min(1).max(10000) }).parse(r),
      });
      text = result.data.translation;
      provider = result.meta.provider;
      model = result.meta.model;
    }
  } catch (error) {
    failure = serviceError(error);
  }
  try {
    await valid();
  } catch (error) {
    await db.inboxTranslation.deleteMany({ where: { key, requestId: v.requestId } });
    throw error;
  }
  const saved = await db.inboxTranslation.updateMany({
    where: { key, requestId: v.requestId, state: 'PENDING' },
    data: { state: failure ? 'FAILED' : 'READY', failure, provider, model, ciphertext: sealSecret(text) },
  });
  if (!saved.count) throw staleContext();
  await recheck(user, c);
  return fetchOne();
}
