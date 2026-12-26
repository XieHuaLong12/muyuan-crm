import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { hashPassword, type Actor } from '../lib/auth';
import { notificationFeed } from '../services/notification-service';
import { inboxThread } from '../services/inbox-service';
import { identityKey } from '../lib/contact-identity';
import { businessKey } from '../services/wa-business-service';
import { inboxUnreadSnapshot, unifiedRooms } from '../services/inbox-rooms-service';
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

test('M01 角标保留无回执会话的回复判定，混合回执时只计一次，撤权后不再计数', async () => {
  const admin = await db.user.findUniqueOrThrow({
    where: { email: 'admin@example.com' },
    select: { id: true, email: true, name: true, role: true },
  });
  const prefix = randomUUID();
  const asset = businessKey('cloud_api', prefix);
  const before = (await inboxUnreadSnapshot(admin)).total;
  const customer = await db.customer.create({ data: { name: prefix, ownerId: admin.id } });
  try {
    const key = identityKey(prefix, customer.id);
    const contact = await db.whatsAppContact.create({
      data: {
        identityKey: key,
        provider: 'cloud_api',
        accountId: prefix,
        peerId: prefix,
        customerId: customer.id,
        status: 'MANUAL',
      },
    });
    const room = await db.whatsAppConversation.create({
      data: { identityKey: key, contactId: contact.id, externalId: key },
    });
    const check = async (newest?: string) => {
      const badge = await inboxUnreadSnapshot(admin);
      const list = await unifiedRooms(admin, { platform: 'WHATSAPP', q: prefix, status: 'UNREAD' });
      const expected = newest ? 1 : 0;
      assert.equal(list.counts.total, expected);
      assert.equal(badge.total, before + expected);
      const here = badge.personal.filter((x) => x.customerId === customer.id);
      assert.equal(here.length, expected);
      if (newest) assert.ok(here[0].newest?.endsWith('|' + newest));
    };
    const at = Date.now() - 60000;
    const add = async (i: number, inbound: boolean, status: string) =>
      db.whatsAppMessage.create({
        data: {
          customerId: customer.id,
          conversationId: room.id,
          source: 'cloud_api',
          providerAccountId: prefix,
          direction: inbound ? 'INBOUND' : 'OUTBOUND',
          status,
          sentAt: new Date(at + i * 1000),
          content: prefix + '-' + i,
          raw: '{}',
        },
      });
    const legacy = await add(1, true, 'RECEIVED');
    await add(2, false, 'FAILED');
    await check(legacy.id);
    await add(3, false, 'SENT');
    await check();
    const tracked = await add(4, true, 'RECEIVED');
    await db.crmInbound.create({
      data: {
        messageId: tracked.id,
        customerId: customer.id,
        conversationId: room.id,
        receivedAt: tracked.sentAt,
      },
    });
    const late = await add(5, false, 'DELIVERED');
    await check(tracked.id);
    await db.crmInbound.update({ where: { messageId: tracked.id }, data: { answeredBy: late.id } });
    await check();
    const fresh = await add(6, true, 'RECEIVED');
    await check(fresh.id);
    await db.inboxBusinessPolicy.create({
      data: {
        key: asset,
        provider: 'cloud_api',
        accountId: prefix,
        mode: 'REVOKED',
        brand: 'local',
        alias: 'local',
        updatedBy: admin.id,
      },
    });
    await check();
  } finally {
    await db.inboxBusinessPolicy.deleteMany({ where: { key: asset } });
    await deleteTestCustomers({ where: { id: customer.id } });
  }
});

test('M01 U04 历史来信深链按同号规范到唯一列表行并显示脱敏账号，不绑定发送权限', async () => {
  const admin = await db.user.findUniqueOrThrow({
    where: { email: 'admin@example.com' },
    select: { id: true, email: true, name: true, role: true },
  });
  const key = randomUUID();
  const customer = await db.customer.create({ data: { ownerId: admin.id, name: key } });
  try {
    const add = (i: number, business: string) =>
      db.whatsAppMessage.create({
        data: {
          id: key + '-' + i,
          customerId: customer.id,
          source: 'cloud_api',
          providerAccountId: business,
          waId: key,
          content: key + '-' + i,
          direction: 'INBOUND',
          status: 'RECEIVED',
          sentAt: new Date(Date.now() - 60000 + i * 1000),
          raw: '{}',
        },
      });
    const first = await add(1, key + '9001');
    const other = await add(2, key + '9002');
    const latest = await add(3, key + '9001');
    const rooms = await unifiedRooms(admin, { q: key, platform: 'WHATSAPP' });
    assert.equal(rooms.items.length, 2);
    for (const archive of [undefined, latest.id, first.id, other.id]) {
      const response = await inboxThread(admin, { customerId: customer.id, archive, focus: '1' });
      const anchor = archive === other.id ? other.id : first.id;
      assert.equal(response.archive, anchor);
      assert.equal(response.activeRoom, undefined);
      const item = rooms.items.find((r) => r.id === anchor);
      assert.ok(item);
      assert.equal(response.sending.alias, item.assetName);
      assert.ok(response.sending.alias.endsWith(archive === other.id ? '9002' : '9001'));
      assert.ok(!response.sending.alias.includes(key));
      assert.equal(response.sending.businessKey, null);
      assert.equal(response.sending.configured, false);
      assert.equal(response.sending.templates, false);
      assert.deepEqual(
        response.messages.map((m) => m.id),
        archive === other.id ? [other.id] : [first.id, latest.id],
      );
    }
  } finally {
    await deleteTestCustomers({ where: { id: customer.id } });
  }
});
