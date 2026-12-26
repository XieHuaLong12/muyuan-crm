import { adIdentityChain } from '../services/identity-chain-service';
import { recomputeAdvertisingFeedback } from '../services/advertising-feedback-service';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { HttpError } from '../lib/auth';
import { confirmedZone } from '../lib/sales-window';
import {
  contactTurns,
  conversion,
  HOUR,
  timing,
  type Moment,
  type ContactMessage,
  type ContactRoom,
} from '../lib/contact-turns';
import { aggregateContacts, contactFilters, nextWindow, trialSlot, type Fact, type ContactPerson } from '../lib/contact-report';
import { conversationAnalytics, identityDataQuality } from '../services/identity-analytics-service';
import { contactWindowReport, loadContactEvents } from '../services/contact-window-service';

const noon = new Date('2026-05-01T00:00:00Z');
const later = (h: number, at = noon) => new Date(+at + h * HOUR);
const calendar = {
  days: [1, 2, 3, 4, 5],
  periods: [['09:00', '17:00']] as [string, string][],
  zone: 'Asia/Shanghai',
  levels: [5, 60],
};
const options = { calendar, contact: calendar, now: later(12), period: { start: later(-8), end: later(4) }, groupMinutes: 10 };
const customer = (id: string): ContactPerson => ({
  id,
  name: id,
  owner: 'sales',
  ownerName: '销售',
  country: 'US',
  buyer: 'UNKNOWN',
  grade: 'A',
  timezone: null,
  basis: 'UNKNOWN',
});
const message = (
  id: string,
  dir: 'INBOUND' | 'OUTBOUND',
  hours: number,
  overrides: Partial<ContactMessage> = {},
): ContactMessage => ({
  id,
  direction: dir,
  content: 'Price?',
  messageType: 'TEXT',
  bos: false,
  senderId: null,
  templateName: null,
  sentAt: later(hours),
  countsContact: true,
  countsReply: true,
  status: dir === 'INBOUND' ? 'RECEIVED' : 'SENT',
  ...overrides,
});
const room = (id: string, ...messages: ContactMessage[]): ContactRoom => ({
  id,
  href: '/messages?conversation=' + id,
  label: id,
  platform: 'WHATSAPP',
  messages,
});

test('V4.1 X16 · 24 h 与 72 h 首联独立分母，2/2 不推荐，100 组来自 3 人', () => {
  const facts: Fact[] = Array.from({ length: 30 }, (_, i) => {
    const at = later(i < 20 ? -96 : i < 25 ? -48 : -8);
    return {
      person: customer(String(i)),
      at,
      mode: 'sent',
      href: '',
      platform: 'WHATSAPP',
      label: '',
      replyAt: i < 10 ? later(2, at) : i === 10 ? later(45, at) : undefined,
    };
  });
  const h24 = conversion(facts, 24, noon),
    h72 = conversion(facts, 72, noon);
  assert.deepEqual([h24.numerator, h24.denominator, h24.rate, h24.watching], [10, 25, 40, 5]);
  assert.deepEqual([h72.numerator, h72.denominator, h72.rate, h72.watching], [11, 20, 55, 10]);
  const tiny = conversion(facts.slice(0, 2), 24, noon);
  assert.equal(
    trialSlot(
      [
        { ...h24, key: 0, zones: ['UTC'] },
        { ...tiny, key: 1, zones: ['UTC'] },
      ],
      20,
      noon,
      true,
    ).trial,
    null,
  );
  const cohort = Array.from({ length: 100 }, (_, i): Fact => ({
    ...facts[0],
    person: customer(String(i % 3)),
    mode: 'inbound',
  }));
  const period = { start: later(-110), end: noon };
  const report = aggregateContacts(cohort, contactFilters.parse({ clock: 'local' }), period, 'UTC', noon, 20);
  assert.equal(report.byMode.inbound?.count, 100);
  assert.equal(report.byMode.inbound?.customers, 3);
  assert.equal(report.unknown, 100);
  assert.equal(report.list.length, 25);
  assert.equal(aggregateContacts(cohort, contactFilters.parse({ clock: 'beijing' }), period, 'UTC', noon, 20).unknown, 0);
});

