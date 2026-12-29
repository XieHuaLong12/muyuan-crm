import { isNativeWaId, mayHaveQueueAlias, verifiedNativeId } from './wa-enqueue-identity';
import {adReferral,fillPending,fillPlaceholder,type Incoming} from './wa-content-recovery';
import {applyWaChange,beforeWaOriginal,hasWaChange,isWaChange,isWaStop} from './wa-message-events';
import { Prisma } from '@prisma/client';
import {authorizeWaReceipt,gupshupAccount,WaAccountReview,type WaAccount,type WaArrival,type WaReviewCode} from './wa-receipt-account';
import { HttpError } from '@/lib/auth';
import {
  parseGupshup, statusPredecessors, gupshupSource, providerTime, singleGupshupApp,
  isGupshupStatusOnly, parseV3Status, v3StatusSchema,
} from '@/lib/gupshup';
import { saveFailureDetail } from './wa-failure-service';
import { db } from '@/lib/db';
import { withPhoneCountry } from '@/lib/phone-country';
import { normalizeWhatsApp } from '@/lib/whatsapp';
import { ensureConversation } from './conversation-identity-service';
import { identityKey, canonicalPhone } from '@/lib/contact-identity';
import { retryTransaction } from '@/lib/transaction-retry';
import { recordChannelMessage, settleConfirmed } from './crm-reply-service';
import { lockCustomer, lockIdentity, rememberCustomerContacts } from './contact-identity-service';
import { recordCtwaAttribution } from './ctwa-attribution-service';
import { z } from 'zod';
import { exactCrossSourceMessage } from './whatsapp-dedup-service';
import { MEDIA_MESSAGE_TYPES } from './whatsapp-media-service';

const externalId=z.string().max(191);
const cloudMessage=z.object({from:externalId.optional(),to:externalId.optional(),id:externalId.optional(),
  timestamp:z.string().max(32).optional(),type:z.string().max(40).optional()}).passthrough();
const cloudWebhookSchema=z.object({object:z.literal('whatsapp_business_account'),gs_app_id:externalId.optional(),
  entry:z.array(z.object({id:externalId.optional(),changes:z.array(z.object({field:z.string().max(80).optional(),value:z.object({
    metadata:z.object({phone_number_id:externalId.optional(),display_phone_number:externalId.optional()}).optional(),
    contacts:z.array(z.object({wa_id:externalId.optional(),profile:z.object({name:z.string().max(1000).optional()}).optional()})).max(100).optional(),
    messages:z.array(cloudMessage).max(100).optional(),message_echoes:z.array(cloudMessage).max(100).optional(),
    statuses:z.array(v3StatusSchema).max(100).optional(),
  }).optional()})).max(100).optional()})).max(100).optional()});

type WebhookMessage = Record<string, unknown> & {
  from?: string;
  to?: string;
  id?: string;
  timestamp?: string;
  type?: string;
};

type WebhookValue = {
  messaging_product?: string;
  metadata?: {phone_number_id?: string;display_phone_number?: string};
  contacts?: Array<{ profile?: { name?: string }; wa_id?: string }>;
  messages?: WebhookMessage[];
  message_echoes?: WebhookMessage[];
  statuses?: Array<z.infer<typeof v3StatusSchema>>;
};

type WhatsAppWebhookPayload = {
  object?: string;
  entry?: Array<{
    id?: string;
    changes?: Array<{
      field?: string;
      value?: WebhookValue;
    }>;
  }>;
};

export type WhatsAppWebhookResult = {
  accountReview?: WaReviewCode;
  customerIds: string[];
  received: number;
  outboundEchoes: number;
  createdCustomers: number;
  matchedCustomers: number;
  duplicateMessages: number;
  ambiguous: number;
  statusesUpdated: number;
  revisions?:number;
  /** Newly stored photos, videos, voice notes and documents (received, or sent from the phone) whose files still need copying. */
  mediaMessageIds: string[];
  /** Customers with a newly stored message in either direction (phone sends included), for the outreach engine. */
  messageCustomerIds: string[];
};

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textField(parent: Record<string, unknown>, key: string, child: string) {
  const object = asObject(parent[key]);
  return typeof object?.[child] === 'string' ? String(object[child]) : '';
}

