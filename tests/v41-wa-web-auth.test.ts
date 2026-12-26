import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { NextRequest } from 'next/server';
import { db } from '../lib/db';
import { lockIdentity } from '../services/contact-identity-service';
import { businessKey, changeWaBusiness, waBusinesses } from '../services/wa-business-service';
import {
  authSyncToken,
  createSyncToken,
  previewWebSync,
  revokeSyncToken,
  syncState,
  syncWebMessages,
} from '../services/whatsapp-web-sync-service';
import { POST as preview } from '../app/api/whatsapp/web-sync/preview/route';
import { POST as sync } from '../app/api/whatsapp/web-sync/sync/route';

const phone = () => '+614' + String(randomInt(100_000_000)).padStart(8, '0');
const status = (code: number) => (e: unknown) => (e as { status?: number }).status === code;
const bearer = (token: string) => 'Bearer ' + token;
const payload = (accountPhone: string, text: string) => ({
  accountPhone,
  messages: [
    {
      sourceMessageId: randomUUID(),
      conversationId: randomUUID(),
      peerPhone: phone(),
      peerName: 'Isolated',
      direction: 'inbound',
      sentAt: new Date().toISOString(),
      text,
      attachments: [],
    },
  ],
});
const request = (token: string, body: unknown) =>
  new NextRequest('http://localhost/api/whatsapp/web-sync/sync', {
    method: 'POST',
    headers: {
      origin: 'chrome-extension://' + 'a'.repeat(32),
      'content-type': 'application/json',
      authorization: bearer(token),
    },
    body: JSON.stringify(body),
  });

async function setup(t: TestContext) {
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const user = await db.user.create({
    data: { role: 'SALES', name: 'Web visibility', passwordHash: 'test', email: randomUUID() + '@example.invalid' },
  });
  const accountPhone = phone(),
    other = phone(),
    accounts = [accountPhone, other];
  const key = businessKey('whatsapp_web', accountPhone);
  const device = (account = accountPhone, actor = user) =>
    createSyncToken({ accountPhone: account, label: 'Device ' + account }, actor);
  const mode = (version: number, mode: string) =>
    changeWaBusiness(admin, { key, mode, version, confirmed: true, brand: '', alias: '' });
  t.after(async () => {
    const source = { provider: 'whatsapp_web', accountId: { in: accounts } };
    await db.whatsAppUnmatchedMessage.deleteMany({ where: { userId: user.id } });
    await db.whatsAppMessage.deleteMany({ where: { source: 'whatsapp_web', providerAccountId: { in: accounts } } });
    await db.whatsAppConversation.deleteMany({ where: { contact: source } });
    await db.whatsAppContact.deleteMany({ where: source });
    await db.whatsAppSyncRun.deleteMany({ where: { userId: user.id } });
    await db.whatsAppSyncToken.deleteMany({ where: { accountPhone: { in: accounts } } });
    await db.syncJob.deleteMany({ where: { actorId: user.id } });
    await db.inboxOperation.deleteMany({ where: { assetId: key } });
    await db.inboxBusinessPolicy.deleteMany({ where: { key } });
    await db.user.delete({ where: { id: user.id } });
  });
  return { admin, user, accountPhone, other, key, device, mode };
}

test('停用 Web 业务号同时撤销各用户设备并隐藏记录和待认领原文，其他号码继续读取', async (t) => {
  const { admin, user, accountPhone, other, key, device, mode } = await setup(t);
  const a = await device(),
    b = await device(accountPhone, admin),
    c = await device(other);
  const before = (await waBusinesses(admin)).find((row) => row.key === key);
  assert.equal(before?.version, 0, '尚无关联客户的设备仍须可由管理员停用');
  await mode(0, 'READ_ONLY');
  const raw = payload(accountPhone, '待认领的原文甲'),
    otherRaw = payload(other, '另一号码乙');
  assert.equal((await preview(request(a.token, raw))).status, 200);
  assert.equal((await sync(request(a.token, raw))).status, 200);
  assert.equal((await sync(request(c.token, otherRaw))).status, 200);
  const initial = await syncState(user);
  assert.equal(initial.unmatchedTotal, 2);
  const item = initial.unmatched.find((item) => item.content === '待认领的原文甲');
  assert.ok(item);
  // A pre-conversation import may retain only the account phone.
  await db.whatsAppUnmatchedMessage.update({ where: { id: item.id }, data: { canonicalConversationId: null } });
  await mode(1, 'REVOKED');
  for (const stale of [a, b]) {
    const stored = await db.whatsAppSyncToken.findUniqueOrThrow({ where: { id: stale.device.id } });
    assert.ok(stored.revokedAt);
    await assert.rejects(authSyncToken(bearer(stale.token)), status(401));
  }
  await assert.rejects(createSyncToken({ label: 'legacy', accountPhone: '00' + accountPhone.slice(1) }, user), status(403));
  assert.equal((await preview(request(a.token, raw))).status, 401);
  assert.equal((await sync(request(a.token, raw))).status, 401);
  await assert.rejects(previewWebSync(raw, user, accountPhone), status(403));
  await assert.rejects(syncWebMessages(raw, user, accountPhone), status(403));
  const remaining = await syncState(user);
  assert.equal(remaining.unmatchedTotal, 1);
  assert.deepEqual(
    remaining.unmatched.map((i) => i.content),
    ['另一号码乙'],
  );
  assert.deepEqual(
    remaining.tokens.map((row) => row.id),
    [c.device.id],
  );
  assert.deepEqual(
    remaining.runs.map((row) => row.accountPhone),
    [other],
  );
  assert.equal(JSON.stringify(remaining).includes(accountPhone), false);
  assert.equal((await preview(request(c.token, otherRaw))).status, 200);
  assert.equal(await db.whatsAppUnmatchedMessage.count({ where: { id: item.id } }), 1, '停用不删除原始证据');
  assert.equal(await db.inboxOperation.count({ where: { assetId: key, action: 'ACCOUNT_POLICY' } }), 2);
});