test('V4.1 X16 · 跨期、业务号隔离、未知自动化、连发与重复、邀请不计、时限成熟与工作日', () => {
  const result = contactTurns(
    {
      rooms: [
        room(
          'a',
          message('failed', 'OUTBOUND', -7, { status: 'FAILED' }),
          message('invite', 'OUTBOUND', -5, { countsContact: false, countsReply: false }),
          message('ask', 'INBOUND', -2),
          message('send', 'OUTBOUND', -1.5),
          message('pdf', 'OUTBOUND', -1.48),
          message('auto', 'INBOUND', -1, { content: 'Thank you for contacting our company' }),
          message('reply', 'INBOUND', 2, { externalKey: 'known' }),
          message('repeat', 'INBOUND', 2.01, { externalKey: 'known' }),
          message('follow', 'OUTBOUND', 2.3),
          message('next', 'INBOUND', 2.5, { human: null }),
          message('retry', 'INBOUND', 2.8, { human: true }),
        ),
        room('b', message('other', 'INBOUND', -0.5), message('other2', 'INBOUND', 1.4)),
      ],
      reviews: new Map(),
    },
    options,
  );
  const mode = (key: Moment['mode']) => result.events.filter((e) => e.mode === key);
  assert.equal(mode('sent').length, 1);
  assert.equal(mode('followup').length, 1);
  assert.equal(mode('replies').length, 2);
  assert.equal(mode('replies')[0].minutes, 210);
  assert.equal(mode('first').length, 1);
  assert.equal(mode('speed').filter((e) => e.label === 'b').length, 1);
  assert.equal(mode('speed').find((e) => e.label === 'a')!.working, 0);
  assert.deepEqual(result.exclusions, { automation: 1, system: 1, unknown: 1, duplicate: 1, unconfirmed: 1 });
  const after = contactTurns(
    {
      rooms: [room('a', message('early', 'OUTBOUND', -200), message('next', 'OUTBOUND', -2), message('post', 'INBOUND', 8))],
      reviews: new Map(),
    },
    options,
  );
  assert.equal(
    after.events.some((e) => e.mode === 'sent'),
    false,
  );
  assert.equal(after.events.find((e) => e.mode === 'followup')!.replyAt!.toISOString(), later(8).toISOString());
  const sla = timing([
    { ...mode('sent')[0], age: 2, minutes: 1 },
    { ...mode('sent')[0], age: 70 },
    { ...mode('sent')[0], age: 75, minutes: 4 },
  ]);
  assert.deepEqual(sla.within5, { numerator: 1, denominator: 2, rate: 50 });
  assert.deepEqual(sla.within60, { numerator: 1, denominator: 2, rate: 50 });
  assert.equal(sla.pending, 1);
});

test('V4.1 X16 · 在途来信不被上一条发送误覆盖，人工确认不能猜会话，时区与夏令时按目标日', () => {
  const result = contactTurns(
    {
      reviews: new Map(),
      manualAt: later(-4),
      rooms: [
        room(
          'one',
          message('a', 'INBOUND', 0, { answeredBy: 'out' }),
          message('b', 'INBOUND', 0.01, { answeredBy: null }),
          message('out', 'OUTBOUND', 0.03),
        ),
      ],
    },
    options,
  );
  const speed = result.events.filter((e) => e.mode === 'speed');
  assert.equal(speed.length, 2);
  assert.equal(timing(speed).pending, 1);
  assert.equal(conversion([result.first], 24, later(30)).unknown, 1);
  assert.equal(confirmedZone({ countryCode: 'US' }).timezone, null);
  assert.equal(confirmedZone({ city: 'Sydney', countryCode: 'AU' }).basis, 'CITY');
  assert.equal(nextWindow('America/New_York', 0, 9, new Date('2026-03-06T12:00:00Z'))!.beijing, '2026-03-09 21:00');
  assert.equal(nextWindow('America/New_York', 6, 2, new Date('2026-03-06T12:00:00Z'))!.local, '2026-03-15 02:00');
  const trial = trialSlot(
    [
      { ...conversion([], 24, noon), denominator: 60, rate: 90, interval: [85, 95], zones: ['Asia/Tokyo'], key: 4 },
      { ...conversion([], 24, noon), denominator: 60, rate: 10, interval: [5, 15], zones: ['Asia/Tokyo'], key: 9 },
    ],
    20,
    noon,
    true,
  );
  assert.equal(trial.trial?.key, 4);
});