export function extractWhatsAppMessageText(message: Record<string, unknown>): string {
  const type = typeof message.type === 'string' ? message.type : 'unknown';
  if (type === 'text') return textField(message, 'text', 'body');
  if (type === 'image') return textField(message, 'image', 'caption') || '[图片]';
  if (type === 'video') return textField(message, 'video', 'caption') || '[视频]';
  if (type === 'document') {
    const document = asObject(message.document);
    const caption = typeof document?.caption === 'string' ? document.caption : '';
    const filename = typeof document?.filename === 'string' ? document.filename : '';
    return caption || (filename ? `[文件] ${filename}` : '[文件]');
  }
  if (type === 'audio') return '[语音/音频]';
  if (type === 'sticker') return '[贴纸]';
  if (type === 'location') {
    const location = asObject(message.location);
    const name = typeof location?.name === 'string' ? location.name : '';
    const address = typeof location?.address === 'string' ? location.address : '';
    return `[位置] ${[name, address].filter(Boolean).join(' · ')}`.trim();
  }
  if (type === 'button') return textField(message, 'button', 'text') || '[按钮回复]';
  if (type === 'interactive') {
    const interactive = asObject(message.interactive);
    const buttonReply = asObject(interactive?.button_reply);
    const listReply = asObject(interactive?.list_reply);
    const title = buttonReply?.title ?? listReply?.title;
    return typeof title === 'string' ? title : '[交互回复]';
  }
  if (type === 'contacts') return '[联系人]';
  if (type === 'reaction') return textField(message, 'reaction', 'emoji') || '[表情回应]';
  if (type === 'edit') return '[已编辑消息]';
  if (type === 'revoke') return '[已删除消息]';
  return `[${type.toUpperCase()}]`;
}

function parseTimestamp(value: string | undefined) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 && seconds < 8e12 ? new Date(seconds * 1000) : new Date();
}

/** A new number writing to the business number: a new customer, owned by the lead assignment rules. Caller holds the identity lock. */
export async function createInboundCustomer(tx: Prisma.TransactionClient, input: { phone: string; name: string; referral: boolean; at: Date }) {
  const assignment=await import('./lead-assignment-service');
  const owner=await assignment.intakeAdmin(tx);
  const validPhone=canonicalPhone(input.phone,undefined,true);
  if(!validPhone)throw new HttpError(400,'号码无效，无法建档');
  const waId=normalizeWhatsApp(validPhone);
  // WHATSAPP_DEFAULT_OWNER_EMAIL still wins when it names an active account; otherwise the lead assignment rules decide.
  const intake=await assignment.resolveIntakeOwner(tx,process.env.WHATSAPP_DEFAULT_OWNER_EMAIL);
  const c=await tx.customer.create({data:{name:input.name.slice(0,191)||validPhone,ownerId:intake.ownerId,
    ...withPhoneCountry({phone:input.phone,whatsapp:input.phone,waId}),phoneE164:validPhone,whatsappNormalized:waId,
    source:input.referral?'META_CLICK_TO_WHATSAPP':'WHATSAPP',sourceDetail:input.referral?'WhatsApp 广告直达':'WhatsApp 人工确认',
    inquiryAt:input.at,stage:'NEW',stageSource:'SYSTEM'}});
  await rememberCustomerContacts(tx,c.id,'WHATSAPP_INBOUND');
  await tx.stageHistory.create({data:{customerId:c.id,toStage:'NEW',changedBy:owner.id,note:input.referral?'WhatsApp 广告入站':'WhatsApp 入站'}});
  await assignment.enterIntake(tx,c.id,owner.id,intake,input.referral?'WhatsApp 广告':'WhatsApp 入站');
  return c.id;
}

export function cloudIncoming(message:WebhookMessage,account:WaAccount,phone:string,name:string,outbound=false):Incoming{
  const media=asObject(message[message.type||'']);
  return {id:message.id!,phone,name,content:extractWhatsAppMessageText(message),
    messageType:(message.type||'unknown').toUpperCase(),sentAt:parseTimestamp(message.timestamp),raw:message,
    mimeType:typeof media?.mime_type==='string'?media.mime_type:null,
    mediaUrl:typeof media?.url==='string'?media.url:null,
    fileName:typeof asObject(message.document)?.filename==='string'?String(asObject(message.document)!.filename):null,
    providerOccurredAt:providerTime(message.timestamp,true),referral:asObject(message.referral),
    source:account.provider,accountId:account.accountId,account,direction:outbound?'OUTBOUND':'INBOUND',sender:message.from};
}

