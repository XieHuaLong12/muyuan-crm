import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { db } from '../lib/db';
import { salesQueue, queueFilters, todayWorkCounts } from '../services/bos-sales-service';
import { firstContactFocus, salesPerformance } from '../services/sales-team-service';
import { notificationFeed } from '../services/notification-service';
import { businessKey } from '../services/wa-business-service';
import { deleteTestCustomers } from './identity-test-cleanup';

test('撤回唯一来信后旧待首联与团队统计恢复，保留原收件证据且不影响另一会话', async (t) => {
  const marker = randomUUID(),
    now = new Date();
  const ago = (minutes: number) => new Date(+now - minutes * 60_000);
  const user = await db.user.create({
    data: { name: marker, email: marker + '@example.invalid', role: 'SALES', passwordHash: 'test' },
  });
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const { id } = await db.customer.create({
    data: {
      ownerId: user.id,
      name: marker,
      stage: 'NEW',
      inquiryAt: new Date('2026-11-11T00:00:00Z'),
      assignedAt: ago(85),
      firstContactDueAt: ago(60),
      lastInboundAt: ago(40),
    },
  });
  const sensitive = randomUUID(),
    key = businessKey('cloud_api', sensitive);
  t.after(async () => {
    await db.inboxBusinessPolicy.deleteMany({ where: { key } });
    await deleteTestCustomers({ where: { ownerId: user.id } });
    await db.user.delete({ where: { id: user.id } });
  });
  async function incoming(accountId: string, at: Date) {
    const contact = await db.whatsAppContact.create({
      data: {
        identityKey: randomUUID(),
        provider: 'cloud_api',
        peerId: marker,
        accountId,
        customerId: id,
        status: 'MATCHED',
      },
    });
    const room = await db.whatsAppConversation.create({
      data: { identityKey: randomUUID(), contactId: contact.id, externalId: randomUUID() },
    });
    const message = await db.whatsAppMessage.create({
      data: {
        customerId: id,
        conversationId: room.id,
        providerAccountId: accountId,
        source: 'cloud_api',
        direction: 'INBOUND',
        status: 'RECEIVED',
        messageType: 'TEXT',
        sentAt: at,
        content: 'test',
        raw: '{}',
      },
    });
    await db.crmInbound.create({
      data: { customerId: id, conversationId: room.id, messageId: message.id, receivedAt: at },
    });
    return message.id;
  }
  const assertQueues = async (first: number, waiting: number) => {
    const [fresh, awaiting, counts, focus, team] = await Promise.all([
      salesQueue(user, { queue: 'new' }, now),
      salesQueue(user, { queue: 'waiting' }, now),
      todayWorkCounts(user, now),
      firstContactFocus(user),
      salesPerformance(user, {}, now),
    ]);
    assert.equal(fresh.total, first);
    assert.equal(awaiting.total, waiting);
    assert.deepEqual(counts, { today: first + waiting, todayOverdue: first });
    assert.deepEqual(focus, { pending: first, overdue: first, pool: 0 });
    const feed = await notificationFeed(user);
    assert.equal(feed.counts.pendingFirstContact, focus.pending);
    assert.equal(feed.counts.overdueFirstContact, focus.overdue);
    assert.equal(feed.counts.today, counts.today);
    assert.equal(feed.counts.todayOverdue, counts.todayOverdue);
    assert.equal(team.pendingTotal, first);
    assert.equal(team.rows[0].pendingFirstContact, first);
    assert.equal(team.rows[0].overdueFirstContact, first);
    if (first) {
      assert.equal(fresh.customers[0].id, id);
      assert.doesNotMatch(fresh.customers[0].reasons.join(' '), /客户在等回复/);
      assert.match(fresh.customers[0].reasons.join(' '), /首联已超时/);
    }
  };
  const a = await incoming(randomUUID(), ago(40));
  await assertQueues(0, 1);
  await db.whatsAppMessage.update({ where: { id: a }, data: { status: 'REVOKED', content: '[已撤回]' } });
  await assertQueues(1, 0);
  const brief = queueFilters(now);
  assert.equal(await db.customer.count({ where: { AND: [{ id }, brief.new] } }), 1);
  assert.equal(await db.customer.count({ where: { AND: [{ id }, brief.waiting] } }), 0);
  const management = await salesPerformance(admin, {}, now);
  assert.equal(management.rows.find((r) => r.id === user.id)?.pendingFirstContact, 1);

  const b = await incoming(sensitive, ago(12));
  await assertQueues(0, 1);
  await db.inboxBusinessPolicy.create({
    data: {
      key,
      provider: 'cloud_api',
      accountId: sensitive,
      mode: 'REVOKED',
      alias: '',
      brand: '',
      updatedBy: admin.id,
    },
  });
  await assertQueues(0, 0); // Hidden is not withdrawn. Do not prompt an unsolicited first contact.
  await db.inboxBusinessPolicy.update({ where: { key }, data: { mode: 'READ_ONLY' } });
  await assertQueues(0, 1);
  await db.whatsAppMessage.update({ where: { id: b }, data: { messageType: 'DELETED' } });
  await assertQueues(1, 0);
  await db.whatsAppMessage.update({ where: { id: b }, data: { messageType: 'REVOKE' } });
  await assertQueues(1, 0);
  assert.equal(await db.crmInbound.count({ where: { customerId: id, answeredBy: null } }), 2);
  await db.customer.update({ where: { id }, data: { manualContactAt: ago(1) } });
  await assertQueues(0, 0);

  const imported = await db.customer.create({
    data: {
      ownerId: user.id,
      name: marker + '-legacy-date',
      stage: 'NEW',
      inquiryAt: new Date('2026-11-11T00:00:00Z'),
      lastInboundAt: ago(23),
    },
  });
  const legacy = await salesQueue(user, { queue: 'waiting' }, now);
  assert.deepEqual(
    legacy.customers.map((c) => c.id),
    [imported.id],
  );
  assert.match(legacy.customers[0].reasons.join(' '), /客户在等回复/);
  const oldMessage = (messageType: string) =>
    db.whatsAppMessage.create({
      data: {
        customerId: imported.id,
        sentAt: ago(23),
        direction: 'INBOUND',
        status: 'RECEIVED',
        source: 'cloud_api',
        waId: 'fixture',
        providerAccountId: randomUUID(),
        messageType,
        content: 'fixture',
        raw: '{}',
      },
    });
  const oldBriefCount = () => db.customer.count({ where: { AND: [{ id: imported.id }, brief.waiting] } });
  await oldMessage('REVOKE');
  assert.equal(await oldBriefCount(), 0);
  await oldMessage('TEXT');
  assert.equal(await oldBriefCount(), 1);
});
