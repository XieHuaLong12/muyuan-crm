import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { NextRequest } from 'next/server';
import { GET as customerRoute } from '../app/api/[...path]/route';
import { GET as journeyRoute } from '../app/api/insights/journey/route';
import { POST as csvRoute } from '../app/api/crm/export/route';
import { db } from '../lib/db';
import { token, type Actor } from '../lib/auth';
import { identityKey } from '../lib/contact-identity';
import { businessKey } from '../services/wa-business-service';
import { customerDetail } from '../services/sales-workspace-service';
import { deleteTestCustomers } from './identity-test-cleanup';

const uid = () => randomUUID().replaceAll('-', '');
const provider = 'cloud_api';
const base = 'http://localhost/api/';
const oldSecret = process.env.AUTH_SECRET;
type Step = { title: string; detail: string; at: string | null };
async function fixture(t: TestContext) {
  const id = uid(),
    member = uid(),
    account = 'acct-' + uid(),
    peer = uid(),
    marker = 'private-' + uid();
  const key = businessKey(provider, account),
    op = identityKey(id, 'note'),
    noteId = uid();
  const since = Date.now() - 5 * 3600000,
    at = (min: number) => new Date(since + min * 60000);
  const users = await Promise.all(
    ['ADMIN', 'SALES'].map((role) =>
      db.user.create({
        data: {
          email: uid() + '@example.invalid',
          name: 'Legacy API ' + role,
          role,
          passwordHash: 'test-only',
        },
      }),
    ),
  );
  const [admin, owner] = users;
  let session = '';
  process.env.AUTH_SECRET = uid();
  t.mock.method(createRequire(import.meta.url)('next/headers'), 'cookies', async () => ({ get: () => ({ value: session }) }));
  const transport = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('This test cannot send network requests');
  });
  t.after(async () => {
    if (oldSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = oldSecret;
    await db.inboxOperation.deleteMany({ where: { key: op } });
    await db.inboxBusinessPolicy.deleteMany({ where: { key } });
    await db.identityAudit.deleteMany({ where: { actorId: { in: users.map((u) => u.id) } } });
    await deleteTestCustomers({ where: { id: { in: [id, member] } } });
    await db.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
    assert.equal(transport.mock.callCount(), 0);
  });
  const login = (u: typeof admin) => {
    session = token(u.id, u.sessionVersion);
  };
  const call = (tail: string, method = 'GET', body?: unknown) =>
    customerRoute(
      new NextRequest(base + 'customers' + tail, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      { params: Promise.resolve({ path: ['customers', ...tail.split('?')[0].split('/').filter(Boolean)] }) },
    );
  const journey = (customerId = id) => journeyRoute(new NextRequest(base + 'insights/journey?customerId=' + customerId));
  const csv = (ad: string) =>
    csvRoute(
      new NextRequest(base + 'crm/export', {
        method: 'POST',
        body: JSON.stringify({ filter: { group: 'all', q: id, ad }, mode: 'all', targets: [] }),
      }),
    );
  const policy = (mode: string) =>
    db.inboxBusinessPolicy.upsert({
      where: { key },
      create: { key, provider, accountId: account, mode, updatedBy: admin.id, alias: 'isolated', brand: 'local' },
      update: { mode, version: { increment: 1 } },
    });
  const message = async (
    min: number,
    direction: 'INBOUND' | 'OUTBOUND',
    content: string,
    override: Record<string, unknown> = {},
  ) => {
    const sourceMessageId = uid();
    return db.whatsAppMessage.create({
      data: {
        customerId: id,
        providerAccountId: account,
        source: provider,
        waId: peer,
        sourceMessageId,
        status: direction === 'OUTBOUND' ? 'SENT' : 'RECEIVED',
        direction,
        sentAt: at(min),
        content,
        raw: 'raw-' + marker,
        attachmentMetadata: 'meta-' + marker,
        ...override,
      },
    });
  };
  await db.customer.create({
    data: {
      id,
      name: 'Test ' + id,
      ownerId: owner.id,
      inquiryAt: at(0),
      leadGrade: 'A',
      isQualified: false,
      source: 'META_CLICK_TO_WHATSAPP',
      sourceDetail: marker,
      notes: 'Manual CRM note',
    },
  });
  await db.customer.create({ data: { id: member, name: 'Unowned ' + member, ownerId: admin.id, inquiryAt: at(0) } });
  return { id, member, admin, owner, key, op, noteId, marker, account, peer, login, call, journey, policy, csv, message, at };
}
async function data(res: Response) {
  const body = await res.json();
  assert.equal(res.status, 200, body.error);
  return body.data;
}

test('X02 legacy routes: revoked notes, aggregate analysis, CTWA search and exports stay private for both roles and recover without data loss', async (t) => {
  const { admin, owner, id, member, key, op, noteId, account, marker, call, login, policy, journey, csv, message, at } =
    await fixture(t);
  await db.customer.update({
    where: { id },
    data: {
      aiSummary: marker,
      aiReason: marker,
      aiRisk: marker,
      aiNextAction: marker,
      whatsappOptInEvidence: marker,
      aiScore: 97,
      firstContactAt: at(2),
      lastInboundAt: at(4),
      lastWhatsAppAt: at(4),
    },
  });
  await db.customerIntelligence.create({
    data: { customerId: id, summary: marker, productsJson: '[]', reason: marker, risk: marker, aiAnalysis: { secret: marker } },
  });
  await db.stageHistory.create({ data: { customerId: id, toStage: 'NEW', changedBy: admin.id, note: marker } });
  const incoming = await message(1, 'INBOUND', 'price ' + marker);
  await message(2, 'OUTBOUND', 'sent ' + marker);
  await message(4, 'INBOUND', 'price ' + marker);
  await message(12, 'OUTBOUND', 'visible outbound', { providerAccountId: 'allowed-' + id });
  await db.customerLeadAttribution.create({
    data: {
      customerId: id,
      source: 'CTWA',
      leadKey: 'ctwa:' + identityKey(provider, account, incoming.sourceMessageId!),
      status: 'MATCHED',
      adName: marker,
      occurredAt: at(1),
      adId: marker,
      answers: { secret: marker },
    },
  });
  await db.followUp.createMany({
    data: [
      { id: noteId, customerId: id, content: marker, type: 'WHATSAPP', createdBy: owner.id, followUpAt: at(16) },
      { customerId: id, content: 'owned note', type: 'PHONE', createdBy: owner.id, followUpAt: at(14) },
    ],
  });
  await db.inboxOperation.create({
    data: {
      key: op,
      userId: owner.id,
      assetId: key,
      threadId: incoming.id,
      audience: 'DM',
      action: 'HANDOVER',
      reference: noteId,
      snapshot: identityKey(noteId),
    },
  });
  assert.equal((await call('/' + id)).status, 401);
  assert.equal((await journey()).status, 401);
  await policy('REVOKED');
  const followPath = '/' + id + '/followups/' + noteId;
  for (const who of [admin, owner]) {
    login(who);
    const detail = await data(await call('/' + id));
    const preview = await data(await call('/' + id + '/preview'));
    const list = await data(await call('?group=all&q=' + id));
    const flow = await data(await journey());
    const server = await customerDetail(id, who as Actor);
    const exposed: string[] = [];
    function check(x: unknown, path: string) {
      if (typeof x === 'string' && x.includes(marker)) exposed.push(path);
      else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) check(v, path + '.' + k);
    }
    check({ detail, preview, list, flow, server }, who.role);
    assert.deepEqual(exposed, []);
    assert.equal(detail.intelligence, null);
    assert.equal(detail.aiScore, 0);
    assert.equal(detail.followUps.length, 1);
    assert.equal(preview.followUpCount, 1);
    assert.equal(preview.followUps[0].content, 'owned note');
    assert.equal(list.rows[0].notes, 'Manual CRM note');
    assert.equal(list.rows[0].lastWhatsAppAt, null);
    assert.equal(flow.steps.find((s: Step) => s.title === '第一条消息')?.at, at(12).toISOString());
    assert.equal(
      flow.steps.some((s: Step) => s.title === '客户回复'),
      false,
    );
    if (who === admin) {
      assert.deepEqual(
        detail.whatsappMessages.map((m: { content: string }) => m.content),
        ['visible outbound'],
      );
      assert(!('raw' in detail.whatsappMessages[0]));
      assert.deepEqual(await data(await csv(marker)), []);
    } else {
      assert(!('whatsappMessages' in detail));
      assert.equal((await csv(marker)).status, 403);
      assert.equal((await call('/' + member)).status, 404);
      assert.equal((await call('/' + member + '/preview')).status, 404);
      assert.equal((await journey(member)).status, 404);
    }
    assert.equal((await data(await call('?group=all&ad=' + marker))).total, 0);
    assert.equal((await call(followPath, 'PATCH', { type: 'WHATSAPP', content: 'forbidden' })).status, 404);
    assert.equal((await call(followPath, 'DELETE', { reason: 'forbidden' })).status, who === admin ? 404 : 403);
  }
  await policy('NORMAL');
  for (const who of [admin, owner]) {
    login(who);
    const detail = await data(await call('/' + id));
    assert.equal(detail.intelligence.reason, marker);
    assert.equal(detail.aiSummary, marker);
    assert.equal((await data(await call('/' + id + '/preview'))).followUpCount, 2);
    assert.equal((await data(await call('?group=all&ad=' + marker))).total, 1);
    assert.equal((await data(await journey())).steps.find((s: Step) => s.title === '客户回复')?.at, at(4).toISOString());
    if (who === admin) {
      assert.equal(detail.whatsappMessages.length, 4);
      assert.equal((await data(await csv(marker))).length, 1);
    } else assert(!('whatsappMessages' in detail));
    assert(!JSON.stringify(detail).includes('raw-' + marker));
  }
  assert.equal((await db.followUp.findUniqueOrThrow({ where: { id: noteId } })).content, marker);
  await db.customer.update({ where: { id }, data: { deletedAt: new Date() } });
  assert.equal((await call('/trash')).status, 403);
  login(admin);
  const trash = await data(await call('/trash'));
  const row = trash.find((r: { id: string }) => r.id === id);
  assert.deepEqual(Object.keys(row).sort(), ['companyName', 'deletedAt', 'id', 'name', 'owner']);
  assert.equal((await call('/' + id)).status, 404);
});

