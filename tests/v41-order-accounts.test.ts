import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { identityKey } from '../lib/contact-identity';
import { db } from '../lib/db';
import { adIdentityChain } from '../services/identity-chain-service';
import { adSource, frozenAdOwner } from '../services/ad-owner-service';
import { freezeOrderAttribution } from '../services/order-attribution-service';
import { adsAnalytics } from '../services/identity-analytics-service';
import { recordCtwaAttribution } from '../services/ctwa-attribution-service';
import { deleteTestCustomers } from './identity-test-cleanup';

test('V4.1 G02/G07/X15 · 账户别名只适用于数字标识，锁定冲突与缺失证据分开处理', () => {
  assert.equal(
    frozenAdOwner({ lastTouch: { adId: 'A', accountId: 'act_123' }, ad: { accountId: '123' } }, 'A'),
    '123',
  );
  assert.equal(frozenAdOwner({ lastTouch: { adId: 'A', accountId: 'act_other' } }, 'A'), 'act_other');
  assert.equal(frozenAdOwner({ lastTouch: { adId: 'A', accountId: '123' }, ad: { accountId: '456' } }, 'A'), '');
  assert.equal(frozenAdOwner({ lastTouch: { adId: 'A', accountId: '123' }, ad: { adId: 'B' } }, 'A'), '');
  assert.equal(frozenAdOwner({ lastTouch: { adId: 'A', accountId: 221 } }, 'A'), '');
  assert.equal(frozenAdOwner({ lastTouch: { adId: 'A' } }, 'A'), null);
});

