import {registerWa} from './support/wa-integration';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { deleteTestCustomers } from './identity-test-cleanup';
import { ingestWhatsAppWebhook, recordWhatsAppReceipt } from '../services/whatsapp-webhook-service';
import { recordAcceptedOutbound } from '../services/whatsapp-message-service';
import { resolveContact } from '../services/contact-identity-service';

const admin = () => db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
const phone = () => '+614' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const cloud = (p: string, id: string, referral?: object, account = 'qa', at = Date.now() - 60000) => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      changes: [
        {
          field: 'messages',
          value: {
            metadata: { phone_number_id: account },
            messages: [
              {
                id,
                from: p.slice(1),
                type: 'text',
                text: { body: 'Quote please' },
                timestamp: String(Math.floor(at / 1000)),
                referral,
              },
            ],
          },
        },
      ],
    },
  ],
});
test('T03 Cloud 无广告证据待确认，广告凭据唯一建档', async (t) => {
  await registerWa(t,'qa');
  const p = phone(),
    ad = phone(),
    marker = randomUUID();
  t.after(async () => {
    await db.whatsAppUnmatchedMessage.deleteMany({ where: { sourceMessageId: { startsWith: marker } } });
    await deleteTestCustomers({ where: { phoneE164: ad } });
  });
  for (const [i, r] of [undefined, {}, { source_type: 'post', source_id: 'abc' }].entries())
    assert.equal((await ingestWhatsAppWebhook(cloud(p, marker + i, r))).createdCustomers, 0);
  assert.equal(
    await db.whatsAppUnmatchedMessage.count({
      where: { sourceMessageId: { startsWith: marker }, status: 'PENDING' },
    }),
    3,
  );
  const e = cloud(ad, marker + 'ad', { source_type: 'ad', source_id: 'ad-C' });
  assert.equal((await ingestWhatsAppWebhook(e)).createdCustomers, 1);
  assert.equal((await ingestWhatsAppWebhook(e)).duplicateMessages, 1);
});
test('T21 共享邮箱只生成候选，包含唯一邮箱相同的情形', async (t) => {
  const user = await admin(),
    email = randomUUID() + '@example.test';
  const c = await db.customer.create({ data: { ownerId: user.id, name: 'Review', email } });
  t.after(() => deleteTestCustomers({ where: { id: c.id } }));
  assert.equal((await resolveContact({ email })).status, 'AMBIGUOUS');
});
test('T06 T07 受理不记首联，成功回执重放只确认一次', async (t) => {
  const user = await admin(),
    p = phone(),
    destination = p.slice(1),
    id = randomUUID();
  const c = await db.customer.create({ data: { ownerId: user.id, name: 'Receipt', phoneE164: p, phone: p } });
  t.after(() => deleteTestCustomers({ where: { id: c.id } }));
  const m = await db.whatsAppMessage.create({
    data: {
      customerId: c.id,
      source: 'cloud_api',
      providerAccountId: 'qa',
      direction: 'OUTBOUND',
      content: 'hello',
      sentAt: new Date(),
      raw: '{}',
      sentById: user.id,
      status: 'PENDING',
    },
  });
  await recordAcceptedOutbound({
    messageId: m.id,
    customerId: c.id,
    provider: 'cloud_api',
    providerAccountId: 'qa',
    destination,
    providerMessageId: id,
    user,
  });
  const get = () => db.customer.findUniqueOrThrow({ where: { id: c.id } });
  assert.equal((await get()).firstContactAt, null);
  for (const status of ['SENT', 'DELIVERED', 'SENT'])
    await recordWhatsAppReceipt({ provider: 'cloud_api', accountId: 'qa', id, status, occurredAt: new Date() });
  assert.ok((await get()).firstContactAt);
  assert.equal((await db.whatsAppMessage.findUniqueOrThrow({ where: { id: m.id } })).status, 'DELIVERED');
});

