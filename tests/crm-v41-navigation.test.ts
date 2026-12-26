import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { MAX_RETURN_AGE, salesItem, salesLocation, validatedLocation } from '../lib/sales-navigation';
import { approvedReturns } from '../services/crm-navigation-service';
import { createItemizedQuote, quoteBuilderData, quoteDetail, updateItemizedQuote } from '../services/itemized-quote-service';
import { orderDetail } from '../services/order-service';
import { updateMaterial } from '../services/sales-material-service';
import { deleteTestCustomers } from './identity-test-cleanup';

const url = (path: string) => new URL(path, 'https://crm.invalid');
const unique = () => randomUUID().replaceAll('-', '');
async function fixture(t: TestContext) {
  const [admin, sales] = await Promise.all(
    ['ADMIN', 'SALES'].map((role) => db.user.findFirstOrThrow({ where: { role, isActive: true } })),
  );
  const id = unique();
  t.after(async () => {
    await db.identityAudit.deleteMany({ where: { toCustomerId: id } });
    await db.quotationItem.deleteMany({ where: { quotation: { customerId: id } } });
    await db.quotation.deleteMany({ where: { customerId: id } });
    await deleteTestCustomers({ where: { id } });
  });
  await db.customer.create({ data: { id, name: 'Navigation ' + id, ownerId: sales.id } });
  return { admin, sales, id };
}
test('U03 X02: preserve non-sensitive filters only and reject stale or forged return links', () => {
  const now = Date.now();
  const row = salesLocation(
    url('/messages?customer=owner&conversation=old&filter=pending&q=secret&recipient=123&jwt=token#ignored'),
    203.9,
    now,
  )!;
  assert.deepEqual(row, { kind: 'chat', path: '/messages?customer=owner&conversation=old&filter=pending', at: now, top: 203 });
  assert.equal(salesLocation(url('/messages?q=secret')), null);
  assert.equal(salesLocation(url('/analytics/ads/reconcile')), null);
  assert.equal(
    salesLocation(url('/products?q=Y-601&lang=en&status=ACTIVE&category=sofas'))?.path,
    '/products?q=Y-601&lang=en&category=sofas&status=ACTIVE',
  );
  assert.equal(salesLocation(url('/products?q=123456789&lang=en'))?.path, '/products?lang=en');
  assert.deepEqual(salesItem(url('/products/quotes/new?customerId=abc')), { type: 'customer', id: 'abc' });
  assert.deepEqual(salesItem(url('/orders/detail/abc')), { type: 'order', id: 'abc' });
  assert.equal(salesItem(url('/products/quotes/new')), null);
  assert.equal(salesItem(url('/products/materials')), null);
  assert.equal(validatedLocation(row, now + MAX_RETURN_AGE), null);
  assert.equal(validatedLocation(row, now - 1), null);
  assert.deepEqual(validatedLocation(row, now + 1), row);
  for (const path of [
    '//example.org/messages',
    '/messages?customer=abc&q=secret',
    '/messages?customer=/../abc',
    '/x/../messages?customer=abc',
    '/messages?customer=abc&customer=def',
    'javascript:alert(0)',
  ]) {
    assert.equal(validatedLocation({ ...row, path }), null);
  }
});
test('X02: an ad return needs the same customer and account, stale WhatsApp links disappear after transfer', async (t) => {
  const { admin, sales, id } = await fixture(t);
  const adId = unique(),
    accountId = '3400899',
    archive = unique();
  const link = await db.customerLeadAttribution.create({
    data: { customerId: id, leadKey: unique(), adId, accountId, source: 'CTWA', status: 'MATCHED' },
  });
  await db.whatsAppMessage.create({
    data: {
      id: archive,
      customerId: id,
      direction: 'INBOUND',
      sentAt: new Date(),
      status: 'RECEIVED',
      content: 'test',
      raw: '{}',
    },
  });
  const ad = salesLocation(url('/analytics/ads/' + adId + '?accountId=act_' + accountId))!;
  const chat = salesLocation(url('/messages?customer=' + id + '&archive=' + archive))!;
  const input = { customerId: id, items: [ad, chat] };
  assert.deepEqual(await approvedReturns(admin, input), input.items);
  assert.deepEqual(await approvedReturns(sales, input), [chat]);
  for (const path of [
    '/messages?customer=' + id + '&conversation=invalid',
    '/messages?customer=other&archive=' + archive,
    '/analytics/ads/' + adId + '?accountId=555',
    '/analytics/ads/not-this-ad?accountId=' + accountId,
    '/messages?social=unlinked',
  ]) {
    assert.deepEqual(await approvedReturns(admin, { customerId: id, items: [salesLocation(url(path))] }), []);
  }
  await db.customerLeadAttribution.update({ where: { id: link.id }, data: { status: 'UNMATCHED' } });
  await db.customer.update({ where: { id }, data: { ownerId: admin.id } });
  assert.deepEqual(await approvedReturns(admin, input), [chat]);
  assert.deepEqual(await approvedReturns(sales, input), []);
});
test('X02 C08: simultaneous draft retries persist one original-currency quotation and no external actions', async (t) => {
  const { admin, sales, id } = await fixture(t);
  const payload = {
    customerId: id,
    requestId: randomUUID(),
    currency: 'USD',
    incoterm: 'FOB',
    quoteDate: '2026-12-26',
    validUntil: '2027-01-31',
    buyer: {},
    terms: {},
    items: [{ name: 'Inspection model', quantity: 50, unitPrice: 120.88 }],
  };
  const [a, b] = await Promise.all([createItemizedQuote(payload, sales), createItemizedQuote(payload, sales)]);
  assert.equal(a.id, b.id);
  assert.equal(await db.quotation.count({ where: { customerId: id } }), 1);
  const detail = await db.quotation.findUniqueOrThrow({ where: { id: a.id } });
  assert.equal(detail.status, 'DRAFT');
  assert.equal(detail.currency, 'USD');
  assert.equal(Number(detail.totalAmount), 6044);
  assert.equal(detail.sentAt, null);
  assert.equal(await db.whatsAppMessage.count({ where: { customerId: id } }), 0);
  assert.equal(await db.order.count({ where: { customerId: id } }), 0);
  assert.equal(await db.advertisingFeedback.count({ where: { customerId: id } }), 0);
  await assert.rejects(createItemizedQuote({ ...payload, remark: 'changed' }, sales), /已有草稿/);
  const builder = await quoteBuilderData(sales, { customerId: id });
  assert.equal(builder.customer?.id, id);
  assert.equal(builder.isAdmin, false);
  assert(builder.catalog.every((row) => !Object.hasOwn(row, 'costCny')));
  await assert.rejects(updateMaterial(sales, 'invalid', {}), (e) => (e as { status: number }).status === 403);
  const order = await db.order.create({
    data: {
      customerId: id,
      orderNo: unique(),
      currency: 'USD',
      sourceAmount: 6044,
      amountRMB: 42123,
      notes: '',
      createdBy: admin.id,
    },
  });
  assert.equal((await orderDetail(sales, order.id)).customer.id, id);
  await db.customer.update({ where: { id }, data: { ownerId: admin.id } });
  const inaccessible = (e: unknown) => (e as { status?: number }).status === 404;
  await assert.rejects(quoteDetail(sales, a.id), inaccessible);
  await assert.rejects(orderDetail(sales, order.id), inaccessible);
  await assert.rejects(
    updateItemizedQuote(a.id, { ...payload, expectedUpdatedAt: a.updatedAt.toISOString() }, sales),
    inaccessible,
  );
  await assert.rejects(createItemizedQuote(payload, sales), inaccessible);
  assert.equal((await quoteDetail(admin, a.id)).customer.id, id);
  assert.equal((await quoteBuilderData(sales, { customerId: id })).customer, null);
});
