import { rejectedSend } from './wa-failure-service';
import { deliveryFields, deliveryForPage } from './wa-delivery-service';
import {isWithdrawnWa} from './wa-visibility';
import {inaccessibleWaRows, readableHistoryMessages} from './wa-metric-visibility';
import {waRoomRevision} from './wa-message-events';
import { assertExplicitBusiness,assertWaMediaReadable,assertWaSend, businessKey, gupshupUsable, waAccountForRoom } from './wa-business-service';
import { templateHoles } from '@/lib/inbox-guard';
import { canonicalPhone } from '@/lib/contact-identity';
import { lockIdentity, resolveActiveContact } from './contact-identity-service';
import { ensureConversation } from './conversation-identity-service';
import { retryTransaction } from '@/lib/transaction-retry';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { Actor, HttpError } from '@/lib/auth';
import { accessible } from '@/services/customer-service';
import {allowedWaContacts} from './wa-visibility';
import { signedMediaUrl,mediaKind,messageMediaHref } from './whatsapp-media-service';
import { bindSend } from './crm-reply-service';
import { normalizeWhatsApp } from '@/lib/whatsapp';
import { decryptWhatsAppAccessToken } from './whatsapp-connect-service';
import { gupshupSource } from '@/lib/gupshup';
import { graphVersion } from '@/lib/meta-graph';
import { serviceWindow, customerServiceWindow, requireOpenWindow } from './whatsapp-window-service';
import { replayWhatsAppReceipts } from './whatsapp-webhook-service';

export const sendMessageSchema = z.object({ customerId: z.string().min(1).max(191),
  businessKey:z.string().length(64).optional(),businessVersion:z.number().int().nonnegative().optional(),
  revision:z.number().int().nonnegative().optional(),basedOnMessageId:z.string().min(1).max(191).nullable().optional(),conversationId:z.string().min(1).max(191).optional(),sendKind:z.enum(['manual','draft','quick']).default('manual'),
  content: z.string().trim().max(4096).default(''), mediaAssetId: z.string().min(1).optional(), requestId: z.string().uuid(),
  // The Chinese the salesperson wrote before 译成客户语言 (or a quick reply's Chinese), kept with the message.
  original: z.string().trim().max(4000).default('') }).refine(v=>v.content.length>0||!!v.mediaAssetId,'请输入消息或选择附件');
export const messageSelect = { id: true, customerId: true, waMessageId: true, source: true, sourceMessageId: true, attachmentMetadata: true, content: true,
  mediaUrl: true, mimeType: true, fileName: true, sender: true, direction: true, messageType: true, status: true, sentAt: true, createdAt: true, updatedAt: true } as const;

export const gupshupReady=gupshupUsable;

// Legacy imports may include platform data. Only filename and kind are used in the UI.
function attachmentLabels(raw:string|null){
  if(!raw)return null;
  try{
    const files=JSON.parse(raw);
    if(!Array.isArray(files))return null;
    return JSON.stringify(files.slice(0,20).map(f=>({
      fileName:typeof f?.fileName==='string'?f.fileName.slice(0,180):'',
      kind:typeof f?.kind==='string'?f.kind.slice(0,32):'',
    })));
  }catch{return null;}
}

