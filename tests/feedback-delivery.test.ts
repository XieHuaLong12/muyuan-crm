import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { db } from '../lib/db';
import { dayKey } from '../lib/time';
import { saveCustomer,addDeal,updateDeal } from '../services/customer-service';
import { deliverAdvertisingFeedback,recomputeAdvertisingFeedback } from '../services/advertising-feedback-service';
import { deleteTestCustomers } from './identity-test-cleanup';

test('feedback claims are exclusive and network retries retain the same event_id and actual value',async()=>{
  const actor=await db.user.findUniqueOrThrow({where:{email:'admin@example.com'}});const oldEnv={...process.env};const original=globalThis.fetch;
  let customerId='';const deliveries:{event_id:string;custom_data:{value?:number;currency?:string};user_data:{ph?:string[]}}[]=[];
  try{
    const c=await saveCustomer({name:`Feedback ${randomUUID()}`,ownerId:actor.id,whatsapp:'+442079460017'},actor);customerId=c.id;
    await addDeal(c.id,{dealAmount:2999.99,productCost:1999.99,currency:'USD',dealDate:new Date().toISOString()},actor);
    process.env.META_FEEDBACK_ENABLED='true';process.env.META_DATASET_ID='dataset-test';process.env.META_CAPI_ACCESS_TOKEN='delivery-test-token';
    let first=true;
    globalThis.fetch=async(input,init)=>{
      assert.ok(!String(input).includes('delivery-test-token'));assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer delivery-test-token');
      const event=JSON.parse(String(init?.body)).data[0];deliveries.push(event);
      if(event.event_id.startsWith('purchase:')&&event.custom_data.value===2999.99&&first){first=false;return Response.json({error:{code:2}},{status:500});}
      return Response.json({events_received:1});
    };
    await Promise.all([deliverAdvertisingFeedback({limit:50},actor),deliverAdvertisingFeedback({limit:50},actor)]);
    const purchase=await db.advertisingFeedback.findFirstOrThrow({where:{customerId,eventName:'Purchase'}});
    assert.equal(purchase.status,'FAILED');assert.equal(deliveries.filter(e=>e.event_id===purchase.eventId).length,1);
    await db.advertisingFeedback.update({where:{id:purchase.id},data:{nextAttemptAt:new Date(Date.now()-1)}});
    await deliverAdvertisingFeedback({limit:50},actor);
    const retry=deliveries.filter(e=>e.event_id===purchase.eventId);assert.equal(retry.length,2);assert.deepEqual(retry[0],retry[1]);
    assert.equal(retry[0].custom_data.value,2999.99);assert.equal(retry[0].custom_data.currency,'USD');assert.match(retry[0].user_data.ph![0],/^[a-f0-9]{64}$/);
    assert.equal((await db.advertisingFeedback.findUniqueOrThrow({where:{id:purchase.id}})).status,'SENT');
    const count=deliveries.length;await deliverAdvertisingFeedback({limit:50},actor);assert.equal(deliveries.length,count);
    await assert.rejects(deliverAdvertisingFeedback({}, {...actor,role:'SALES'}),/管理员/);
  }finally{
    globalThis.fetch=original;for(const key of ['META_FEEDBACK_ENABLED','META_DATASET_ID','META_CAPI_ACCESS_TOKEN'])if(oldEnv[key]===undefined)delete process.env[key];else process.env[key]=oldEnv[key];
    if(customerId)await deleteTestCustomers({where:{id:customerId}});
  }
});

async function correctionFixture(t: TestContext) {
  const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@example.com' } });
  const now = Date.now();
  const customer = await saveCustomer({
    name: `Correction ${randomUUID()}`, email: `${randomUUID()}@example.test`, ownerId: admin.id,
    inquiryAt: dayKey(new Date(now - 2 * 86_400_000)),
  }, admin);
  t.after(async () => {
    await db.identityAudit.deleteMany({ where: { entityType: 'DEAL', fromCustomerId: customer.id } });
    await deleteTestCustomers({ where: { id: customer.id } });
  });
  const addTouch = (ago: number) => db.customerLeadAttribution.create({ data: {
    customerId: customer.id, leadKey: `meta:${randomUUID()}`, source: 'CSV', adId: randomUUID(),
    status: 'MATCHED', occurredAt: new Date(now - ago),
  } });
  const first = await addTouch(180_000);
  const deal = await addDeal(customer.id, { dealAmount: 100, productCost: 30, currency: 'USD', dealDate: new Date(now - 120_000).toISOString() }, admin);
  await addTouch(60_000);
  const purchase = await db.advertisingFeedback.findFirstOrThrow({ where: { customerId: customer.id, eventName: 'Purchase' } });
  assert.equal(purchase.leadKey, first.leadKey);
  const read = () => db.advertisingFeedback.findUniqueOrThrow({ where: { id: purchase.id } });
  const edit = async (dealAmount: number) => {
    const { updatedAt } = await db.deal.findUniqueOrThrow({ where: { id: deal.id } });
    return updateDeal(customer.id, deal.id, {
      dealAmount, productCost: 30, currency: 'CNY', dealDate: new Date().toISOString(), expectedUpdatedAt: updatedAt.toISOString(),
    }, admin);
  };
  return { admin, customerId: customer.id, purchase, read, edit };
}

