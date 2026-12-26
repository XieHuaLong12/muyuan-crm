import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { emptyDraft, type PrivateRoom } from '../lib/inbox-context';
import { db } from '../lib/db';
import { assertWaMediaReadable, businessKey } from '../services/wa-business-service';
import { allowedWaFiles } from '../services/wa-visibility';
import { waChangeKey, waRoomKey, waRoomRevision } from '../services/wa-message-events';
import { WaAccountReview } from '../services/wa-receipt-account';
import { acceptWebhookReceipt, processWebhookReceipt, recheckWaReceipt } from '../services/webhook-receipt-service';
import { ingestWhatsAppWebhook } from '../services/whatsapp-webhook-service';
import { pendingReplies } from '../services/crm-pending-reply-service';
import { bindSend } from '../services/crm-reply-service';
import { roomContext, recheck, scopedMessage } from '../services/inbox-context-service';
import { inboxPrivate } from '../services/inbox-private-service';
import { inboxThread } from '../services/inbox-service';
import { messageMediaAsset, messageMediaHref } from '../services/whatsapp-media-service';
import { translateMessage } from '../services/message-translation-service';
import { deleteTestCustomers } from './identity-test-cleanup';
import { registerWa } from './support/wa-integration';

const id = () => randomUUID();
const phone = () => '+614' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const status = (code: number) => (e: unknown) => (e as { status?: number }).status === code;
const review = (code: string) => (e: unknown) => e instanceof WaAccountReview && e.code === code;
type Message = Record<string, unknown>;
async function setup(t: TestContext) {
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const customerId = id(),
    account = id(),
    other = id(),
    peer = phone(),
    stranger = phone();
  const { wabaId } = await registerWa(t, account, other);
  const stamps = new Set<string>(),
    received: string[] = [];
  const start = Math.floor(Date.now() / 1000) - 3600;
  function payload(messages: Message[], { out = false, business = account, to = peer } = {}) {
    const list = messages.map((m) => {
      const change = (m.edit || m.revoke) as { original_message_id?: string } | undefined;
      if (change?.original_message_id)
        stamps.add(
          waChangeKey({
            source: 'cloud_api',
            accountId: business,
            phone: to,
            id: change.original_message_id,
            direction: out ? 'OUTBOUND' : 'INBOUND',
          }),
        );
      return { ...(out ? { to: to.slice(1), from: '8613800000000' } : { from: to.slice(1) }), ...m };
    });
    return {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: wabaId,
          changes: [
            {
              field: out ? 'smb_message_echoes' : 'messages',
              value: { metadata: { phone_number_id: business }, [out ? 'message_echoes' : 'messages']: list },
            },
          ],
        },
      ],
    };
  }
  const text = (key: string, body: string, secs = 0) => ({
    id: key,
    type: 'text',
    timestamp: String(start + secs),
    text: { body },
  });
  const edit = (key: string, body: string, secs: number, eventId = id()) => ({
    id: eventId,
    type: 'edit',
    timestamp: String(start + secs),
    edit: { original_message_id: key, message: { type: 'text', text: { body } } },
  });
  const revoke = (key: string, secs: number) => ({
    id: id(),
    type: 'revoke',
    timestamp: String(start + secs),
    revoke: { original_message_id: key },
  });
  const receive = async (p: unknown) => {
    const key = await acceptWebhookReceipt(p, 'WHATSAPP');
    received.push(key);
    await processWebhookReceipt(key);
    return db.syncJob.findUniqueOrThrow({ where: { id: key } });
  };
  const send = (messages: Message[], args?: Parameters<typeof payload>[1]) => ingestWhatsAppWebhook(payload(messages, args));
  const get = (native: string) => db.whatsAppMessage.findUniqueOrThrow({ where: { waMessageId: native } });
  const pending = async () => (await pendingReplies({ id: customerId })).get(customerId) || [];
  const businesses = [account, other];
  t.after(async () => {
    const contacts = await db.whatsAppContact.findMany({
      where: { provider: 'cloud_api', accountId: { in: businesses } },
      select: { id: true },
    });
    const contactId = { in: contacts.map((c) => c.id) };
    const rooms = await db.whatsAppConversation.findMany({ where: { contactId }, select: { id: true } });
    const locals = rooms.map((r) => r.id);
    const assets = businesses.map((a) => businessKey('cloud_api', a));
    const jobs = [...stamps, ...received, ...locals.map(waRoomKey)];
    await db.syncJob.deleteMany({ where: { id: { in: jobs } } });
    await db.identityAudit.deleteMany({ where: { entityId: { in: [customerId, ...received] } } });
    await db.inboxDraft.deleteMany({ where: { assetId: { in: assets } } });
    await db.inboxAnnotation.deleteMany({ where: { assetId: { in: assets } } });
    await db.inboxTranslation.deleteMany({ where: { assetId: { in: assets } } });
    await db.inboxBusinessPolicy.deleteMany({ where: { key: { in: assets } } });
    await db.whatsAppUnmatchedMessage.deleteMany({ where: { provider: 'cloud_api', providerAccountId: { in: businesses } } });
    await db.task.deleteMany({ where: { customerId } });
    await deleteTestCustomers({ where: { id: customerId } });
    await db.whatsAppConversation.deleteMany({ where: { contactId } });
    await db.whatsAppContact.deleteMany({ where: { id: contactId } });
  });
  await db.customer.create({
    data: {
      id: customerId,
      ownerId: admin.id,
      name: '隔离事件核验',
      phoneE164: peer,
      phone: peer,
      whatsapp: peer,
      whatsappNormalized: peer.slice(1),
      waId: peer.slice(1),
    },
  });
  return { admin, peer, account, other, stranger, customerId, start, payload, text, edit, revoke, receive, send, get, pending };
}