export async function listWhatsAppMessages(customerId: string, user: Actor, before?: string,conversationId?:string,requestedKey?:string,archive?:Prisma.WhatsAppMessageWhereInput,first=false) {
  const customer = await accessible(customerId, user);
  // The retained v3 endpoint can omit a room. Resolve one safe scope, never
  // combine histories and then show the resulting thread under a default sender.
  if(!conversationId&&!archive&&!first){
    const requested=await waAccountForRoom(user,customerId,undefined,requestedKey);
    const choices=await db.whatsAppConversation.findMany({where:{contact:{customerId,status:{in:['MATCHED','MANUAL']},
      ...(requested?{provider:requested.provider,accountId:requested.accountId}:{}),...await allowedWaContacts()}},
      select:{id:true},take:2});
    if(choices.length>1)throw new HttpError(409,'请先指定会话和业务号');
    conversationId=choices[0]?.id;
    if(!conversationId){
      const peers=await db.whatsAppMessage.findMany({where:{customerId,conversationId:null,...await readableHistoryMessages(db,[customerId]),
          ...(requested?{source:requested.provider,providerAccountId:requested.accountId}:{})},
        distinct:['source','providerAccountId','waId'],select:{source:true,providerAccountId:true,waId:true},take:2});
      if(peers.length>1)throw new HttpError(409,'历史消息属于多个号码，请从会话列表选择');
      if(peers[0])archive={conversationId:null,...peers[0]};else first=true;
    }
  }
  const room=conversationId?await db.whatsAppConversation.findFirst({where:{id:conversationId,contact:{customerId,status:{in:['MATCHED','MANUAL']}}},include:{contact:true}}):null;
  if(conversationId&&!room)throw new HttpError(404,'会话不可用');
  const requested=await waAccountForRoom(user,customerId,conversationId,requestedKey);
  const denied = await inaccessibleWaRows(db, [customerId]);
  const filter: Prisma.WhatsAppMessageWhereInput = {
    AND: [
      archive ?? {conversationId,...(first ? {id:{in:[] as string[]}} : {})},
      ...(denied.length ? [{NOT:{OR:denied}}] : []),
    ],
  };
  const cursor = before ? await db.whatsAppMessage.findFirst({ where: { customerId,...filter, id: before } }) : null;
  if (before && !cursor) throw new HttpError(400, '无效的聊天分页位置');
  const messages = await db.whatsAppMessage.findMany({ where: { customerId,...filter }, select: {...messageSelect,...deliveryFields},
    orderBy: [{ sentAt: 'desc' }, { id: 'desc' }], take: 51, ...(cursor ? { cursor: { id: cursor.id }, skip: 1 } : {}) });
  const primary = requested||archive||first?null:await db.whatsAppIntegration.findUnique({where:{id:'primary'},
    select:{status:true,phoneNumberId:true,encryptedAccessToken:true,tokenExpiresAt:true}});
  const fallback = !archive&&!first&&gupshupReady()?{provider:'gupshup',accountId:gupshupSource()!}:{provider:'cloud_api',accountId:primary?.phoneNumberId||'NOT_CONNECTED'};
  const business = requested??(fallback.accountId==='NOT_CONNECTED'?null:await waAccountForRoom(user,customerId,undefined,businessKey(fallback.provider,fallback.accountId)));
  const hasMore=messages.length>50,page=messages.slice(0,50);
  const account=business||fallback;
  const window=room?{...serviceWindow(room.lastCustomerMessageAt),provider:room.contact.provider,providerAccountId:room.contact.accountId,conversationId:room.id}
    :await customerServiceWindow(customerId,user,account);
  const blocked=room?.contact.phoneE164?await db.crmChannel.findFirst({where:{customerId,normalized:room.contact.phoneE164,OR:[{blocked:true},{valid:false},{available:false}]},select:{id:true}}):null;
  const reason=archive?'历史消息没有可核实的会话归属，仅供查看':blocked?'该号码已禁联或不可用':business?.reason||(!business?'请先选择已连接的业务号':'');
  const diagnostics=await deliveryForPage(page,user.role==='ADMIN');
  const display=page.map(({providerAccountId,providerMessageId,failedAt,deliveredAt,readAt,...m})=>{
    // Do not forward internal routing identities through the legacy transcript endpoint.
    void providerAccountId; void providerMessageId; void failedAt; void deliveredAt; void readAt;
    return {...m,delivery:diagnostics.get(m.id)??null};
  });
  return {businessNumber:business?.display||'',recipient:room?.contact.phoneE164??null,messages:display.reverse().map(m=>isWithdrawnWa(m)
      ?{...m,content:'[消息已撤回]',messageType:'DELETED',mediaUrl:null,fileName:null,mimeType:null,attachmentMetadata:null}
      :{...m,mediaUrl:messageMediaHref(m),attachmentMetadata:attachmentLabels(m.attachmentMetadata)}),nextCursor:hasMore?display[0].id:null,stage:customer.stage,
    lastInboundAt:window.lastCustomerMessageAt,configured:!reason&&!!business?.canSend,businessKey:business?.key??null,
    businessVersion:business?.version??0,alias:business?.alias||'',brand:business?.brand||'',reason,
    templates:!!business?.templates&&!reason,...window};
}