test('correcting a deal refreshes unsent Purchase facts, keeping the event, attribution and retry history', async t => {
  const { admin, customerId, purchase, read, edit } = await correctionFixture(t);
  const attribution = await db.orderAttribution.findUniqueOrThrow({ where: { orderId: purchase.orderId! } });
  const retryAt = new Date(Date.now() + 60_000);
  for (const [i, status] of ['NOT_CONNECTED', 'PENDING', 'FAILED'].entries()) {
    await db.advertisingFeedback.update({ where: { id: purchase.id }, data: { status, retryCount: 2, nextAttemptAt: retryAt } });
    const deal = await edit(80.15 + i);
    const current = await read();
    assert.equal(current.leadKey, purchase.leadKey);
    assert.equal(current.value?.toFixed(2), deal.dealAmount.toFixed(2));
    assert.equal(current.currency, 'CNY');
    assert.deepEqual(current.eventTime, deal.dealDate);
    assert.equal(current.status, status);
    assert.equal(current.retryCount, 2);
    assert.deepEqual(current.nextAttemptAt, retryAt);
    assert.deepEqual(current.payload, {
      ...(purchase.payload as object), event_time: Math.floor(deal.dealDate.getTime() / 1000),
      custom_data: { value: deal.dealAmount.toNumber(), currency: 'CNY', order_id: purchase.orderId },
    });
  }
  await db.advertisingFeedback.update({ where: { id: purchase.id }, data: { value: 1, currency: 'EUR', payload: purchase.payload as Prisma.InputJsonObject } });
  await recomputeAdvertisingFeedback({ customerId }, admin);
  assert.equal((await read()).value?.toFixed(2), '82.15');
  for (const status of ['PROCESSING', 'BUSINESS_CANCELLED', 'SENT']) {
    const protectedRow = await db.advertisingFeedback.update({ where: { id: purchase.id }, data: { status } });
    await edit(99);
    await recomputeAdvertisingFeedback({ customerId }, admin);
    assert.deepEqual(await read(), protectedRow);
  }
  assert.equal(await db.advertisingFeedback.count({ where: { orderId: purchase.orderId, eventName: 'Purchase' } }), 1);
  assert.deepEqual(await db.orderAttribution.findUnique({ where: { orderId: purchase.orderId! } }), attribution);
});

test('a deal correction alone does not enqueue a historical order that had no Purchase event', async t => {
  const { purchase, edit } = await correctionFixture(t);
  await db.advertisingFeedback.delete({ where: { id: purchase.id } });
  await edit(80);
  assert.equal(await db.advertisingFeedback.count({ where: { orderId: purchase.orderId, eventName: 'Purchase' } }), 0);
});

test('delivery repairs an old Purchase before the age check and sends the corrected event once', async t => {
  const { admin, purchase, read, edit } = await correctionFixture(t);
  const corrected = await edit(81.75);
  // Simulate a Purchase queued before the fix, whose old time would make it expire.
  await db.advertisingFeedback.update({ where: { id: purchase.id }, data: {
    status: 'FAILED', eventTime: new Date(0), value: 100, currency: 'USD', payload: purchase.payload as Prisma.InputJsonObject,
  } });
  const sent: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_: unknown, init: RequestInit) => {
    const event = JSON.parse(String(init.body)).data[0];
    if (event.event_id === purchase.eventId) sent.push(event);
    return Response.json({ events_received: 1 });
  });
  const oldEnv = { ...process.env };
  try {
    process.env.META_FEEDBACK_ENABLED = 'true';
    process.env.META_DATASET_ID = 'dataset-test';
    process.env.META_CAPI_ACCESS_TOKEN = 'delivery-test-token';
    await Promise.all([deliverAdvertisingFeedback({ limit: 50 }, admin), deliverAdvertisingFeedback({ limit: 50 }, admin)]);
    const current = await read();
    assert.equal(current.status, 'SENT');
    assert.deepEqual(current.eventTime, corrected.dealDate);
    assert.equal(current.value?.toFixed(2), '81.75');
    assert.equal(current.currency, 'CNY');
    assert.deepEqual(sent, [{
      ...(purchase.payload as object), event_time: Math.floor(corrected.dealDate.getTime() / 1000),
      custom_data: { value: 81.75, currency: 'CNY', order_id: purchase.orderId },
    }]);
    assert.deepEqual(current.payload, sent[0]);
  } finally {
    for (const key of ['META_FEEDBACK_ENABLED', 'META_DATASET_ID', 'META_CAPI_ACCESS_TOKEN']) {
      if (oldEnv[key] === undefined) delete process.env[key];
      else process.env[key] = oldEnv[key];
    }
  }
});