test('V4.1 WA 发起过多轮后的历史编辑仍使旧建议、译文与发送版本失效，重复或旧编辑不回写', async (t) => {
  const f = await setup(t),
    first = id(),
    latest = id();
  await f.send([f.text(first, 'first text'), f.text(latest, 'another question', 4)]);
  const one = await f.get(first),
    two = await f.get(latest),
    conversationId = one.conversationId!;
  const scope = { platform: 'WHATSAPP' as const, customerId: f.customerId, conversationId, audience: 'DM' as const };
  const context = await roomContext(f.admin, scope);
  assert.equal(context.latest, two.id);
  const stored = { scope, actorId: f.admin.id };
  await inboxPrivate(f.admin, {
    ...stored,
    action: { op: 'save', version: 0, draft: { ...emptyDraft, text: 'draft only' }, snapshot: context.snapshot },
  });
  await db.messageTranslation.create({ data: { messageId: one.id, kind: 'MACHINE', text: '第一次译文' } });
  await db.inboxTranslation.create({
    data: {
      key: waRoomKey(id()),
      assetId: context.assetId,
      threadId: conversationId,
      messageId: one.id,
      revision: waRoomKey(id()),
      target: 'zh-CN',
      state: 'READY',
      requestId: id(),
      provider: 'offline',
      model: 'offline',
      failure: '',
      ciphertext: 'test-only',
    },
  });
  const change = f.edit(first, 'revised question', 8, first);
  const both = await Promise.all([f.send([change]), f.send([change])]);
  assert.equal(
    both.reduce((n, r) => n + (r.revisions || 0), 0),
    1,
  );
  assert.equal(
    both.reduce((n, r) => n + r.duplicateMessages, 0),
    1,
  );
  assert.ok(both.every((r) => !r.received && !r.outboundEchoes && !r.customerIds.length && !r.messageCustomerIds.length));
  await f.send([f.edit(first, 'stale body', 6)]);
  await assert.rejects(f.send([f.edit(first, 'ambiguous edit', 8)]), review('WA_CHANGE_CONFLICT'));
  const updated = await f.get(first);
  assert.equal(updated.id, one.id);
  assert.equal(+updated.sentAt, +one.sentAt);
  assert.equal(updated.content, 'revised question');
  assert.doesNotMatch(updated.raw, /first text/);
  assert.equal(await db.messageTranslation.count({ where: { messageId: one.id } }), 0);
  assert.equal(await db.inboxTranslation.count({ where: { messageId: one.id } }), 0);
  assert.equal(await waRoomRevision(conversationId), 1);
  assert.equal((await f.pending())[0].incoming, 2);
  assert.equal(+(await f.pending())[0].since, +one.sentAt);
  await assert.rejects(recheck(f.admin, context), status(409));
  const loaded = (await inboxPrivate(f.admin, { ...stored, action: { op: 'load', ids: [one.id, two.id] } })) as PrivateRoom;
  assert.equal(loaded.stale, true);
  assert.equal(loaded.draft.text, 'draft only');
  assert.equal(loaded.latest, two.id);
  await assert.rejects(
    bindSend(
      f.admin,
      {
        customerId: f.customerId,
        source: 'cloud_api',
        providerAccountId: f.account,
        waId: f.peer.slice(1),
        content: '不得外发',
        direction: 'OUTBOUND',
        status: 'PENDING',
        raw: '{}',
        sentAt: new Date(),
      },
      'manual',
      conversationId,
      undefined,
      two.id,
      0,
    ),
    (e: unknown) => status(409)(e) && String(e).includes('编辑或撤回'),
  );
  assert.equal(await db.whatsAppMessage.count({ where: { customerId: f.customerId } }), 2);
  await f.send([f.edit(first, 'STOP', 10)]);
  assert.equal((await db.customer.findUniqueOrThrow({ where: { id: f.customerId } })).whatsappOptInStatus, 'OPTED_OUT');
  await f.send([f.edit(first, 'more text', 11)]);
  assert.equal((await db.customer.findUniqueOrThrow({ where: { id: f.customerId } })).whatsappOptInStatus, 'OPTED_OUT');
});