export async function sendWhatsAppMessage(input: unknown, user: Actor, origin?: string):Promise<{message:import('@prisma/client').WhatsAppMessage;error?:string}> {
  const { customerId, content, requestId, mediaAssetId, original, conversationId, sendKind,businessKey:requestedKey,businessVersion,basedOnMessageId,revision } = sendMessageSchema.parse(input);
  const customer = await accessible(customerId, user);
  if(templateHoles(content))throw new HttpError(400,'还有未替换的变量，请核对后发送');
  const asset = mediaAssetId ? await db.mediaAsset.findFirst({where:{id:mediaAssetId,customerId}}) : null;
  if(mediaAssetId && !asset)throw new HttpError(404,'附件不存在或不属于此客户');
  if(asset)await assertWaMediaReadable(asset.id);
  const mediaUrl=asset?`/api/whatsapp/media/${asset.id}`:null;
  const business=await waAccountForRoom(user,customerId,conversationId,requestedKey);
  const existing = await db.whatsAppMessage.findUnique({ where: { requestId } });
  if (existing) {
    await assertWaMediaReadable(existing.id,'message');
    if ((requestedKey&&businessKey(existing.source,existing.providerAccountId||'')!==requestedKey)||existing.sentById!==user.id || (conversationId&&existing.conversationId!==conversationId)||existing.sendKind!==sendKind||existing.customerId !== customerId || existing.content !== content || existing.mediaUrl !== mediaUrl) throw new HttpError(409, '发送请求编号已使用');
    return { message: existing };
  }

  if(business&&!business.canSend)throw new HttpError(409,business.reason);
  if(!business){
    const [connected,rooms]=await Promise.all([
      db.whatsAppIntegration.count({where:{status:'CONNECTED'}}),
      db.whatsAppConversation.count({where:{contact:{customerId,status:{in:['MANUAL','MATCHED']}}}}),
    ]);
    if(connected+Number(gupshupReady())>1||rooms>1)throw new HttpError(409,'有多个业务号或会话，请明确选择后发送');
  }
  const integration=business?.provider==='cloud_api'?await db.whatsAppIntegration.findFirst({where:{phoneNumberId:business.accountId,status:'CONNECTED'}})
    :await db.whatsAppIntegration.findUnique({where:{id:'primary'}});
  if(business?.provider==='cloud_api'&&!integration)throw new HttpError(409,'当前业务号未连接，不能借用其他号码');
  let transport: 'META' | 'GUPSHUP';
  let source = '';
  let accessToken = '';
  let phoneNumberId = '';
  let gupshupApiKey = '';
  let gupshupAppName = '';

  if ((business?business.provider==='cloud_api':!gupshupReady()) && integration?.status === 'CONNECTED') {
    if (!integration.phoneNumberId || !integration.encryptedAccessToken) {
      throw new HttpError(503, 'Meta WhatsApp 连接信息不完整，请重新连接 WhatsApp');
    }
    if (integration.tokenExpiresAt && integration.tokenExpiresAt.getTime() <= Date.now()) {
      throw new HttpError(503, 'WhatsApp 授权已过期，请重新连接 WhatsApp');
    }
    try {
      accessToken = decryptWhatsAppAccessToken(integration.encryptedAccessToken);
    } catch {
      throw new HttpError(503, 'WhatsApp Access Token 无法解密，请重新连接 WhatsApp');
    }
    if (!accessToken) throw new HttpError(503, 'WhatsApp Access Token 为空，请重新连接 WhatsApp');
    transport = 'META';
    phoneNumberId = integration.phoneNumberId;
    source = normalizeWhatsApp(integration.displayPhoneNumber) || phoneNumberId;
  } else {
    gupshupApiKey = process.env.GUPSHUP_API_KEY?.trim() || '';
    source = normalizeWhatsApp(gupshupSource());
    gupshupAppName = process.env.GUPSHUP_APP_NAME?.trim() || '';
    if (!gupshupApiKey || !source || !gupshupAppName) throw new HttpError(503, 'Meta WhatsApp 尚未连接，且未配置 Gupshup 发送服务');
    transport = 'GUPSHUP';
  }

  const provider=transport==='META'?'cloud_api':'gupshup', providerAccountId=transport==='META'?phoneNumberId:gupshupSource()!;
  if(business&&businessKey(provider,providerAccountId)!==business.key)throw new HttpError(409,'发送身份发生变化，请核对');
  await assertExplicitBusiness(customerId,provider,providerAccountId,requestedKey,conversationId);
  await assertWaSend(provider,providerAccountId,businessVersion);
  const destination = await recipientNumber(customer, provider, providerAccountId,conversationId);
  const window=await requireOpenWindow(customerId,user,{provider,accountId:providerAccountId,conversationId});
  if(!conversationId&&window.conversationId){
    const latest=await db.whatsAppConversation.findUnique({where:{id:window.conversationId},select:{contact:{select:{phoneE164:true}}}});
    if(latest?.contact.phoneE164&&normalizeWhatsApp(latest.contact.phoneE164)!==destination)
      throw new HttpError(409,'服务窗口属于另一个收件人，请选择对应会话');
  }
  if(customer.whatsappOptInStatus==='OPTED_OUT')throw new HttpError(409,'客户已明确退订，请先人工核对后续沟通许可');
  await (await import('./outreach-engine-service')).outreachSendGuard(customerId,'FREE');
  const mediaOrigin=process.env.PUBLIC_APP_URL?.replace(/\/$/,'')||origin;
  if(asset && !mediaOrigin)throw new HttpError(503,'附件发送需要可访问的应用地址');
  const kind=asset?mediaKind(asset.mimeType):'text';
  if(kind==='audio'&&content)throw new HttpError(400,'语音附件不支持附带文字，请先清空输入框，文字可单独发送');

  let message;
  try {
    message = await bindSend(user,{ customerId, requestId, waId: destination, source: provider,providerAccountId,
      sourcePhone:canonicalPhone(source,undefined,true),destinationPhone:canonicalPhone(destination,undefined,true),
      direction: 'OUTBOUND', sender: source, sentById: user.id, content, mediaUrl, mimeType:asset?.mimeType, fileName:asset?.fileName, messageType: kind.toUpperCase(), status: 'PENDING', sentAt: new Date(), raw: '{}' },sendKind,conversationId,undefined,basedOnMessageId,revision);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const duplicate = await db.whatsAppMessage.findUniqueOrThrow({ where: { requestId } });
      if ((requestedKey&&businessKey(duplicate.source,duplicate.providerAccountId||'')!==requestedKey)||duplicate.sentById!==user.id || (conversationId&&duplicate.conversationId!==conversationId)||duplicate.sendKind!==sendKind||duplicate.customerId !== customerId || duplicate.content !== content || duplicate.mediaUrl !== mediaUrl) throw new HttpError(409, '发送请求编号已使用');
      return { message: duplicate };
    }
    throw error;
  }
  if (original) await (await import('./message-translation-service')).keepOriginal(message.id, original).catch(() => undefined);

  try{
    await assertWaSend(provider,providerAccountId,businessVersion);
    if((revision??0)!==await waRoomRevision(message.conversationId))throw new HttpError(409,'消息已编辑或撤回');
    if(transport==='META'&&!await db.whatsAppIntegration.findFirst({where:{phoneNumberId,status:'CONNECTED',updatedAt:integration?.updatedAt},select:{id:true}}))throw new HttpError(409,'业务号授权已变化，请重新核实');
  }catch{
    return rejectedSend(message.id,'授权或发件身份发生变化，没有提交消息');
  }
  let providerMessageId = '';
  try {
    if (transport === 'META') {
      const endpoint = `https://graph.facebook.com/${graphVersion()}/${phoneNumberId}/messages`;
      let outbound: Record<string, unknown>;
      if (!asset) {
        outbound = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: destination,
          type: 'text',
          text: { body: content },
        };
      } else {
        const link = signedMediaUrl(asset.id, mediaOrigin!);
        const metaType = kind === 'file' ? 'document' : kind;
        const media: Record<string, unknown> = { link };
        if (metaType === 'document' && asset.fileName) media.filename = asset.fileName;
        if (metaType !== 'audio' && content) media.caption = content;
        outbound = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: destination,
          type: metaType,
          [metaType]: media,
        };
      }
      const response = await fetch(endpoint, {
        method: 'POST',redirect:'error',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(outbound),
        signal: AbortSignal.timeout(20_000),
      });
      const body = await response.json().catch(() => ({})) as {
        messages?: Array<{ id?: string }>;
        error?: { message?: string; code?: number; error_subcode?: number };
      };
      providerMessageId = body.messages?.[0]?.id || '';
      if (!response.ok || !providerMessageId) {
        const code = body.error?.code ? ` [${body.error.code}]` : '';
        const detail = 'Meta WhatsApp 未接受此消息，请核对权限、号码与会话窗口';
        return rejectedSend(message.id,`发送失败${code}：${detail}`,body,response.status);
      }
    } else {
      const response = await fetch('https://api.gupshup.io/wa/api/v1/msg', { method: 'POST',redirect:'error',
        headers: { apikey: gupshupApiKey, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ channel: 'whatsapp', source, destination, 'src.name': gupshupAppName,
          message: JSON.stringify(asset ? (kind==='image'?{type:kind,originalUrl:signedMediaUrl(asset.id,mediaOrigin!),previewUrl:signedMediaUrl(asset.id,mediaOrigin!),caption:content}:{type:kind,url:signedMediaUrl(asset.id,mediaOrigin!),...(kind==='file'?{filename:asset.fileName}:{}),...(kind!=='audio'?{caption:content}:{})}):{type:'text',text:content}) }),
        signal: AbortSignal.timeout(20_000) });
      const body = await response.json().catch(() => ({})) as { status?: string; messageId?: string };
      if (!response.ok || body.status !== 'submitted' || typeof body.messageId !== 'string' || !body.messageId) {
        return rejectedSend(message.id,'Gupshup 未接受此消息，请检查账号、号码与会话窗口。',body,response.status);
      }
      providerMessageId = body.messageId;
    }
  } catch {
    // A timeout cannot prove rejection: keep a durable record and never auto-resend.
    return { message: await db.whatsAppMessage.update({ where: { id: message.id }, data: { status: 'UNKNOWN' } }),
      error: '发送结果未知，请核对 WhatsApp 后再操作；系统不会自动重复发送。' };
  }

  return { message: await recordAcceptedOutbound({ messageId: message.id, customerId, provider, providerAccountId, destination, providerMessageId, user }) };
}