async function storeMessage(original: Incoming, result: WhatsAppWebhookResult) {
  const waId=normalizeWhatsApp(original.phone);
  const validPhone=canonicalPhone(original.phone,undefined,true);
  const direction=original.direction||'INBOUND';
  if (direction === 'INBOUND') result.received++; else result.outboundEchoes++;
  let delta:Pick<WhatsAppWebhookResult,'revisions'|'customerIds'|'matchedCustomers'|'duplicateMessages'|'ambiguous'|'createdCustomers'|'mediaMessageIds'|'messageCustomerIds'>={customerIds:[],matchedCustomers:0,duplicateMessages:0,ambiguous:0,createdCustomers:0,mediaMessageIds:[],messageCustomerIds:[]};
  await retryTransaction(()=>db.$transaction(async tx => {
    delta={customerIds:[],matchedCustomers:0,duplicateMessages:0,ambiguous:0,createdCustomers:0,mediaMessageIds:[],messageCustomerIds:[]};
    // One short database lock serializes identity resolution across app instances.
    // No provider or AI requests run while holding this lock.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM Setting WHERE id = 'system' FOR UPDATE`);
    await authorizeWaReceipt(original.account,tx);
    const key=identityKey(original.source,original.accountId,waId,original.id);
    const saved=await tx.whatsAppMessage.findUnique({where:{sourceKey:key},select:{messageType:true}});
    if(saved){
      const restored=saved.messageType==='UNSUPPORTED' && await fillPlaceholder(tx,original);
      if(!restored){delta.duplicateMessages++;return;}
      delta.revisions=1;
      delta.matchedCustomers++;
      if(MEDIA_MESSAGE_TYPES.has(original.messageType))delta.mediaMessageIds.push(restored);
      return;
    }
    const input=await beforeWaOriginal(tx,original);
    if(!input){delta.duplicateMessages++;return;}
    const existing = await tx.whatsAppMessage.findUnique({ where: { waMessageId: input.id },include:{conversation:{include:{contact:true}}} });
    const sameAccount=existing?.conversation?.contact.provider===(input.source)&&existing.conversation.contact.accountId===(input.accountId);
    if (existing && sameAccount) {
      if (direction === 'INBOUND') delta.customerIds.push(existing.customerId);
      delta.duplicateMessages++; return;
    }
    const duplicate=await tx.whatsAppUnmatchedMessage.findUnique({where:{sourceKey:key}});
    const ad=adReferral(input);
    if(duplicate){
      if(!await fillPending(tx,duplicate,input)){delta.duplicateMessages++;return;}
      delta.revisions=1;
      // A first contact can lack the referral until the body arrives. Only
      // promote a pending, unambiguous number through the normal ad flow.
      if(!ad || duplicate.reason!=='NO_MATCH' || existing) return;
    }
    const conversationInput={provider:input.source,accountId:input.accountId,peerId:validPhone||waId||identityKey(input.phone),
      phone:input.phone,name:input.name,externalId:waId||identityKey(input.phone),sentAt:input.sentAt,direction,sourceMessageId:input.id};
    let linked=await ensureConversation(tx,conversationInput);
    const owner=await (await import('./lead-assignment-service')).intakeAdmin(tx);
    if(!linked.customerId&&linked.status==='UNMATCHED'&&validPhone&&ad){
      await createInboundCustomer(tx,{phone:input.phone,name:input.name,referral:!!input.referral,at:input.providerOccurredAt||input.sentAt});
      linked=await ensureConversation(tx,conversationInput);delta.createdCustomers++;
    }
    if(linked.customerId&&input.source==='gupshup'&&direction==='INBOUND'){
      // Legacy customers can match through raw contacts before canonical fields exist.
      await rememberCustomerContacts(tx,linked.customerId,'WHATSAPP_INBOUND');
    }
    if(ad&&input.referral)await recordCtwaAttribution(tx,{created:delta.createdCustomers>0,provider:input.source,accountId:input.accountId,messageId:input.id,
      customerId:linked.customerId,phoneRaw:input.phone,phoneE164:validPhone,at:input.providerOccurredAt||null,referral:input.referral,status:linked.status});
    if(duplicate){
      if(!linked.customerId)return;
      await tx.whatsAppUnmatchedMessage.update({where:{id:duplicate.id},data:{status:'IMPORTED',
        customerId:linked.customerId,canonicalConversationId:linked.conversation.id,reason:'MATCHED'}});
    }
    if(linked.customerId&&input.source==='gupshup'&&await exactCrossSourceMessage(tx,{nativeId:input.id,accountPhone:input.accountId||'',peerPhone:input.phone,direction,source:'gupshup',customerId:linked.customerId})){
      if(!duplicate)await tx.whatsAppUnmatchedMessage.create({data:{sourceKey:key,provider:'gupshup',providerAccountId:input.accountId,userId:owner.id,
        accountPhone:input.accountId!,conversationId:waId,canonicalConversationId:linked.conversation.id,sourceMessageId:input.id,peerPhone:validPhone,
        direction:direction.toLowerCase(),sentAt:input.sentAt,content:input.content,attachments:JSON.stringify({raw:input.raw}),reason:'CROSS_SOURCE_DUPLICATE',status:'IMPORTED',customerId:linked.customerId}});
      if(direction==='INBOUND'&&input.providerOccurredAt)await tx.whatsAppConversation.updateMany({where:{id:linked.conversation.id,OR:[{lastCustomerMessageAt:null},{lastCustomerMessageAt:{lt:input.providerOccurredAt}}]},data:{lastCustomerMessageAt:input.providerOccurredAt}});
      if(direction==='INBOUND'&&(isWaStop(input.content)||isWaStop(original.content))){
        await tx.customer.update({where:{id:linked.customerId},data:{whatsappOptInStatus:'OPTED_OUT',whatsappOptOutAt:input.providerOccurredAt||new Date()}});
        await tx.identityAudit.create({data:{entityType:'WHATSAPP_CONSENT',entityId:linked.customerId,actorId:'SYSTEM',reason:'客户明确退订',detail:{messageId:input.id,provider:input.source}}});
      }
      delta.customerIds.push(linked.customerId);delta.matchedCustomers++;delta.duplicateMessages++;return;
    }
    if(!linked.customerId||(existing&&input.source!=='gupshup')){
      await tx.whatsAppUnmatchedMessage.create({data:{sourceKey:key,provider:input.source,userId:owner.id,
        accountPhone:input.source==='gupshup'?input.accountId:canonicalPhone(input.account.display,undefined,true)||'',providerAccountId:input.accountId,conversationId:waId||identityKey(input.phone),canonicalConversationId:linked.conversation.id,sourceMessageId:input.id,
        peerPhone:linked.contact.phoneE164,peerName:input.name,direction:direction.toLowerCase(),sentAt:input.sentAt,content:input.content,
        attachments:JSON.stringify({providerOccurredAt:input.providerOccurredAt,messageType:input.messageType,mediaUrl:input.mediaUrl,mimeType:input.mimeType,fileName:input.fileName,raw:input.raw}),
        reason:!validPhone?'INVALID_PHONE':existing?'MESSAGE_ID_CONFLICT':linked.status==='AMBIGUOUS'?'AMBIGUOUS':'NO_MATCH'}});
      if(linked.status==='AMBIGUOUS')delta.ambiguous++;
      return;
    }
    const customerId=linked.customerId;
    delta.matchedCustomers++;
    if(direction==='INBOUND')delta.customerIds.push(customerId);
    const stored = await tx.whatsAppMessage.create({ data: { customerId, conversationId:linked.conversation.id, sourceKey:key, waMessageId: existing ? null : input.id,
      sourceMessageId:input.id,providerAccountId:input.accountId,providerOccurredAt:input.providerOccurredAt,
      sourcePhone:direction==='INBOUND'?validPhone:canonicalPhone(input.sender,undefined,true),destinationPhone:direction==='INBOUND'?canonicalPhone(input.accountId,undefined,true):validPhone,
      waId, direction, source:input.source,
      sender: input.sender || (direction === 'INBOUND' ? waId : 'BUSINESS'), content: input.content,
      messageType: input.messageType, mediaUrl: input.mediaUrl?.startsWith('https://') ? input.mediaUrl : null, mimeType: input.mimeType, fileName: input.fileName, status: direction === 'INBOUND' ? 'RECEIVED' : 'SENT',
      sentAt: input.sentAt, raw: JSON.stringify(input.raw) } });
    if (MEDIA_MESSAGE_TYPES.has(input.messageType)) delta.mediaMessageIds.push(stored.id);
    delta.messageCustomerIds.push(customerId);
    await recordChannelMessage(tx,stored);
    if(direction==='INBOUND'&&input.providerOccurredAt){
      await tx.whatsAppConversation.updateMany({where:{id:linked.conversation.id,OR:[{lastCustomerMessageAt:null},{lastCustomerMessageAt:{lt:input.providerOccurredAt}}]},data:{lastCustomerMessageAt:input.providerOccurredAt}});
    }
    if(direction==='INBOUND'&&(isWaStop(input.content)||isWaStop(original.content))){
      await tx.customer.update({where:{id:customerId},data:{whatsappOptInStatus:'OPTED_OUT',whatsappOptOutAt:input.providerOccurredAt||new Date()}});
      await tx.identityAudit.create({data:{entityType:'WHATSAPP_CONSENT',entityId:customerId,actorId:'SYSTEM',reason:'客户明确退订',detail:{messageId:input.id,provider:input.source}}});
    }
  // Wait for the locks instead of giving up after Prisma's default 5 s: recomputing a customer's follow-up holds their
  // record for seconds, and a message arriving meanwhile (a customer writing three lines in a row) was lost.
  },{maxWait:10_000,timeout:60_000}));
  if(delta.revisions)result.revisions=(result.revisions||0)+delta.revisions;
  result.customerIds.push(...delta.customerIds);result.mediaMessageIds.push(...delta.mediaMessageIds);result.messageCustomerIds.push(...delta.messageCustomerIds);result.matchedCustomers+=delta.matchedCustomers;result.duplicateMessages+=delta.duplicateMessages;result.ambiguous+=delta.ambiguous;result.createdCustomers+=delta.createdCustomers;
}

