import test from 'node:test';
import assert from 'node:assert/strict';
import { describeDelivery, receiptDelayMs, type DeliveryMessage } from '../lib/wa-delivery';
import { deliveryReview, reconcileDelivery, savedDeliveryFacts } from '../services/wa-delivery-review';
import { deliveryForPage } from '../services/wa-delivery-service';
import { db } from '../lib/db';

const app='example', appId='app-a', source='+19195550102';
const m:DeliveryMessage={source:'gupshup',id:'internal',waMessageId:'GSID',providerMessageId:'GSID',providerAccountId:source,
  status:'ENQUEUED',sentAt:new Date('2025-01-01T01:00:00Z'),failedAt:null,deliveredAt:null,readAt:null};
const status={gs_id:'GSID',status:'failed',errors:[{code:4003,title:'Template mismatch'}],timestamp:1735693201000};
const saved=(value:object)=>({kind:'WHATSAPP',app,providerAccountId:source,payload:{
  object:'whatsapp_business_account',gs_app_id:appId,entry:[{changes:[{field:'messages',value}]}]}});
test('回查只接受当前应用、同一业务号和精确匹配的出站 ID',()=>{
  const payload=saved({statuses:[status,{...status,gs_id:'other'}]});
  const check=(data:unknown)=>savedDeliveryFacts(data,m,app,appId);
  const items=check(payload);
  assert.equal(items.length,1);
  assert.equal(items[0].failureCode,'4003');
  assert.equal(items[0].failureReason,'Template mismatch');
  assert.deepEqual(check({...payload,app:'another'}),[]);
  assert.deepEqual(check({...payload,providerAccountId:'+19195550103'}),[]);
  assert.deepEqual(check(saved({statuses:[{...status,gs_id:'gsid'}]})),[]);
  assert.deepEqual(check(saved({statuses:[status],messages:[{from:'redacted'}]})),[]);
  assert.deepEqual(check(saved({statuses:[status],metadata:{display_phone_number:'+19195550103'}})),[]);
  assert.deepEqual(check({...payload,payload:{type:'message',app,payload:{id:'GSID',text:'hello'}}}),[]);
  const v2=check({...payload,payload:{type:'message-event',app,payload:{id:'GSID',type:'failed',payload:{code:1003}}}});
  assert.equal(v2[0]?.failureCode,'1003');
});
test('等待回执到达阈值后只提醒，不能算已发或失败',()=>{
  assert.equal(describeDelivery(m,[],undefined,+m.sentAt+receiptDelayMs-1).overdue,false);
  const d=describeDelivery(m,[],undefined,+m.sentAt+receiptDelayMs);
  assert.equal(d.overdue,true);
  assert.equal(d.status,'ENQUEUED');assert.equal(d.waMessageId,null);
  assert.equal(d.failureReason,null);assert.equal(d.sentAt,null);
  assert.match(describeDelivery({...m,status:'FAILED'},[],{failureCode:'1003',failureReason:null}).failureReason!,/余额/);
});
test('普通销售无权查询其他会话或重核后台回执',async()=>{
  const sales={role:'SALES',id:'a',name:'Sales',email:'sales@example.com'};
  await assert.rejects(deliveryReview(sales,m.id),/管理员/);
  await assert.rejects(reconcileDelivery(sales,m.id),/管理员/);
});
test('投递数据按页读取且不透出账号、原始回调和其他客户的消息编号',async t=>{
  const messages=[{...m,messageType:'TEMPLATE',direction:'OUTBOUND',status:'FAILED'},
    {...m,id:'tombstone',messageType:'DELETED',direction:'OUTBOUND'},
    {...m,id:'incoming',messageType:'TEXT',direction:'INBOUND'}];
  const originals={whatsAppStatusReceipt:db.whatsAppStatusReceipt,syncJob:db.syncJob};
  t.after(()=>{Object.assign(db,originals);});
  const receipts=t.mock.fn(async()=>[{
    receiptKey:'r',provider:'gupshup',accountId:source,gsId:'GSID',messageId:'GSID',status:'FAILED',failureCode:'4003',
    occurredAt:new Date(),createdAt:new Date(),appliedAt:new Date()}]);
  Object.assign(db,{whatsAppStatusReceipt:{findMany:receipts},syncJob:{findMany:async()=>[
    {id:'wa_error_r',detail:{failureCode:'4003',failureReason:'Template mismatch',raw:'sensitive'}}]}});
  const data=await deliveryForPage(messages,false);
  assert.equal(receipts.mock.callCount(),1);assert.equal(data.size,1);
  assert.match(data.get('internal')!.failureReason!,/Template mismatch/);
  assert.doesNotMatch(JSON.stringify([...data.values()]),/sensitive|GSID|19195550102/);
});
test('冲突或历史误标的回执不能给失败、排队消息补上送达或已读时间',()=>{
  const old=['READ','DELIVERED'].map(status=>({receiptKey:status,status,provider:'gupshup',accountId:source,
    messageId:'GSID',gsId:'GSID',failureCode:null,occurredAt:m.sentAt,createdAt:m.sentAt,appliedAt:m.sentAt}));
  for(const status of ['ENQUEUED','FAILED']){
    const d=describeDelivery({...m,status,deliveredAt:m.sentAt,readAt:m.sentAt},old);
    assert.equal(d.readAt,null);
    assert.equal(d.deliveredAt,null);
  }
  assert.equal(describeDelivery({...m,status:'READ'},old).deliveredAt,m.sentAt.toISOString());
});