import { handleLeadgenEvent } from '../services/meta-lead-service';
import { linkUnmatchedNumber, inboxThread } from '../services/inbox-service';
import { bindSend } from '../services/crm-reply-service';
import { workCommand, workRows, workSummary, readProfile, policySettings } from '../services/crm-work-service';
import { manualChanges, enrichLead } from '../services/crm-fields-service';
import { canonicalPhone } from '../lib/contact-identity';
import { elapsed, crmPolicy, policyFor, reconcileIds, sendKinds } from '../lib/crm-policy';
import { adsAnalytics, analyticsQuery, analyticsWindow } from '../services/identity-analytics-service';
import { freezeOrderAttribution } from '../services/order-attribution-service';
import { isQualified } from '../lib/metrics';
import { isEffective, isGoodGrade } from '../lib/analytics';
import { workbookText } from '../lib/crm-import';
import Excel from 'exceljs';
import { dayKey } from '../lib/time';
import type { TestContext } from 'node:test';
import { saveCustomer } from '../services/customer-service';
const marker = () => randomUUID().replaceAll('-', '');
const get = (id: string) => db.customer.findUniqueOrThrow({ where: { id } });
async function fixture(t: TestContext) {
  const user = await admin(),
    p = phone();
  const c = await db.customer.create({
    data: { ownerId: user.id, name: 'Test ' + marker(), phone: p, phoneE164: p, waId: p.slice(1) },
  });
  t.after(async () => {
    await db.identityAudit.deleteMany({ where: { entityId: c.id } });
    await deleteTestCustomers({ where: { id: c.id } });
  });
  const act = async (change: unknown, as = user) =>
    workCommand(as, { targets: [{ id: c.id, version: (await get(c.id)).updatedAt.toISOString() }], change }).then(
      (v) => v.results[0],
    );
  return { user, c, act, p };
}
test('T01 T02 concurrent webhooks, three touches and replayed lead', async (t) => {
  await registerWa(t,'qa');
  const p = phone(),
    id = marker(),
    formId = id + 'f',
    pageId = id + 'p';
  const rows = [0, 1].map((i) => ({
    id: id + i,
    form_id: formId,
    page_id: pageId,
    platform: i ? 'instagram' : 'facebook',
    ad_id: id + (i ? 'B' : 'A'),
    created_time: new Date(Date.now() - (4 - i) * 60000).toISOString(),
    field_data: [
      { name: 'full_name', values: ['Tester'] },
      { name: 'phone_number', values: [i ? p.replace('+', '00') : p] },
      { name: 'country', values: ['AU'] },
      { name: 'quantity', values: [String(50 + i)] },
    ],
  }));
  t.after(async () => {
    const ids = await db.metaLeadEvent.findMany({ where: { formId } });
    await db.metaLeadEvent.deleteMany({ where: { formId } });
    await deleteTestCustomers({
      where: { OR: [{ phoneE164: p }, { id: { in: ids.map((v) => v.customerId || '') } }] },
    });
  });
  for (const row of rows)
    await db.metaLeadEvent.create({ data: { formId, pageId, leadgenId: row.id, rawPayload: {}, error: '' } });
  const run = (lead: (typeof rows)[number]) =>
    handleLeadgenEvent({ leadgenId: lead.id, pageId, formId }, {}, undefined, {
      prefetched: { lead, raw: JSON.stringify(lead) },
    });
  const oldFetch = global.fetch,
    env = { ...process.env };
  process.env.META_PAGE_ACCESS_TOKEN = 'test-only';
  global.fetch = async (input) => {
    const u = new URL(String(input));
    assert.equal(u.hostname, 'graph.facebook.com');
    return u.pathname.endsWith('/' + rows[1].id) ? Response.json(rows[1]) : Response.json({});
  };
  try {
    await Promise.all([handleLeadgenEvent({ leadgenId: rows[1].id, pageId, formId }, {}), ...rows.map(run)]);
  } finally {
    global.fetch = oldFetch;
    process.env = env;
  }
  const before = await db.metaLeadEvent.findMany({ where: { formId } });
  assert.ok(
    before.every((r) => !!r.customerId),
    JSON.stringify(before.map((v) => v.error)),
  );
  assert.equal(new Set(before.map((r) => r.customerId)).size, 1);
  const customerId = before[0].customerId!;
  const counts = async () =>
    Promise.all([
      db.leadAlert.count({ where: { customerId } }),
      db.task.count({ where: { customerId } }),
      db.followUp.count({ where: { customerId } }),
    ]);
  const initial = await counts();
  for (let i = 0; i < 3; i++) await run(rows[1]);
  assert.deepEqual(await counts(), initial);
  await ingestWhatsAppWebhook(cloud(p, id + 'c', { source_type: 'ad', source_id: id + 'C' }));
  const leads = await db.customerLeadAttribution.findMany({
    where: { customerId },
    orderBy: { occurredAt: 'asc' },
  });
  assert.deepEqual(
    leads.map((v) => v.adId),
    [id + 'A', id + 'B', id + 'C'],
  );
  const subs = await db.leadSubmission.findMany({ where: { customerId } });
  assert.equal(subs.length, 2);
  assert.equal(new Set(subs.map((s) => s.raw)).size, 2);
});
test('T03 T04 queue, concurrent claim, reject and replay', async (t) => {
  await registerWa(t,'qa');
  const previousSource=process.env.GUPSHUP_SOURCE_NUMBER;
  process.env.GUPSHUP_SOURCE_NUMBER='+19195550101';
  t.after(()=>{if(previousSource)process.env.GUPSHUP_SOURCE_NUMBER=previousSource;else delete process.env.GUPSHUP_SOURCE_NUMBER;});
  const { user, c, p } = await fixture(t),
    id = marker(),
    n = phone();
  const incoming = (suffix: string) => cloud(n, id + suffix);
  const v2 = {
    app: 'inbox',
    type: 'message',
    version: 2,
    timestamp: Date.now(),
    payload: {
      id: id + 'gs',
      source: phone(),
      type: 'text',
      sender: { name: 'Review' },
      payload: { text: 'hello' },
    },
  };
  t.after(() => db.whatsAppUnmatchedMessage.deleteMany({ where: { sourceMessageId: { startsWith: id } } }));
  assert.equal((await ingestWhatsAppWebhook(v2)).createdCustomers, 0);
  await ingestWhatsAppWebhook(incoming('a'));
  const key = async (s: string) =>
    'thread:' +
    (await db.whatsAppUnmatchedMessage.findFirstOrThrow({ where: { sourceMessageId: id + s } }))
      .canonicalConversationId;
  const a = await key('a');
  const secondAdmin = await db.user.create({
    data: { role: 'ADMIN', name: 'Verifier', email: marker() + '@example.test', passwordHash: 'isolated' },
  });
  t.after(async () => {
    await db.user.delete({ where: { id: secondAdmin.id } });
  });
  const claim = (as = user) => linkUnmatchedNumber(as, { key: a, customerId: c.id });
  assert.equal(
    (await Promise.allSettled([claim(), claim(secondAdmin)])).filter((r) => r.status === 'fulfilled').length,
    1,
  );
  assert.equal(await db.whatsAppMessage.count({ where: { customerId: c.id, sourceMessageId: id + 'a' } }), 1);
  const r = phone(),
    second = phone();
  const reject = cloud(r, id + 'b');
  await ingestWhatsAppWebhook(reject);
  await linkUnmatchedNumber(user, { key: await key('b'), action: 'reject' });
  assert.equal((await ingestWhatsAppWebhook(reject)).createdCustomers, 0);
  await ingestWhatsAppWebhook(cloud(second, id + 'd'));
  const result = await linkUnmatchedNumber(user, { key: await key('d'), action: 'create' });
  assert.ok(result.customerId);
  await deleteTestCustomers({ where: { id: result.customerId } });
  assert.notEqual(n, p);
});
test('T05 enrichment preserves manual clear and nonempty values', async (t) => {
  const { c, user } = await fixture(t);
  const before = { ...c, city: 'Old', companyName: 'Mine' };
  await db.customer.update({
    where: { id: c.id },
    data: { companyName: 'Mine', manualFields: manualChanges(before, { city: '' }, user.id) },
  });
  await db.$transaction((tx) =>
    enrichLead(
      tx,
      c.id,
      { city: 'New', companyName: 'Replacement', country: 'Australia', name: '' },
      marker(),
      new Date(),
    ),
  );
  const result = await get(c.id);
  assert.deepEqual(
    [result.city, result.companyName, result.country, result.name],
    ['', 'Mine', 'Australia', c.name],
  );
  assert.equal(await db.crmConflict.count({ where: { customerId: c.id } }), 2);
});
test('T06 T15 T16 manual contact, correction, reschedule, stale rows and note', async (t) => {
  await registerWa(t,'qa');
  const { c, user, p, act } = await fixture(t);
  const ok = async (v: unknown) => {
    const r = await act(v);
    assert.ok(r.ok, r.error);
  };
  await ok({ action: 'note', content: '16:30 · 这个客户要 50 张床垫' + 'LongText外贸'.repeat(200) });
  assert.equal((await get(c.id)).firstContactAt, null);
  await ok({ action: 'plan', title: 'review', due: new Date(Date.now() - 86400000).toISOString() });
  const task = () => db.task.findFirstOrThrow({ where: { customerId: c.id, title: 'review' } });
  const adjust = async (change: object) => {
    const v = await task();
    return ok({ action: 'adjust', updatedAt: v.updatedAt.toISOString(), taskId: v.id, ...change });
  };
  await adjust({ due: new Date().toISOString() });
  await adjust({ done: true });
  assert.equal((await task()).status, 'DONE');
  await ingestWhatsAppWebhook(cloud(p, marker()));
  await ok({ action: 'contact', contacted: true, reason: 'meeting' });
  const item = () => workRows({ id: c.id }, [c.id]).then((r) => r.get(c.id)!);
  assert.deepEqual([(await item()).fresh, (await item()).reply], [false, 1]);
  await ok({ action: 'contact', contacted: false, reason: 'wrong person' });
  assert.deepEqual([(await item()).fresh, (await item()).contact, (await item()).reply], [true, false, 1]);
  const stale = await workCommand(user, {
    targets: [{ id: c.id, version: c.updatedAt.toISOString() }],
    change: { action: 'note', content: 'stale' },
  });
  assert.equal(stale.results[0].ok, false);
});
test('T08 T09 T10 T11 T12 bound outbound covers only its conversation and pre-send batch', async (t) => {
  await registerWa(t,'qa','other');
  const { user, c, p } = await fixture(t);
  const id = c.id,
    now = Date.now(),
    at = (m: number) => new Date(now - (35 - m) * 60000);
  const first = async (m: number, account = 'qa') =>
    ingestWhatsAppWebhook(cloud(p, marker(), undefined, account, +at(m)));
  await first(0);
  assert.equal(isQualified(await get(id)), false);
  await db.customer.update({
    where: { id },
    data: { stage: 'QUOTED', firstContactAt: at(-1), quotedAmount: 100 },
  });
  await db.task.create({
    data: {
      customerId: id,
      description: '',
      title: 'today',
      dueDate: at(0),
      createdBy: user.id,
      type: 'FOLLOW_UP',
    },
  });
  await first(10);
  await first(25);
  const summary = () => workSummary({ id }, 'Asia/Shanghai', { views: [], stars: [], dense: false });
  const item = async (m: number) => (await workRows({ id }, [id], at(m))).get(id)!;
  const initial = await summary(),
    w = await item(30);
  assert.deepEqual([initial.todo, initial.tasks, w.incoming, w.timing?.actual], [1, 2, 3, 30]);
  const send = async () =>
    bindSend(
      user,
      {
        customerId: id,
        waId: p.slice(1),
        status: 'PENDING',
        source: 'cloud_api',
        providerAccountId: 'qa',
        requestId: randomUUID(),
        direction: 'OUTBOUND',
        sentById: user.id,
        content: 'reply',
        raw: '{}',
        sentAt: at(31),
      },
      'manual',
      w.conversationId,
    );
  const out = await send(),
    providerMessageId = marker();
  await assert.rejects(send(), /等待回执/);
  const receipt = (status: string) =>
    recordWhatsAppReceipt({
      provider: 'cloud_api',
      accountId: 'qa',
      id: providerMessageId,
      status,
      occurredAt: at(33),
    });
  await first(32);
  await receipt('SENT');
  await recordAcceptedOutbound({
    messageId: out.id,
    customerId: id,
    provider: 'cloud_api',
    providerAccountId: 'qa',
    destination: p.slice(1),
    providerMessageId,
    user,
  });
  await receipt('DELIVERED');
  await receipt('SENT');
  assert.deepEqual([(await item(35)).incoming, (await item(35)).timing?.actual], [1, 3]);
  const next = await send();
  await recordAcceptedOutbound({
    messageId: next.id,
    customerId: id,
    provider: 'cloud_api',
    providerAccountId: 'qa',
    destination: p.slice(1),
    providerMessageId: providerMessageId + '2',
    user,
  });
  await recordWhatsAppReceipt({
    provider: 'cloud_api',
    accountId: 'qa',
    id: providerMessageId + '2',
    status: 'SENT',
    occurredAt: new Date(),
  });
  const final = await summary();
  assert.deepEqual(
    [final.todo, final.tasks, final.reply, (await get(id)).stage, Number((await get(id)).quotedAmount)],
    [1, 1, 0, 'QUOTED', 100],
  );
  const alternate = phone();
  const changed = await workCommand(user, {
    targets: [{ id, version: (await get(id)).updatedAt.toISOString() }],
    change: {
      action: 'channel',
      values: {
        kind: 'WhatsApp',
        value: alternate,
        primaryContact: false,
        valid: true,
        available: true,
        blocked: false,
        note: 'secondary',
      },
    },
  });
  assert.ok(changed.results[0].ok);
  await ingestWhatsAppWebhook(cloud(alternate, marker(), undefined, 'other', +at(34)));
  const other = (await item(35)).conversationId;
  assert.ok(other && other !== w.conversationId);
  const thread = await inboxThread(user, { customerId: id, conversationId: other });
  const focused = await inboxThread(user, { customerId: id, focus: '1' });
  assert.equal(focused.activeRoom, other);
  assert.equal(focused.messages.length, 1);
  assert.equal(thread.messages.length, 1);
  assert.equal(thread.sending.businessNumber, 'other');
  assert.equal(thread.sending.recipient, alternate);
  await first(35);
  assert.equal((await item(36)).reply, 2);
  const third = await send();
  await recordAcceptedOutbound({
    messageId: third.id,
    customerId: id,
    provider: 'cloud_api',
    providerAccountId: 'qa',
    destination: p.slice(1),
    providerMessageId: providerMessageId + '3',
    user,
  });
  await recordWhatsAppReceipt({
    provider: 'cloud_api',
    accountId: 'qa',
    id: providerMessageId + '3',
    status: 'SENT',
    occurredAt: new Date(),
  });
  assert.equal((await item(36)).reply, 1);
  assert.equal((await item(36)).conversationId, other);
});
test('T13 T14 policy matrix and elapsed calendars, overnight, weekend, DST', () => {
  const rules = policyFor({ crmPolicy: null, timezone: 'Asia/Shanghai', workStartHour: 9, workEndHour: 18 });
  assert.deepEqual(
    sendKinds.map((k) => rules.messages[k]),
    sendKinds.map((_, i) => ({ contact: i < 3, reply: i < 3 })),
  );
  const check = (start: string, end: string, rule = rules.contact) =>
    elapsed(new Date(start), new Date(end), rule);
  assert.deepEqual(check('2026-12-23T22:00:00+08:00', '2026-12-24T10:00:00+08:00'), {
    actual: 720,
    working: 60,
    level: 2,
  });
  assert.equal(check('2026-12-26T10:00:00+08:00', '2026-12-26T17:00:00+08:00').working, 0);
  assert.equal(
    check('2026-12-23T23:00:00+08:00', '2026-12-24T02:00:00+08:00', {
      ...rules.reply,
      periods: [['22:00', '04:00']],
    }).working,
    180,
  );
  assert.equal(
    check('2026-03-08T00:00:00-05:00', '2026-03-08T04:00:00-04:00', {
      ...rules.reply,
      zone: 'America/New_York',
      days: [0],
      periods: [['00:00', '04:00']],
    }).working,
    180,
  );
  assert.equal(
    crmPolicy.safeParse({
      ...rules,
      contact: {
        ...rules.contact,
        periods: [
          ['08:00', '13:00'],
          ['12:00', '14:00'],
        ],
      },
    }).success,
    false,
  );
});
test('T17 exact ID difference and interrupted page', () => {
  const a = Array.from({ length: 100 }, (_, i) => String(i + 1)),
    b = a.slice(0, 93);
  const delta = reconcileIds(a, b, true);
  assert.deepEqual(delta.missing, a.slice(93));
  b.push(...delta.missing!);
  for (let i = 0; i < 2; i++) assert.deepEqual(reconcileIds(a, b, true).missing, []);
  assert.deepEqual(reconcileIds(['1', '2', '3'], ['1', '2', '4'], true).missing, ['3']);
  assert.equal(reconcileIds(a, b, false).missing, null);
});
test('T18 Excel preserves text, refuses numeric phones and formulas', async () => {
  const book = new Excel.Workbook(),
    s = book.addWorksheet('leads');
  s.addRow(['full_name', 'phone_number']);
  s.addRow(['Buyer', '0061491570006']);
  const text = async () => workbookText(new Uint8Array(await book.xlsx.writeBuffer()));
  assert.ok((await text()).includes('0061491570006'));
  s.getCell('B2').value = 6100123456;
  await assert.rejects(text, /数值/);
  s.getCell('B2').value = { formula: '1+1', result: 2 };
  await assert.rejects(text, /公式/);
});
test('T20 T21 canonical phone and no primary contact', async () => {
  const user = await admin(),
    name = marker();
  assert.deepEqual(
    ['0491 570 006', '+61491570006', '0061491570006'].map((v) => canonicalPhone(v, 'AU')),
    Array(3).fill('+61491570006'),
  );
  assert.equal(canonicalPhone('0491 570 006'), null);
  await assert.rejects(
    saveCustomer({ name, ownerId: user.id, inquiryAt: dayKey(new Date(), 'Asia/Shanghai') }, user),
  );
  const reviews = await db.crmReview.findMany({
    where: { actorId: user.id, payload: { path: '$.name', equals: name } },
  });
  await db.crmReview.deleteMany({ where: { id: { in: reviews.map((v) => v.id) } } });
  assert.equal(reviews.length, 1);
});
test('T22 T23 T33 company scope, primary number, opt-out and forbidden profiles', async (t) => {
  const { c, user, p, act } = await fixture(t),
    other = await fixture(t);
  const sales = await db.user.findFirstOrThrow({ where: { role: 'SALES', isActive: true } });
  await assert.rejects(readProfile(sales, { customerId: c.id }));
  await assert.rejects(policySettings(sales));
  const co = await db.crmCompany.create({ data: { name: marker(), domain: 'qa.invalid' } });
  t.after(async () => {
    await db.crmCompany.delete({ where: { id: co.id } });
  });
  for (const [i, x] of [act, other.act].entries())
    assert.ok((await x({ action: 'company', companyId: co.id, primary: i === 0 })).ok);
  await db.order.create({
    data: { orderNo: marker(), notes: '', customerId: c.id, createdBy: user.id, amountRMB: 100, currency: 'USD' },
  });
  const profile = await readProfile(user, { customerId: other.c.id });
  assert.equal(profile.contacts.length, 2);
  assert.equal(profile.totals[2], 1);
  assert.ok(
    (
      await act({
        action: 'channel',
        values: {
          kind: 'WhatsApp',
          value: phone(),
          primaryContact: true,
          blocked: false,
          available: null,
          valid: true,
          note: 'verified',
        },
      })
    ).ok,
  );
  await db.customer.update({ where: { id: c.id }, data: { whatsappOptInStatus: 'OPTED_OUT' } });
  await assert.rejects(
    bindSend(
      user,
      {
        customerId: c.id,
        waId: p.slice(1),
        source: 'cloud_api',
        providerAccountId: 'qa',
        direction: 'OUTBOUND',
        sentAt: new Date(),
        content: 'blocked',
        raw: '{}',
      },
      'manual',
    ),
    /退订/,
  );
});
test('T24 T25 T26 T27 T29 cohort model changes but transaction remains locked', async (t) => {
  const { c, user } = await fixture(t),
    other = await fixture(t);
  const ad = marker(),
    at = (day: number) => new Date('2026-05-' + String(day).padStart(2, '0') + 'T04:00:00Z');
  const add = (day: number) =>
    db.customerLeadAttribution.create({
      data: {
        customerId: c.id,
        leadKey: ad + day,
        accountId: ad,
        adId: ad + day,
        occurredAt: at(day),
        status: 'MATCHED',
        source: 'WEBHOOK',
      },
    });
  t.after(() => db.adDailyMetric.deleteMany({ where: { accountId: ad } }));
  for (const n of [2, 4, 8]) {
    await add(n);
    await db.adDailyMetric.create({
      data: { accountId: ad, metricDate: at(n), adId: ad + n, currency: 'USD', spend: n === 4 ? 50 : 25 },
    });
  }
  await db.adDailyMetric.create({
    data: {
      accountId: ad,
      metricDate: at(4),
      adId: ad + 4,
      currency: 'USD',
      spend: 100,
      grain: 'COUNTRY',
      country: 'AU',
    },
  });
  async function order(customerId: string, cancel = false) {
    const deal = await db.deal.create({
      data: {
        customerId,
        dealAmount: 500,
        productCost: 100,
        grossProfit: 400,
        grossMargin: 0.8,
        currency: 'USD',
        dealDate: at(6),
      },
    });
    const o = await db.order.create({
      data: {
        customerId,
        orderNo: marker(),
        notes: '',
        dealId: deal.id,
        createdBy: user.id,
        orderDate: at(6),
        currency: 'USD',
        amountRMB: 3000,
        ...(cancel ? { status: 'CANCELLED' } : {}),
      },
    });
    return freezeOrderAttribution(db, o.id, customerId, o.orderDate);
  }
  const frozen = await order(c.id);
  await order(other.c.id);
  await order(c.id, true);
  assert.equal(frozen.lastLeadKey, ad + 4);
  const options = { preset: 'custom', from: '2026-05-01', to: '2026-05-10' };
  const report = async (model: string) => (await adsAnalytics({ ...options, model }, user)).current;
  for (const model of ['first', 'last']) {
    const r = await report(model);
    assert.equal(r.rows.find((row) => row.customerIds.includes(c.id))?.id, ad + (model === 'first' ? 2 : 8));
    assert.equal(r.rows.find((row) => row.orderIds.includes(frozen.orderId))?.id, ad + 4);
    const sum = r.summaries.find((v) => v.currency === 'USD')!;
    assert.deepEqual(
      [sum.spend, sum.attributedRevenue, sum.unattributedRevenue, sum.revenue, sum.roas],
      ['100.00', '500.00', '500.00', '1000.00', 5],
    );
  }
  t.after(() => db.metaAdCoverage.deleteMany({ where: { accountId: ad } }));
  await db.metaAdCoverage.create({
    data: { accountId: ad, metricDate: at(4), grain: 'AD', runId: 'isolated', status: 'PARTIAL' },
  });
  const incomplete = await report('first');
  assert.equal(incomplete.incomplete, true);
  assert.ok(incomplete.summaries.every((s) => s.roas === null && s.cpql === null));
  await add(1);
  assert.equal((await freezeOrderAttribution(db, frozen.orderId, c.id, at(9))).lastLeadKey, ad + 4);
  assert.equal((await adsAnalytics({ ...options, group: 'creative' }, user)).current.summaries[0].spend, null);
  assert.throws(
    () => analyticsWindow(analyticsQuery.parse({ ...options, to: '2028-05-01' }), 'Asia/Shanghai'),
    /366/,
  );
});
test('T28 fixture ratios have independent denominators', () => {
  const data = [
    ['A', 'REPLIED', true, true],
    ['B', 'QUOTED', null, false],
    ['C', 'REPLIED', true, false],
    ['A', 'INVALID', false, false],
  ].map(([grade, stage, q, checked]) => ({
    leadGrade: String(grade),
    stage: String(stage),
    isQualified: q as boolean | null,
    checked,
  }));
  assert.deepEqual(
    [
      data.filter(isQualified).length,
      data.length,
      data.filter(isEffective).length,
      data.filter((v) => isGoodGrade(v.leadGrade)).length,
      data.filter((v) => v.checked).length,
      data.length,
    ],
    [3, 4, 2, 3, 1, 4],
  );
});

