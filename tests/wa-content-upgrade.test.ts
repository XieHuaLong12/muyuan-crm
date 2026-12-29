import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { applyInboundHistory, inboundPreview, savedInbound } from '../services/wa-inbound-history';
import { openSecret } from '../lib/secret';
import { db } from '../lib/db';
import { waChangeKey, waRoomKey } from '../services/wa-message-events';
import { ingestWhatsAppWebhook } from '../services/whatsapp-webhook-service';
import { deleteTestCustomers } from './identity-test-cleanup';

test('Gupshup v3 同一条广告首信先报 131060 再到正文，只补一次，乱序和撤回不会覆盖内容', async (t) => {
  const url = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  assert.ok(['localhost', '127.0.0.1', 'mysql'].includes(url.hostname) && url.pathname.endsWith('_test'));
  const account = '+19195550174', phone = '+614' + randomInt(10000000, 100000000);
  const env = { GUPSHUP_SOURCE_NUMBER: account, GUPSHUP_APP_ID: randomUUID(), GUPSHUP_APP_NAME: 'QA_UPGRADE' };
  const original = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const { id: customerId } = await db.customer.create({
    data: { ownerId: admin.id, name: 'QA content upgrade', phone, phoneE164: phone, whatsapp: phone, waId: phone.slice(1) },
  });
  const id = 'wamid.' + randomUUID(), reversed = 'wamid.' + randomUUID(), revoked = 'wamid.' + randomUUID();
  const at = Math.floor(Date.now() / 1000) - 120;
  const jobIds = [waChangeKey({ source: 'gupshup', accountId: account, phone, id: revoked, direction: 'INBOUND' })];
  t.after(async () => {
    await db.syncJob.deleteMany({ where: { OR: [
      { id: { in: jobIds } },
      { provider: 'GUPSHUP', jobType: 'WEBHOOK', detail: { path: '$.providerAccountId', equals: account } },
    ] } });
    await db.identityAudit.deleteMany({ where: { entityId: customerId } });
    await db.task.deleteMany({ where: { customerId } });
    await deleteTestCustomers({ where: { id: customerId } });
  });

  const envelope = (key: string, part: object, offset = 0) => ({
    object: 'whatsapp_business_account', gs_app_id: env.GUPSHUP_APP_ID,
    entry: [{ changes: [{ field: 'messages', value: {
      metadata: { display_phone_number: account, phone_number_id: 'fixture-number' },
      messages: [{ id: key, from: phone.slice(1), timestamp: String(at + offset), ...part }],
    } }] }],
  });
  const send = (key: string, part: object, offset = 0) => ingestWhatsAppWebhook(envelope(key, part, offset));
  const load = (key: string) => db.whatsAppMessage.findUniqueOrThrow({
    where: { waMessageId: key },
    include: { inboundItem: true, conversation: { select: { lastCustomerMessageAt: true } } },
  });
  const placeholder = { type: 'unsupported', unsupported: { type: 'unknown' }, errors: [{ code: 131060 }] };
  const referral = { source_type: 'ad', source_id: randomUUID(), body: 'Ad copy only' };
  const actual = { type: 'text', text: { body: 'Hello! I filled in your form.\nPlease quote 20 mattresses.' }, referral };

  assert.equal((await send(id, placeholder)).matchedCustomers, 1);
  const before = await load(id);
  assert.ok(before.inboundItem && before.conversationId);
  jobIds.push(waRoomKey(before.conversationId));
  assert.equal(before.customerId, customerId);
  assert.equal(before.messageType, 'UNSUPPORTED');
  assert.equal(before.conversation?.lastCustomerMessageAt?.getTime(), at * 1000);
  const deliveries = await Promise.all([send(id, actual), send(id, actual)]);
  for (const result of deliveries) {
    assert.equal(result.createdCustomers, 0);
    assert.deepEqual(result.messageCustomerIds, [], '补全不能再次触发新消息处理');
  }
  assert.equal((await send(id, actual)).duplicateMessages, 1);
  const after = await load(id);
  assert.equal(after.messageType, 'TEXT');
  assert.equal(after.content, actual.text.body);
  assert.equal(after.id, before.id);
  assert.equal(after.direction, 'INBOUND');
  assert.deepEqual(after.sentAt, before.sentAt);
  assert.deepEqual(after.conversation, before.conversation);
  assert.deepEqual(after.inboundItem, before.inboundItem);
  assert.equal(await db.whatsAppMessage.count({ where: { customerId } }), 1);
  assert.equal(await db.customerLeadAttribution.count({ where: { customerId, source: 'CTWA', adId: referral.source_id } }), 1);

  await send(reversed, { type: 'text', text: { body: 'Received first' } }, 1);
  await send(reversed, placeholder, 1);
  assert.equal((await load(reversed)).content, 'Received first');
  await send(revoked, placeholder, 2);
  await send(randomUUID(), { type: 'revoke', revoke: { original_message_id: revoked } }, 3);
  await send(revoked, actual, 2);
  const deleted = await load(revoked);
  assert.equal(deleted.messageType, 'DELETED');
  assert.equal(deleted.raw, '{}');
  assert.equal(await db.whatsAppMessage.count({ where: { customerId } }), 3);


  const history = 'wamid.' + randomUUID();
  await send(history, placeholder, 4);
  const target = await load(history);
  const detail = { kind: 'WHATSAPP', providerAccountId: account, app: env.GUPSHUP_APP_NAME,
    payload: envelope(history, actual, 4) };
  const receipt = await db.syncJob.create({ data: {
    jobType: 'WEBHOOK_INBOX', provider: 'GUPSHUP', status: 'OK', detail,
  } });
  jobIds.push(receipt.id);
  assert.equal(savedInbound({ ...detail, app: 'wrong-app' }).length, 0);
  assert.equal(savedInbound({ ...detail, providerAccountId: '+19195550175' }).length, 0);
  assert.equal(savedInbound({ ...detail, payload: envelope(history, { type: 'text', referral }) }).length, 0);
  await assert.rejects(inboundPreview({ ...admin, role: 'SALES' }), /管理员/);
  const preview = await inboundPreview(admin);
  assert.equal(preview.available, 1);
  assert.equal(JSON.stringify(preview).includes(phone.slice(1)), false);
  assert.equal((await load(history)).messageType, 'UNSUPPORTED');
  await assert.rejects(applyInboundHistory(admin, '0'.repeat(64)), /变化/);
  const result = await applyInboundHistory(admin, preview.proof);
  assert.deepEqual(result, { restored: 1, skipped: 0 });
  assert.equal((await load(history)).content, actual.text.body);
  assert.deepEqual((await load(history)).inboundItem, target.inboundItem);
  const backup = await db.syncJob.findFirstOrThrow({ where: { provider: 'WA_RECOVERY',
    jobType: 'INBOUND_BACKUP', detail: { path: '$.targetId', equals: target.id } } });
  jobIds.push(backup.id);
  assert.equal(JSON.parse(openSecret((backup.detail as {before: string}).before)).raw, target.raw);
  assert.equal((await inboundPreview(admin)).available, 0);
  await assert.rejects(applyInboundHistory(admin, preview.proof), /变化/);
});