/** The customer's WhatsApp number, only when it belongs to this customer alone (or was linked by hand). */
export async function recipientNumber(customer: { id: string; waId: string | null; whatsapp: string; phone: string }, provider: string, providerAccountId: string,conversationId?:string) {
  const selected=conversationId?await db.whatsAppConversation.findFirst({where:{id:conversationId,contact:{customerId:customer.id,provider,accountId:providerAccountId}},include:{contact:true}}):null;
  if(conversationId&&!selected?.contact.phoneE164)throw new HttpError(409,'所选会话不属于当前业务号码');
  const destination = normalizeWhatsApp(selected?.contact.phoneE164 || customer.waId || customer.whatsapp || customer.phone);
  if (!/^[1-9]\d{6,14}$/.test(destination)) throw new HttpError(400, '客户 WhatsApp 号码需要有效国家码');
  const identity=await resolveActiveContact({phones:[canonicalPhone(destination,undefined,true)!].filter(Boolean)});
  if(await db.crmChannel.findFirst({where:{customerId:customer.id,normalized:canonicalPhone(destination,undefined,true)!,OR:[{blocked:true},{valid:false},{available:false}]},select:{id:true}}))
    throw new HttpError(409,'该号码已禁联、停用或标记无效');
  const manual=await db.whatsAppContact.findFirst({where:{provider,accountId:providerAccountId,phoneE164:canonicalPhone(destination,undefined,true),status:'MANUAL',customerId:customer.id}});
  if(!manual&&(identity.status!=='MATCHED'||identity.customerId!==customer.id))throw new HttpError(409,'此号码身份不明确，请先人工认领后发送');
  return destination;
}