import { reconcileIntake } from '../services/crm-intake-service';
import { previewMeta, commitMeta } from '../services/meta-import-service';
import { assignCustomers } from '../services/lead-assignment-service';
import { activeWarnings, syncWarnings } from '../services/crm-warning-service';
import { sendWhatsAppMessage } from '../services/whatsapp-message-service';
import { settleConfirmed } from '../services/crm-reply-service';

test('T17 T18 T19 paged Graph adapter, 100/93, historical replay and token failure', async (t) => {
  const user = await admin(),
    formId = marker(),
    pageId = marker(),
    runs: string[] = [],
    p = phone();
  const oldFetch = global.fetch,
    env = { ...process.env };
  t.after(async () => {
    global.fetch = oldFetch;
    for (const k of ['META_PAGE_ID', 'META_PAGE_ACCESS_TOKEN'])
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    await db.metaLeadForm.deleteMany({ where: { formId } });
    await db.metaLeadEvent.deleteMany({ where: { formId } });
    await db.metaImportRun.deleteMany({ where: { id: { in: runs } } });
    await deleteTestCustomers({ where: { name: { startsWith: formId } } });
  });
  await db.metaLeadForm.create({ data: { formId, pageId, name: 'Synthetic Form' } });
  const list = Array.from({ length: 100 }, (_, i) => ({
    id: formId + i,
    page_id: pageId,
    form_id: formId,
    platform: 'facebook',
    created_time: '2025-06-12T14:00:00+0000',
    field_data: [
      { name: 'full_name', values: [formId + ' Buyer ' + i] },
      { name: 'phone_number', values: [p.slice(0, -3) + String(i).padStart(3, '0')] },
      { name: 'country', values: ['AU'] },
    ],
  }));
  await db.metaLeadEvent.createMany({
    data: list.slice(0, 93).map((r) => ({
      formId,
      pageId,
      leadgenId: r.id,
      rawPayload: {},
      metaCreatedAt: new Date(r.created_time),
      status: 'LINKED',
      error: '',
    })),
  });
  process.env.META_PAGE_ID = pageId;
  process.env.META_PAGE_ACCESS_TOKEN = 'synthetic';
  let fail = false;
  global.fetch = async (input) => {
    const u = new URL(String(input));
    if (u.hostname !== 'graph.facebook.com') throw Error('Unexpected request');
    if (u.searchParams.has('after'))
      return fail
        ? Response.json({ error: { code: 190 } }, { status: 401 })
        : Response.json({ data: list.slice(65) });
    return Response.json({
      data: list.slice(0, 65),
      paging: { next: 'https://graph.facebook.com/' + formId + '/leads?after=next' },
    });
  };
  const check = () => reconcileIntake(user, { formId, from: '2025-06-01', to: '2025-06-30' });
  const first = await check();
  assert.equal(first.missing?.length, 7, first.error);
  const draft = await previewMeta({ filename: 'test.csv', text: first.batches[0] }, user);
  runs.push(draft.token);
  assert.equal(draft.rows.filter((v) => v.status === 'NEW').length, 7, draft.rows.map((r) => r.reason).join('/'));
  const input = {
    token: draft.token,
    rows: draft.rows.map((r) => r.row),
    confirmed: true,
    allowPendingTranslation: true,
    historical: true,
    ownerId: user.id,
  };
  await commitMeta(input, user);
  await commitMeta(input, user);
  for (let i = 0; i < 2; i++) assert.equal((await check()).missing?.length, 0);
  const historical = await db.customer.findMany({
    where: { name: { startsWith: formId } },
    include: { submissions: true },
  });
  assert.equal(historical.length, 7);
  assert.ok(
    historical.every(
      (c) =>
        c.historyState === 'REVIEW' &&
        c.submissions.length === 1 &&
        c.submissions[0].occurredAt.toISOString() === '2025-06-12T14:00:00.000Z',
    ),
  );
  const customerId = { in: historical.map((c) => c.id) };
  assert.equal(await db.leadAlert.count({ where: { customerId } }), 0);
  assert.equal(await db.advertisingFeedback.count({ where: { customerId } }), 0);
  fail = true;
  const broken = await check();
  assert.equal(broken.missing, null);
  assert.match(broken.error, /TOKEN_EXPIRED/);
});
test('T15 T33 versioned transfer skips one stale customer, old owner loses access', async (t) => {
  const x = await fixture(t),
    y = await fixture(t);
  const users = await db.user.findMany({ where: { role: 'SALES', isActive: true }, take: 2 });
  const [a, b] = [users[0], users[1] || x.user];
  const ids = [x.c.id, y.c.id];
  await db.customer.updateMany({ where: { id: { in: ids } }, data: { ownerId: a.id } });
  const versions = await Promise.all(ids.map(async (id) => ({ id, at: (await get(id)).updatedAt.toISOString() })));
  await db.customer.update({ where: { id: y.c.id }, data: { updatedAt: new Date(Date.now() + 1e4) } });
  const args = { ids, ownerId: b.id, versions };
  await assert.rejects(assignCustomers(args, a), /管理员/);
  const result = await assignCustomers(args, x.user);
  assert.equal(result.assigned, 1);
  assert.deepEqual(result.skipped, [y.c.id]);
  assert.equal((await get(y.c.id)).ownerId, a.id);
  await assert.rejects(readProfile(a, { customerId: x.c.id }));
});
test('T14 deterministic in-app warnings and resolution without push', async (t) => {
  const { user, c, act } = await fixture(t);
  await db.customer.update({
    where: { id: c.id },
    data: { createdAt: new Date(Date.now() - 86400000 * 7), inquiryAt: new Date(), pendingAssignment: false },
  });
  const now = new Date(),
    since = new Date(Date.now() - 10e3);
  // The existing workflow job calls this safety pass, without starting a second scheduler.
  await syncWarnings(user, now);
  await syncWarnings(user, now);
  const rows = await db.leadAlert.findMany({ where: { customerId: c.id, kind: { startsWith: 'CRM_' } } });
  assert.equal(rows.length, 1);
  assert.ok(rows[0].sentAt);
  const open = async () => (await activeWarnings(user, now, since)).filter((v) => v.href.endsWith(c.id));
  assert.equal((await open()).length, 1);
  await act({ action: 'contact', contacted: true, reason: 'manual receipt' });
  assert.equal((await open()).length, 0);
});
test('T07 T13 message evidence, disabled automation, repeated and unknown sends', async (t) => {
  await registerWa(t,'qa');
  const { user, c, p } = await fixture(t);
  await ingestWhatsAppWebhook(cloud(p, marker()));
  const room = await db.crmInbound.findFirstOrThrow({ where: { customerId: c.id } });
  for (const [i, kind] of [
    'welcome',
    'offline',
    'icebreaker',
    'autoAnswer',
    'quick',
    'draft',
    'manual',
  ].entries()) {
    const requestId = randomUUID();
    const m = await bindSend(
      user,
      {
        requestId,
        customerId: c.id,
        raw: '{}',
        sentAt: new Date(),
        sentById: user.id,
        direction: 'OUTBOUND',
        providerAccountId: 'qa',
        source: 'cloud_api',
        waId: p.slice(1),
        status: 'PENDING',
        messageType: i % 3 === 0 ? 'TEMPLATE' : i % 3 === 1 ? 'TEXT' : 'IMAGE',
        content: 'test',
      },
      kind as (typeof sendKinds)[number],
      room.conversationId,
      i % 3 === 0 ? 'tpl' : undefined,
    );
    assert.equal(m.countsContact, i >= 4);
    assert.equal(m.countsReply, i >= 4);
    for (const status of ['ENQUEUED', 'UNKNOWN', 'FAILED', 'SENT', 'READ']) {
      const settled = await db.$transaction(async (tx) =>
        settleConfirmed(tx, await tx.whatsAppMessage.update({ where: { id: m.id }, data: { status } })),
      );
      assert.equal(settled, status === 'SENT');
      if (i < 4) {
        assert.equal((await get(c.id)).firstContactAt, null);
        assert.equal(await db.crmInbound.count({ where: { customerId: c.id, answeredBy: null } }), 1);
      }
    }
  }
  const requestId = randomUUID();
  await db.whatsAppMessage.create({
    data: {
      customerId: c.id,
      requestId,
      sendKind: 'manual',
      sentById: user.id,
      status: 'UNKNOWN',
      source: 'cloud_api',
      content: 'same',
      sentAt: new Date(),
      direction: 'OUTBOUND',
      raw: '{}',
    },
  });
  for (let n = 0; n < 2; n++)
    assert.equal(
      (await sendWhatsAppMessage({ customerId: c.id, requestId, content: 'same' }, user)).message.status,
      'UNKNOWN',
    );
  assert.equal(await db.whatsAppMessage.count({ where: { requestId } }), 1);
});

