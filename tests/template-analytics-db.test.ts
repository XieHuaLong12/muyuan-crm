import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { GET, POST, PUT } from '../app/api/outreach/templates/route';
import { token } from '../lib/auth';
import { identityKey } from '../lib/contact-identity';
import { db } from '../lib/db';
import type { TemplateAnalyticsData } from '../lib/template-analytics';
import { localDate } from '../lib/time';
import { businessKey } from '../services/wa-business-service';
import { recordWhatsAppReceipt } from '../services/whatsapp-webhook-service';
import { deleteTestCustomers } from './identity-test-cleanup';

test('破冰模板 · 隔离数据库验证目录、逐级回执、跨日首联、个人关注、客户权限和业务号撤权', async (t) => {
  const target = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  assert.ok(target.protocol === 'mysql:' && ['127.0.0.1', 'localhost', 'mysql'].includes(target.hostname)
    && target.pathname.endsWith('_test'), '仅允许本机或 CI 测试数据库');

  const account = '+614' + String(randomInt(100_000_000)).padStart(8, '0');
  const policyKey = businessKey('gupshup', account);
  const app = randomUUID();
  const templates = ['01_pb_mattress_english', '02_pb_mattress_english', 'pb_mattress_english_c', 'unsent_' + app]
    .map((elementName, i) => ({
      id: randomUUID(), elementName, languageCode: 'en', templateType: i === 1 ? 'IMAGE' : 'TEXT',
      status: i === 3 ? 'PENDING' : 'APPROVED', data: 'private-template-body',
    }));
  const [plain, image, retail, unused] = templates.map((m) => identityKey('gupshup', account, m.id, 'en'));
  const keys = [plain, image, retail];
  const reads: string[] = [];
  const endpoint = 'https://api.gupshup.io/wa/app/' + app + '/template';
  let syncFails = false;
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    reads.push((init?.method ?? 'GET') + ' ' + String(url));
    if (String(url) !== endpoint || (init?.method ?? 'GET') !== 'GET') throw new Error('不允许外发');
    return syncFails ? Response.json({ status: 'error' }, { status: 503 }) : Response.json({ status: 'success', templates });
  });
  const env = process.env;
  process.env = {
    ...env, AUTH_SECRET: randomUUID(), GUPSHUP_APP_ID: app, GUPSHUP_APP_NAME: 'ICE_TEST',
    GUPSHUP_SOURCE_NUMBER: account, GUPSHUP_API_KEY: 'fixture-only', CRM_BLOCK_EXTERNAL: '0',
  };
  t.after(() => { process.env = env; });

  const { timezone } = await db.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { timezone: true } });
  const at = (time: string) => localDate('2026-12-' + time, timezone);
  t.mock.timers.enable({ apis: ['Date'], now: +at('28T12:00') });
  const first = at('26T23:50');
  const recent = at('28T10:00');
  const admin = randomUUID();
  const sales = randomUUID();
  const ids: string[] = Array.from({ length: 21 }, () => randomUUID());
  const room = randomUUID();
  const receiptId = randomUUID();
  const reversed = randomUUID();
  const extra = Array.from({ length: 251 }, () => randomUUID());
  t.after(async () => {
    await db.whatsAppStatusReceipt.deleteMany({ where: { accountId: account, messageId: { in: [receiptId, reversed] } } });
    await db.crmReview.deleteMany({ where: { key: 'receipt:' + reversed } });
    await db.inboxBusinessPolicy.deleteMany({ where: { key: policyKey, updatedBy: admin } });
    await deleteTestCustomers({ where: { id: { in: [...ids, ...extra] } } });
    await db.user.deleteMany({ where: { id: { in: [admin, sales] } } });
  });
  await db.user.createMany({
    data: [admin, sales].map((id) => ({
      id, role: id === admin ? 'ADMIN' : 'SALES', name: '隔离验收', email: id + '@example.test', passwordHash: 'disabled',
    })),
  });
  let session = '';
  t.mock.method(createRequire(import.meta.url)('next/headers'), 'cookies', async () => ({
    get: () => ({ value: session }),
  }));
  async function request(method: 'GET' | 'POST' | 'PUT', query = '', body?: unknown, expected = 200) {
    const req = new Request('https://crm.example.test/api/outreach/templates?' + query, {
      method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' },
    });
    const res = await ({ GET, POST, PUT })[method](req);
    const result = await res.json();
    assert.equal(res.status, expected, result.error);
    assert.equal(result.success, expected === 200);
    if (expected !== 200) assert.equal(result.data, undefined);
    return result.data as TemplateAnalyticsData;
  }
  const get = (query = '') => request('GET', query);
  const save = (selection: string[]) => request('PUT', '', { keys: selection });
  for (const method of ['GET', 'POST', 'PUT'] as const) await request(method, '', undefined, 401);
  session = token(admin);
  await request('GET', 'grade=D', undefined, 400);
  await request('PUT', '', { keys: [image], userId: sales }, 400);
  const synced = await request('POST');
  assert.ok(synced.canSync && synced.syncedAt);
  assert.equal(synced.catalog.find((entry) => entry.key === unused)?.status, 'PENDING');
  assert.deepEqual((await save(keys)).selected, keys);
  assert.deepEqual((await get()).selected, keys);
  syncFails = true;
  await request('POST', '', undefined, 502);
  assert.equal((await get()).syncedAt, synced.syncedAt);
  assert.equal((await get()).overall.replyRate, null, '仅同步和选择不能产生统计记录');

  // 0–9 成熟，10–12 观察中，13 待确认。14–19 依次为已有私信、已报价、删除、
  // 旧客、历史异常和缺少模板身份。20 与 01 使用同一模板 ID、另一种语言。
  await db.customer.createMany({
    data: ids.map((id, i) => ({
      id, name: '隔离客户 ' + i, ownerId: i <= 6 || i === 10 ? sales : admin, leadGrade: i === 12 ? 'C' : 'B',
      inquiryAt: i === 17 ? new Date('2026-09-30T15:59:59Z') : at('01T12:00'), deletedAt: i === 16 ? first : null,
      historyState: i === 18 ? 'ARCHIVED' : null, country: 'Australia',
    })),
  });
  await db.whatsAppContact.create({
    data: {
      identityKey: identityKey('contact', room), provider: 'gupshup', accountId: account, peerId: ids[0],
      customerId: ids[0], status: 'MATCHED',
      conversations: { create: { id: room, identityKey: identityKey('room', room), externalId: room } },
    },
  });
  const outbound = ids.map((customerId, i) => {
    const template = templates[i === 12 ? 2 : i === 8 || i === 9 || i === 20 ? 0 : 1];
    const snapshot = {
      id: template.id, name: template.elementName, language: i === 20 ? 'fr' : 'en',
      imageUrl: template.templateType === 'IMAGE' ? 'https://cdn.example.test/private-image.png' : undefined,
    };
    return {
      id: i === 5 ? reversed : (i === 20 ? 'a_' : 'z_') + randomUUID(),
      direction: 'OUTBOUND', source: 'gupshup', customerId, conversationId: i === 0 ? room : null,
      providerAccountId: account, providerMessageId: i === 0 ? receiptId : i === 5 ? reversed : randomUUID(),
      waId: customerId,
      sendTemplateId: template.id, requestId: randomUUID(), messageType: 'TEMPLATE', content: 'private-sent-text',
      raw: i === 19 ? '{}' : JSON.stringify({ template: snapshot }), countsContact: true, countsReply: true,
      sentAt: i >= 10 && i <= 13 ? recent : first, status: i === 0 || i === 13 ? 'ENQUEUED' : 'SENT',
    };
  });
  await db.whatsAppMessage.createMany({ data: [
    ...outbound,
    { ...outbound[6], id: randomUUID(), requestId: randomUUID(), providerMessageId: randomUUID(),
      status: 'FAILED', sentAt: at('26T22:00') },
    { ...outbound[14], id: randomUUID(), requestId: null, providerMessageId: randomUUID(),
      raw: '{}', sendTemplateId: null, messageType: 'TEXT', sentAt: at('24T08:00') },
  ] });
  const quote = { product: '床垫', quantity: 1, unitPrice: 1, currency: 'USD', incoterm: 'FOB',
    notes: '', createdBy: sales, status: 'SENT' };
  await db.quotation.createMany({ data: [
    { ...quote, quoteNumber: randomUUID(), customerId: ids[15], sentAt: at('03T10:00') },
    { ...quote, quoteNumber: randomUUID(), customerId: ids[0], sentAt: at('27T10:00') },
  ] });
  await db.order.createMany({ data: [0, 1].map((i) => ({
    customerId: ids[i], orderNo: randomUUID(), amountRMB: 10, notes: '', createdBy: sales,
    orderDate: at('27T11:00'), status: i ? 'CANCELLED' : 'PENDING_PAYMENT',
  })) });

  const sample = async () => (await get()).lines.find((line) => line.key === image)!.records
    .filter((row) => row.customerId === ids[0]);
  assert.deepEqual((await sample()).map((row) => row.state), ['queued']);
  await db.outreachExposure.create({ data: {
    customerId: ids[0], groupKey: outbound[0].id, firstAt: first, assignedCode: '01_pb_mattress_english',
    observedCode: '02_pb_mattress_english', matchType: 'HEAVY', grade: 'A', language: 'en',
    channel: 'TEMPLATE', country: 'Australia', product: '床垫',
  } });
  const delivery = (status: string) => recordWhatsAppReceipt({
    provider: 'gupshup', accountId: account, id: receiptId, status, occurredAt: at('26T23:51'),
  });
  for (const status of ['SENT', 'DELIVERED', 'READ', 'READ']) {
    await delivery(status);
    const rows = await sample();
    assert.equal(rows.length, 1, '回执升级及重复回执不得增加首发人数');
    assert.equal(rows[0].status, status);
    assert.equal(rows[0].delivered, status !== 'SENT');
    assert.equal(rows[0].read, status === 'READ');
    assert.equal(rows[0].href, '/messages?customer=' + ids[0] + '&conversation=' + room);
  }

  const replies = [0, 1, 2, 3, 10].map((i) => ({
    id: randomUUID(), customerId: ids[i], source: 'gupshup', providerAccountId: account, waId: ids[i],
    conversationId: outbound[i].conversationId, direction: 'INBOUND', status: 'RECEIVED',
    content: 'private-inbound-text', sentAt: i === 10 ? at('28T10:10') : at('27T00:10'), raw: '{}',
  }));
  await db.whatsAppMessage.createMany({ data: replies });
  await db.outreachReply.createMany({ data: replies.map((m, i) => ({
    customerId: m.customerId, groupKey: m.id, text: m.content, receivedAt: m.sentAt, contentHash: identityKey(m.content),
    judgeStatus: 'DONE', judgedBy: 'HUMAN', humanEdited: true, quality: ['ENGAGED', 'HIGH', 'LOW', 'REJECT', 'HIGH'][i],
  })) });
  const result = await get('range=7');
  const records = result.lines.flatMap((line) => line.records);
  assert.deepEqual(new Set(records.map((row) => ids.indexOf(row.customerId))), new Set(Array.from({ length: 14 }, (_, i) => i)));
  assert.equal(records.filter((row) => row.customerId === ids[6]).length, 2);
  assert.deepEqual(result.overall, {
    sent: 13, mature: 10, replied: 4, effective: 2, watching: 3, failed: 1, queued: 1, unknown: 0,
    delivered: 1, read: 1, deliveredRate: 7.7, readRate: 100, replyRate: 40, effectiveRate: 20,
    medianMinutes: 20, quoted: 1, ordered: 1,
  });
  assert.doesNotMatch(JSON.stringify(result), /private-|fixture-only/);
  assert.ok(!JSON.stringify(result).includes(account));
  assert.equal(result.catalog.find((item) => item.key === image)?.type, 'IMAGE');
  assert.ok(result.catalog.some((item) => item.key === identityKey('gupshup', account, templates[0].id, 'fr')));
  const grade = await get('grade=A');
  assert.deepEqual(grade.lines.map((line) => line.metrics.sent), [0, 1, 0], '按曝光时的等级和实际首发归属');
  assert.deepEqual((await get('grade=C')).lines.map((line) => line.metrics.sent), [0, 0, 1]);
  const cohort = await get('range=custom&from=2026-12-26&to=2026-12-26');
  assert.equal(cohort.overall.sent, 10);
  assert.equal(cohort.overall.replied, 4, '次日真人回复应归入首发日');
  assert.equal((await get('range=custom&from=2026-12-27&to=2026-12-27')).overall.sent, 0);
  await save([]);
  assert.deepEqual((await get()).lines, []);
  assert.deepEqual((await save(keys)).overall, result.overall);

  session = token(sales);
  await request('POST', '', undefined, 403);
  const own = await get();
  assert.deepEqual(own.selected, []);
  assert.equal(own.canSync, false);
  assert.deepEqual(own.catalog.map((entry) => entry.key), [image]);
  await request('PUT', '', { keys: [retail] }, 409);
  await save([image]);
  const mine = await get('range=90');
  assert.deepEqual(mine.selected, [image]);
  assert.equal(mine.overall.sent, 8);
  assert.equal(mine.overall.failed, 1);
  assert.deepEqual(new Set(mine.lines[0].records.map((row) => row.customerId)), new Set([...ids.slice(0, 7), ids[10]]));
  session = token(admin);
  assert.deepEqual((await get()).selected, keys);

  // 已失效的登录凭证不能读取已关注的记录。
  const next = await db.user.update({ where: { id: admin }, data: { sessionVersion: { increment: 1 } } });
  await request('GET', '', undefined, 401);
  session = token(admin, next.sessionVersion);

  // 平台撤回先前成功的外发。旧客户快照、曝光仍在，重试成功才应重新计入首发。
  await db.customer.update({ where: { id: ids[5] }, data: { firstContactAt: first, contactedAt: first } });
  await db.outreachExposure.create({ data: {
    customerId: ids[5], groupKey: reversed, firstAt: first, matchType: 'HEAVY', grade: 'B',
    language: 'en', channel: 'TEMPLATE', country: 'Australia', product: '床垫',
  } });
  await db.whatsAppMessage.update({ where: { id: reversed }, data: { confirmedAt: first } });
  await recordWhatsAppReceipt({
    provider: 'gupshup', accountId: account, id: reversed, status: 'FAILED', occurredAt: at('27T01:00'),
  });
  const afterFailure = (await get()).overall;
  assert.deepEqual([afterFailure.sent, afterFailure.failed, afterFailure.mature], [12, 2, 9]);
  await db.whatsAppMessage.create({ data: {
    ...outbound[5], id: randomUUID(), providerMessageId: randomUUID(), requestId: randomUUID(), sentAt: at('27T04:00'),
  } });
  assert.deepEqual((await get()).overall, { ...result.overall, failed: 2 });

  // 越过单次 250 人批次，明细只返回最近 100 人，指标使用全部样本。
  await db.customer.createMany({ data: extra.map((id) => ({
    id, ownerId: admin, name: '批次验收', inquiryAt: at('01T12:00'),
  })) });
  await db.whatsAppMessage.createMany({ data: extra.map((customerId, i) => ({
    ...outbound[8], customerId, waId: customerId, id: randomUUID(), providerMessageId: randomUUID(),
    requestId: randomUUID(), sentAt: new Date(+first + (i + 1) * 1000),
  })) });
  const page = (await get()).lines.find((line) => line.key === plain)!;
  assert.equal(page.metrics.sent, extra.length + 2);
  assert.equal(page.metrics.mature, extra.length + 2);
  assert.equal(page.truncated, true);
  assert.deepEqual(page.records.map((row) => row.customerId), extra.slice(-100).reverse());

  await db.inboxBusinessPolicy.create({ data: {
    key: policyKey, provider: 'gupshup', accountId: account, brand: 'QA', alias: 'QA', mode: 'REVOKED', updatedBy: admin,
  } });
  await request('POST', '', undefined, 409);
  for (const user of [admin, sales]) {
    session = token(user, user === admin ? next.sessionVersion : 0);
    const blocked = await get();
    assert.equal(blocked.canSync, false);
    assert.equal(blocked.syncedAt, null);
    assert.deepEqual(blocked.lines, []);
    assert.deepEqual(blocked.selected, []);
    assert.equal(blocked.catalog.some((entry) => [...keys, unused].includes(entry.key)), false);
    await request('PUT', '', { keys: [image] }, 409);
  }
  assert.deepEqual(reads, ['GET ' + endpoint, 'GET ' + endpoint], '仅两次管理员手动同步目录，没有外发消息');
});