test('V4.1 X14/X15 · 同一客户同号广告的账户、币种、素材与订单不串用，历史锁定不重写', async (t) => {
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const first = String(Date.now()),
    second = String(+first + 1);
  const adId = randomUUID(),
    day = '2023-04-11',
    at = new Date(day + 'T04:00:00Z');
  const { id: customerId } = await db.customer.create({
    data: { name: 'Scoped order fixture', ownerId: admin.id },
  });
  const old = process.env.META_AD_ACCOUNT_ID;
  t.after(async () => {
    if (old === undefined) delete process.env.META_AD_ACCOUNT_ID;
    else process.env.META_AD_ACCOUNT_ID = old;
    await deleteTestCustomers({ where: { id: customerId } });
    await db.adDimension.deleteMany({ where: { adId } });
    await db.adDailyMetric.deleteMany({ where: { adId } });
  });
  process.env.META_AD_ACCOUNT_ID = first;
  const click = (type = 'ad') =>
    db.$transaction((tx) =>
      recordCtwaAttribution(tx, {
        provider: 'gupshup',
        accountId: 'business-phone',
        messageId: randomUUID(),
        customerId,
        phoneRaw: '',
        phoneE164: null,
        at,
        referral: { source_type: type, source_id: adId, ctwa_clid: 'do-not-serialize' },
        status: 'MATCHED',
      }),
    );
  const absent = await click();
  assert.deepEqual([absent.adId, absent.accountId], [adId, null]);
  await db.adDailyMetric.create({
    data: { accountId: 'act_' + second, adId, metricDate: new Date(day), grain: 'AD', currency: 'USD', spend: 30 },
  });
  assert.equal((await click()).accountId, second, '唯一事实归属优先于默认环境配置');
  const dimension = (accountId: string, syncedAt: Date) =>
    db.adDimension.create({
      data: {
        adId,
        accountId,
        adName: accountId,
        adsetName: accountId,
        adsetId: accountId,
        campaignName: 'C',
        campaignId: accountId,
        syncedAt,
      },
    });
  await dimension(first, at);
  assert.deepEqual(await adSource(db, adId), { accountId: null, dimension: null }, '广告目录和日明细冲突');
  await dimension(second, new Date(+at + 1000));
  await db.adDailyMetric.create({
    data: { accountId: first, adId, metricDate: new Date(day), grain: 'AD', currency: 'EUR', spend: 10 },
  });
  const ambiguous = await click();
  assert.deepEqual([ambiguous.adId, ambiguous.accountId, ambiguous.campaignId], [adId, null, null]);
  const post = await click('post');
  assert.deepEqual([post.adId, post.accountId], [null, null]);
  const event = async (accountId: string, n: number) => {
    const occurredAt = new Date(+at + n * 60000);
    const { leadKey } = await db.customerLeadAttribution.create({
      data: {
        leadKey: randomUUID(),
        adId,
        customerId,
        status: 'MATCHED',
        accountId,
        source: 'WEBHOOK',
        occurredAt,
      },
    });
    const order = await db.order.create({
      data: {
        orderNo: randomUUID(),
        customerId,
        orderDate: occurredAt,
        amountRMB: 100,
        currency: n === 1 ? 'EUR' : 'USD',
        notes: '',
        createdBy: admin.id,
      },
    });
    const lock = await db.$transaction((tx) => freezeOrderAttribution(tx, order.id, customerId, occurredAt));
    assert.equal(lock.lastLeadKey, leadKey);
    return { order, lock, leadKey };
  };
  const a = await event('act_' + first, 1),
    b = await event(second, 2);
  assert.equal(a.lock.campaignId, first);
  assert.equal(b.lock.campaignId, second);
  assert.equal(frozenAdOwner(a.lock.snapshot, adId), first);
  const additional = async (snapshot: object, status = 'PENDING_PAYMENT') =>
    db.order.create({
      data: {
        orderNo: randomUUID(),
        customerId,
        orderDate: new Date(+at + 360000),
        amountRMB: 1,
        notes: '',
        createdBy: admin.id,
        status,
        attribution: { create: { adId, status: 'ATTRIBUTED', lastLeadKey: a.leadKey, snapshot } },
      },
    });
  await additional({ lastTouch: { adId } });
  await additional({ lastTouch: { adId, accountId: first }, ad: { adId, accountId: second } });
  await additional({ lastTouch: { adId, accountId: first } }, 'CANCELLED');
  const query = { adId, from: day, to: day, preset: 'custom', group: 'account' };
  for (const [accountId, entry, currency] of [
    [first, a, 'EUR'],
    [second, b, 'USD'],
  ] as const) {
    const scoped = { ...query, accountId: 'act_' + accountId };
    const trace = await adIdentityChain(scoped, admin);
    assert.ok(trace.total > 0);
    for (const lead of trace.leads)
      assert.deepEqual(
        lead.customer?.orders.map((o) => o.id),
        [entry.order.id],
      );
    assert.doesNotMatch(JSON.stringify(trace), /do-not-serialize|phoneAtOrder/);
    const report = (await adsAnalytics(scoped, admin)).breakdown;
    assert.deepEqual(
      report.rows.flatMap((r) => r.orderIds),
      [entry.order.id],
    );
    assert.deepEqual(
      report.rows.filter((r) => r.customers).map((r) => r.currency),
      [currency],
    );
  }
  const all = await adIdentityChain({ adId }, admin);
  assert.deepEqual(
    all.leads.find((l) => l.leadKey === a.leadKey)?.customer?.orders.map((o) => o.id),
    [a.order.id],
  );
  assert.deepEqual(all.leads.find((l) => l.id === ambiguous.id)?.customer?.orders, []);
  assert.equal((await adIdentityChain({ adId }, { ...admin, role: 'SALES', id: 'unrelated' })).total, 0);
  const grouped = (await adsAnalytics(query, admin)).breakdown;
  assert.deepEqual(
    grouped.rows.filter((r) => r.id === first && r.currency === 'EUR').map((r) => r.orderIds),
    [[a.order.id]],
  );
  assert.deepEqual(
    grouped.rows.filter((r) => r.id === second && r.currency === 'USD').map((r) => r.orderIds),
    [[b.order.id]],
  );
  assert.equal(grouped.rows.find((r) => r.id === 'UNATTRIBUTED')?.orders, 2);
  for (let i = 0; i < 50; i++) await additional({ lastTouch: { adId, accountId: second } });
  const recent = await adIdentityChain({ adId, accountId: first }, admin);
  assert.deepEqual(
    recent.leads[0].customer?.orders.map((o) => o.id),
    [a.order.id],
    '在账户内取最近 50 条',
  );
  assert.equal((await adIdentityChain({ adId, accountId: second }, admin)).leads[0].customer?.orders.length, 50);
  await db.adDimension.deleteMany({ where: { adId, accountId: first } });
  assert.deepEqual(await freezeOrderAttribution(db, a.order.id, customerId, new Date()), a.lock);
});