import { decideReview } from '../services/crm-intake-service';
test('T21 T33 concurrent review resolution preserves the source and one audit', async (t) => {
  const actor = await admin();
  const r = await db.crmReview.create({
    data: {
      actorId: actor.id,
      reason: 'contact requires verification',
      key: marker(),
      payload: { ref: 'qa-only' },
    },
  });
  t.after(async () => {
    await db.identityAudit.deleteMany({ where: { entityId: r.id } });
    await db.crmReview.delete({ where: { id: r.id } });
  });
  const cmd = { id: r.id, version: r.updatedAt.toISOString(), decision: 'RESOLVED', note: 'verified offline' };
  await assert.rejects(decideReview({ ...actor, role: 'SALES' }, cmd));
  const done = await Promise.allSettled([decideReview(actor, cmd), decideReview(actor, cmd)]);
  assert.equal(done.filter((v) => v.status === 'fulfilled').length, 1);
  assert.equal(await db.identityAudit.count({ where: { entityId: r.id, entityType: 'CRM_REVIEW' } }), 1);
  assert.deepEqual((await db.crmReview.findUniqueOrThrow({ where: { id: r.id } })).payload, r.payload);
});

import { crmChannels } from '../lib/crm-policy';
test('T23 verified time zone, eighteen profile fields and all twelve channel types', async (t) => {
  const { user, c, act } = await fixture(t);
  const fields = {
    remarkName: 'Harbour',
    gender: '未说明',
    province: 'NSW',
    contactTimezone: 'Australia/Sydney',
    preferredLanguage: 'English',
    preferredChannel: 'WhatsApp',
    jobTitle: 'Purchaser',
    address: 'Sydney',
  };
  assert.ok((await act({ action: 'fields', values: fields })).ok);
  await assert.rejects(act({ action: 'fields', values: { contactTimezone: 'Unknown/Invalid' } }));
  assert.equal(crmChannels.length, 12);
  for (const kind of crmChannels) {
    const value =
      kind === '邮箱'
        ? marker() + '@example.test'
        : ['WhatsApp', '手机', '固定电话'].includes(kind)
          ? phone()
          : marker();
    const decision = await act({
      action: 'channel',
      values: { kind, value, valid: true, blocked: false, primaryContact: false, note: 'second', available: null },
    });
    assert.ok(decision.ok, decision.error);
  }
  const { customer, logs } = await readProfile(user, { customerId: c.id });
  for (const key of [
    'id',
    'avatarUrl',
    'name',
    'remarkName',
    'gender',
    'owner',
    'country',
    'province',
    'city',
    'contactTimezone',
    'language',
    'preferredLanguage',
    'address',
    'inquiryAt',
    'createdAt',
    'updatedAt',
    'notes',
  ])
    assert.ok(key in customer, key);
  assert.equal(customer.name, c.name);
  assert.equal(customer.remarkName, fields.remarkName);
  assert.equal(customer.crmChannels.length, 12);
  assert.equal(logs.filter((l) => l.reason === 'channel').length, 12);
  assert.equal(dayKey(new Date('2026-12-03T13:05:00Z'), customer.contactTimezone!), '2026-12-04');
  assert.equal(dayKey(new Date('2026-06-03T13:05:00Z'), customer.contactTimezone!), '2026-06-03');
});
test('T29 adjacent CRM days, 7/14 days and owner filters suppress unsupported spend', async (t) => {
  const { user, c } = await fixture(t);
  const day = (date: string) =>
    analyticsWindow(analyticsQuery.parse({ preset: 'custom', from: date, to: date }), 'Asia/Shanghai');
  const w = day('2026-04-03');
  assert.equal(+w.end, +day('2026-04-04').start);
  assert.equal(w.start.toISOString(), '2026-04-02T16:00:00.000Z');
  for (const n of [7, 14])
    assert.equal(analyticsWindow(analyticsQuery.parse({ preset: n + 'd' }), 'Asia/Shanghai').days, n);
  const adId = marker();
  await db.customerLeadAttribution.create({
    data: { customerId: c.id, leadKey: marker(), occurredAt: w.end, adId, status: 'MATCHED', source: 'WEBHOOK' },
  });
  const read = async (date: string) =>
    (await adsAnalytics({ preset: 'custom', from: date, to: date, ownerId: user.id, adId }, user)).current;
  assert.equal((await read('2026-04-03')).people.length, 0);
  const r = await read('2026-04-04');
  assert.equal(r.people.length, 1);
  assert.equal(r.rows[0].spend, null);
  assert.equal(r.rows[0].roas, null);
});