test('V4.1 X16 · 隔离库首联跨月读取、权限、首联时段与工作台待回一致', async (t) => {
  const [admin, sales] = await Promise.all(
    ['ADMIN', 'SALES'].map((role) => db.user.findFirstOrThrow({ where: { role, isActive: true } })),
  );
  await assert.rejects(contactWindowReport(sales), (e) => e instanceof HttpError && e.status === 403);
  const q = { from: '2026-04-30', to: '2026-04-30', mode: 'sent', product: randomUUID(), clock: 'local' };
  const c = await db.customer.create({
    data: {
      name: 'X16 隔离',
      ownerId: admin.id,
      productInterest: q.product,
      inquiryAt: later(-15),
      contactTimezone: 'Asia/Tokyo',
      countryCode: 'JP',
      country: '日本',
      stage: 'QUOTED',
      leadGrade: 'C',
    },
  });
  t.after(async () => {
    await db.whatsAppMessage.deleteMany({ where: { customerId: c.id } });
    await db.customer.delete({ where: { id: c.id } });
  });
  const rows = [
    ['main', 'OUTBOUND', -12, 'Good morning'],
    ['other', 'INBOUND', -10, 'Price?'],
    ['main', 'INBOUND', 2, 'MOQ?'],
  ] as const;
  await db.whatsAppMessage.createMany({
    data: rows.map(([providerAccountId, direction, h, content]) => ({
      customerId: c.id,
      providerAccountId,
      direction,
      sentAt: later(h),
      content,
      raw: '{}',
      waId: c.id,
      status: direction === 'INBOUND' ? 'RECEIVED' : 'SENT',
    })),
  });
  const report = await contactWindowReport(admin, q, later(100));
  assert.equal(report.selected.h24.numerator, 1);
  assert.equal(report.selected.h72.denominator, 1);
  assert.equal(report.byMode.queue?.count, 2);
  assert.match(report.list[0].reply!, /2026-05-01/);
  assert.equal((await contactWindowReport(admin, { ...q, segment: 'qualified' }, later(100))).customers, 0);
  assert.equal(JSON.stringify(report).includes('Good morning'), false);
});