test('V4.1 WA 仅更新原媒体说明，撤回后旧链接、下载和译文不可用，后到来信仍待回', async (t) => {
  const f = await setup(t),
    original = id(),
    next = id(),
    file = id();
  await f.send([
    {
      type: 'image',
      id: original,
      timestamp: String(f.start),
      image: { id: 'img1', caption: 'first caption', mime_type: 'image/jpeg' },
    },
  ]);
  const msg = await f.get(original);
  const conversationId = msg.conversationId!;
  await db.mediaAsset.create({
    data: {
      id: file,
      customerId: f.customerId,
      createdBy: 'SYSTEM',
      storageKey: 'test-' + file,
      fileName: 'qa-photo.jpg',
      mimeType: 'image/jpeg',
      size: 10,
    },
  });
  const local = '/api/whatsapp/media/' + file;
  await db.whatsAppMessage.update({ where: { id: msg.id }, data: { mediaUrl: local, fileName: 'qa-photo.jpg' } });
  const envelope = {
    id: id(),
    type: 'edit',
    timestamp: String(f.start + 1),
    edit: {
      original_message_id: original,
      message: { type: 'image', image: { id: 'img1', caption: 'revised', url: 'https://example.invalid/never' } },
    },
  };
  await f.send([envelope]);
  const updated = await f.get(original);
  assert.equal(updated.content, 'revised');
  assert.equal(updated.mediaUrl, local);
  assert.equal(messageMediaHref(updated), local);
  assert.doesNotMatch(updated.raw, /first caption|example\.invalid/);
  await f.send([f.text(next, 'later customer question', 3)]);
  const withdraw = f.revoke(original, 7);
  await f.send([withdraw, withdraw]);
  await f.send([envelope]);
  const deleted = await f.get(original);
  assert.equal(deleted.messageType, 'DELETED');
  assert.equal(messageMediaHref(deleted), null);
  assert.equal(deleted.raw, '{}');
  assert.equal(deleted.fileName, null);
  assert.equal(await waRoomRevision(conversationId), 2);
  await assert.rejects(assertWaMediaReadable(file), status(403));
  await assert.rejects(messageMediaAsset(msg.id, f.admin), status(403));
  await assert.rejects(translateMessage(f.admin, { messageId: msg.id }), status(403));
  const ctx = await roomContext(f.admin, { platform: 'WHATSAPP', customerId: f.customerId, conversationId, audience: 'DM' });
  await assert.rejects(scopedMessage(ctx, msg.id), status(404));
  assert.equal(await db.mediaAsset.count({ where: { customerId: f.customerId, ...(await allowedWaFiles(f.customerId)) } }), 0);
  const view = await inboxThread(f.admin, { customerId: f.customerId, conversationId });
  assert.equal(view.sending.revision, 2);
  assert.doesNotMatch(JSON.stringify(view), /first caption|revised|qa-photo|example\.invalid/);
  assert.equal((await f.pending())[0].incoming, 1);
  assert.equal(+(await f.pending())[0].since, +(await f.get(next)).sentAt);
  assert.equal(await db.whatsAppMessage.count({ where: { customerId: f.customerId } }), 2);
});

