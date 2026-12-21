import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { dayKey, localDate } from '../lib/time';
import { addDeal, updateDeal } from '../services/customer-service';
import { deleteTestCustomers } from './identity-test-cleanup';

const fields = { dealAmount: 500, productCost: 100, currency: 'USD' };
async function setup() {
  const actor = await db.user.findUniqueOrThrow({ where: { email: 'admin@example.com' } });
  const { timezone } = await db.setting.findUniqueOrThrow({ where: { id: 'system' } });
  const customer = await db.customer.create({ data: {
    ownerId: actor.id, name: 'Deal time ' + randomUUID(), inquiryAt: localDate('2025-01-01', timezone),
  } });
  const customerId = customer.id;
  const touch = (adId: string, occurredAt: Date) => db.customerLeadAttribution.create({ data: {
    leadKey: 'meta:' + randomUUID(), source: 'WEBHOOK', status: 'MATCHED', customerId, adId, occurredAt,
  } });
  const orderFor = (dealId: string) => db.order.findUniqueOrThrow({ where: { dealId }, include: { attribution: true } });
  const cleanup = () => deleteTestCustomers({ where: { id: customerId } });
  return { actor, customerId, timezone, touch, orderFor, cleanup };
}

test('same-day attribution uses the company-local deal instant and preserves it on a date-only correction', async () => {
  const { actor, customerId, timezone, touch, orderFor, cleanup } = await setup();
  try {
    await touch('A', localDate('2025-01-03T16:00', timezone));
    const b = await touch('B', localDate('2025-01-04T10:00', timezone));
    await touch('C', localDate('2025-01-04T14:00', timezone));
    const dealDate = '2025-01-04T12:30:01.123';
    const deal = await addDeal(customerId, { ...fields, dealDate }, actor);
    const order = await orderFor(deal.id);
    assert.equal(order.attribution?.lastLeadKey, b.leadKey);
    assert.equal((order.attribution?.snapshot as { timeSource: string }).timeSource, 'EXACT');
    assert.equal(order.orderDate.toISOString(), localDate(dealDate, timezone).toISOString());
    const updated = await updateDeal(customerId, deal.id, {
      ...fields, dealAmount: 400, dealDate: '2025-01-04', expectedUpdatedAt: deal.updatedAt.toISOString(),
    }, actor);
    assert.equal(updated.dealDate.getTime(), deal.dealDate.getTime());
    assert.deepEqual((await orderFor(deal.id)).attribution, order.attribution);
  } finally { await cleanup(); }
});

test('legacy date-only sales today include earlier touches but cannot include future ones', async () => {
  const { actor, customerId, timezone, touch, orderFor, cleanup } = await setup();
  try {
    const today = dayKey(new Date(), timezone);
    const before = new Date();
    await touch('B', before);
    await touch('C', new Date(before.getTime() + 3600_000));
    const deal = await addDeal(customerId, { ...fields, dealDate: today }, actor);
    assert.ok(deal.dealDate >= before && deal.dealDate <= new Date());
    const order = await orderFor(deal.id);
    assert.equal(order.attribution?.adId, 'B');
    assert.equal((order.attribution?.snapshot as { timeSource: string }).timeSource, 'RECORDED_AT');
    const event = await db.advertisingFeedback.findFirstOrThrow({ where: { orderId: order.id, eventName: 'Purchase' } });
    assert.equal(event.eventTime.getTime(), deal.dealDate.getTime());
  } finally { await cleanup(); }
});

test('a backdated day without a time cannot silently credit an older ad or a later touch that day', async () => {
  const { actor, customerId, timezone, touch, orderFor, cleanup } = await setup();
  try {
    await touch('A', localDate('2025-01-03T12:00', timezone));
    await touch('B', localDate('2025-01-04T10:00', timezone));
    await assert.rejects(addDeal(customerId, { ...fields, dealDate: '2025-01-04' }, actor), /成交时间/);
    assert.equal(await db.deal.count({ where: { customerId } }), 0);
    const precise = await addDeal(customerId, { ...fields, dealDate: '2025-01-04T10:00:00' }, actor);
    assert.equal((await orderFor(precise.id)).attribution?.adId, 'B');
    const midnight = await addDeal(customerId, { ...fields, dealDate: '2025-01-04T00:00:00' }, actor);
    assert.equal((await orderFor(midnight.id)).attribution?.adId, 'A');
    const otherDay = await addDeal(customerId, { ...fields, dealDate: '2025-01-05' }, actor);
    const historic = await orderFor(otherDay.id);
    assert.equal(historic.attribution?.adId, 'B');
    assert.equal((historic.attribution?.snapshot as { timeSource: string }).timeSource, 'DATE_ONLY');
    await assert.rejects(addDeal(customerId, { ...fields, dealDate: '2025-02-30T12:00' }, actor));
    await assert.rejects(addDeal(customerId, { ...fields, dealDate: '2099-02-01T12:00' }, actor), /未来/);
  } finally { await cleanup(); }
});
