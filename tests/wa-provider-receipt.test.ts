import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { POST } from '../app/api/whatsapp/webhook/route';
import {
  isGupshupStatusOnly, isUnlabelledGupshupFailure, parseGupshup, parseV3Status,
} from '../lib/gupshup';
import { receiptError } from '../lib/wa-receipt-error';
import { validateWhatsAppWebhook } from '../services/whatsapp-webhook-service';

const app = 'isolated-app', number = '+19195550102', gsId = 'fixture-gs-id';
const time = 1710941393420;
const failed = {
  gs_id: gsId, recipient_id: '10000000000', status: 'failed', timestamp: time,
  errors: [{code: 4003, title: 'Template did not match'}],
};
const envelope = (value: object) => ({
  object: 'whatsapp_business_account',
  entry: [{changes: [{field:'messages',value:{messaging_product:'whatsapp',...value}}]}],
});

test('V3 DLR accepts ISO-independent s/ms timestamps, error data and aliases without manufacturing success', () => {
  assert.deepEqual(parseV3Status(failed), {
    id:gsId, gsId, status:'FAILED', occurredAt:new Date(time), failureCode:'4003', failureReason:'Template did not match',
  });
  const meta = parseV3Status({...failed, id:'wamid.Failure', timestamp:'1710941393',
    errors:[{code:131047, title:'Undeliverable', error_data:{details:'Service window closed'}}]});
  assert.equal(meta?.occurredAt?.getTime(),1710941393000);
  assert.equal(meta?.failureCode,'131047');
  assert.equal(meta?.failureReason,'Service window closed');
  assert.equal(meta?.id,'wamid.Failure');
  assert.equal(parseV3Status({...failed, status:'sent'}),null);
  assert.equal(parseV3Status({...failed, id:'wamid.x', gsId:'different'}),null);
  assert.equal(parseV3Status({type:'set-callback'}),null);
  const read = parseV3Status({id:gsId,meta_msg_id:'wamid.x',status:'read',timestamp:String(time)});
  assert.equal(read?.gsId,gsId);
  assert.equal(read?.id,'wamid.x');
  assert.equal(read?.occurredAt?.getTime(),time);
  assert.equal(parseV3Status({id:'wa-id',status:'sent',timestamp:Date.now()+600000})?.occurredAt,null);
});

test('V2 enqueued maps native ID and failed DLR persists code and sanitized reason', () => {
  const parsed = parseGupshup({type:'message-event',timestamp:String(time),payload:{
    type:'enqueued',id:gsId,payload:{whatsappMessageId:'wamid.from-v2'},
  }});
  assert.equal(parsed.kind,'status');
  assert.equal(parsed.id,'wamid.from-v2');
  assert.equal(parsed.gsId,gsId);
  const rejected = parseGupshup({type:'message-event',timestamp:time,payload:{
    type:'failed',id:gsId,payload:{code:1008, reason:'Not opted in +1 919 555 0101'},
  }});
  assert.equal(rejected.kind,'status');
  assert.equal(rejected.failureCode,'1008');
  assert.match(rejected.failureReason!,/Not opted in/);
  assert.doesNotMatch(rejected.failureReason!,/919/);
});

test('failure excerpts suppress secrets, contacts and full responses', () => {
  const info = receiptError({error:{code:131026,message:
    'No route a@b.co https://example.org/?key=private Bearer session-secret +61400123123 token=another-secret'}});
  assert.equal(info.failureCode,'131026');
  assert.doesNotMatch(info.failureReason!,/private|session|secret|400123123|a@b/);
  assert.equal(receiptError({trace:'secret'}).failureReason,null);
  assert.equal(receiptError({code:'+61400123123'}).failureCode,null);
  assert.ok(receiptError({message:'🌞'.repeat(900)}).failureReason!.length<=500);
});

