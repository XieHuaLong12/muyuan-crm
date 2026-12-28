import {visibleWaHistory} from './wa-metric-visibility';
import {visibleLegacyFollowUps,legacyWaRows} from './wa-legacy-visibility';
import {allowedUnmatched,allowedWaMessages,allowedWaContacts} from './wa-visibility';
import { buyerEvidenceSelect,confirmedBuyer } from '@/lib/analytics-buyer';
import {socialEvidence,visibleClickRooms} from './crm-touch-service';
import { frozenAdOwner, resolveLeadOwners } from './ad-owner-service';
import { socialThreadScope } from './social-policy';
import { adAccountKey,adAccountAliases } from '@/lib/ad-account';
import { adDate,shiftAdDate } from '@/lib/ad-dates';
import { localDate } from '@/lib/time';
import { identityKey } from '@/lib/contact-identity';
import { recordChannelMessage } from './crm-reply-service';
import { finalIntelligence } from './customer-intelligence-service';
import { hideClickId } from './ctwa-attribution-service';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { Actor, HttpError, scope, requireAdmin } from '@/lib/auth';
import { canonicalEmail, canonicalPhone, metaLeadKey, sourceInstant } from '@/lib/contact-identity';
import { lockIdentity, rememberCustomerContacts, recordLeadAttribution, resolveActiveContact, resolveContact } from './contact-identity-service';
import { ensureConversation, messageFacts } from './conversation-identity-service';
import { freezeOrderAttribution } from './order-attribution-service';
import { retryTransaction } from '@/lib/transaction-retry';
import { enrichLead } from './crm-fields-service';
import { mapLeadFields, type LeadField } from '@/lib/meta-lead-fields';

