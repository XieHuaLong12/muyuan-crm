import { z } from 'zod';
import { db } from '@/lib/db';
import {allowedWaMessages} from './wa-visibility';
import { Actor, HttpError, scope } from '@/lib/auth';
import { TRANSLATE_BATCH, needsTranslation } from '@/lib/message-translation';
import { accessible } from './customer-service';

/**
 * Chinese for chat messages (消息页「自动翻译」). A customer's foreign-language messages are translated once and
 * stored (MessageTranslation MACHINE), so nobody translates the same message again; what a salesperson wrote in
 * Chinese before 译成客户语言 is stored with the message they sent (ORIGINAL).
 */

/** The legacy routes can receive arbitrary IDs, including old cached results. Check
 * owner and business again after every external wait, before storing or returning. */
async function assertVisible(user:Actor,customerId:string,messageIds:string[],expected?:Map<string,string>){
  const ids=[...new Set(messageIds)];
  if(!ids.length)return;
  const rows=await db.whatsAppMessage.findMany({where:{...await allowedWaMessages(),customerId,
    customer:scope(user),id:{in:ids},OR:[{conversationId:null},{conversation:{contact:{customerId,status:{in:['MATCHED','MANUAL']}}}}]},
    select:{id:true,content:true,conversationId:true,source:true,providerAccountId:true,waId:true}});
  if(rows.length!==ids.length)throw new HttpError(403,'消息不可用或业务号已停用');
  if(expected&&rows.some(r=>expected.has(r.id)&&expected.get(r.id)!==r.content))
    throw new HttpError(409,'消息已编辑，旧译文已失效');
  if(new Set(rows.map(m=>m.conversationId??JSON.stringify([m.source,m.providerAccountId,m.waId]))).size!==1)
    throw new HttpError(409,'请按一个会话分别翻译');
}

/** Chinese through the translation service set up for lead imports, then DeepSeek; null when neither works. */
async function toChinese(text:string,user:Actor,customerId:string,id:string,queuedAt?:Date) {
  const { translator } = await import('./meta-translation-service');
  if(process.env.CRM_BLOCK_EXTERNAL==='1')throw new HttpError(409,'隔离体验版不调用外部翻译服务');
  const service=await translator();
  await assertVisible(user,customerId,[id],new Map([[id,text]]));
  const result=await service.translate(text.slice(0,4000));
  await assertVisible(user,customerId,[id],new Map([[id,text]]));
  if (!result.pending && result.text.trim()) return result.text;
  const { translateToChinese } = await import('./sales-copilot-service');
  const translated=await translateToChinese(text,user,customerId,id,queuedAt).catch(() => null);
  await assertVisible(user,customerId,[id],new Map([[id,text]]));
  return translated;
}

const translationSelect = { kind: true, text: true } as const;
/** Stored Chinese for a page of messages, by message id. */
export async function storedTranslations(messageIds: string[]) {
  if (!messageIds.length) return new Map<string, { kind: string; text: string }>();
  const rows = await db.messageTranslation.findMany({ where: { messageId: { in: messageIds } }, select: { messageId: true, ...translationSelect } });
  return new Map(rows.map(({ messageId, ...row }) => [messageId, row]));
}

async function store(messageId:string,kind:'MACHINE'|'ORIGINAL',text:string,expected?:string){
  // Serialize the check and cache insertion with an edit or withdrawal. An
  // external translation finishing later must never restore the old content.
  return db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM WhatsAppMessage WHERE id=${messageId} FOR UPDATE`;
    const live=await tx.whatsAppMessage.findUnique({where:{id:messageId},select:{messageType:true,content:true}});
    if(!live||live.messageType==='DELETED'||expected!==undefined&&expected!==live.content)
      throw new HttpError(409,'消息已变化，旧译文已失效');
    return tx.messageTranslation.upsert({where:{messageId},create:{messageId,kind,text:text.slice(0,20_000)},update:{},select:translationSelect});
  });
}

/** One message, when someone clicks 翻译 (auto-translate off) — stored like the automatic ones. */
export async function translateMessage(user: Actor, input: unknown) {
  const { messageId } = z.object({ messageId: z.string().trim().min(1).max(191) }).parse(input);
  const message = await db.whatsAppMessage.findUnique({ where: { id: messageId }, select: { customerId: true, content: true, translation: { select: translationSelect } } });
  if (!message) throw new HttpError(404, '消息不存在');
  await accessible(message.customerId, user);
  await assertVisible(user,message.customerId,[messageId],new Map([[messageId,message.content]]));
  if (message.translation) return { text: message.translation.text, kind: message.translation.kind };
  if (!message.content.trim() || /^\[[^\]]*\]$/.test(message.content.trim())) throw new HttpError(400, '这条消息没有可翻译的文字');
  const text = await toChinese(message.content,user,message.customerId,messageId);
  if (!text) throw new HttpError(503, '翻译暂不可用：请检查 AI 场景，或在线索导入的「翻译服务配置」中设置翻译服务');
  const saved = await store(messageId, 'MACHINE', text,message.content);
  await assertVisible(user,message.customerId,[messageId],new Map([[messageId,message.content]]));
  return { text: saved.text, kind: saved.kind };
}

const batchInput = z.object({ customerId: z.string().trim().min(1).max(191), messageIds: z.array(z.string().trim().min(1).max(191)).min(1).max(TRANSLATE_BATCH) });

/**
 * The chat's automatic translation: the newest untranslated foreign messages on screen, a few per request.
 * Messages that need nothing (Chinese, numbers, pictures) are skipped; `unavailable` says no translation service
 * answered, so the chat stops asking.
 */
export async function translateBatch(user: Actor, input: unknown) {
  const v = batchInput.parse(input);
  await accessible(v.customerId, user);
  await assertVisible(user,v.customerId,v.messageIds);
  const customer = await db.customer.findUniqueOrThrow({ where: { id: v.customerId }, select: { autoTranslate: true } });
  if (!customer.autoTranslate) throw new HttpError(409, '这位客户关掉了自动翻译');
  const messages = await db.whatsAppMessage.findMany({ where: { id: { in: v.messageIds }, customerId: v.customerId, translation: null },
    select: { id: true, createdAt:true, content: true, messageType: true, fileName: true } });
  const translations: Record<string, { kind: string; text: string }> = {};
  let failed = 0;
  for (const message of messages.filter(needsTranslation)) {
    const text = await toChinese(message.content,user,v.customerId,message.id,message.createdAt);
    if (text) translations[message.id] = await store(message.id, 'MACHINE', text,message.content);
    else failed++;
  }
  await assertVisible(user,v.customerId,v.messageIds,new Map(messages.map(m=>[m.id,m.content])));
  return { translations, unavailable: failed > 0 && !Object.keys(translations).length };
}

/** The chat header's 自动翻译 switch, per customer and shared by everyone who opens the chat. */
export async function setAutoTranslate(user: Actor, input: unknown) {
  const v = z.object({ customerId: z.string().trim().min(1).max(191), on: z.boolean() }).parse(input);
  await accessible(v.customerId, user);
  await db.customer.update({ where: { id: v.customerId }, data: { autoTranslate: v.on }, select: { id: true } });
  return { customerId: v.customerId, autoTranslate: v.on };
}

/** What the salesperson wrote in Chinese before 译成客户语言, kept with the message they sent. */
export async function keepOriginal(messageId: string, original: string) {
  if (original.trim()) await store(messageId, 'ORIGINAL', original.trim());
}
