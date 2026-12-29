import { isNativeWaId, verifiedNativeId } from './wa-enqueue-identity';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { type Actor, requireAdmin, HttpError } from '@/lib/auth';
import { db } from '@/lib/db';
import { canonicalPhone } from '@/lib/contact-identity';
import { gupshupSource, singleGupshupApp, parseGupshup, parseV3Status, statusPredecessors, isGupshupStatusOnly } from '@/lib/gupshup';
import { matchesReceipt, receiptDelayMs, type DeliveryMessage } from '@/lib/wa-delivery';
import { readableHistoryMessages } from './wa-metric-visibility';
import { deliveryFields, deliveryForPage } from './wa-delivery-service';
import { authorizeWaReceipt } from './wa-receipt-account';
import { applyWhatsAppStatus, recordWhatsAppReceipt } from './whatsapp-webhook-service';

const query = z.string().trim().min(1).max(191);
const period=7*86400_000;
const select={...deliveryFields,customerId:true,conversationId:true,customer:{select:{name:true}}} as const;
type Row = Prisma.WhatsAppMessageGetPayload<{select:typeof select}>;
const object=z.record(z.unknown());
const saved=z.object({kind:z.literal('WHATSAPP'),app:z.string(),providerAccountId:z.string(),payload:object});
const envelope=z.object({entry:z.array(z.object({changes:z.array(z.object({
  field:z.string(),value:z.object({metadata:z.object({display_phone_number:z.string().optional()}).optional(),
    statuses:z.array(z.unknown()).optional()}).passthrough(),
}))}))});

/** Parse only the status of this outbound message. Never replay the inbound batch. */
export function savedDeliveryFacts(detail:unknown, row:DeliveryMessage, app:string, appId:string){
  const stored=saved.safeParse(detail);
  if(!stored.success||!app||stored.data.app!==app||stored.data.providerAccountId!==row.providerAccountId||
    row.source!=='gupshup'||!row.providerMessageId)return [];
  const payload=stored.data.payload;
  const events:NonNullable<ReturnType<typeof parseV3Status>>[]=[];
  if(payload.type==='message-event'&&payload.app===app&&payload.object===undefined){
    try{
      const v=parseGupshup(payload);
      if(v.kind==='status'&&statusPredecessors(v.status).length)events.push({...v,gsId:v.gsId});
    }catch{ return []; }
  }else if(payload.object==='whatsapp_business_account'&&appId&&payload.gs_app_id===appId){
    const parsed=envelope.safeParse(payload);
    if(!parsed.success)return [];
    for(const entry of parsed.data.entry)for(const change of entry.changes){
      const value=change.value;
      if(change.field!=='messages'||!value.statuses)continue;
      if(!isGupshupStatusOnly(value)&&canonicalPhone(value.metadata?.display_phone_number,undefined,true)!==row.providerAccountId)continue;
      for(const item of value.statuses){
        const event=parseV3Status(item);
        if(event)events.push(event);
      }
    }
  }
  return events.filter(e=>matchesReceipt(row,{provider:'gupshup',accountId:stored.data.providerAccountId,
    messageId:e.id,gsId:e.gsId??null}));
}
async function findRow(key:string){
  const rows=await db.whatsAppMessage.findMany({where:{direction:'OUTBOUND',source:{in:['gupshup','cloud_api']},
    customer:{deletedAt:null},OR:[{id:key},{providerMessageId:key},{waMessageId:key}]},select,take:2});
  if(rows.length!==1)return null;
  const m=rows[0];
  if(![m.id,m.providerMessageId,m.waMessageId].includes(key))return null;
  return db.whatsAppMessage.findFirst({where:{id:m.id,customer:{deletedAt:null},
    ...await readableHistoryMessages(db,[m.customerId])},select});
}
async function evidence(m:Row){
  const source=gupshupSource(),app=process.env.GUPSHUP_APP_NAME?.trim(),appId=singleGupshupApp();
  if(m.source!=='gupshup'||!source||source!==m.providerAccountId||!m.providerMessageId||!app||!appId)return null;
  const ids=[...new Set([m.providerMessageId,m.waMessageId].filter((id):id is string=>!!id))];
  const loadReceipts=()=>db.whatsAppStatusReceipt.findMany({where:{provider:'gupshup',accountId:source,
    OR:[{messageId:{in:ids}},{gsId:{in:ids}}]},orderBy:{createdAt:'asc'},take:101});
  let receipts=await loadReceipts();
  const nativeId=verifiedNativeId(m,receipts);
  if(nativeId){
    ids.push(nativeId);
    receipts=await loadReceipts();
    if(verifiedNativeId(m,receipts)!==nativeId || await db.whatsAppMessage.findUnique({where:{waMessageId:nativeId},select:{id:true}}))
      return null;
  }
  const since=new Date(+m.sentAt-5*60_000), until=new Date(+m.sentAt+period);
  // The indexed job time range is bounded. Do not fetch unrelated messages into the UI.
  const raw=await db.$queryRaw<{detail:unknown}[]>(Prisma.sql`
    SELECT detail FROM SyncJob WHERE provider='GUPSHUP' AND jobType='WEBHOOK_INBOX'
    AND startedAt BETWEEN ${since} AND ${until} AND status IN ('OK','FAILED','PENDING')
    AND (${Prisma.join(ids.map(id=>Prisma.sql`LOCATE(${JSON.stringify(id)}, CAST(detail AS CHAR))>0`),' OR ')})
    ORDER BY startedAt ASC LIMIT 101`);
  // Match verified reports in the review without changing the stored message.
  // The transaction independently rechecks ownership and the entire proof.
  const target=nativeId?{...m,waMessageId:nativeId}:m;
  const savedEvents=raw.slice(0,100).flatMap(({detail})=>{
    let data=detail;
    if(typeof data==='string'){try{data=JSON.parse(data)}catch{return []}}
    return savedDeliveryFacts(data,target,app,appId);
  });
  const found=receipts.filter(r=>matchesReceipt(target,r));
  const events=[...savedEvents,...found.filter(r=>!r.appliedAt||['PENDING','ENQUEUED','UNKNOWN'].includes(m.status)).map(r=>({id:r.messageId,gsId:r.gsId??undefined,
    occurredAt:r.occurredAt,status:r.status,failureCode:r.failureCode,failureReason:null}))];
  const terminal=new Set([...events,...found].map(r=>r.status));
  const conflict=terminal.has('FAILED')&&['SENT','READ','DELIVERED'].some(s=>terminal.has(s));
  // Older delivered messages can have an unapplied read receipt. Allow only
  // the stored, timestamped receipt with both exact IDs, never a raw guess.
  const parkedRead=m.status==='DELIVERED' && m.waMessageId && isNativeWaId(m.waMessageId) ?
    found.find(r=>r.status==='READ' && !r.appliedAt && r.occurredAt && r.occurredAt>=m.sentAt &&
      r.gsId===m.providerMessageId && r.messageId===m.waMessageId) : undefined;
  return {events,parkedRead,source,app,appId,rawCount:savedEvents.length,receiptCount:found.length,
    conflict,limited:raw.length>100||receipts.length>100};
}