const id = z.string().trim().min(1).max(191);
export async function adIdentityChain(input:unknown,user:Actor){
  const q=z.object({adId:id,page:z.coerce.number().int().min(1).max(10000).default(1),accountId:id.optional().transform(v=>v?adAccountKey(v):''),from:adDate.optional(),to:adDate.optional(),calendar:z.enum(['account','company']).default('company')}).parse(input);
  const dates=q.from&&q.to&&q.from<=q.to?{from:q.from,to:q.to}:null;
  const setting = !dates ? null : q.calendar === 'account'
    ? q.accountId && user.role === 'ADMIN' ? await db.metaAdAccount.findFirst({
        where:{ externalId:{ in:adAccountAliases(q.accountId) } },
        orderBy:[{syncedAt:'desc'},{updatedAt:'desc'}],select:{timezone:true},
      }) : null
    : await db.setting.findUniqueOrThrow({where:{id:'system'},select:{timezone:true}});
  const timezone = setting?.timezone.trim();
  if (dates) {
    if (!timezone) throw new HttpError(400, '请核对广告账户和时区');
    try { new Intl.DateTimeFormat('en', {timeZone:timezone}); }
    catch { throw new HttpError(400, '请核对广告账户时区'); }
  }
  const [permitted,waContacts,waMessages]=await Promise.all([socialEvidence(user),allowedWaContacts(),allowedWaMessages()]);
  const where:Prisma.CustomerLeadAttributionWhereInput={adId:q.adId,status:'MATCHED',customer:scope(user),AND:[permitted.leads],
    ...(dates&&timezone?{occurredAt:{gte:localDate(dates.from+'T00:00',timezone),lt:localDate(shiftAdDate(dates.to,1)+'T00:00',timezone)}}:{})};
  const orderBy:Prisma.CustomerLeadAttributionOrderByWithRelationInput[]=[{occurredAt:'desc'},{leadKey:'desc'}];
  const skip=(q.page-1)*25;
  // Resolve before counting or paginating. Selecting the old account first would
  // hide corrected CTWA records and shift every subsequent page.
  const scoped=q.accountId ? (await resolveLeadOwners(db, await db.customerLeadAttribution.findMany({
    where,orderBy,select:{id:true,accountId:true,adId:true,source:true,answers:true},
  }))).filter(t=>t.accountId===q.accountId) : null;
  const page=scoped?.slice(skip,skip+25);
  const [records,total]=await Promise.all([
    db.customerLeadAttribution.findMany({where:{...where,...(page?{id:{in:page.map(t=>t.id)}}:{})},orderBy,
      skip:page?0:skip,take:25,include:{customer:{select:{id:true,name:true,phoneE164:true,stage:true,isQualified:true,...buyerEvidenceSelect,intelligence:{select:{humanOverrides:true}},quotations:{where:{status:'SENT',sentAt:{not:null}},select:{id:true,quoteNumber:true,status:true,sentAt:true},take:50,orderBy:{createdAt:'desc'}},whatsappContacts:{where:waContacts,select:{provider:true,status:true,_count:{select:{conversations:true}}}},_count:{select:{whatsappMessages:{where:waMessages}}}}}}}),
    scoped?.length ?? db.customerLeadAttribution.count({where}),
  ]);
  const owners=new Map((page??await resolveLeadOwners(db,records)).map(t=>[t.id,t]));
  const leads=records.map(t=>({...t,accountId:owners.get(t.id)?.accountId??null,ownerStatus:owners.get(t.id)?.ownerStatus}));
  const customerIds=Array.from(new Set(leads.flatMap(l=>l.customerId?[l.customerId]:[])));
  const socialIds=leads.flatMap(l=>{
    const ref=l.source==='SOCIAL' && l.answers && typeof l.answers==='object' && !Array.isArray(l.answers) && l.answers.reference;
    return typeof ref==='string' ? [ref] : [];
  });
  // Apply the account filter before the per-customer limit. Never return the full private lock.
  const [orders, sources,clicks] = await Promise.all([
    db.order.findMany({
      where:{customerId:{in:customerIds},customer:scope(user),status:{not:'CANCELLED'},attribution:{status:'ATTRIBUTED',adId:q.adId}},
      orderBy:[{orderDate:'desc'},{id:'desc'}],take:10001,
      select:{customerId:true,id:true,orderNo:true,deal:{select:{dealAmount:true,grossProfit:true,currency:true}},
        attribution:{select:{lastLeadKey:true,snapshot:true}}},
    }),
    socialIds.length ? db.socialMessage.findMany({
      where:{id:{in:socialIds},direction:'INBOUND',deletedAt:null,thread:{AND:[socialThreadScope(user),{purgePending:false,asset:{purgePending:false}}]}},
      select:{id:true,threadId:true,thread:{select:{assetId:true,visitor:{select:{customerId:true}}}}},
    }) : [],
    visibleClickRooms(user,leads),
  ]);
  if(orders.length>10000)throw new HttpError(400,'该广告在本页客户中超过 10000 笔订单，请缩小账户或留资范围');
  const byKey=new Map(sources.map(m=>['social:'+identityKey(m.thread.assetId,m.threadId,m.id),m]));
  const evidence=orders.map(o=>({customerId:o.customerId,owner:frozenAdOwner(o.attribution?.snapshot,q.adId),
    order:{id:o.id,orderNo:o.orderNo,deal:o.deal,attribution:o.attribution?{lastLeadKey:o.attribution.lastLeadKey}:null}}));
  for (const lead of leads) hideClickId(lead.answers);
  const safe=leads.map(lead=>{
    const m=byKey.get(lead.leadKey);
    const socialThreadId=(lead.source==='SOCIAL'&&m&&m.thread.visitor.customerId===lead.customerId)?m.threadId:null;
    if (!lead.customer) return {...lead,socialThreadId:null,conversationId:null,customer:null};
    const {manualFields,purchaseType,demandFields,intelligence,...customer}=lead.customer;
    const account=q.accountId||adAccountKey(lead.accountId||'');
    const linked=evidence.filter(e=>e.customerId===customer.id && (account ? e.owner===account :
      e.owner!=='' && e.order.attribution?.lastLeadKey===lead.leadKey)).slice(0,50).map(e=>e.order);
    return {...lead,socialThreadId,conversationId:clicks.get(lead.leadKey)||null,customer:{...customer,orders:linked,buyer:confirmedBuyer({manualFields,purchaseType,demandFields,intelligence})}};
  });
  return {query:q,timezone,total,leads:safe,limits:{leads:25,quotesPerCustomer:50,ordersPerCustomer:50},definition:'同一客户可多次留资。报价按客户展示，订单按成交时锁定的广告和账户展示。缺少账户的留资只匹配订单锁定的同一条记录'};
}
export async function identityReview(input:unknown,user:Actor) {
  const q=z.object({q:z.string().trim().max(120).default(''),page:z.coerce.number().int().min(1).max(10000).default(1)}).parse(input);
  const phone=canonicalPhone(q.q,undefined,true);const where={...await allowedUnmatched(),status:'PENDING',...(user.role==='ADMIN'?{}:{userId:user.id})};
  const [messages,leads,customers,messageTotal,leadTotal]=await Promise.all([
    db.whatsAppUnmatchedMessage.findMany({where,select:{id:true,peerName:true,peerPhone:true,content:true,reason:true,provider:true,sentAt:true},orderBy:{createdAt:'asc'},skip:(q.page-1)*25,take:25}),
    user.role==='ADMIN'?db.customerLeadAttribution.findMany({where:{customerId:null},select:{id:true,leadKey:true,leadId:true,phoneRaw:true,emailNormalized:true,adName:true,occurredAt:true,status:true},orderBy:{createdAt:'asc'},skip:(q.page-1)*25,take:25}):Promise.resolve([]),
    q.q.length>=2?db.customer.findMany({where:{...scope(user),OR:[{name:{contains:q.q}},{companyName:{contains:q.q}},{email:{contains:q.q}},...(phone?[{contactIdentities:{some:{kind:'PHONE',normalized:phone}}},{phoneE164:phone},{whatsappNormalized:phone.slice(1)}]:[])]},select:{id:true,name:true,companyName:true,phone:true,whatsapp:true},take:20}):Promise.resolve([]),
    db.whatsAppUnmatchedMessage.count({where}),user.role==='ADMIN'?db.customerLeadAttribution.count({where:{customerId:null}}):Promise.resolve(0),
  ]);
  return {messages,leads,customers,page:q.page,messageTotal,leadTotal};
}
export async function identityChain(input: unknown, user: Actor) {
  const query = z.object({ customerId: id.optional(), orderId: id.optional(), cursor:id.optional(), before: z.string().datetime({ offset: true }).optional() })
    .refine(v => v.customerId || v.orderId, '请选择客户或订单').parse(input);
  const order = query.orderId ? await db.order.findFirst({ where: { id: query.orderId, customer: scope(user) }, include: { attribution: true, deal: true } }) : null;
  if (query.orderId && !order) throw new HttpError(404, '订单不存在或无访问权限');
  const customerId = query.customerId || order!.customerId;
  if (order && order.customerId !== customerId) throw new HttpError(404, '客户与订单不一致');
  const customer = await db.customer.findFirst({ where: { id: customerId, ...scope(user) }, select: { id: true, name: true, phone: true, whatsapp: true, phoneE164: true, inquiryAt: true, contactedAt: true, firstReplyAt: true, quotedAt: true, stage: true, stageSource: true } });
  if (!customer) throw new HttpError(404, '客户不存在或无访问权限');
  const visibleMessages=await legacyWaRows(customerId,user);
  const cursor=query.cursor?await db.whatsAppMessage.findFirst({where:{...visibleMessages,id:query.cursor,customerId},select:{id:true,sentAt:true}}):null;
  if(query.cursor&&!cursor)throw new HttpError(400,'聊天分页位置不合法');
  const before = query.before ? { lt: new Date(query.before) } : undefined;
  const evidence=await socialEvidence(user,[customerId]);
  const [contacts, leads, conversations, messages, quotations, orders, events,firstQuote,intelligence,followUps] = await Promise.all([
    db.contactIdentity.findMany({ where: { customerId,...evidence.contacts }, orderBy: { createdAt: 'asc' }, take: 100 }),
    db.customerLeadAttribution.findMany({ where: { customerId,...evidence.leads }, orderBy: [{ occurredAt: 'desc' }, { leadKey: 'desc' }], take: 100 }),
    db.whatsAppConversation.findMany({ where: { contact: { customerId,...await allowedWaContacts() }, ...(user.role==='ADMIN'?{}:{id:{in:[]}}) }, include: { contact: true }, orderBy: { lastMessageAt: 'desc' }, take: 50 }),
    db.whatsAppMessage.findMany({ where: { AND:[visibleMessages],customerId, ...(user.role==='ADMIN'?{}:{id:{in:[]}}), ...(cursor?{OR:[{sentAt:{lt:cursor.sentAt}},{sentAt:cursor.sentAt,id:{lt:cursor.id}}]}:before ? { sentAt: before } : {}) }, select: { id: true, conversationId: true, source: true, direction: true, messageType: true, content: true, sentAt: true, status: true }, orderBy: [{ sentAt: 'desc' }, { id: 'desc' }], take: 51 }),
    db.quotation.findMany({ where: { customerId }, orderBy: { createdAt: 'desc' }, take: 50 }),
    db.order.findMany({ where: { customerId }, include: { attribution: true, deal: true }, orderBy: { orderDate: 'desc' }, take: 50 }),
    db.workflowEvent.findMany({ where: { customerId }, orderBy: { happenedAt: 'desc' }, take: 50 }),
    db.quotation.aggregate({where:{customerId,status:'SENT',sentAt:{not:null}},_min:{sentAt:true}}),
    db.customerIntelligence.findFirst({where:{customerId,customer:{AND:[scope(user),await visibleWaHistory()]}},select:{updatedAt:true,aiAnalysis:true,humanOverrides:true,summary:true,suggestedStage:true,nextFollowUpAt:true,analysisPending:true,analysisError:true}}),
    db.followUp.findMany({where:{customerId,AND:await visibleLegacyFollowUps(user)},select:{id:true,followUpAt:true,type:true,content:true},orderBy:{followUpAt:'desc'},take:50}),
  ]);
  const timeline=[...leads.filter(l=>l.occurredAt).map(l=>({kind:l.source==='CTWA'?'CTWA_REFERRAL':'LEAD_SUBMISSION',id:l.id,at:l.occurredAt!,source:l.source})),...messages.slice(0,50).map(m=>({kind:m.direction==='INBOUND'?'INBOUND_MESSAGE':'OUTBOUND_MESSAGE',id:m.id,at:m.sentAt,source:m.source})),...quotations.filter(q=>q.status==='SENT'&&q.sentAt).map(q=>({kind:'QUOTE_SENT',id:q.id,at:q.sentAt!,source:'HUMAN'})),...orders.map(o=>({kind:'ORDER_REGISTERED',id:o.id,at:o.deal?.dealDate||o.orderDate,source:'SYSTEM'})),...events.map(e=>({kind:e.kind,id:e.id,at:e.happenedAt,source:'HUMAN'})),...followUps.map(f=>({kind:'FOLLOW_UP',id:f.id,at:f.followUpAt,source:'HUMAN'}))].sort((a,b)=>a.at.getTime()-b.at.getTime());
  for (const lead of leads) hideClickId(lead.answers);
  for (const item of orders) hideClickId(item.attribution?.snapshot);
  hideClickId(order?.attribution?.snapshot);
  return {intelligence:intelligence?{...intelligence,final:intelligence.aiAnalysis?finalIntelligence(intelligence.aiAnalysis,intelligence.humanOverrides):null}:null,followUps, customer, timeline,contacts, leads:await resolveLeadOwners(db,leads), conversations, messages: messages.slice(0, 50),
    nextCursor:messages.length>50?messages[49].id:null,
    nextBefore: messages.length > 50 ? messages[49].sentAt.toISOString() : null, quotations, orders, events, selectedOrder: order,
    limits: { leads: 100, conversations: 50, quotations: 50, orders: 50, events: 50 },
    facts: { inquiryAt: customer.inquiryAt, firstOutboundAt: customer.contactedAt, firstInboundAt: customer.firstReplyAt,
      firstSentQuoteAt: firstQuote._min.sentAt } };
}