test('V4.1 WA 无目标、无号码、不同账号或方向的控制事件进待核，可信原消息迟到时不会先展示被撤回原文', async (t) => {
  const f = await setup(t),
    original = id(),
    late = id(),
    removed = id();
  await f.send([f.text(original, 'source visible')]);
  const bare = await f.receive(f.payload([{ type: 'revoke', id: original, timestamp: String(f.start + 8) }]));
  assert.equal(bare.status, 'REVIEW');
  assert.equal(bare.error, 'WA_CHANGE_INVALID');
  const withoutType = await f.receive(f.payload([{ ...f.revoke(original, 9), type: undefined }]));
  assert.equal(withoutType.error, 'WA_CHANGE_INVALID');
  const missingPhone = await f.receive(
    f.payload([{ ...f.revoke(original, 8), from: '', from_user_id: 'unknown-business-scoped-user' }]),
  );
  assert.equal(missingPhone.status, 'REVIEW');
  assert.equal(missingPhone.error, 'WA_CHANGE_INVALID');
  const wrongAccount = await f.receive(f.payload([f.revoke(original, 9)], { business: f.other }));
  const wrongDirection = await f.receive(f.payload([f.revoke(original, 9)], { out: true }));
  const wrongPeer = await f.receive(f.payload([f.revoke(original, 9)], { to: f.stranger }));
  for (const r of [wrongAccount, wrongDirection, wrongPeer]) assert.equal(r.error, 'WA_CHANGE_PENDING');
  assert.equal((await f.get(original)).content, 'source visible');
  assert.equal(await db.whatsAppMessage.count({ where: { customerId: f.customerId } }), 1);
  const earlyEdit = await f.receive(f.payload([f.edit(late, 'corrected before receipt', 10)]));
  assert.equal(earlyEdit.status, 'REVIEW');
  const stored = await db.syncJob.findUniqueOrThrow({
    where: {
      id: waChangeKey({
        source: 'cloud_api',
        accountId: f.account,
        direction: 'INBOUND',
        phone: f.peer,
        id: late,
      }),
    },
  });
  assert.doesNotMatch(JSON.stringify(stored), /corrected before receipt/);
  const earlyRemove = await f.receive(f.payload([f.revoke(removed, 11)], { to: f.stranger }));
  assert.equal(earlyRemove.status, 'REVIEW');
  await f.send([f.text(late, 'obsolete input', 2)]);
  const message = await f.get(late);
  assert.equal(message.content, 'corrected before receipt');
  assert.doesNotMatch(message.raw, /obsolete input/);
  const traffic = { ...f.text(removed, 'withdrawn lead', 1), referral: { source_type: 'ad', source_id: '1234567890' } };
  await f.send([traffic, traffic], { to: f.stranger });
  assert.equal(await db.customer.count({ where: { phoneE164: f.stranger } }), 0);
  assert.equal(await db.whatsAppMessage.count({ where: { sourceMessageId: removed } }), 0);
  assert.equal(await db.whatsAppUnmatchedMessage.count({ where: { sourceMessageId: removed } }), 0);
  for (const r of [earlyEdit, earlyRemove]) {
    await recheckWaReceipt(f.admin, r.id, r.completedAt!.toISOString());
    assert.equal((await db.syncJob.findUniqueOrThrow({ where: { id: r.id } })).status, 'OK');
  }
  assert.equal((await f.pending())[0].incoming, 2);
  const invalid = await f.receive({ app: 'isolated', type: 'message', payload: { type: 'edit', id: original, payload: {} } });
  assert.equal(invalid.status, 'REVIEW');
  assert.equal(invalid.error, 'WA_CHANGE_INVALID');
});