import { markNotificationsSeen } from '../services/mobile-app-service';
test('T06 notification read, number retrieval, open thread, failed draft, manual correction and real evidence', async (t) => {
  const { user, c, act, p } = await fixture(t);
  const fresh = async () => (await workRows({ id: c.id }, [c.id])).get(c.id)!.fresh;
  const originalSeen = await db.notificationSeen.findUnique({ where: { userId: user.id } });
  t.after(async () => {
    if (originalSeen)
      await db.notificationSeen.update({ where: { userId: user.id }, data: { seenAt: originalSeen.seenAt } });
    else await db.notificationSeen.deleteMany({ where: { userId: user.id } });
  });
  await markNotificationsSeen(user, { seenAt: new Date().toISOString() });
  assert.ok(await fresh());
  assert.equal((await readProfile(user, { customerId: c.id })).customer.phone, p);
  await inboxThread(user, { customerId: c.id });
  assert.ok(await fresh());
  const failed = await db.whatsAppMessage.create({
    data: {
      customerId: c.id,
      source: 'cloud_api',
      providerAccountId: 'qa',
      direction: 'OUTBOUND',
      sentAt: new Date(),
      content: 'test only',
      raw: '{}',
      sentById: user.id,
      status: 'FAILED',
    },
  });
  assert.equal(await db.$transaction((tx) => settleConfirmed(tx, failed)), false);
  assert.ok(await fresh());
  const contact = (contacted: boolean) => act({ action: 'contact', contacted, reason: 'audited phone call' });
  assert.ok((await contact(true)).ok);
  assert.equal(await fresh(), false);
  assert.ok((await contact(false)).ok);
  assert.ok(await fresh());
  const sent = await db.whatsAppMessage.update({ where: { id: failed.id }, data: { status: 'SENT' } });
  assert.ok(await db.$transaction((tx) => settleConfirmed(tx, sent)));
  assert.equal((await contact(false)).ok, false);
  assert.ok((await get(c.id)).firstContactAt);
  assert.equal(await fresh(), false);
});
test('T19 same-day historical sale, unknown customer and recovered live form remain independent', async (t) => {
  const { user, c, p, act } = await fixture(t);
  const original = new Date('2025-04-03T09:30:00.000Z'),
    label = marker(),
    leadgenId = marker(),
    pageId = marker(),
    formId = marker(),
    live = phone();
  await db.customer.update({
    where: { id: c.id },
    data: { inquiryAt: original, stage: 'WON', stageSource: 'HUMAN' },
  });
  const paid = await db.order.create({
    data: {
      orderNo: label,
      customerId: c.id,
      createdBy: user.id,
      amountRMB: 1700,
      currency: 'CNY',
      notes: 'historic',
    },
  });
  const text = [
    'id,full_name,phone_number,created_time',
    label + '0,' + c.name + ',' + p + ',2025-04-04T01:00:00Z',
    label + '1,' + label + ',' + phone() + ',2025-06-30T01:00:00Z',
  ].join('\n');
  const draft = await previewMeta({ filename: 'recovery.csv', text }, user);
  t.after(async () => {
    const e = await db.metaLeadEvent.findUnique({ where: { leadgenId } });
    await db.metaLeadEvent.deleteMany({ where: { leadgenId } });
    await db.metaImportRun.deleteMany({ where: { id: draft.token } });
    await deleteTestCustomers({ where: { OR: [{ name: label }, { id: e?.customerId || 'no-such-fixture' }] } });
  });
  assert.deepEqual(
    draft.rows.map((r) => r.status),
    ['REPEAT', 'NEW'],
  );
  await commitMeta(
    {
      token: draft.token,
      rows: draft.rows.map((r) => r.row),
      confirmed: true,
      historical: true,
      allowPendingTranslation: true,
      ownerId: user.id,
    },
    user,
  );
  const unknown = await db.customer.findFirstOrThrow({ where: { name: label } });
  assert.equal(unknown.historyState, 'REVIEW');
  const lead = {
    id: leadgenId,
    page_id: pageId,
    form_id: formId,
    platform: 'facebook',
    created_time: new Date(Date.now() - 90000).toISOString(),
    field_data: [
      { name: 'full_name', values: ['Recovered'] },
      { name: 'phone_number', values: [live] },
    ],
  };
  await db.metaLeadEvent.create({
    data: { leadgenId, pageId, formId, rawPayload: {}, receivedVia: 'POLL', error: '' },
  });
  await handleLeadgenEvent({ leadgenId, pageId, formId }, {}, undefined, {
    prefetched: { lead, raw: JSON.stringify(lead) },
  });
  const event = await db.metaLeadEvent.findUniqueOrThrow({ where: { leadgenId } });
  assert.equal(event.status, 'CREATED');
  assert.ok(event.customerId);
  assert.equal((await get(event.customerId)).historyState, null);
  assert.ok((await act({ action: 'history', state: 'ACTIVE' })).ok);
  const old = await get(c.id);
  assert.equal(old.stage, 'WON');
  assert.equal(+old.inquiryAt!, +original);
  assert.equal(Number((await db.order.findUniqueOrThrow({ where: { id: paid.id } })).amountRMB), 1700);
  assert.equal(await db.leadAlert.count({ where: { customerId: { in: [c.id, unknown.id] } } }), 0);
});

