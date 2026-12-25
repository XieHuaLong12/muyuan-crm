import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { recordCtwaAttribution } from '../services/ctwa-attribution-service';
import { enqueueFeedback, recomputeAdvertisingFeedback, retryFailedFeedback } from '../services/advertising-feedback-service';
import { addDeal } from '../services/customer-service';
import { identityChain } from '../services/identity-chain-service';
import { orderDetail } from '../services/order-service';
import { deleteTestCustomers } from './identity-test-cleanup';

async function fixture(t: TestContext) {
  const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@example.com' } });
  const customer = await db.customer.create({ data: { name: randomUUID(), ownerId: admin.id, email: `${randomUUID()}@example.test` } });
  const customerId = customer.id;
  const env = {
    META_FEEDBACK_ENABLED: 'true', META_DATASET_ID: 'test-dataset', META_CAPI_ACCESS_TOKEN: 'test-token', META_PAGE_ID: 'test-page',
  };
  const previous = { ...process.env };
  t.after(async () => {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await deleteTestCustomers({ where: { id: customerId } });
  });
  Object.assign(process.env, env);
  const sent: { event_id: string; action_source: string; messaging_channel?: string; user_data: Record<string, unknown>;
    custom_data: Record<string, unknown> }[] = [];
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (_: unknown, init: RequestInit) => {
    sent.push(...JSON.parse(String(init.body)).data);
    if (fail) {
      fail = false;
      return Response.json({ error: { code: 2 } }, { status: 503 });
    }
    return Response.json({ events_received: 1 });
  });
  const now = Date.now();
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000);
  const click = async (minutesAgo: number, ctwaClid: string | null) => {
    const lead = await recordCtwaAttribution(db, {
      provider: 'gupshup', accountId: 'test-account', messageId: randomUUID(), customerId, status: 'MATCHED',
      phoneRaw: '', phoneE164: null, at: at(minutesAgo),
      referral: { source_type: 'ad', source_id: randomUUID(), ctwa_clid: ctwaClid },
    });
    return db.advertisingFeedback.findFirstOrThrow({ where: { customerId, leadKey: lead.leadKey, eventName: 'Lead' } });
  };
  const read = (id: string) => db.advertisingFeedback.findUniqueOrThrow({ where: { id } });
  return { admin, customerId, at, click, read, sent, failNext() { fail = true; } };
}

test('CTWA uses the original click and page, and recomputes each quote as of its own send time', async t => {
  const { admin, customerId, at, click } = await fixture(t);
  const first = await click(4, 'first-click');
  await click(1, 'later-click');
  const quote = (minutesAgo: number) => db.quotation.create({ data: {
    customerId, quoteNumber: randomUUID(), createdBy: admin.id, product: 'Sample', quantity: 1, unitPrice: 10,
    currency: 'USD', incoterm: 'FOB', notes: '', status: 'SENT', sentAt: at(minutesAgo),
  } });
  const before = await quote(5);
  const between = await quote(3);
  const summary = await recomputeAdvertisingFeedback({ customerId }, admin);
  assert.ok(!JSON.stringify(summary).includes('first-click'));
  const event = (id: string) => db.advertisingFeedback.findUniqueOrThrow({ where: { eventId: `quote:${id}:v1` } });
  const early = await event(before.id);
  assert.equal(early.leadKey, null);
  assert.equal((early.payload as { action_source: string }).action_source, 'system_generated');
  const timely = await event(between.id);
  assert.equal(timely.leadKey, first.leadKey);
  for (const row of [first, timely]) {
    const payload = row.payload as { action_source: string; messaging_channel: string; user_data: Record<string, unknown> };
    assert.equal(payload.action_source, 'business_messaging');
    assert.equal(payload.messaging_channel, 'whatsapp');
    assert.equal(payload.user_data.ctwa_clid, 'first-click');
    assert.equal(payload.user_data.page_id, 'test-page');
    assert.equal(payload.user_data.lead_id, undefined);
  }
});