test('metadata-free V3 is limited to configured enqueue/reject events without other content', async t => {
  const original = {...process.env};
  t.after(()=>{for(const k of ['GUPSHUP_SOURCE_NUMBER','GUPSHUP_SOURCE','GUPSHUP_APP_ID','GUPSHUP_APP_NAME','GUPSHUP_WEBHOOK_SECRET']){
    if(original[k]===undefined)delete process.env[k];else process.env[k]=original[k];
  }});
  Object.assign(process.env,{GUPSHUP_APP_ID:app,GUPSHUP_APP_NAME:'fixture',GUPSHUP_SOURCE_NUMBER:number,GUPSHUP_WEBHOOK_SECRET:'fixture-secret'});
  delete process.env.GUPSHUP_SOURCE;
  const bare = envelope({statuses:[failed]});
  assert.ok(isUnlabelledGupshupFailure(bare));
  assert.equal(isUnlabelledGupshupFailure({...bare,gs_app_id:'other'}),false);
  for(const extra of [{metadata:{display_phone_number:'+19195550201'}},{messages:[{id:'x'}]},{message_echoes:[{id:'x'}]},
    {statuses:[{...failed,status:'read'}]}, {statuses:[{...failed,gs_id:undefined}]}]){
    const value = {statuses:[failed],...extra};
    assert.equal(isUnlabelledGupshupFailure(envelope(value)),false);
    assert.equal(isGupshupStatusOnly(value),false);
    assert.throws(()=>validateWhatsAppWebhook({...envelope(value),gs_app_id:app}));
  }
  assert.doesNotThrow(()=>validateWhatsAppWebhook({...bare,gs_app_id:app}));
  const enqueued = {...envelope({statuses:[{status:'enqueued',gs_id:gsId,id:'wamid.x',timestamp:time}]}),gs_app_id:app};
  assert.doesNotThrow(()=>validateWhatsAppWebhook(enqueued));
  const request = (body:object,secret:string) => new NextRequest('https://crm.example/api/whatsapp/webhook',{
    method:'POST',headers:{'x-webhook-secret':secret},body:JSON.stringify(body),
  });
  assert.equal((await POST(request(bare,'wrong'))).status,401);
  assert.equal((await POST(request(envelope({messages:[{id:'x'}],statuses:[failed]}),'fixture-secret'))).status,401);
  assert.equal((await POST(request({...bare,gs_app_id:'different'},'fixture-secret'))).status,400);
  process.env.GUPSHUP_SOURCE='+19195550201';
  assert.throws(()=>validateWhatsAppWebhook(enqueued));
  assert.equal((await POST(request(bare,'fixture-secret'))).status,400);
});

test('secret-authenticated internal failure reaches the inbox and binds only to its exact submitted GS ID', async t => {
  const { createRequire } = await import('node:module');
  const { db } = await import('../lib/db');
  const { applyWhatsAppStatus } = await import('../services/whatsapp-webhook-service');
  const old = process.env, transaction = db.$transaction;
  t.after(()=>{process.env = old; Object.assign(db,{$transaction:transaction});});
  process.env = {...old, GUPSHUP_APP_ID:app,GUPSHUP_APP_NAME:'fixture',GUPSHUP_SOURCE_NUMBER:number,
    GUPSHUP_SOURCE:number,GUPSHUP_WEBHOOK_SECRET:'fixture-secret'};
  let scheduled = 0;
  t.mock.method(createRequire(import.meta.url)('next/server'),'after',()=>{scheduled++;});
  const message = {
    id:'local',providerMessageId:gsId,waMessageId:gsId,providerAccountId:number,status:'ENQUEUED',failedAt:null as Date|null,
    customerId:'customer',direction:'OUTBOUND',
  };
  let claims = 0;
  const tx = {
    $queryRaw:async()=>[],inboxBusinessPolicy:{findFirst:async()=>null},
    syncJob:{create:async({data}:{data:{provider:string;detail:{providerAccountId:string;payload:{gs_app_id:string}}}})=>{
      assert.equal(data.provider,'GUPSHUP');
      assert.equal(data.detail.providerAccountId,number);
      assert.equal(data.detail.payload.gs_app_id,app);
      return {id:'fixture-inbox'};
    }},
    whatsAppMessage:{findMany:async()=>[message],update:async({data}:{data:object})=>Object.assign(message,data)},
    whatsAppStatusReceipt:{updateMany:async()=>({count:++claims})},
  };
  Object.assign(db,{$transaction:async(fn:(txArg:typeof tx)=>unknown)=>fn(tx)});
  const response = await POST(new NextRequest('https://crm.example/api/whatsapp/webhook',{
    method:'POST',headers:{'x-webhook-secret':'fixture-secret'},body:JSON.stringify(envelope({statuses:[failed]})),
  }));
  assert.equal(response.status,200);
  assert.equal(scheduled,1);
  const apply = (accountId:string) => applyWhatsAppStatus(gsId, 'FAILED',gsId,{provider:'gupshup',accountId},
    {id:'failure',occurredAt:new Date(time)});
  assert.equal(await apply('+19195550103'),0);
  message.providerMessageId=gsId.toUpperCase();
  assert.equal(await apply(number),0);
  assert.equal(claims,0);
  message.providerMessageId=gsId;
  assert.equal(await apply(number),1);
  assert.equal(message.status,'FAILED');
  assert.equal(message.failedAt?.getTime(),time);
  message.status='READ';message.failedAt=null;
  assert.equal(await apply(number),0);
  assert.equal(message.status,'READ');
  assert.equal(message.failedAt,null);
  assert.equal(claims,1);
  const recheck=(reviewMessageId:string)=>applyWhatsAppStatus(gsId,'FAILED',gsId,{provider:'gupshup',accountId:number},
    {id:'failure',occurredAt:new Date(time),appliedAt:new Date(time),reviewMessageId});
  message.status='ENQUEUED';
  assert.equal(await recheck('other'),0);
  assert.equal(await recheck('local'),1);
  assert.equal(message.status,'FAILED');
  assert.equal(await recheck('local'),0);
  assert.equal(claims,1);
  assert.equal(await applyWhatsAppStatus(gsId,'READ',gsId,{provider:'gupshup',accountId:number},
    {id:'late',occurredAt:new Date(time)}),0);
  assert.equal(claims,1);
});