test('升级前未清理的令牌无法穿过停用或恢复，重新授权后只允许使用新设备', async (t) => {
  const { user, accountPhone, key, device, mode } = await setup(t);
  const old = await device();
  const raw = payload(accountPhone, '不应写入旧令牌数据');
  // Reproduce an older database where a policy was already in place before device cleanup.
  await db.inboxBusinessPolicy.create({
    data: { key, provider: 'whatsapp_web', accountId: accountPhone, mode: 'REVOKED', alias: '', brand: '', updatedBy: user.id },
  });
  await assert.rejects(authSyncToken(bearer(old.token)), status(403));
  assert.equal((await db.whatsAppSyncToken.findUniqueOrThrow({ where: { id: old.device.id } })).lastUsedAt, null);
  assert.deepEqual((await syncState(user)).tokens, []);
  await mode(1, 'NORMAL');
  await assert.rejects(authSyncToken(bearer(old.token)), status(401));
  await assert.rejects(previewWebSync(raw, user, accountPhone, old.device.id), status(401));
  await assert.rejects(syncWebMessages(raw, user, accountPhone, old.device.id), status(401));
  const fresh = await device();
  assert.equal((await sync(request(fresh.token, raw))).status, 200);
  assert.equal((await syncState(user)).unmatchedTotal, 1);
  assert.equal((await syncWebMessages(raw, user, accountPhone, fresh.device.id)).skipped, 1);
  await revokeSyncToken(fresh.device.id, user);
  await assert.rejects(syncWebMessages(raw, user, accountPhone, fresh.device.id), status(401));
});

test('Web 批次鉴权后等待身份锁，撤销设备必须在逐条入库事务内生效', async (t) => {
  const { user, accountPhone, device } = await setup(t);
  const issued = await device();
  const { device: accepted } = await authSyncToken(bearer(issued.token));
  const raw = payload(accountPhone, '会话锁等待期间撤销');
  let outcome: Promise<void> | undefined;
  await db.$transaction(
    async (tx) => {
      await lockIdentity(tx);
      outcome = assert.rejects(syncWebMessages(raw, user, accountPhone, accepted.id), status(401));
      // The batch has passed its first access check and created the local import job.
      for (let i = 0; i < 100; i++) {
        if (await db.syncJob.count({ where: { actorId: user.id, status: 'RUNNING', jobType: 'LOCAL_BRIDGE' } })) break;
        await delay(15);
      }
      assert.equal(await tx.syncJob.count({ where: { actorId: user.id, status: 'RUNNING', jobType: 'LOCAL_BRIDGE' } }), 1);
      await tx.whatsAppSyncToken.update({ where: { id: accepted.id }, data: { revokedAt: new Date() } });
    },
    { timeout: 10_000 },
  );
  await outcome;
  const job = await db.syncJob.findFirstOrThrow({ where: { actorId: user.id, jobType: 'LOCAL_BRIDGE' } });
  assert.equal(job.error, 'WEB_SYNC_ACCESS_LOST');
  assert.equal(job.succeeded, 0);
  assert.equal(await db.whatsAppContact.count({ where: { provider: 'whatsapp_web', accountId: accountPhone } }), 0);
  assert.equal(await db.whatsAppUnmatchedMessage.count({ where: { userId: user.id } }), 0);
  assert.equal(await db.whatsAppMessage.count({ where: { source: 'whatsapp_web', providerAccountId: accountPhone } }), 0);
});

test('停用写审计失败会整体回滚，旧设备仅在原用户仍有权限时可用', async (t) => {
  const { key, user, accountPhone, device, mode } = await setup(t);
  const issued = await device();
  // A conflicting audit sequence forces the last write of the transaction to fail.
  await db.inboxOperation.create({
    data: {
      key: businessKey(key, '1'),
      userId: user.id,
      assetId: key,
      threadId: key,
      action: 'ACCOUNT_POLICY',
      audience: 'INTERNAL',
      reference: 'prior audit',
      snapshot: key,
    },
  });
  await assert.rejects(mode(0, 'REVOKED'), status(409));
  assert.equal(await db.inboxBusinessPolicy.count({ where: { key } }), 0);
  const { device: verified } = await authSyncToken(bearer(issued.token));
  assert.equal(verified.id, issued.device.id);
  await db.user.update({ where: { id: user.id }, data: { isActive: false } });
  const raw = payload(accountPhone, '停用用户不得继续同步');
  await assert.rejects(previewWebSync(raw, user, accountPhone, verified.id), status(401));
  await assert.rejects(syncWebMessages(raw, user, accountPhone, verified.id), status(401));
  assert.equal((await sync(request(issued.token, raw))).status, 401);
  assert.equal(await db.whatsAppSyncRun.count({ where: { userId: user.id } }), 0);
});