test('X16 legacy journey pairs only a visible human reply with its actual account, peer and qualifying touch', async (t) => {
  const { id, admin, owner, account, peer, login, journey, message, at, marker } = await fixture(t);
  await message(1, 'INBOUND', 'Can you send prices?');
  await message(2, 'OUTBOUND', 'failed', { status: 'FAILED' });
  await message(3, 'OUTBOUND', 'no proof', { countsContact: false });
  await message(4, 'INBOUND', 'price before first contact');
  await message(5, 'OUTBOUND', 'hello');
  await message(6, 'INBOUND', 'price from wrong account', { providerAccountId: 'other-' + account });
  await message(7, 'INBOUND', 'price from wrong peer', { waId: 'other-' + peer });
  await message(8, 'INBOUND', 'price from other provider', { source: 'gupshup' });
  await message(9, 'INBOUND', 'thanks for contacting us. We will get back to you shortly');
  await message(10, 'INBOUND', 'price', { messageType: 'RECEIPT' });
  await message(11, 'INBOUND', 'price', { status: 'DELETED' });
  await message(12, 'OUTBOUND', 'unbound', { providerAccountId: null, waId: '' });
  await message(13, 'INBOUND', 'price from unbound', { providerAccountId: null, waId: '' });
  await message(14, 'OUTBOUND', 'historical default', { providerAccountId: 'primary' });
  await message(15, 'INBOUND', 'price from default', { providerAccountId: 'primary' });
  for (const who of [admin, owner]) {
    login(who);
    const steps: Step[] = (await data(await journey())).steps;
    assert.equal(steps.find((s) => s.title === '第一条消息')?.at, at(5).toISOString());
    assert(!steps.some((s) => s.title === '客户回复'));
  }
  const replySecret = 'what price for 500 units? ' + marker;
  await message(20, 'INBOUND', replySecret);
  await message(21, 'INBOUND', 'what about delivery?');
  for (const who of [admin, owner]) {
    login(who);
    const steps: Step[] = (await data(await journey())).steps;
    const replies = steps.filter((s) => s.title === '客户回复');
    assert.equal(replies.length, 1);
    assert.equal(replies[0].at, at(20).toISOString());
    assert(!JSON.stringify(steps).includes(replySecret.slice(0, 20)));
    assert.doesNotMatch(replies[0].detail, /成为有效客户/, 'a grade is not evidence of qualification');
  }
  await db.customer.update({ where: { id }, data: { isQualified: true, leadGrade: 'C' } });
  const qualified: Step[] = (await data(await journey())).steps;
  assert.match(qualified.find((s) => s.title === '客户回复')!.detail, /成为有效客户/);
  await db.customer.update({ where: { id }, data: { stage: 'INVALID' } });
  const invalid: Step[] = (await data(await journey())).steps;
  assert.match(invalid.find((s) => s.title === '客户回复')!.detail, /无效客户/);
});