test('V4.1 G02/X05 · 广告点击必须打开收到原消息的业务号，撤回、串号、撤权后不能改选另一个待回复号码', async (t) => {
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const { id: customerId } = await db.customer.create({ data: { name: 'Test CTWA rooms', ownerId: admin.id } });
  const adId = randomUUID(),
    source = 'cloud_api',
    messageId = randomUUID(),
    providerAccountId = randomUUID();
  const accounts = [providerAccountId, randomUUID()];
  t.after(async () => {
    await db.inboxBusinessPolicy.deleteMany({ where: { provider: source, accountId: { in: accounts } } });
    await deleteTestCustomers({ where: { id: customerId } });
  });
  const at = new Date();
  const rooms = [];
  for (const [i, accountId] of accounts.entries()) {
    const room = await db.whatsAppConversation.create({
      data: {
        identityKey: identityKey('room', accountId),
        externalId: randomUUID(),
        lastMessageAt: new Date(+at + i * 3000),
        contact: {
          create: {
            customerId,
            status: 'MATCHED',
            provider: source,
            accountId,
            peerId: customerId,
            identityKey: identityKey('peer', accountId),
          },
        },
      },
    });
    rooms.push(room.id);
    await db.whatsAppMessage.create({
      data: {
        customerId,
        conversationId: room.id,
        providerAccountId: accountId,
        source,
        sourceMessageId: messageId,
        direction: 'INBOUND',
        status: 'RECEIVED',
        sentAt: new Date(+at + i * 3000),
        content: 'original private text',
        raw: '{}',
      },
    });
  }
  const lead = await recordCtwaAttribution(db, {
    provider: source,
    accountId: providerAccountId,
    messageId,
    customerId,
    phoneRaw: '',
    phoneE164: null,
    at,
    referral: { source_type: 'ad', source_id: adId, ctwa_clid: 'secret-click' },
    status: 'MATCHED',
  });
  const read = async () => await adIdentityChain({ adId }, admin);
  const trace = await read();
  assert.equal(trace.leads[0].conversationId, rooms[0]);
  assert.doesNotMatch(JSON.stringify(trace), /secret-click|original private text/);
  const where = { customerId, conversationId: rooms[0] };
  await db.whatsAppMessage.updateMany({ where, data: { providerAccountId: accounts[1] } });
  assert.equal((await read()).leads[0]?.conversationId ?? null, null);
  await db.whatsAppMessage.updateMany({ where, data: { providerAccountId, status: 'REVOKED' } });
  assert.equal((await read()).total, 0);
  await db.whatsAppMessage.updateMany({ where, data: { status: 'RECEIVED' } });
  assert.equal((await read()).leads[0].conversationId, rooms[0]);
  await db.inboxBusinessPolicy.create({
    data: {
      key: identityKey('policy', providerAccountId),
      provider: source,
      accountId: providerAccountId,
      brand: 'Fixture',
      alias: 'Blocked',
      mode: 'REVOKED',
      updatedBy: admin.id,
    },
  });
  assert.equal((await read()).total, 0);
  assert.equal(
    (await db.customerLeadAttribution.findUniqueOrThrow({ where: { id: lead.id } })).customerId,
    customerId,
  );
});