export async function applyWhatsAppStatus(id: string, status: string, gsId?: string,account?:{provider:string;accountId:string},
  receipt?:{id:string;occurredAt:Date|null;appliedAt?:Date|null;reviewMessageId?:string}) {
  if(!account?.provider||!account.accountId)return 0;
  const predecessors = statusPredecessors(status);
  if (!predecessors.length) return 0;
  const changed=await retryTransaction(()=>db.$transaction(async tx=>{
    await lockIdentity(tx);
    if(await tx.inboxBusinessPolicy.findFirst({where:{provider:account.provider,accountId:account.accountId,mode:'REVOKED'},select:{key:true}}))return [];
    // A pre-Meta rejection can carry only gs_id. A status with an explicit GS
    // mapping must never land on another message through a native-ID collision.
    const byProvider = account.provider === 'gupshup' && !!gsId &&
      (gsId !== id || status === 'ENQUEUED' || status === 'FAILED');
    const where:Prisma.WhatsAppMessageWhereInput={
      direction:'OUTBOUND',source:account.provider,
      OR:[{providerAccountId:account.accountId},{providerAccountId:null,conversation:{contact:{provider:account.provider,accountId:account.accountId}}}],
      AND:[{OR:[{waMessageId:id},{sourceMessageId:id},{providerMessageId:gsId||id}]}],
    };
    const rows=await tx.whatsAppMessage.findMany({where,take:2});
    if(rows.length!==1)return [];
    const m=rows[0];
    // MySQL may compare case-insensitively. Match opaque IDs exactly in JS too.
    if (byProvider ? m.providerMessageId !== gsId || m.providerAccountId !== account.accountId :
      ![m.waMessageId, m.sourceMessageId, m.providerMessageId].includes(id)) return [];
    let replaceQueueAlias=false;
    let verifiedDelivery:Date|null=null;
    if (byProvider && gsId !== id && m.waMessageId && m.waMessageId !== m.providerMessageId && m.waMessageId !== id) {
      if (!receipt || status==='ENQUEUED' || !isNativeWaId(id) || !mayHaveQueueAlias(m)) return [];
      const proof=await tx.whatsAppStatusReceipt.findMany({where:{
        provider:account.provider,accountId:account.accountId,OR:[{gsId},{messageId:{in:[gsId,m.waMessageId,id]}}],
      },take:101});
      if (verifiedNativeId(m,proof)!==id || !proof.some(r=>r.id===receipt.id && r.status===status && r.messageId===id && r.gsId===gsId)) return [];
      if (await tx.whatsAppMessage.findUnique({where:{waMessageId:id},select:{id:true}})) return [];
      verifiedDelivery=proof.find(r=>r.status==='DELIVERED' && r.messageId===id && r.gsId===gsId &&
        r.accountId===account.accountId && r.provider===account.provider)?.occurredAt??null;
      replaceQueueAlias=true;
    }
    const current=m.status.toUpperCase();
    // Keep conflicting terminal evidence for investigation, never mark it as applied.
    if ((status==='FAILED' && ['READ','DELIVERED'].includes(current)) ||
        (current==='FAILED' && ['READ','DELIVERED','SENT'].includes(status))) return [];
    if (receipt?.reviewMessageId && m.id!==receipt.reviewMessageId) return [];
    if (receipt?.appliedAt) {
      // A historical claim can be repaired only on the reviewed, still pending row.
      if (!receipt.reviewMessageId || !['ENQUEUED','PENDING','UNKNOWN'].includes(current)) return [];
    } else if (receipt) {
      // Claim only after a unique match, and commit together with the status.
      const claim = await tx.whatsAppStatusReceipt.updateMany({
        where:{id:receipt.id,appliedAt:null},data:{appliedAt:new Date()},
      });
      if (!claim.count) return [];
    }
    const bindNative = !!gsId && id !== gsId && (replaceQueueAlias || !m.waMessageId || m.waMessageId === m.providerMessageId) &&
      (status !== 'ENQUEUED' || isNativeWaId(id));
    // A GSID-only confirmation may arrive before the enqueue mapping. Bind the
    // WAMID for post-commit replay without regressing or re-settling the send.
    const mappingOnly = status === 'ENQUEUED' && byProvider && bindNative && ['SENT','DELIVERED','READ'].includes(current);
    if (!mappingOnly && !predecessors.includes(current) && !(bindNative && status === m.status)) return [];
    await lockCustomer(tx,m.customerId);
    if (mappingOnly) {
      await tx.whatsAppMessage.update({where:{id:m.id},data:{waMessageId:id}});
      return [{customerId:m.customerId,settled:false,bindNative}];
    }
    const failure=status==='FAILED'&&m.status!=='FAILED'&&m.confirmedAt;
    if(failure){
      // A provider reversal cannot silently erase a later, independent contact.
      await tx.crmReview.upsert({where:{key:'receipt:'+m.id},create:{key:'receipt:'+m.id,reason:'成功后又收到失败回执，请核对联系凭据',actorId:'SYSTEM',payload:{messageId:m.id,customerId:m.customerId}},update:{}});
      const later=await tx.whatsAppMessage.findFirst({where:{customerId:m.customerId,conversationId:m.conversationId,confirmedAt:{not:null},id:{not:m.id},countsReply:true,status:{in:['SENT','DELIVERED','READ']}},orderBy:{coversThrough:'desc'}});
      await tx.crmInbound.updateMany({where:{answeredBy:m.id,seq:{gt:later?.coversThrough??0}},data:{answeredBy:null}});
    }
    const time = receipt?.occurredAt;
    const updated=await tx.whatsAppMessage.update({where:{id:m.id},data:{status,
      ...(bindNative ? {waMessageId:id}:{}),
      ...(time && !m.failedAt && status === 'FAILED' ? {failedAt:time}:{}),
      ...(time && !m.readAt && status === 'READ' ? {readAt:time}:{}),
      ...(time && !m.deliveredAt && (status === 'READ' || status === 'DELIVERED') ? {deliveredAt:verifiedDelivery??time}:{}),
    }});
    const settled=await settleConfirmed(tx,updated);
    return [{customerId:m.customerId,settled,bindNative}];
  }));
  for(const row of changed)if(row.settled){
    await (await import('./workflow-service')).syncCustomerWorkflow(row.customerId);
    await (await import('./outreach-engine-service')).outreachAfterSend(row.customerId);
  }
  // A WAMID-only receipt may predate the provider's GSID-to-WAMID mapping.
  if(changed[0]?.bindNative)await replayWhatsAppReceipts(account.provider,account.accountId,id);
  return changed.length;
}