export async function claimIdentityMessage(input: unknown, user: Actor) {return assignIdentityMessage(input,user,true);}
async function assignIdentityMessage(input: unknown,user:Actor,manual:boolean) {
  const v = z.object({ itemId: id, customerId: id, reason: z.string().trim().min(1).max(1000).default('人工确认联系方式与客户归属') }).strict().parse(input);
  return retryTransaction(()=>db.$transaction(async tx=>{
    await lockIdentity(tx);
    return assignMessageInTx(tx,v,user,manual);
  }));
}
export async function assignMessageInTx(tx:Prisma.TransactionClient,v:{customerId:string;itemId:string;reason:string},user:Actor,manual=true) {
    const customer = await tx.customer.findFirst({ where: { id: v.customerId, ...scope(user) } });
    const item = await tx.whatsAppUnmatchedMessage.findFirst({ where: { ...await allowedUnmatched(tx),id: v.itemId, status: 'PENDING', ...(user.role === 'ADMIN' ? {} : { userId: user.id }) } });
    if(item&&item.provider!=='whatsapp_web')requireAdmin(user);
    if (!customer || !item) throw new HttpError(404, '客户或待认领消息不存在');
    const linked = await ensureConversation(tx, { provider: item.provider, accountId: item.providerAccountId || item.accountPhone,
      peerId: canonicalPhone(item.peerPhone, undefined, true) || item.conversationId, phone: item.peerPhone, name: item.peerName,
      externalId: item.conversationId, sourceMessageId: item.sourceMessageId, sentAt: item.sentAt, direction: item.direction });
    if(!manual&&linked.customerId!==customer.id)throw new HttpError(409,'号码不再唯一匹配，请人工核对');
    // No historical message is moved. This explicit manual assignment governs future ingestion.
    await tx.identityAudit.create({ data: { entityType: 'WHATSAPP_CONTACT', entityId: linked.contact.id,
      fromCustomerId: linked.contact.customerId, toCustomerId: customer.id, actorId: manual?user.id:'SYSTEM', reason: v.reason, detail: { itemId: item.id } } });
    await tx.whatsAppContact.update({ where: { id: linked.contact.id }, data: { customerId: customer.id, status: manual?'MANUAL':'MATCHED', matchMethod: manual?'MANUAL':'PHONE', confidence: 100 } });
    const attachments = JSON.parse(item.attachments) as unknown;
    const media = (!Array.isArray(attachments) && typeof attachments === 'object' && attachments ? attachments : {}) as Record<string, unknown>;
    const existingWaId=await tx.whatsAppMessage.findUnique({where:{waMessageId:item.sourceMessageId},select:{id:true}});
    const stored=await tx.whatsAppMessage.create({ data: { customerId: customer.id, providerAccountId:item.providerAccountId, conversationId: linked.conversation.id, source: item.provider, sourceKey: item.sourceKey, sourceMessageId: item.sourceMessageId,
      ...(item.provider === 'whatsapp_web' || existingWaId ? {} : { waMessageId: item.sourceMessageId }), direction: item.direction.toUpperCase(), sentAt: item.sentAt,
      content: item.content, waId: item.peerPhone?.replace(/^\+/, '') || '', sender: item.direction === 'inbound' ? item.peerPhone || '' : item.accountPhone,
      messageType: typeof media.messageType === 'string' ? media.messageType : Array.isArray(attachments) && attachments[0]?.kind ? String(attachments[0].kind).toUpperCase() : 'TEXT',
      attachmentMetadata: item.attachments, raw: JSON.stringify(media.raw || {}), status: item.direction === 'inbound' ? 'RECEIVED' : 'SENT' } });
    await tx.whatsAppUnmatchedMessage.update({ where: { id: item.id }, data: { status: 'IMPORTED', reason: manual?'MANUAL':'MATCHED', customerId: customer.id, canonicalConversationId: linked.conversation.id } });
    await recordChannelMessage(tx,stored);
    const at=typeof media.providerOccurredAt==='string'?new Date(media.providerOccurredAt):null;
    if(item.direction==='inbound'&&at&&Number.isFinite(+at)&&+at<=Date.now()){
      await tx.whatsAppConversation.updateMany({where:{id:linked.conversation.id,OR:[{lastCustomerMessageAt:null},{lastCustomerMessageAt:{lt:at}}]},data:{lastCustomerMessageAt:at}});
    }
    if(item.direction==='inbound'&&/^(stop|unsubscribe|不要联系|请勿联系|停止联系|退订)[.!。！\s]*$/i.test(item.content.trim()))await tx.customer.update({where:{id:customer.id},data:{whatsappOptInStatus:'OPTED_OUT',whatsappOptOutAt:item.sentAt}});
    const leadKey='ctwa:'+identityKey(item.provider,item.providerAccountId||item.accountPhone,item.sourceMessageId);
    await tx.customerLeadAttribution.updateMany({where:{leadKey,customerId:null},data:{customerId:customer.id,status:'MATCHED',matchMethod:'MANUAL'}});
    return { claimed: true, customerId: customer.id, conversationId: linked.conversation.id };
}

