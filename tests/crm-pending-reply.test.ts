import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { scope } from '../lib/auth';
import { deleteTestCustomers } from './identity-test-cleanup';
import { pendingReplies } from '../services/crm-pending-reply-service';
import { workRows, workSummary } from '../services/crm-work-service';
import { customerList, customerFilterForSnapshot } from '../services/customer-list-service';
import { inboxConversations } from '../services/inbox-service';
import { firstContactFocus } from '../services/sales-team-service';
import { recordChannelMessage } from '../services/crm-reply-service';
import { salesQueue } from '../services/bos-sales-service';

const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const prefs = { views: [], stars: [], dense: false };

test('pre-ledger replies agree across inbox, work queue, customer list and profile without a backfill', async t => {
  const marker = randomUUID();
  const seller = await db.user.create({ data: { name: marker, email: marker + '@example.test', role: 'SALES', passwordHash: 'test' } });
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN' } });
  t.after(async () => {
    await deleteTestCustomers({ where: { name: { startsWith: marker } } });
    await db.user.delete({ where: { id: seller.id } });
  });
  const customer = (label: string, ownerId: string, old = false) => db.customer.create({
    data: { name: marker + label, ownerId, stage: 'NEW', firstContactDueAt: at(-15), inquiryAt: old ? new Date('2026-09-15T00:00:00Z') : at(-90) },
  });
  const current = await customer('current', seller.id), legacy = await customer('legacy', seller.id, true);
  const other = await customer('private', admin.id);
  const first = at(-30);
  const message = (customerId: string, sentAt: Date, status = 'RECEIVED', account = 'first', countsReply: boolean | null = null) =>
    db.whatsAppMessage.create({ data: {
      customerId, sentAt, source: 'cloud_api', providerAccountId: account, waId: '1234', countsReply,
      direction: status === 'RECEIVED' ? 'INBOUND' : 'OUTBOUND', status, content: 'fixture', raw: '{}',
    } });
  await message(current.id, first);
  await message(current.id, at(-25));
  await message(current.id, at(-21), 'SENT', 'second');
  await message(current.id, at(-19), 'DELIVERED', 'first', false);
  await message(current.id, at(-17), 'FAILED');
  await message(current.id, at(-16), 'ENQUEUED');
  await message(legacy.id, at(-35));
  await message(other.id, at(-40));
  const authorized = scope(seller);
  const inbox = await inboxConversations(seller, { filter: 'awaiting' });
  assert.equal(inbox.conversations.length, 2);
  assert.ok(inbox.conversations.every(c => c.awaiting && !c.firstContactOverdue));
  assert.equal(inbox.pendingTotal, 0);
  assert.equal((await firstContactFocus(seller)).pending, 0);
  assert.equal((await salesQueue(seller, { queue: 'new' })).total, 0);
  assert.equal((await salesQueue(seller, { queue: 'waiting' })).total, 1);
  const all = await customerList(seller, { work: 'reply', group: 'all' });
  assert.deepEqual([all.total, all.summary.contact, all.summary.tasks, all.summary.todo], [2, 0, 2, 2]);
  const activePage = await customerList(seller, { work: 'reply' });
  assert.deepEqual(activePage.rows.map(c => c.id), [current.id]);
  assert.equal(activePage.otherTotal, 1, 'the old customer is linked from the current page');
  assert.deepEqual((await customerList(seller, { work: 'reply', group: 'legacy' })).rows.map(c => c.id), [legacy.id]);
  const snapshot = await customerFilterForSnapshot(seller, { work: 'reply', group: 'all' });
  assert.equal(await db.customer.count({ where: snapshot }), 2);
  const rows = await workRows(authorized, [current.id, other.id], new Date(+first + 30 * 60_000));
  assert.equal(rows.has(other.id), false);
  const w = rows.get(current.id)!;
  assert.deepEqual([w.reply, w.incoming, w.historicalIncoming, w.contact, w.timing?.actual], [1, 2, 2, false, 30]);
  assert.equal(w.since?.toISOString(), first.toISOString());
  assert.equal(await db.crmInbound.count({ where: { customerId: current.id } }), 0);
  await message(current.id, at(-1), 'READ');
  assert.equal((await workSummary(authorized, 'Asia/Shanghai', prefs)).reply, 1);
  assert.deepEqual((await inboxConversations(seller, { filter: 'awaiting' })).conversations.map(c => c.id), [legacy.id]);
});

test('per-message ledger wins and coexists with old conversations, without clearing unrelated rooms or follow-up tasks', async t => {
  const user = await db.user.findFirstOrThrow({ where: { role: 'ADMIN' } });
  const { id } = await db.customer.create({ data: { ownerId: user.id, name: randomUUID(), stage: 'QUOTED' } });
  t.after(() => deleteTestCustomers({ where: { id } }));
  const room = async (accountId: string) => {
    const contact = await db.whatsAppContact.create({
      data: { identityKey: randomUUID(), provider: 'cloud_api', peerId: '1234', accountId, customerId: id, status: 'MATCHED' },
    });
    return db.whatsAppConversation.create({ data: { identityKey: randomUUID(), contactId: contact.id, externalId: randomUUID() } });
  };
  const a = await room('A'), b = await room('B');
  const msg = (conversationId: string, back: number, outbound = false) => db.whatsAppMessage.create({
    data: { customerId: id, sentAt: at(back), conversationId, direction: outbound ? 'OUTBOUND' : 'INBOUND',
      status: outbound ? 'SENT' : 'RECEIVED', raw: '{}', content: 'fixture' },
  });
  const plan = await db.task.create({ data: { customerId: id, dueDate: at(-30), type: 'FOLLOW_UP', createdBy: user.id, title: 'preserve', description: '' } });
  await msg(a.id, -40);
  const tracked = await msg(b.id, -20);
  await db.crmInbound.create({ data: { messageId: tracked.id, customerId: id, conversationId: b.id, receivedAt: tracked.sentAt } });
  const sentB = await msg(b.id, -12, true);
  const pending = () => pendingReplies({ id }).then(items => items.get(id));
  assert.deepEqual((await pending())?.map(r => r.conversationId), [a.id, b.id]);
  assert.equal((await workSummary({ id }, 'Asia/Shanghai', prefs)).tasks, 3);
  await db.$transaction(tx => recordChannelMessage(tx, sentB));
  assert.equal((await db.customer.findUniqueOrThrow({ where: { id } })).firstContactAt?.toISOString(), sentB.sentAt.toISOString());
  assert.deepEqual((await pending())?.map(r => r.conversationId), [a.id]);
  const mixed = await msg(a.id, -10);
  await db.crmInbound.create({ data: { messageId: mixed.id, customerId: id, conversationId: a.id, receivedAt: mixed.sentAt } });
  const grouped = await pending();
  assert.deepEqual([grouped?.length, grouped?.[0].incoming, grouped?.[0].historical], [1, 2, 1]);
  const sentA = await msg(a.id, -1, true);
  assert.equal((await pending())?.[0].incoming, 1, 'a tracked message needs its own covering receipt');
  await db.$transaction(tx => recordChannelMessage(tx, sentA));
  assert.equal((await db.crmInbound.findUniqueOrThrow({ where: { messageId: mixed.id } })).answeredBy, sentA.id);
  assert.equal(await pending(), undefined);
  assert.equal((await workSummary({ id }, 'Asia/Shanghai', prefs)).tasks, 1);
  assert.equal((await db.customer.findUniqueOrThrow({ where: { id } })).stage, 'QUOTED');
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: plan.id } })).status, plan.status);
});
