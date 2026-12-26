import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { hashPassword, type Actor } from '../lib/auth';
import { notificationFeed } from '../services/notification-service';
import { unifiedRooms } from '../services/inbox-rooms-service';
import { deleteTestCustomers } from './identity-test-cleanup';

test('M01 角标与有权查看的未读会话一致，个人新来信提醒仍限负责人，查看与转交各自生效', async () => {
  const key = 'badge-' + randomUUID();
  const select = { id: true, name: true, email: true, role: true };
  const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@example.com' }, select });
  const sales = await db.user.create({
    data: { name: key, email: key + '@example.com', role: 'SALES', passwordHash: hashPassword(randomUUID()) },
    select,
  });
  const snapshot = async (actor: Actor, expected: number) => {
    const inbox = await unifiedRooms(actor, {});
    const unread = await unifiedRooms(actor, { status: 'UNREAD' });
    const feed = await notificationFeed(actor);
    assert.equal(inbox.counts.unread, expected);
    assert.equal(unread.counts.total, expected, actor.role + ' 筛选的会话数');
    assert.equal(feed.counts.unreadConversations, expected, actor.role + ' 角标');
    return feed.items
      .filter((item) => item.kind === 'NEW_MESSAGE' && item.body.includes(key))
      .map((m) => m.body)
      .sort();
  };
  try {
    const baseline = (await unifiedRooms(admin, {})).counts.unread;
    const create = async (ownerId: string) =>
      db.customer.create({ data: { name: key, sourceDetail: key, ownerId }, select: { id: true } });
    const direct = await create(admin.id);
    const team = await create(sales.id);
    const at = Date.now() - 10000;
    await db.whatsAppMessage.createMany({
      data: [direct.id, team.id, team.id].map((customerId, i) => ({
        customerId,
        sentAt: new Date(at + i * 500),
        direction: 'INBOUND',
        status: 'RECEIVED',
        source: 'cloud_api',
        content: key + i,
        raw: '{}',
      })),
    });
    assert.deepEqual(await snapshot(admin, baseline + 2), [key + '0']);
    assert.deepEqual(await snapshot(sales, 1), [key + '2']);
    await db.whatsAppReadState.create({ data: { customerId: team.id, userId: admin.id, readAt: new Date() } });
    assert.deepEqual(await snapshot(admin, baseline + 1), [key + '0']);
    assert.deepEqual(await snapshot(sales, 1), [key + '2']);
    await db.customer.update({ where: { id: team.id }, data: { ownerId: admin.id } });
    assert.deepEqual(await snapshot(sales, 0), []);
    assert.deepEqual(await snapshot(admin, baseline + 1), [key + '0']);
  } finally {
    await deleteTestCustomers({ where: { sourceDetail: key } });
    await db.user.delete({ where: { id: sales.id } });
  }
});