test('V4.1 X16 · 业务号撤权后只保留可见来信，未关联和规范会话均按账号过滤', async (t) => {
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const key = () => randomUUID().replaceAll('-', '').repeat(2);
  const source = 'whatsapp_web',
    blocked = randomUUID(),
    active = randomUUID();
  const rule = key(),
    product = randomUUID();
  const q = { preset: 'custom', product, from: '2026-04-28', to: '2026-05-02' };
  const c = await db.customer.create({
    data: { name: '隔离撤权分析', ownerId: admin.id, productInterest: product, inquiryAt: later(-48) },
  });
  const customerId = c.id;
  const unmatched: string[] = [];
  t.after(async () => {
    await db.advertisingFeedback.deleteMany({ where: { customerId } });
    await db.customerLeadAttribution.deleteMany({ where: { customerId } });
    await db.whatsAppUnmatchedMessage.deleteMany({ where: { id: { in: unmatched } } });
    await db.inboxBusinessPolicy.deleteMany({ where: { key: rule } });
    await db.whatsAppMessage.deleteMany({ where: { customerId } });
    await db.whatsAppConversation.deleteMany({ where: { contact: { customerId } } });
    await db.whatsAppContact.deleteMany({ where: { customerId } });
    await db.customer.delete({ where: { id: customerId } });
  });
  const before = await identityDataQuality(q, admin);
  for (const [index, id] of [blocked, active].entries()) {
    const accountId = id;
    const contact = await db.whatsAppContact.create({
      data: { customerId, provider: source, accountId, peerId: customerId, identityKey: key() },
    });
    const room = await db.whatsAppConversation.create({
      data: { contactId: contact.id, identityKey: key(), externalId: randomUUID() },
    });
    const message = { customerId, raw: '{}', waId: customerId, direction: 'INBOUND', status: 'RECEIVED', sentAt: later(index) };
    await db.whatsAppMessage.create({
      data: { ...message, conversationId: room.id, source: 'legacy', providerAccountId: null, content: 'room-' + accountId },
    });
    await db.whatsAppMessage.create({
      data: { ...message, source, providerAccountId: accountId, content: 'raw-' + accountId },
    });
    const pending = await db.whatsAppUnmatchedMessage.create({
      data: {
        userId: admin.id,
        provider: source,
        providerAccountId: accountId,
        accountPhone: '',
        conversationId: room.externalId,
        sourceKey: key(),
        sourceMessageId: key(),
        sentAt: later(index),
        direction: 'INBOUND',
        attachments: '[]',
        reason: 'AMBIGUOUS',
        content: 'pending-' + accountId,
      },
    });
    unmatched.push(pending.id);
  }
  assert.equal((await conversationAnalytics(q, admin)).total, 2);
  await db.inboxBusinessPolicy.create({
    data: {
      key: rule,
      provider: source,
      accountId: blocked,
      brand: '隔离',
      alias: '撤权',
      mode: 'REVOKED',
      updatedBy: admin.id,
    },
  });
  const after = await identityDataQuality(q, admin);
  assert.equal(after.ambiguousMessages, before.ambiguousMessages + 1);
  assert.equal(after.pendingMessages, before.pendingMessages + 1);
  assert.equal(after.missingConversations, before.missingConversations + 1);
  const conversation = await conversationAnalytics(q, admin);
  assert.equal(conversation.total, 1);
  assert.deepEqual(
    conversation.counts.map((c) => c._count._all),
    [1],
  );
  const allowed = (await loadContactEvents(admin, [customerId], later(10)))(customerId);
  assert.deepEqual(allowed.rooms.flatMap((r) => r.messages.map((m) => m.content)).sort(), ['raw-' + active, 'room-' + active]);
  assert.equal(await db.whatsAppMessage.count({ where: { customerId } }), 4);
  const sent = { customerId, source, raw: '{}', waId: customerId, direction: 'OUTBOUND', status: 'SENT', content: '隔离验收' };
  await db.whatsAppMessage.createMany({
    data: [
      { ...sent, providerAccountId: blocked, sentAt: later(-20) },
      { ...sent, providerAccountId: active, sentAt: later(-19), countsContact: false },
      { ...sent, providerAccountId: active, sentAt: later(-18), status: 'FAILED' },
    ],
  });
  const none = await recomputeAdvertisingFeedback({ customerId }, admin);
  assert.equal(none.filter((e) => e.eventName === 'Contacted').length, 0);
  const leadKey = randomUUID();
  await db.customerLeadAttribution.create({
    data: { leadKey, adId: leadKey, source: 'WEBHOOK', customerId, status: 'MATCHED', occurredAt: later(-16) },
  });
  await db.whatsAppMessage.create({ data: { ...sent, providerAccountId: active, sentAt: later(-12) } });
  const available = await recomputeAdvertisingFeedback({ customerId }, admin);
  const event = available.find((e) => e.eventName === 'Contacted')!;
  assert.equal(+event.eventTime, +later(-12));
  assert.equal(event.leadKey, leadKey);
  const origin = await adIdentityChain({ adId: leadKey }, admin);
  assert.equal(origin.leads[0].customer?._count.whatsappMessages, 5);
  assert.equal(origin.leads[0].customer?.whatsappContacts.length, 1);
  await db.inboxBusinessPolicy.update({ where: { key: rule }, data: { mode: 'READ_ONLY' } });
  const restored = await recomputeAdvertisingFeedback({ customerId }, admin);
  assert.deepEqual(
    restored.filter((e) => e.eventName === 'Contacted').map((e) => [e.id, +e.eventTime, e.leadKey]),
    [[event.id, +later(-12), leadKey]],
  );
});