export async function claimIdentityLead(input: unknown, user: Actor) {
  requireAdmin(user, '留资认领需要管理员权限');
  const v = z.object({ leadKey: id, customerId: id, reason: z.string().trim().min(1).max(1000) }).parse(input);
  return retryTransaction(() => db.$transaction(async tx => {
    await lockIdentity(tx);
    const c = await tx.customer.findFirst({ where: { id: v.customerId, ...scope(user) } });
    const lead = await tx.customerLeadAttribution.findUnique({ where: { leadKey: v.leadKey } });
    if (!c || !lead) throw new HttpError(404, '客户或留资不存在');
    if (lead.customerId && lead.customerId !== c.id) throw new HttpError(409, '留资已有归属，不能覆盖历史订单来源');
    if(lead.source==='MANUAL')throw new HttpError(409,'手工来源仅可在客户档案更正');
    if(lead.leadId){
      const event=await tx.metaLeadEvent.findUnique({where:{leadgenId:lead.leadId},select:{error:true}});
      if(event?.error.includes('META_SOURCE_REVIEW'))throw new HttpError(409,'存在来源冲突，不能直接认领');
    }
    const submission=await tx.leadSubmission.findUnique({where:{eventKey:lead.leadKey},select:{customerId:true}});
    if(submission&&submission.customerId!==c.id)throw new HttpError(409,'原始询盘已有归属，请先核对');
    if(lead.customerId===c.id&&lead.status==='MATCHED'&&submission)return {claimed:true,customerId:c.id};
    if(!submission&&lead.source==='WEBHOOK'&&lead.leadId&&lead.answers){
      const raw=lead.answers as {id?:string;field_data?:unknown[]};
      if(raw.id&&raw.id!==lead.leadId)throw new HttpError(409,'平台事件编号与原始询盘不一致');
      if(Array.isArray(raw.field_data)){
        const parts=raw.field_data.flatMap(item=>{
          const row=item as {name?:string;values?:unknown[]}|null;
          if(!row||typeof row.name!=='string'||!Array.isArray(row.values))return [];
          const name=row.name;
          return row.values.filter((a):a is string=>typeof a==='string').map(value=>({name,label:name,value}));
        });
        const mapped=mapLeadFields(parts,{leadgenId:lead.leadId,formId:lead.formId||''});
        const occurredAt=lead.occurredAt||lead.createdAt;
        await enrichLead(tx,c.id,{...mapped},lead.leadKey,occurredAt);
        const previous=await tx.leadSubmission.aggregate({where:{customerId:c.id},_max:{ordinal:true}});
        await tx.leadSubmission.create({data:{customerId:c.id,eventKey:lead.leadKey,leadId:lead.leadId,
          occurredAt,ordinal:(previous._max.ordinal||0)+1,values:JSON.stringify(mapped),raw:JSON.stringify(lead.answers),
          filename:'Meta 人工认领',fileHash:'',translationPending:'[]'}});
      }
    }
    await tx.identityAudit.create({ data: { entityType: 'META_LEAD', entityId: lead.id, fromCustomerId: lead.customerId, toCustomerId: c.id, actorId: user.id, reason: v.reason } });
    await recordLeadAttribution(tx, { leadKey:lead.leadKey,source:lead.source,phoneRaw:lead.phoneRaw,phoneE164:lead.phoneE164,emailNormalized:lead.emailNormalized,customerId:c.id,status:'MATCHED',matchMethod:'MANUAL',confidence:100 });
    await tx.customerLeadAttribution.update({ where: { id: lead.id }, data: { customerId: c.id, status: 'MATCHED', matchMethod: 'MANUAL', confidence: 100 } });
    if (lead.leadId) await tx.metaLeadEvent.updateMany({ where: { leadgenId: lead.leadId, customerId: null }, data: { customerId: c.id, status: 'LINKED', error: '', processingStartedAt: null } });
    return { claimed: true, customerId: c.id };
  }));
}