test('V4.1 X06 X07 X08 · Friday inbound through Monday receipt keeps the plan, clock, stage and later message', async t => {
  const business = 'clock-' + marker();
  await registerWa(t, business);
  const { user, c, p } = await fixture(t);
  // Fixed wall-clock times. This case must not depend on the CI runner's local day.
  const at = (day: number, time: string) => new Date('2026-12-' + day + 'T' + time + ':00+08:00');
  const settings = { crmPolicy: null, timezone: 'Asia/Shanghai', workStartHour: 9, workEndHour: 18 };
  const start = at(18, '17:50');
  const before = at(18, '17:45');
  const monday = at(21, '09:10');
  t.mock.timers.enable({ apis: ['Date'], now: +monday });
  await db.customer.update({
    where: { id: c.id }, data: { createdAt: before, inquiryAt: before, stage: 'QUOTED', stageSource: 'HUMAN' },
  });
  const plan = await db.task.create({
    data: { customerId: c.id, dueDate: at(21, '09:00'), createdBy: user.id, type: 'FOLLOW_UP', title: 'Freight', description: 'Check postcode' },
  });
  const row = async (now: Date) => (await workRows({id: c.id}, [c.id], now, settings, undefined, user)).get(c.id)!;
  const initial = await row(before);
  assert.deepEqual([initial.contact, initial.reply, initial.fresh], [true, 0, true]);
  const incoming = (time: Date, id = marker()) => ingestWhatsAppWebhook(cloud(p, id, undefined, business, +time));
  for (const time of [start, at(18, '17:59'), at(19, '08:00'), at(19, '11:00'), at(20, '15:00')])
    await incoming(time);
  const weekend = await row(at(20, '16:00'));
  assert.deepEqual([weekend.contact, weekend.reply, weekend.incoming], [false, 1, 5]);
  assert.equal(+weekend.since!, +start);
  assert.deepEqual(weekend.timing, {actual: 2770, working: 10, level: 0});
  const back = await row(monday);
  assert.deepEqual(back.timing, {actual: 3800, working: 20, level: 1});
  assert.equal(elapsed(start, monday, policyFor(settings).contact).level, 0);
  assert.equal(back.follow, 1);
  const req = randomUUID();
  const sent = await bindSend(user, {
    customerId: c.id, waId: p.slice(1), status: 'PENDING', source: 'cloud_api', providerAccountId: business,
    requestId: req, direction: 'OUTBOUND', sentById: user.id, content: 'Checking your postcode.', raw: '{}', sentAt: monday,
  }, 'manual', back.conversationId);
  const later = at(21, '09:11'), event = marker();
  t.mock.timers.setTime(+later);
  await incoming(later, event);
  await incoming(later, event);
  assert.equal((await row(later)).incoming, 6);
  const providerMessageId = marker();
  await recordAcceptedOutbound({
    messageId: sent.id, customerId: c.id, provider: 'cloud_api', providerAccountId: business,
    destination: p.slice(1), providerMessageId, user,
  });
  for(const status of ['DELIVERED','SENT','DELIVERED','READ','SENT']){
    await recordWhatsAppReceipt({provider:'cloud_api',accountId:business,id:providerMessageId,status,occurredAt:at(21, '09:12')});
  }
  const after = await row(at(21, '09:16'));
  assert.deepEqual([after.reply, after.incoming, after.follow, after.contact, after.fresh], [1, 1, 1, false, false]);
  assert.equal(+after.since!,+later);
  assert.deepEqual(after.timing,{actual:5,working:5,level:0});
  assert.equal((await get(c.id)).stage,'QUOTED');
  assert.equal((await db.task.findUniqueOrThrow({where:{id:plan.id}})).status,plan.status);
  const outbound=await db.whatsAppMessage.findMany({where:{customerId:c.id,direction:'OUTBOUND'}});
  assert.deepEqual(outbound.map(r=>[r.requestId,r.status]),[[req,'READ']]);
});