export async function deliveryReview(user:Actor,key?:string){
  requireAdmin(user);
  const q=key?.trim()?query.parse(key):null;
  const row=q?await findRow(q):null;
  const start=new Date(Date.now()-period),stale=new Date(Date.now()-receiptDelayMs);
  const recent=q?[]:await db.whatsAppMessage.findMany({where:{direction:'OUTBOUND',source:{in:['gupshup','cloud_api']},
    customer:{deletedAt:null},sentAt:{gte:start},OR:[{status:{in:['UNKNOWN','FAILED']}},
    {status:{in:['PENDING','ENQUEUED']},sentAt:{lte:stale}}]},orderBy:[{sentAt:'desc'},{id:'desc'}],take:100,select:{id:true,customerId:true}});
  const page=row?[row]:!recent.length?[]:await db.whatsAppMessage.findMany({where:{
    id:{in:recent.map(r=>r.id)},customer:{deletedAt:null},...await readableHistoryMessages(db,recent.map(r=>r.customerId))},
    orderBy:[{sentAt:'desc'},{id:'desc'}],select});
  const map=await deliveryForPage(page,true);
  const proof=row?await evidence(row):null;
  const list=page.flatMap(m=>{
    const d=map.get(m.id);
    if(!d)return [];
    return [{id:m.id,customer:m.customer.name,customerId:m.customerId,conversationId:m.conversationId,source:m.source,d}];
  });
  return {list,proof:proof?{rawCount:proof.rawCount,receiptCount:proof.receiptCount,limited:proof.limited,
    conflict:proof.conflict,canApply:!proof.conflict&&!proof.limited&&!!row&&
    (!!proof.parkedRead || ['PENDING','ENQUEUED','UNKNOWN','FAILED'].includes(row.status)&&proof.events.some(e=>
      row.status==='FAILED'?e.status==='FAILED'&&!!e.failureReason:['SENT','DELIVERED','READ','FAILED'].includes(e.status)))}:null};
}

export async function reconcileDelivery(user:Actor,id:unknown){
  requireAdmin(user);
  const key=query.parse(id);
  const row=await findRow(key);
  if(!row||row.id!==key||!['PENDING','ENQUEUED','UNKNOWN','FAILED','DELIVERED'].includes(row.status))
    throw new HttpError(409,'状态已变更，请刷新核对');
  const proof=await evidence(row);
  if(!proof||proof.conflict||proof.limited)throw new HttpError(409,'缺少可唯一确认的投递记录');
  await authorizeWaReceipt({provider:'gupshup',accountId:proof.source,app:proof.app,appId:proof.appId});
  if(row.status==='DELIVERED'){
    const r=proof.parkedRead;
    if(!r || !r.gsId || !await applyWhatsAppStatus(r.messageId,'READ',r.gsId,
      {provider:'gupshup',accountId:proof.source},{id:r.id,occurredAt:r.occurredAt,reviewMessageId:row.id}))
      throw new HttpError(409,'未找到可核验的已读回执，请刷新核对');
    return;
  }
  // Recover the strongest evidence first, even if it was previously marked applied.
  const priority=['ENQUEUED','SENT','DELIVERED','READ','FAILED'];
  for(const event of proof.events.sort((a,b)=>priority.indexOf(b.status)-priority.indexOf(a.status))){
    if(row.status==='FAILED'&&event.status!=='FAILED')continue;
    await recordWhatsAppReceipt({...event,provider:'gupshup',accountId:proof.source},row.id);
  }
}