export async function reconcilePendingIdentityMessages(input:unknown,user:Actor){
  const v=z.object({limit:z.coerce.number().int().min(1).max(200).default(100)}).parse(input);
  const pending=await db.whatsAppUnmatchedMessage.findMany({where:{...await allowedUnmatched(),status:'PENDING',peerPhone:{not:null},...(user.role==='ADMIN'?{}:{userId:user.id})},orderBy:{createdAt:'asc'},take:v.limit+1});
  let imported=0,skipped=0,failed=0;
  for(const item of pending.slice(0,v.limit)){
    const resolved=await resolveActiveContact({phones:item.peerPhone?[item.peerPhone]:[]});
    if(resolved.status!=='MATCHED'){skipped++;continue;}
    const visible=await db.customer.findFirst({where:{id:resolved.customerId,...scope(user)},select:{id:true}});
    if(!visible){skipped++;continue;}
    try{await assignIdentityMessage({itemId:item.id,customerId:visible.id,reason:'系统确认国际号码唯一匹配'},user,false);imported++;}catch{failed++;}
  }
  return {imported,skipped,failed,scanned:Math.min(pending.length,v.limit),hasMore:pending.length>v.limit};
}

/** No GET mutation and no automatic production backfill. Each pass returns a resumable cursor. */
export async function reconcileIdentityChain(input: unknown, user: Actor) {
  requireAdmin(user, '历史身份补齐需要管理员权限');
  const v = z.object({ target: z.enum(['customers', 'submissions', 'events', 'orders', 'messages']), cursor: id.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100), dryRun: z.boolean().default(true) }).parse(input);
  const paging = { orderBy: { id: 'asc' as const }, take: v.limit + 1, ...(v.cursor ? { cursor: { id: v.cursor }, skip: 1 } : {}) };
  const rows = v.target === 'customers' ? await db.customer.findMany(paging) : v.target === 'submissions' ? await db.leadSubmission.findMany(paging) :
    v.target === 'events' ? await db.metaLeadEvent.findMany({ ...paging, where: { customerId: { not: null } } }) :
      v.target === 'orders' ? await db.order.findMany(paging) : await db.whatsAppMessage.findMany({ ...paging, where: { ...await allowedWaMessages(),conversationId: null } });
  let succeeded=0;
  const planned:{id:string;status:string}[]=[];
  const errors: { id: string; reason: string }[] = [];
  for (const row of rows.slice(0, v.limit)) {
    if(v.dryRun){
      try{
        let status='READY';
        if(v.target==='customers'){const c=await db.customer.findUniqueOrThrow({where:{id:row.id}});if(!canonicalPhone(c.phone,c.countryCode)&&!canonicalPhone(c.whatsapp,undefined,true)&&!canonicalEmail(c.email))status='NO_VALID_CONTACT';}
        else if(v.target==='messages'){const m=await db.whatsAppMessage.findFirstOrThrow({where:{...await allowedWaMessages(),id:row.id},include:{customer:true}});const phone=canonicalPhone(m.waId||m.customer.whatsapp,undefined,true);const match=await resolveContact({phones:phone?[phone]:[]});if(match.status!=='MATCHED'||match.customerId!==m.customerId)throw new Error('CONFLICT');}
        else if(v.target==='orders'){const o=await db.order.findUniqueOrThrow({where:{id:row.id},include:{attribution:true}});status=o.attribution?'ALREADY_LOCKED':await db.customerLeadAttribution.count({where:{customerId:o.customerId,status:'MATCHED',occurredAt:{lte:o.orderDate},adId:{not:null}}})?'READY':'UNATTRIBUTED';}
        else{const s=v.target==='submissions'?await db.leadSubmission.findUniqueOrThrow({where:{id:row.id}}):null;const e=v.target==='events'?await db.metaLeadEvent.findUniqueOrThrow({where:{id:row.id}}):null;if(s){JSON.parse(s.raw);JSON.parse(s.values);}const existing=await db.customerLeadAttribution.findUnique({where:{leadKey:s?.eventKey||metaLeadKey(e!.leadgenId)}});if(existing?.customerId&&existing.customerId!==(s?.customerId||e?.customerId))throw new Error('CONFLICT');status=existing?'ALREADY_RECORDED':'READY';}
        planned.push({id:row.id,status});
      }catch{errors.push({id:row.id,reason:'IDENTITY_CONFLICT_OR_INVALID_DATA'});planned.push({id:row.id,status:'CONFLICT'});}
      continue;
    }
    try {
      await retryTransaction(() => db.$transaction(async tx => {
        await lockIdentity(tx);
        if (v.target === 'customers') { await rememberCustomerContacts(tx, row.id, 'BACKFILL'); return; }
        if (v.target === 'orders') {
          const order = await tx.order.findUniqueOrThrow({ where: { id: row.id } });
          await freezeOrderAttribution(tx, order.id, order.customerId, order.orderDate); return;
        }
        if (v.target === 'messages') {
          const message = await tx.whatsAppMessage.findFirstOrThrow({ where: { ...await allowedWaMessages(tx),conversationId:null,id: row.id }, include: { customer: true } });
          const phone = canonicalPhone(message.waId || message.customer.whatsapp, undefined, true);
          if (!phone) throw new Error('NO_VALID_PHONE');
          // Old records did not store a business account; do not pretend this is an existing provider conversation.
          const linked = await ensureConversation(tx, { provider: message.source, accountId: message.providerAccountId||'legacy:unknown', peerId: phone,
            phone, externalId: phone, sentAt: message.sentAt, direction: message.direction, sourceMessageId: message.sourceMessageId || message.waMessageId || message.id });
          if (linked.customerId !== message.customerId) throw new Error('AMBIGUOUS_OR_DIFFERENT_CUSTOMER');
          await tx.whatsAppMessage.update({ where: { id: message.id }, data: { conversationId: linked.conversation.id } });
          if (message.direction==='INBOUND'||(message.countsContact!==false&&['SENT','DELIVERED','READ'].includes(message.status.toUpperCase()))) await messageFacts(tx, message.customerId, message.sentAt, message.direction);
          return;
        }
        const submission = v.target === 'submissions' ? await tx.leadSubmission.findUniqueOrThrow({ where: { id: row.id } }) : null;
        const event = v.target === 'events' ? await tx.metaLeadEvent.findUniqueOrThrow({ where: { id: row.id } }) : null;
        const raw = submission ? JSON.parse(submission.raw) : (event!.rawPayload as Record<string, unknown>)?.lead || event!.rawPayload;
        const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
        const val = submission ? JSON.parse(submission.values) as Record<string,string> : {};
        const fields:LeadField[]=Array.isArray(r.field_data)?r.field_data.flatMap(item=>{
          if(!item||typeof item!=='object'||typeof item.name!=='string'||!Array.isArray(item.values))return [];
          return item.values.filter((value:unknown):value is string=>typeof value==='string').map((value:string)=>({name:item.name,label:item.name,value}));
        }):[];
        const mapped=mapLeadFields(fields,{leadgenId:event?.leadgenId||submission?.leadId||'',formId:event?.formId||''});
        const str = (key: string) => typeof r[key] === 'string' ? String(r[key]).replace(/^[a-z]:/i, '') : null;
        const customerId = submission?.customerId || event!.customerId;
        const c = customerId ? await tx.customer.findUnique({ where: { id: customerId } }) : null;
        const leadId=submission?submission.leadId:event!.leadgenId;
        await recordLeadAttribution(tx, { leadKey: submission?.eventKey || metaLeadKey(leadId), leadId: leadId || null, customerId,
          status: customerId ? 'MATCHED' : 'UNMATCHED', matchMethod: 'LEGACY', confidence: 100, source: submission ? 'CSV' : 'WEBHOOK',
          occurredAt: sourceInstant(str('created_time')) || submission?.occurredAt || null, phoneRaw: val.whatsapp || val.phone || mapped.whatsapp || mapped.phone || c?.whatsapp || c?.phone,
          phoneE164: canonicalPhone(val.whatsapp || val.phone || mapped.whatsapp || mapped.phone || c?.whatsapp || c?.phone, undefined, true), emailNormalized: canonicalEmail(val.email || mapped.email || c?.email),
          platform: str('platform') || val.source || null, campaignId: str('campaign_id') || event?.campaignId, campaignName: str('campaign_name') || val.campaignName,
          adsetId: str('adset_id'), adsetName: str('adset_name'), adId: str('ad_id') || event?.adId, adName: str('ad_name') || val.adName,
          creativeId: str('creative_id'), creativeName: str('creative_name'), accountId:str('account_id'), formId: str('form_id') || event?.formId || val.formId, formName: str('form_name') || val.formName, answers: r as Prisma.InputJsonValue },
          [val.phone,val.whatsapp,mapped.phone,mapped.whatsapp].filter((value):value is string=>typeof value==='string').flatMap(raw=>{const normalized=canonicalPhone(raw,undefined,true);return normalized?[{raw,normalized}]:[];}));
      }));
      succeeded++;
    } catch { errors.push({ id: row.id, reason: 'IDENTITY_CONFLICT_OR_INVALID_DATA' }); }
  }
  return { target: v.target, dryRun: v.dryRun, scanned: Math.min(rows.length, v.limit), succeeded, errors,planned,
    nextCursor: rows.length > v.limit ? rows[v.limit - 1].id : null };
}