/** Persist before matching: callbacks may precede the send API response/database commit. */
export async function recordWhatsAppReceipt(input:{id:string;gsId?:string;status:string;provider:string;accountId:string;occurredAt:Date|null;failureCode?:string|null;failureReason?:string|null}, reviewMessageId?:string):Promise<number> {
  if(!input.provider||!input.accountId||!input.id||!statusPredecessors(input.status).length)return 0;
  if(await db.inboxBusinessPolicy.findFirst({where:{provider:input.provider,accountId:input.accountId,mode:'REVOKED'},select:{key:true}}))return 0;
  const key=identityKey(input.provider,input.accountId,input.id,input.gsId||'',input.status,input.occurredAt?.toISOString()||'');
  const receipt=await db.whatsAppStatusReceipt.upsert({where:{receiptKey:key},create:{receiptKey:key,provider:input.provider,accountId:input.accountId,
    messageId:input.id,gsId:input.gsId,status:input.status,occurredAt:input.occurredAt,failureCode:input.failureCode},
    update:input.status==='FAILED' && input.failureCode ? {failureCode:input.failureCode}:{}});
  if(input.status==='FAILED' && input.failureReason)await saveFailureDetail(receipt.receiptKey,input.failureCode,input.failureReason);
  if(receipt.appliedAt&&!reviewMessageId)return 0;
  return applyWhatsAppStatus(input.id,input.status,input.gsId,{provider:input.provider,accountId:input.accountId},{...receipt,reviewMessageId});
}