test('V4.1 WA 原生端编辑与撤回不会新建私信、覆盖新的来信或更改原始送达事实', async (t) => {
  const f = await setup(t),
    inbound = id(),
    outbound = id(),
    later = id();
  await f.send([f.text(inbound, 'request')]);
  await f.send([f.text(outbound, 'approved first message', 1)], { out: true });
  await f.send([f.text(later, 'still waiting', 2)]);
  const before = await f.get(outbound);
  assert.equal((await f.pending())[0].incoming, 1);
  const edited = await f.send([f.edit(outbound, 'new wording', 5)], { out: true });
  assert.equal(edited.outboundEchoes, 0);
  assert.equal(edited.revisions, 1);
  assert.equal((await f.get(outbound)).content, 'new wording');
  await f.send([f.revoke(outbound, 8)], { out: true });
  const after = await f.get(outbound);
  assert.equal(after.status, before.status);
  assert.equal(after.confirmedAt?.toISOString(), before.confirmedAt?.toISOString());
  assert.equal(after.coversThrough, before.coversThrough);
  assert.equal(after.messageType, 'DELETED');
  assert.equal(+(await f.pending())[0].since, +(await f.get(later)).sentAt);
  assert.equal(await db.whatsAppMessage.count({ where: { customerId: f.customerId } }), 3);
});

test('V4.1 WA 未关联来信只改原记录，撤回移出待确认，停用账号拒绝后续事件', async (t) => {
  const f = await setup(t),
    external = id();
  const where = { sourceMessageId: external, providerAccountId: f.account };
  await f.send([f.text(external, 'unmatched original')], { to: f.stranger });
  const before = await db.whatsAppUnmatchedMessage.findFirstOrThrow({ where });
  assert.equal(before.status, 'PENDING');
  await f.send([f.edit(external, 'adjusted question', 1)], { to: f.stranger });
  const edit = await db.whatsAppUnmatchedMessage.findFirstOrThrow({ where });
  assert.equal(edit.content, 'adjusted question');
  assert.doesNotMatch(edit.attachments, /unmatched original/);
  assert.equal(before.id, edit.id);
  await f.send([f.revoke(external, 2)], { to: f.stranger });
  const after = await db.whatsAppUnmatchedMessage.findFirstOrThrow({ where });
  assert.equal(after.status, 'REVOKED');
  assert.equal(after.attachments, '{}');
  await db.inboxBusinessPolicy.create({
    data: {
      key: businessKey('cloud_api', f.account),
      provider: 'cloud_api',
      accountId: f.account,
      brand: '测试',
      alias: '停用',
      mode: 'REVOKED',
      updatedBy: f.admin.id,
    },
  });
  await assert.rejects(f.send([f.edit(external, 'never restore', 3)], { to: f.stranger }), review('WA_ACCOUNT_REVOKED'));
  assert.equal(await db.whatsAppUnmatchedMessage.count({ where }), 1);
  assert.equal(await db.customer.count({ where: { phoneE164: f.stranger } }), 0);
});

test('V4.1 WA 混合批次中损坏控制事件不吞消息，旧状态与历史页的撤回内容不会复现', async (t) => {
  const f = await setup(t),
    original = id(),
    second = id();
  const invalid = { type: 'edit', id: id(), timestamp: String(f.start + 7), edit: { original_message_id: original } };
  const payload = f.payload([f.text(original, 'old copy'), invalid, f.text(second, 'visible after mixed callback', 9)]);
  const result = await ingestWhatsAppWebhook(payload, { provider: 'WHATSAPP', providerAccountId: null });
  assert.equal(result.accountReview, 'WA_CHANGE_INVALID');
  assert.equal(result.received, 2);
  assert.equal(result.messageCustomerIds.length, 2);
  assert.equal(await db.whatsAppMessage.count({ where: { customerId: f.customerId } }), 2);
  const message = await f.get(original);
  await db.whatsAppMessage.update({ where: { id: message.id }, data: { status: 'REVOKED' } });
  await db.messageTranslation.create({
    data: { messageId: message.id, kind: 'MACHINE', text: 'cached restricted translation' },
  });
  const view = await inboxThread(f.admin, { customerId: f.customerId, conversationId: message.conversationId });
  assert.doesNotMatch(JSON.stringify(view), /old copy|cached restricted translation/);
  assert.equal((await f.pending())[0].incoming, 1);
  assert.equal(view.messages.at(-1)?.content, 'visible after mixed callback');
});
