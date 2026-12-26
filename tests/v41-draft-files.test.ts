import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { type Actor } from '../lib/auth';
import { emptyDraft, type MessageScope, type PrivateRoom } from '../lib/inbox-context';
import { acceptWaTest } from './support/inbox-fixture';
import { deleteTestCustomers } from './identity-test-cleanup';
import { authorizeMediaDownload } from '../services/inbox-file-service';
import { inboxPrivate, purgeInboxPrivate } from '../services/inbox-private-service';
import { businessKey, changeWaBusiness } from '../services/wa-business-service';
import { bindSend } from '../services/crm-reply-service';
import { readProfile } from '../services/crm-work-service';
import { uploadMedia, readMedia } from '../services/whatsapp-media-service';
import { uploadMaterial, attachMaterials, materialPicker } from '../services/sales-material-service';

const denied = (code: number) => (e: unknown) => !!e && (e as { status: number }).status === code;

test('V4.1 M08 M12 X09 X11 X22 · unsent attachments stay in a private room until a matching confirmed receipt', async (t) => {
  const env = { ...process.env };
  process.env.CRM_ISOLATED = '1';
  const folder = await mkdtemp(path.join(os.tmpdir(), 'crm41-private-file-'));
  process.env.MEDIA_STORAGE_DIR = folder;
  t.after(async () => {
    for (const k in process.env) if (!(k in env)) delete process.env[k];
    Object.assign(process.env, env);
    await rm(folder, { force: true, recursive: true });
  });
  const [admin, sales] = await Promise.all(
    ['ADMIN', 'SALES'].map((role) => db.user.findFirstOrThrow({ where: { role, isActive: true } })),
  );
  const phone = '+614' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const customerId = randomUUID(),
    tag = randomUUID().slice(0, 10);
  const numbers = ['scope-a-' + tag, 'scope-b-' + tag];
  const keys = numbers.map((n) => businessKey('cloud_api', n));
  const title = 'Queen freight ' + tag;
  await db.customer.create({
    data: {
      id: customerId,
      ownerId: sales.id,
      phone,
      phoneE164: phone,
      whatsapp: phone,
      waId: phone.slice(1),
      name: title,
    },
  });
  t.after(async () => {
    for (const assetId of keys) await purgeInboxPrivate({ assetId });
    await db.inboxOperation.deleteMany({ where: { assetId: { in: keys } } });
    await db.inboxBusinessPolicy.deleteMany({ where: { key: { in: keys } } });
    await db.salesMaterial.deleteMany({ where: { title } });
    await db.crmInbound.deleteMany({ where: { customerId } });
    await deleteTestCustomers({ where: { id: customerId } });
  });
  const contexts: MessageScope[] = [];
  for (const [index, account] of numbers.entries()) {
    await acceptWaTest({
      phone,
      account,
      id: randomUUID(),
      text: 'Can you attach the sample quotation?',
      at: Date.now() - 60_000,
    });
    const room = await db.whatsAppConversation.findFirstOrThrow({
      where: { contact: { customerId, accountId: account } },
    });
    contexts.push({
      platform: 'WHATSAPP',
      customerId,
      conversationId: room.id,
      businessKey: keys[index],
      audience: 'DM',
    });
  }
  const [a, b] = contexts;
  const target = { actorId: sales.id, scope: a };
  const file = new File(['%PDF-1.4 only an isolated test'], 'Queen 50.pdf', { type: 'application/pdf' });
  const asset = await uploadMedia(file, customerId, sales, JSON.stringify(target));
  assert.equal((await readMedia(asset.id)).buffer.toString(), await file.text());
  await assert.rejects(uploadMedia(file, customerId, admin, target), denied(401));
  await assert.rejects(
    uploadMedia(file, customerId, sales, { actorId: sales.id, scope: { ...a, businessKey: keys[1] } }),
    denied(409),
  );
  const catalog = await uploadMaterial(admin, file, { title, language: 'en', category: 'CATALOG' });
  const list = await materialPicker(sales, { customerId, category: 'CATALOG', q: tag, language: 'en' });
  assert.equal(list.files[0]?.lastSent, null);
  const library = await attachMaterials(sales, {
    customerId,
    draftTarget: target,
    items: [{ kind: 'MATERIAL', id: catalog.id, version: catalog.updatedAt.toISOString() }],
  });
  const copy = library.assets[0];
  const load = (user: Actor, scope: MessageScope) =>
    inboxPrivate(user, { scope, actorId: user.id, action: { op: 'load', ids: [] } }) as Promise<PrivateRoom>;
  const save = async (user: Actor, scope: MessageScope) => {
    const { version, snapshot } = await load(user, scope);
    return inboxPrivate(user, {
      scope,
      actorId: user.id,
      action: {
        op: 'save',
        version,
        snapshot,
        draft: { ...emptyDraft, text: 'Review only', attachments: [asset.id, copy.id] },
      },
    });
  };
  await save(sales, a);
  assert.deepEqual((await load(sales, a)).draft.attachments, [asset.id, copy.id]);
  for (const [actor, room] of [
    [sales, b],
    [admin, a],
  ] as const) {
    assert.deepEqual((await load(actor, room)).attachments, []);
    await assert.rejects(save(actor, room), denied(409));
  }
  const profile = async () => {
    const c = (await readProfile(admin, { customerId })).customer;
    assert.equal(c._count.mediaAssets, c.mediaAssets.length);
    return c.mediaAssets.map((m) => m.id);
  };
  assert.deepEqual(await profile(), []);
  for (const id of [asset.id, copy.id]) {
    await authorizeMediaDownload(id, sales);
    await assert.rejects(authorizeMediaDownload(id, admin), denied(403));
    await assert.rejects(authorizeMediaDownload(id, null), denied(403));
  }
  const submit = (user: Actor, room: number) =>
    bindSend(
      user,
      {
        customerId,
        source: 'cloud_api',
        providerAccountId: numbers[room],
        content: 'Review',
        raw: '{}',
        direction: 'OUTBOUND',
        status: 'PENDING',
        sentAt: new Date(),
        requestId: randomUUID(),
        sentById: user.id,
        waId: phone.slice(1),
        mediaUrl: '/api/whatsapp/media/' + asset.id,
        messageType: 'FILE',
        fileName: asset.fileName,
      },
      'manual',
      contexts[room].platform === 'WHATSAPP' ? contexts[room].conversationId : undefined,
    );
  await assert.rejects(submit(sales, 1), denied(409));
  await assert.rejects(submit(admin, 0), denied(409));
  assert.equal(await db.whatsAppMessage.count({ where: { customerId, direction: 'OUTBOUND' } }), 0);
  const pending = await submit(sales, 0);
  assert.deepEqual(await profile(), []);
  await authorizeMediaDownload(asset.id, null);
  await assert.rejects(authorizeMediaDownload(asset.id, admin), denied(403));
  await db.whatsAppMessage.update({ where: { id: pending.id }, data: { status: 'FAILED' } });
  await assert.rejects(authorizeMediaDownload(asset.id, null), denied(403));
  assert.deepEqual(await profile(), []);
  const second = await submit(sales, 0);
  await db.whatsAppMessage.update({ where: { id: second.id }, data: { status: 'DELIVERED' } });
  await authorizeMediaDownload(asset.id, admin);
  assert.deepEqual(await profile(), [asset.id]);
  assert((await materialPicker(sales, { customerId, q: tag })).files[0]?.lastSent);
  await assert.rejects(submit(sales, 0), denied(409));
  await db.customer.update({ where: { id: customerId }, data: { ownerId: admin.id } });
  await assert.rejects(authorizeMediaDownload(copy.id, sales), denied(404));
  await assert.rejects(authorizeMediaDownload(copy.id, admin), denied(403));
  await db.customer.update({ where: { id: customerId }, data: { ownerId: sales.id } });
  await changeWaBusiness(admin, {
    key: keys[0],
    alias: 'Scope test',
    brand: 'QA',
    mode: 'REVOKED',
    version: 0,
    confirmed: true,
  });
  await assert.rejects(authorizeMediaDownload(copy.id, sales), denied(403));
  await assert.rejects(authorizeMediaDownload(asset.id, null), denied(403));
  assert.deepEqual(await profile(), []);
  assert.equal(await db.inboxDraftFile.count({ where: { mediaId: { in: [asset.id, copy.id] } } }), 2);
});