export async function replayWhatsAppReceipts(provider:string,accountId:string,messageId:string) {
  const rows=await db.whatsAppStatusReceipt.findMany({where:{provider,accountId,appliedAt:null,OR:[{messageId},{gsId:messageId}]},orderBy:{createdAt:'asc'},take:100});
  for(const r of rows)await recordWhatsAppReceipt({id:r.messageId,gsId:r.gsId||undefined,status:r.status,provider,accountId,occurredAt:r.occurredAt,failureCode:r.failureCode});
}

// The legacy V2 envelope has no corroborated Cloud change shape. Keep the
// authenticated receipt for review without treating a control event as content.
const otherChange=(root:Record<string,unknown>)=>isWaChange(root.type)||isWaChange(asObject(root.payload)?.type);
export function validateWhatsAppWebhook(input: unknown) {
  const root = z.record(z.unknown()).parse(input);
  if (root.object !== 'whatsapp_business_account') {
    if(!otherChange(root))parseGupshup(root);
    return root;
  }
  const payload = cloudWebhookSchema.parse(root);
  if (typeof root.gs_app_id === 'string') {
    const accountId = gupshupSource();
    for (const entry of payload.entry || []) for (const change of entry.changes || []) {
      if (change.field === 'messages' && root.gs_app_id === singleGupshupApp() && isGupshupStatusOnly(change.value)) continue;
      if (change.value && (!accountId || canonicalPhone(change.value.metadata?.display_phone_number, undefined, true) !== accountId)) {
        throw new HttpError(400, 'Gupshup 回调业务号码与服务器配置不一致');
      }
    }
  }
  return root;
}