test('targeted retry upgrades only the specified legacy CTWA event, ignores backoff once and claims it exclusively', async t => {
  const { admin, customerId, click, read, sent } = await fixture(t);
  const other = await click(4, 'other-click');
  const row = await click(3, 'target-click');
  const legacy = { ...(row.payload as object), action_source: 'system_generated', user_data: { em: ['original-hash'] } };
  Reflect.deleteProperty(legacy, 'messaging_channel');
  await db.advertisingFeedback.update({ where: { id: row.id }, data: {
    status: 'FAILED', payload: legacy, nextAttemptAt: new Date(Date.now() + 3_600_000),
  } });
  const retry = () => retryFailedFeedback(row.id, admin);
  await assert.rejects(retryFailedFeedback(row.id, { ...admin, role: 'SALES' }), { status: 403 });
  await assert.rejects(retryFailedFeedback(randomUUID(), admin), { status: 404 });
  await assert.rejects(retryFailedFeedback(other.id, admin), { status: 409 });
  const results = await Promise.allSettled([retry(), retry()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.deepEqual(results.find(r => r.status === 'fulfilled')?.value, { status: 'CONNECTED', sent: 1, failed: 0 });
  assert.equal(results.find(r => r.status === 'rejected')?.reason.status, 409);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].event_id, row.eventId);
  assert.equal(sent[0].action_source, 'business_messaging');
  assert.equal(sent[0].messaging_channel, 'whatsapp');
  assert.deepEqual(sent[0].user_data, { em: ['original-hash'], ctwa_clid: 'target-click', page_id: 'test-page' });
  const delivered = await read(row.id);
  assert.equal(delivered.status, 'SENT');
  assert.equal(delivered.retryCount, 1);
  assert.deepEqual(delivered.payload, sent[0]);
  await recomputeAdvertisingFeedback({ customerId }, admin);
  await assert.rejects(retry(), { status: 409 });
  assert.deepEqual(await read(row.id), delivered);
  assert.deepEqual(await read(other.id), other);
  assert.equal(sent.length, 1);
});

test('CTWA fails closed on unavailable, changed, unmatched, cross-customer or later attribution', async t => {
  const { admin, customerId, at, click, read, sent } = await fixture(t);
  const missing = await click(6, null);
  assert.equal(missing.status, 'FAILED');
  assert.deepEqual(missing.response, { error: 'CTWA_CLICK_ID_MISSING' });
  await assert.rejects(retryFailedFeedback(missing.id, admin), { status: 409 });
  const row = await click(5, 'real-click');
  await db.advertisingFeedback.update({ where: { id: row.id }, data: { status: 'FAILED' } });
  const retry = () => retryFailedFeedback(row.id, admin);
  process.env.META_PAGE_ID = 'different-page';
  await assert.rejects(retry(), { status: 409 });
  assert.deepEqual((await read(row.id)).response, { error: 'CTWA_IDENTIFIERS_CHANGED' });
  process.env.META_PAGE_ID = 'test-page';
  const leadKey = row.leadKey!;
  const other = await db.customer.create({ data: { name: randomUUID(), ownerId: admin.id } });
  t.after(async () => { await deleteTestCustomers({ where: { id: other.id } }); });
  const crossed = await enqueueFeedback(db, { eventId: randomUUID(), customerId: other.id, eventName: 'Contacted', leadKey, eventTime: at(2) });
  assert.deepEqual(crossed.response, { error: 'CTWA_LEAD_MISMATCH' });
  await db.customerLeadAttribution.update({ where: { leadKey }, data: { status: 'AMBIGUOUS' } });
  await assert.rejects(retry(), { status: 409 });
  assert.deepEqual((await read(row.id)).response, { error: 'CTWA_LEAD_MISMATCH' });
  await db.customerLeadAttribution.update({ where: { leadKey }, data: { status: 'MATCHED', occurredAt: at(1) } });
  await assert.rejects(retry(), { status: 409 });
  assert.deepEqual((await read(row.id)).response, { error: 'CTWA_TIME_MISMATCH' });
  delete process.env.META_PAGE_ID;
  const unconfigured = await click(3, 'valid-click');
  assert.equal(unconfigured.status, 'NOT_CONNECTED');
  assert.deepEqual(unconfigured.response, { error: 'CTWA_PAGE_ID_MISSING' });
  const form = await db.customerLeadAttribution.create({ data: {
    leadKey: `meta:${randomUUID()}`, source: 'CSV', status: 'MATCHED', customerId, occurredAt: at(4),
  } });
  const ordinary = await enqueueFeedback(db, { eventId: randomUUID(), eventName: 'Contacted', customerId, eventTime: at(2), leadKey: form.leadKey });
  assert.equal(ordinary.status, 'PENDING');
  assert.equal((ordinary.payload as { user_data: { lead_id: string } }).user_data.lead_id, form.leadKey.slice(5));
  assert.equal(sent.length, 0);
});