test('X02 legacy route does not expose a social ad solely because the customer is assigned', async (t) => {
  const { id, admin, owner, marker, login, journey, csv, call } = await fixture(t);
  await db.customer.update({ where: { id }, data: { source: 'FACEBOOK', sourceDetail: 'Manual source' } });
  await db.customerLeadAttribution.create({
    data: {
      customerId: id,
      source: 'SOCIAL',
      leadKey: 'social:' + uid(),
      status: 'MATCHED',
      adName: marker,
      adId: marker,
    },
  });
  for (const u of [admin, owner]) {
    login(u);
    assert.equal((await data(await call('?group=all&ad=' + marker))).total, 0);
    assert(!JSON.stringify(await data(await journey())).includes(marker));
    if (u === admin) assert.deepEqual(await data(await csv(marker)), []);
  }
});

test('X02 follow up visibility is checked again after the preflight and before a mutation', async (t) => {
  const { admin, owner, id, key, op, noteId, marker, call, login, policy, at, message } = await fixture(t);
  const anchor = await message(1, 'INBOUND', 'price inquiry');
  await db.followUp.create({
    data: {
      id: noteId,
      customerId: id,
      content: marker,
      type: 'WHATSAPP',
      createdBy: owner.id,
      followUpAt: at(2),
    },
  });
  await db.inboxOperation.create({
    data: {
      key: op,
      userId: owner.id,
      assetId: key,
      threadId: anchor.id,
      audience: 'DM',
      action: 'HANDOVER',
      reference: noteId,
      snapshot: identityKey(noteId),
    },
  });
  const route = '/' + id + '/followups/' + noteId;
  const patch = { type: 'WHATSAPP', content: 'edited' };
  for (const method of ['PATCH', 'DELETE']) {
    await policy('NORMAL');
    login(method === 'PATCH' ? owner : admin);
    let intercepted = false;
    const original = db.$transaction;
    const beforeWrite = async (...args: unknown[]) => {
      if (!intercepted) {
        intercepted = true;
        await policy('REVOKED');
      }
      return Reflect.apply(original, db, args);
    };
    Reflect.set(db, '$transaction', beforeWrite);
    try {
      assert.equal((await call(route, method, method === 'PATCH' ? patch : { reason: 'isolated check' })).status, 404);
    } finally {
      Reflect.set(db, '$transaction', original);
    }
    assert(intercepted);
    assert.equal((await db.followUp.findUniqueOrThrow({ where: { id: noteId } })).content, marker);
  }
  await policy('NORMAL');
  login(owner);
  assert.equal((await data(await call(route, 'PATCH', patch))).content, 'edited');
});

