import assert from 'node:assert/strict';
import test from 'node:test';
import { verifiedNativeId } from '../services/wa-enqueue-identity';

const source='gupshup', accountId='+12025550102', gsId='GS-unique', alias='0123456789AbCdEFab1234', native='wamid.test-id';
const sentAt=new Date('2026-01-01T00:00:00Z');
const row={id:'outbound',source,providerAccountId:accountId,providerMessageId:gsId,waMessageId:alias,
  direction:'OUTBOUND',status:'ENQUEUED',messageType:'TEXT',sentAt,customerId:'example',customer:{name:'Buyer'},
  confirmedAt:sentAt,failedAt:null,deliveredAt:null,readAt:null};
function fact(status:string,seconds:number){
  const occurredAt=new Date(+sentAt+seconds*1000);
  return {provider:source,accountId,gsId,messageId:status==='ENQUEUED'?alias:native,status,occurredAt,
    appliedAt:status==='ENQUEUED'?occurredAt:null,createdAt:occurredAt,id:status,receiptKey:status,failureCode:null};
}
const queue=fact('ENQUEUED',1),sent=fact('SENT',2),delivered=fact('DELIVERED',4),read=fact('READ',9);

test('only a proven provisional ID and a unique consistent native ID allow recovery',()=>{
  assert.equal(verifiedNativeId(row,[queue,sent,delivered,read]),native);
  assert.equal(verifiedNativeId(row,[queue,read]),native);
  for(const facts of [[read],[queue],[{...queue,appliedAt:null},read],[queue,{...read,accountId:'other'}],
    [queue,{...read,gsId:gsId.toLowerCase()}],[queue,{...read,messageId:'opaque'}],
    [queue,sent,{...read,messageId:'wamid.other'}],[queue,read,fact('FAILED',5)],
    [queue,read,{...fact('FAILED',5),gsId:native}],[queue,read,{...sent,gsId:'another'}],
    [queue,...Array(100).fill(read)]]) assert.equal(verifiedNativeId(row,facts),null);
  for(const m of [{...row,waMessageId:'wamid.original'},{...row,source:'cloud_api'},{...row,status:'READ'}])
    assert.equal(verifiedNativeId(m,[queue,read]),null);
});

test('live enqueue leaves GSID available and historical admin reconciliation uses the actual delivery evidence',async t=>{
  const globalDb=globalThis as unknown as {prisma?:unknown};
  const original=globalDb.prisma,env=process.env;
  t.after(()=>{globalDb.prisma=original;process.env=env;});
  process.env={...env,GUPSHUP_APP_NAME:'fixture',GUPSHUP_APP_ID:'fixture-id',GUPSHUP_SOURCE_NUMBER:accountId,GUPSHUP_SOURCE:accountId};
  const m={...row,waMessageId:gsId};
  const reports=[queue,sent,delivered,read].map(r=>({...r,appliedAt:null as Date|null}));
  let collision=false;
  const tx={
    $queryRaw:async()=>[],
    inboxBusinessPolicy:{findFirst:async()=>null,findUnique:async()=>null,findMany:async()=>[]},
    whatsAppMessage:{
      findMany:async()=>[m],findFirst:async()=>m,findUnique:async()=>collision?{id:'other'}:null,
      update:async({data}:{data:object})=>Object.assign(m,data),
    },
    whatsAppStatusReceipt:{
      findMany:async({where}:{where:{appliedAt?:null}})=>where.appliedAt===null?reports.filter(r=>!r.appliedAt):reports,
      upsert:async({create}:{create:{status:string}})=>reports.find(r=>r.status===create.status),
      updateMany:async({where}:{where:{id:string}})=>{
        const r=reports.find(r=>r.id===where.id);
        if(!r||r.appliedAt)return {count:0};
        r.appliedAt=new Date();
        return {count:1};
      },
    },
  };
  globalDb.prisma={...tx,$transaction:async(run:(client:typeof tx)=>unknown)=>run(tx)};
  const {applyWhatsAppStatus}=await import('../services/whatsapp-webhook-service');
  const {deliveryReview,reconcileDelivery}=await import('../services/wa-delivery-review');
  const apply=(r:typeof sent)=>applyWhatsAppStatus(r.messageId,r.status,r.gsId,{provider:source,accountId},r);
  await apply(reports[0]);
  assert.equal(m.waMessageId,gsId);
  assert.equal(m.status,'ENQUEUED');
  assert.equal(await apply(reports[1]),1);
  assert.equal(m.waMessageId,native);
  assert.equal(m.status,'READ');
  assert.equal(m.deliveredAt,delivered.occurredAt);
  assert.equal(m.readAt,read.occurredAt);

  Object.assign(m,row);
  for(const r of reports)r.appliedAt=r.status==='ENQUEUED'?sentAt:null;
  const admin={id:'admin',name:'Admin',email:'admin@example.com',role:'ADMIN'};
  collision=true;
  assert.equal(await apply(reports[3]),0);
  assert.equal((await deliveryReview(admin,row.id)).proof?.canApply,undefined);
  collision=false;
  assert.equal((await deliveryReview(admin,row.id)).proof?.canApply,true);
  await reconcileDelivery(admin,row.id);
  assert.equal(m.status,'READ');
  assert.equal(m.waMessageId,native);
  assert.equal(m.deliveredAt,delivered.occurredAt);
  assert.equal(m.readAt,read.occurredAt);
  assert.ok(reports.every(r=>r.appliedAt));
  assert.equal((await deliveryReview(admin,row.id)).proof?.canApply,false);
  await assert.rejects(reconcileDelivery(admin,row.id),/状态已变更/);

  // A delivered row can advance only with an unapplied, timestamped READ on
  // both matching keys. There is no manual override or second send.
  Object.assign(m,{status:'DELIVERED',readAt:null});
  assert.equal((await deliveryReview(admin,row.id)).proof?.canApply,false);
  reports[3].appliedAt=null;
  reports[3].gsId='other';
  await assert.rejects(reconcileDelivery(admin,row.id),/已读回执/);
  reports[3].gsId=gsId;
  assert.equal((await deliveryReview(admin,row.id)).proof?.canApply,true);
  await reconcileDelivery(admin,row.id);
  assert.equal(m.status,'READ');
  assert.equal(m.readAt,read.occurredAt);
  assert.equal(m.deliveredAt,delivered.occurredAt);
  assert.ok(reports[3].appliedAt);
});