async function ingest(input:unknown,arrival?:WaArrival):Promise<WhatsAppWebhookResult>{
  const result:WhatsAppWebhookResult={customerIds:[],received:0,outboundEchoes:0,createdCustomers:0,
    matchedCustomers:0,duplicateMessages:0,ambiguous:0,statusesUpdated:0,mediaMessageIds:[],messageCustomerIds:[]};
  const root=asObject(input);
  if(!root)throw new HttpError(400,'Webhook 必须为 JSON 对象');
  const cloud=root.object==='whatsapp_business_account'&&typeof root.gs_app_id!=='string';
  if(arrival&&arrival.provider!==(cloud?'WHATSAPP':'GUPSHUP'))throw new WaAccountReview('WA_PROVIDER_CHANGED');
  if(root.object!=='whatsapp_business_account'){
    if(otherChange(root))throw new WaAccountReview('WA_CHANGE_INVALID');
    const parsed=parseGupshup(input);
    if(parsed.kind==='ignored')return result;
    const account=gupshupAccount(arrival,typeof root.app==='string'?root.app:undefined);
    await authorizeWaReceipt(account);
    if(parsed.kind==='message')await storeMessage({...parsed,source:'gupshup',accountId:account.accountId,account},result);
    else result.statusesUpdated=await recordWhatsAppReceipt({...parsed,provider:'gupshup',accountId:account.accountId});
    return result;
  }
  const payload:WhatsAppWebhookPayload=cloudWebhookSchema.parse(input);
  let recordFailures=0;
  const failure=(error:unknown)=>{
    if(error instanceof WaAccountReview)result.accountReview??=error.code;
    else recordFailures++;
  };
  for(const entry of payload.entry||[]){
    for(const change of entry.changes||[]){
      const value=change.value;
      const outbound=change.field==='smb_message_echoes';
      if(!value||(!outbound&&change.field!=='messages'))continue;
      let account:WaAccount;
      try{
        // Gupshup's own rejection/enqueue event may omit Meta metadata. Freeze
        // the authorized account at receipt time and never infer it from a peer.
        const statusOnly = !cloud && !outbound && root.gs_app_id === singleGupshupApp() && isGupshupStatusOnly(value);
        account=cloud?{provider:'cloud_api',accountId:value.metadata?.phone_number_id||'',wabaId:entry.id,
          display:value.metadata?.display_phone_number}:
          gupshupAccount(arrival,undefined,String(root.gs_app_id),statusOnly ? arrival?.providerAccountId || undefined : value.metadata?.display_phone_number);
        await authorizeWaReceipt(account);
      }catch(error){failure(error);continue;}
      const {provider,accountId}=account;
      if(!outbound){
        for(const status of value.statuses||[]){
          const parsed = parseV3Status(status);
          if(!parsed || (cloud && !status.id))continue;
          try{
            result.statusesUpdated+=await recordWhatsAppReceipt({...parsed,provider,accountId});
          }catch(error){failure(error);}
        }
      }
      for(const message of (outbound?value.message_echoes:value.messages)||[]){
        const phone=outbound?message.to:message.from;
        if(hasWaChange(message)){
          result.revisions??=0;
          try{
            if(await applyWaChange({account,direction:outbound?'OUTBOUND':'INBOUND',phone,message}))result.duplicateMessages++;
            else result.revisions++;
          }catch(error){failure(error);}
          continue;
        }
        if(!message.id||!phone)continue;
        const name=value.contacts?.find(c=>normalizeWhatsApp(c.wa_id)===normalizeWhatsApp(phone))?.profile?.name||'';
        try{
          await storeMessage(cloudIncoming(message,account,phone,name,outbound),result);
        }catch(error){failure(error);}
      }
    }
  }
  if(recordFailures)throw new HttpError(503,'部分消息暂未保存，其他消息已保存，请重试');
  return result;
}