test('X02 legacy detail rejects a detached room and a revoked inbound-only pointer, even for an administrator', async (t) => {
  const { admin, owner, id, member, account, peer, marker, login, call, journey, policy, message, at } = await fixture(t);
  await db.customer.update({ where: { id }, data: { aiSummary: marker } });
  const contact = await db.whatsAppContact.create({
    data: {
      identityKey: identityKey(account, peer),
      provider,
      accountId: account,
      peerId: peer,
      status: 'MANUAL',
      customerId: id,
    },
  });
  const room = await db.whatsAppConversation.create({
    data: {
      contactId: contact.id,
      identityKey: identityKey('room', account, peer),
      externalId: uid(),
    },
  });
  await message(1, 'OUTBOUND', 'authorised ' + marker, { conversationId: room.id });
  const incoming = await message(2, 'INBOUND', 'price ' + marker, { providerAccountId: null, conversationId: null });
  await db.crmInbound.create({ data: { customerId: id, messageId: incoming.id, conversationId: room.id, receivedAt: at(2) } });
  const verify = async (visible: boolean) => {
    for (const who of [owner, admin]) {
      login(who);
      const detail = await data(await call('/' + id));
      assert.equal(detail.aiSummary, visible ? marker : '');
      if (who === admin) assert.equal(detail.whatsappMessages.length, visible ? 2 : 0);
      else assert(!('whatsappMessages' in detail));
      const steps: Step[] = (await data(await journey())).steps;
      assert.equal(
        steps.some((s) => s.title === '客户回复'),
        visible,
      );
      assert.equal(
        steps.some((s) => s.title === '第一条消息'),
        visible,
      );
    }
  };
  await verify(true);
  await db.whatsAppMessage.update({ where: { id: incoming.id }, data: { source: 'gupshup' } });
  assert(!(await data(await journey())).steps.some((s: Step) => s.title === '客户回复'));
  await db.whatsAppMessage.update({ where: { id: incoming.id }, data: { source: provider } });
  await policy('REVOKED');
  await verify(false);
  await policy('READ_ONLY');
  await verify(true);
  await db.whatsAppContact.update({ where: { id: contact.id }, data: { customerId: member } });
  await verify(false);
  await db.whatsAppContact.update({ where: { id: contact.id }, data: { customerId: id } });
  await verify(true);
});

test('X02 withdrawn message and previously merged evidence cannot reappear through the old customer and preview APIs', async (t) => {
  const { admin, owner, id, marker, call, login, journey, message } = await fixture(t);
  await db.customer.update({ where: { id }, data: { aiSummary: marker, aiNextAction: marker } });
  await db.customerIntelligence.create({ data: { customerId: id, summary: marker, productsJson: '[]', currentNeed: marker } });
  await message(1, 'OUTBOUND', 'open question');
  await message(2, 'INBOUND', '[消息已撤回]', { messageType: 'DELETED', raw: '{}', attachmentMetadata: null });
  for (const who of [admin, owner]) {
    login(who);
    const detail = await data(await call('/' + id));
    assert.equal(detail.intelligence, null);
    assert.equal(detail.aiSummary, '');
    if (who === admin)
      assert.deepEqual(
        detail.whatsappMessages.map((m: { content: string }) => m.content),
        ['open question'],
      );
    const preview = await data(await call('/' + id + '/preview'));
    assert.equal(preview.aiNextAction, '');
    assert(!JSON.stringify(await data(await call('?group=all&q=' + id))).includes(marker));
    assert(!(await data(await journey())).steps.some((s: Step) => s.title === '客户回复'));
  }
});