/** After the provider accepted a message: link the receipt key only. The verified callback settles business facts. */
export async function recordAcceptedOutbound(input: { messageId: string; customerId: string; provider: string; providerAccountId: string; destination: string; providerMessageId: string; user: Actor }) {
  const { customerId, provider, providerAccountId, destination, providerMessageId, user } = input;
  const message = { id: input.messageId };
  const {sentAt}=await db.whatsAppMessage.findUniqueOrThrow({where:{id:message.id},select:{sentAt:true}});
  // Keep persistence outside the network catch: a DB failure must not label an accepted message FAILED.
  const saved = await retryTransaction(()=>db.$transaction(async tx => {
    await lockIdentity(tx);
    const linked=await ensureConversation(tx,{provider,accountId:providerAccountId,peerId:canonicalPhone(destination,undefined,true)||destination,phone:destination,externalId:destination,sentAt,direction:'OUTBOUND',sourceMessageId:providerMessageId});
    if(linked.customerId!==customerId)await tx.identityAudit.create({data:{entityType:'OUTBOUND_MESSAGE',entityId:message.id,fromCustomerId:customerId,toCustomerId:linked.customerId,actorId:user.id,reason:'供应商已接受消息，期间身份发生变化；保存发送凭证，需人工核对'}});
    const saved = await tx.whatsAppMessage.update({ where: { id: message.id },
      data: { conversationId:linked.conversation.id, status: 'ENQUEUED', providerMessageId, waMessageId: providerMessageId, sentAt } });
    return saved;
  }));
  await replayWhatsAppReceipts(provider,providerAccountId,providerMessageId);
  return db.whatsAppMessage.findUniqueOrThrow({where:{id:saved.id}});
}