test('CTWA Purchase retry preserves order facts and the locked click across a transport failure and a newer touch', async t => {
  const { admin, customerId, click, read, sent, failNext } = await fixture(t);
  await click(3, 'order-click');
  await addDeal(customerId, { dealAmount: 42.35, productCost: 10, currency: 'USD', dealDate: new Date().toISOString() }, admin);
  const purchase = await db.advertisingFeedback.findFirstOrThrow({ where: { customerId, eventName: 'Purchase' } });
  assert.ok(!JSON.stringify(await identityChain({ orderId: purchase.orderId }, admin)).includes('order-click'));
  assert.ok(!JSON.stringify(await orderDetail(admin, purchase.orderId!)).includes('order-click'));
  await db.advertisingFeedback.update({ where: { id: purchase.id }, data: { status: 'FAILED' } });
  const retry = () => retryFailedFeedback(purchase.id, admin);
  failNext();
  assert.deepEqual(await retry(), { status: 'CONNECTED', sent: 0, failed: 1 });
  const failed = await read(purchase.id);
  assert.equal(failed.status, 'FAILED');
  assert.ok(failed.nextAttemptAt);
  await click(1, 'unrelated-click');
  assert.deepEqual(await retry(), { status: 'CONNECTED', sent: 1, failed: 0 });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0]);
  assert.equal(sent[0].event_id, purchase.eventId);
  assert.equal(sent[0].user_data.ctwa_clid, 'order-click');
  assert.deepEqual(sent[0].custom_data, { currency: 'USD', value: 42.35, order_id: purchase.orderId });
  assert.equal((await read(purchase.id)).retryCount, 2);
});

test('retry refuses expired, cancelled and disconnected deliveries without touching another queue item', async t => {
  const { admin, customerId, click, read, sent } = await fixture(t);
  const expired = await click(8 * 24 * 60, 'expired-click');
  await db.advertisingFeedback.update({ where: { id: expired.id }, data: { status: 'FAILED' } });
  delete process.env.META_CAPI_ACCESS_TOKEN;
  await assert.rejects(retryFailedFeedback(expired.id, admin), { status: 503 });
  process.env.META_CAPI_ACCESS_TOKEN = 'test-token';
  await assert.rejects(retryFailedFeedback(expired.id, admin), { status: 409 });
  assert.equal((await read(expired.id)).status, 'STALE');
  await addDeal(customerId, { dealAmount: 123.45, productCost: 40, currency: 'USD', dealDate: new Date().toISOString() }, admin);
  const purchase = await db.advertisingFeedback.findFirstOrThrow({ where: { customerId, eventName: 'Purchase' } });
  await db.advertisingFeedback.update({ where: { id: purchase.id }, data: { status: 'FAILED' } });
  await db.order.update({ where: { id: purchase.orderId! }, data: { status: 'CANCELLED' } });
  await assert.rejects(retryFailedFeedback(purchase.id, admin), { status: 409 });
  assert.equal((await read(purchase.id)).status, 'BUSINESS_CANCELLED');
  await assert.rejects(retryFailedFeedback(purchase.id, admin), { status: 409 });
  assert.equal(sent.length, 0);
});