export async function ingestWhatsAppWebhook(input:unknown,arrival?:WaArrival):Promise<WhatsAppWebhookResult>{
  const root=asObject(input);
  const isGupshup=!!root&&(root.object!=='whatsapp_business_account'||typeof root.gs_app_id==='string');
  // Freeze the source before any async work. A receipt replay must never borrow
  // current credentials/phone simply because they are the only configured ones.
  const pinned=arrival??(isGupshup?{provider:'GUPSHUP',providerAccountId:gupshupSource()}:undefined);
  const providerAccountId=pinned?.providerAccountId||'NOT_CONNECTED';
  const job=isGupshup?await db.syncJob.create({data:{provider:'GUPSHUP',jobType:'WEBHOOK',status:'RUNNING',detail:{providerAccountId}}}):null;
  try{
    const result=await ingest(input,pinned);
    if(result.accountReview&&!arrival)throw new WaAccountReview(result.accountReview);
    if(job)await db.syncJob.update({where:{id:job.id},data:{
      status:result.accountReview?'FAILED':'OK',error:result.accountReview||null,completedAt:new Date(),
      processed:result.received+result.outboundEchoes,succeeded:result.matchedCustomers,failed:0,
      detail:{providerAccountId,createdCustomers:result.createdCustomers,duplicates:result.duplicateMessages,
        ambiguous:result.ambiguous,statusesUpdated:result.statusesUpdated}}});
    return result;
  }catch(error){
    if(job)await db.syncJob.update({where:{id:job.id},data:{
      status:'FAILED',completedAt:new Date(),failed:1,
      error:error instanceof WaAccountReview?error.code:error instanceof HttpError?'INVALID_PROVIDER_ACCOUNT':'WEBHOOK_PROCESSING_FAILED'}});
    throw error;
  }
}
