import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { db } from '../lib/db';
import { identityKey } from '../lib/contact-identity';
import { countryCard } from '../services/country-card-service';
import { taskInsight } from '../services/action-center-service';
import { customerTool, newRefs } from '../services/assistant/queries-service';
import { getTurn } from '../services/assistant/conversation-service';
import { salesActivity } from '../services/crm-activity-service';
import { socialEvidence } from '../services/crm-touch-service';
import { reviewSocialIdentity } from '../services/social-identity-service';
import { socialPending, socialThread, socialTimeline } from '../services/social-inbox-service';
import { deleteTestCustomers } from './identity-test-cleanup';

test('社交私信撤权后，公开评论不能授予原私信交接、私邀或广告触点读取权限', async (t) => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(['localhost', '127.0.0.1', 'mysql'].includes(url.hostname) && url.pathname.endsWith('_test'));
  const key = () => identityKey(randomUUID());
  const privateText = 'private-' + key(),
    commentText = 'comment-' + key(),
    external = 'sender-' + key();
  const before = { ...process.env };
  const appId = (process.env.META_APP_ID = '410000000012345');
  process.env.AI_ASSISTANT_ENABLED = 'true';
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('No external calls permitted');
  });
  const user = await db.user.findUniqueOrThrow({ where: { email: 'sales@example.com' } });
  const country = key(),
    now = new Date(),
    customerId = randomUUID(),
    assistantId = randomUUID(),
    assetId = randomUUID();
  t.after(async () => {
    for (const k of ['AI_ASSISTANT_ENABLED', 'META_APP_ID']) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    await db.assistantTurn.deleteMany({ where: { threadId: assistantId } });
    await db.assistantThread.deleteMany({ where: { id: assistantId } });
    await db.inboxOperation.deleteMany({ where: { assetId } });
    await db.socialAudit.deleteMany({ where: { assetId } });
    await db.socialAction.deleteMany({ where: { assetId } });
    await db.socialMessage.deleteMany({ where: { thread: { assetId } } });
    await db.socialThread.deleteMany({ where: { assetId } });
    await db.socialVisitor.deleteMany({ where: { assetId } });
    await db.socialGrant.deleteMany({ where: { assetId } });
    await db.socialAsset.deleteMany({ where: { id: assetId } });
    await deleteTestCustomers({ where: { id: customerId } });
  });
  const comments = ['pages_read_engagement', 'pages_read_user_content'],
    full = [...comments, 'pages_messaging'];
  await db.customer.create({
    data: { id: customerId, ownerId: user.id, name: key(), country, leadGrade: 'A', inquiryAt: now },
  });
  await db.socialAsset.create({
    data: {
      id: assetId,
      appId,
      pageId: key(),
      externalId: key(),
      name: 'Local page',
      platform: 'FACEBOOK',
      brand: 'Local',
      apiVersion: 'v24.0',
      principal: key(),
      grantedBy: user.id,
      permissions: full,
      tasks: [],
      subscriptions: [],
      enabled: true,
      state: 'ACTIVE',
      encryptedToken: 'isolated-read-only',
      grants: { create: { userId: user.id, canWrite: true, canReviewVisitors: true } },
    },
  });
  const setPermissions = (permissions: string[]) =>
    db.socialAsset.update({ where: { id: assetId }, data: { permissions, authVersion: { increment: 1 } } });
  const createRoom = async (kind: 'COMMENT' | 'DM', text: string) => {
    const visitor = await db.socialVisitor.create({
      data: {
        assetId,
        customerId,
        key: key(),
        externalId: kind === 'DM' ? external : key(),
        name: 'Test visitor',
        status: 'LINKED',
      },
    });
    const room = await db.socialThread.create({
      data: { kind, key: key(), assetId, visitorId: visitor.id, externalId: key(), lastAt: now, pendingSince: now },
    });
    const message = await db.socialMessage.create({
      data: {
        threadId: room.id,
        key: key(),
        externalId: key(),
        sentAt: now,
        changedAt: now,
        text,
        direction: 'INBOUND',
        origin: 'WEBHOOK',
        status: 'RECEIVED',
        adId: key(),
        adName: text + '-ad',
      },
    });
    return { room, message, visitor };
  };
  const dm = await createRoom('DM', privateText),
    comment = await createRoom('COMMENT', commentText);
  async function record(id: string, extra: { messageId?: string; inquiryId?: string }) {
    const { version, authVersion } = await socialThread(user, id);
    const intent = { kind: 'INQUIRY', threadId: id, version, authVersion, ...extra };
    const { proof } = await reviewSocialIdentity(user, intent);
    await reviewSocialIdentity(user, { ...intent, proof });
  }
  await record(dm.room.id, { messageId: dm.message.id });
  const lead = await db.customerLeadAttribution.findFirstOrThrow({ where: { customerId, source: 'SOCIAL' } });
  await record(comment.room.id, { inquiryId: lead.id });
  await db.socialAction.create({
    data: {
      assetId,
      threadId: comment.room.id,
      authVersion: 1,
      version: 1,
      inputHash: key(),
      requestKey: key(),
      actorId: user.id,
      kind: 'INVITE',
      status: 'SENT',
      sentAt: now,
      text: privateText + '-invitation',
    },
  });
  const note = await db.followUp.create({
    data: { customerId, type: 'OTHER', content: privateText + '-handover', createdBy: user.id, followUpAt: now },
  });
  await db.inboxOperation.create({
    data: {
      key: key(),
      userId: user.id,
      assetId,
      threadId: dm.room.id,
      audience: 'DM',
      reference: note.id,
      action: 'HANDOVER',
      snapshot: key(),
    },
  });
  const task = await db.task.create({
    data: { customerId, title: 'Manual', description: 'Local', source: 'MANUAL', createdBy: user.id, dueDate: now },
  });
  const ctx = () => ({ user, refs: newRefs(), operationId: randomUUID(), now, timezone: 'UTC' });
  const context = ctx();
  const history = await customerTool(context, 'get_followup_history', {}, customerId);
  await db.assistantThread.create({ data: { id: assistantId, ownerId: user.id, title: 'Local' } });
  const saved = await db.assistantTurn.create({
    data: {
      ownerId: user.id,
      threadId: assistantId,
      clientTurnId: randomUUID(),
      operationId: randomUUID(),
      fingerprint: key(),
      question: 'history',
      status: 'DONE',
      progress: 'done',
      refs: JSON.parse(JSON.stringify(context.refs)),
      cards: JSON.parse(JSON.stringify([history])),
    },
  });
  const activity = async () => JSON.stringify(await salesActivity(user, { customerId, limit: 40 }));
  const count = async () =>
    db.customerLeadAttribution.count({ where: { customerId, AND: (await socialEvidence(user, [customerId])).leads } });
  const readNote = async () => [
    await taskInsight(user, task.id),
    await getTurn(user, saved.id),
    await customerTool(ctx(), 'get_followup_history', {}, customerId),
  ];
  const clean = (value: unknown) => {
    const raw = JSON.stringify(value);
    assert.ok(!raw.includes(privateText), '私信、私邀、广告或交接摘要超出读取权限');
    assert.ok(!raw.includes(external), '不得返回原始访客标识');
  };
  await t.test('授权完整时可追溯实际私信、手工交接、审批关联的触点及公开评论', async () => {
    const fullActivity = await activity();
    for (const text of [privateText + '-handover', privateText + '-invitation', privateText + '-ad', commentText])
      assert.ok(fullActivity.includes(text));
    assert.equal(await count(), 1);
    assert.ok(JSON.stringify(await countryCard(user, { country })).includes(privateText + '-ad'));
    for (const row of await readNote()) assert.ok(JSON.stringify(row).includes(privateText));
  });
  await setPermissions(comments);
  await t.test('仅有评论权限时，时间线、待办和助手不展示私信或私邀，公开评论仍可读', async () => {
    const timeline = await socialTimeline(user, customerId);
    assert.ok(JSON.stringify(timeline).includes(commentText));
    clean(timeline);
    clean(await socialPending(user, [customerId], false));
    clean(await readNote());
    await assert.rejects(socialThread(user, dm.room.id), { status: 404 });
    clean(await socialThread(user, comment.room.id));
  });
  await t.test('共用询盘的公开评论不能暴露私信广告、询盘编号或重新关联停权来源', async () => {
    assert.equal(await count(), 0);
    clean(await activity());
    clean(await countryCard(user, { country }));
    assert.equal((await socialThread(user, comment.room.id)).inquiryId, null);
    await assert.rejects(record(comment.room.id, { inquiryId: lead.id }), { status: 404 });
    await assert.rejects(record(comment.room.id, { inquiryId: lead.leadKey }), { status: 404 });
  });
  await setPermissions(full);
  await t.test('授权恢复后可查，个人授权撤销后即使客户仍归本人也无法查看', async () => {
    assert.equal(await count(), 1);
    await db.socialGrant.updateMany({ where: { assetId }, data: { revokedAt: new Date() } });
    clean(await activity());
    clean(await readNote());
    assert.equal(await count(), 0);
    await db.socialGrant.updateMany({ where: { assetId }, data: { revokedAt: null } });
    assert.ok((await activity()).includes(privateText + '-handover'));
  });
  await t.test('私信解绑、撤回时，其他可见消息不能恢复旧交接、关联询盘或已保存的助手内容', async () => {
    await db.socialVisitor.update({ where: { id: dm.visitor.id }, data: { customerId: null } });
    clean(await readNote());
    assert.equal(await count(), 0);
    await db.socialVisitor.update({ where: { id: dm.visitor.id }, data: { customerId } });
    await db.socialMessage.create({
      data: {
        threadId: dm.room.id,
        key: key(),
        externalId: key(),
        sentAt: now,
        changedAt: now,
        text: 'other',
        direction: 'INBOUND',
        origin: 'WEBHOOK',
        status: 'RECEIVED',
      },
    });
    await db.socialMessage.update({ where: { id: dm.message.id }, data: { deletedAt: new Date(), text: '' } });
    clean(await readNote());
    assert.equal(await count(), 0);
    assert.equal(await db.followUp.count({ where: { id: note.id } }), 1);
  });
});
