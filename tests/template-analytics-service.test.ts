import test from 'node:test';
import assert from 'node:assert/strict';
import type { Actor } from '../lib/auth';
import { DAY } from '../lib/outreach';
import { activeWorkspace, workspaceCommands } from '../lib/role-workspace';
import { loginDestination, reportLink } from '../lib/report-links';

const now = new Date('2026-12-28T06:00:00Z');
const sentAt = new Date(+now - 2 * DAY);
const account = '+19195550303';
const user: Actor = { id: 'sales1', name: 'Sales', role: 'SALES', email: 'sales@example.invalid' };
const admin: Actor = { ...user, role: 'ADMIN', id: 'owner1' };
const messages = ['good', 'later', 'failed', 'open', 'different', 'C', 'waiting', 'priorSocial'].map((customerId, i) => {
  const id = customerId === 'C' ? 't3' : customerId === 'different' ? 't1' : 't2';
  const name = id === 't3' ? 'pb_mattress_english_c' : id === 't1' ? '01_pb_mattress_english' : '02_pb_mattress_english';
  return {
    id: 'm' + i, customerId, sentAt: customerId === 'open' ? new Date(+now - 60000) : sentAt,
    raw: JSON.stringify({ template: { name, id, imageUrl: id === 't2' ? 'https://cdn.example.invalid/hidden-cover.jpg' : undefined, language: 'en' }, secret: 'hidden-raw' }),
    sendTemplateId: id, providerAccountId: account, conversationId: 'r'+i, deliveredAt: null, readAt: null,
    status: customerId === 'failed' ? 'FAILED' : customerId === 'waiting' ? 'ENQUEUED' : 'READ',
    direction: 'OUTBOUND', messageType: 'TEMPLATE', content: 'private-outbound-body', requestId: 'send' + i,
    countsContact: true, countsReply: true, source: 'gupshup',
  };
});
const customers = messages.map(m => ({
  id: m.customerId, name: 'Buyer', firstContactAt: m.customerId === 'priorSocial' ? new Date(+sentAt - DAY) : null,
  manualContactAt: null, country: 'Australia', leadGrade: 'B',
  whatsappMessages: m.customerId === 'later' ? [{ id: 'unwatched', sentAt: new Date(+sentAt - 45 * DAY) }]
    : m.status === 'READ' ? [{ id: m.id, sentAt: m.sentAt }] : [],
  outreachExposure: m.customerId === 'good' || m.customerId === 'C' ? {
    grade: m.customerId === 'C' ? 'C' : 'A', firstAt: sentAt, groupKey: m.id, assignedCode: 'T0-A4',
  } : null,
  outreachTouches: [],
  quotations: m.customerId === 'good' ? [{ sentAt: new Date(+m.sentAt + 60000) }] : [], orders: [{ orderDate: new Date(+sentAt - 2000) }],
}));
const preferences = new Map<string, { columns: unknown; updatedAt: Date }>();
let revoked = false;
const fake = {
  $queryRaw: async () => [],
  setting: { findUniqueOrThrow: async () => ({
    timezone: 'Asia/Shanghai', crmPolicy: null, outreachConfig: null, workStartHour: 8, workEndHour: 22,
  }) },
  inboxBusinessPolicy: { findMany: async () => [], findUnique: async () => revoked ? { mode: 'REVOKED', version: 1 } : null },
  userViewPreference: {
    findUnique: async ({ where }: { where: { userId_view: { userId: string; view: string } } }) =>
      preferences.get(where.userId_view.userId + where.userId_view.view) ?? null,
    upsert: async ({ create }: { create: { userId: string; view: string; columns: unknown } }) => {
      preferences.set(create.userId + create.view, { columns: create.columns, updatedAt: now });
      return { updatedAt: now };
    },
  },
  customer: { findMany: async () => customers },
  whatsAppMessage: {
    groupBy: async () => messages.map(m => ({ _max: { id: m.id } })),
    findMany: async ({ select, where }: { select: { content?: boolean }; where: { status?: string } }) =>
      where.status === 'FAILED' ? [] : select.content ?
      [...messages, { ...messages[0], id: 'in', content: 'Price?', direction: 'INBOUND', messageType: 'TEXT',
        status: 'RECEIVED', sentAt: new Date(+sentAt + 60000) }] : messages,
  },
  outreachReply: { findMany: async () => [] },
  socialThread: { findMany: async () => [] },
  customerLeadAttribution: { findMany: async () => [] },
};

test('破冰模板 · 分析菜单、报告区间与命令面板同名', () => {
  for (const role of ['ADMIN','SALES']) {
    const path = '/outreach/templates';
    assert.equal(activeWorkspace(path, role)?.tab?.label, '破冰模板分析');
    assert.equal(loginDestination(role, path + '?grade=C&range=30'), path + '?grade=C&range=30');
    assert.equal(loginDestination(role, path + '?grade=private'), path);
    assert.equal(loginDestination(role, '/outreach?grade=A'), '/outreach');
    assert.equal(workspaceCommands(role).find(c => c.href === path)?.label, '破冰模板分析');
    assert.equal(reportLink(path, { startKey: '2026-12-01', endKey: '2026-12-02' }), path + '?range=custom&from=2026-12-01&to=2026-12-02');
  }
});

test('破冰模板 · 服务按实际首发归属、持久化选择、隔离用户并排除非首发', async t => {
  // This file runs in its own Node test process. No external database or live send.
  const globals = globalThis as unknown as { prisma?: unknown };
  const old = globals.prisma;
  globals.prisma = fake;
  const env = process.env;
  process.env = { ...env, CRM_BLOCK_EXTERNAL: '0', GUPSHUP_SOURCE_NUMBER: account, GUPSHUP_APP_NAME: 'TEST',
    GUPSHUP_APP_ID: 'mock-app', GUPSHUP_API_KEY: 'mock-key' };
  t.after(() => { globals.prisma = old; process.env = env; });
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    calls.push(String(url));
    assert.ok(!init?.method || init.method === 'GET');
    return Response.json({ status: 'success', templates: [
      { id: 'unused', templateType: 'TEXT', languageCode: 'en', elementName: 'not_yet_sent', status: 'PENDING' },
    ] });
  });
  const { sentTemplate, templateAnalytics } = await import('../services/template-analytics-service');
  const first = sentTemplate(messages[0])!;
  assert.ok(first.key && first.type === 'IMAGE');
  assert.notEqual(first.key, sentTemplate({ ...messages[0], providerAccountId: '+12025550100' })!.key);
  assert.equal(sentTemplate({ ...messages[0], sendTemplateId: 'mismatch' }), null);
  assert.equal(sentTemplate({ ...messages[0], raw: 'invalid' }), null);
  for (const language of [undefined, '', '  ']) {
    const raw = JSON.stringify({ template: { name: 'missing_language', language } });
    assert.equal(sentTemplate({ ...messages[0], raw }), null);
  }
  assert.equal(sentTemplate({ ...messages[0], sendTemplateId: null })!.key, first.key);
  const none = await templateAnalytics(user, {}, undefined, now);
  assert.equal(none.catalog.length, 3);
  assert.equal(none.lines.length, 0);
  assert.equal(none.canSync, false);
  await assert.rejects(templateAnalytics(user, {}, { action: 'sync' }, now), /管理员/);
  await assert.rejects(templateAnalytics(user, {}, { action: 'save', keys: ['0'.repeat(64)] }, now), /重新选择/);
  const saved = await templateAnalytics(user, {}, { action: 'save', keys: [first.key, first.key] }, now);
  assert.deepEqual(saved.selected, [first.key]);
  assert.equal(saved.lines.length, 1);
  assert.equal(saved.lines[0].name, '02_pb_mattress_english');
  const m = saved.overall;
  assert.deepEqual([m.sent, m.replied, m.mature, m.watching, m.failed, m.queued, m.replyRate, m.quoted, m.ordered],
    [2, 1, 1, 1, 1, 1, 100, 1, 0]);
  assert.equal(saved.lines[0].records.some(r => ['later', 'priorSocial'].includes(r.customerId)), false);
  assert.doesNotMatch(JSON.stringify(saved), /hidden-raw|hidden-cover|private-outbound-body|19195550303|mock-key/);
  assert.equal((await templateAnalytics(user, { grade: 'A' }, undefined, now)).overall.sent, 1);
  assert.equal((await templateAnalytics(user, { grade: 'C' }, undefined, now)).overall.sent, 0);
  assert.deepEqual((await templateAnalytics(admin, {}, undefined, now)).selected, []);
  assert.deepEqual(calls, []);
  const synced = await templateAnalytics(admin, {}, { action: 'sync' }, now);
  assert.equal(synced.catalog.length, 4);
  const extra = synced.catalog.find(t => t.name === 'not_yet_sent')!;
  assert.equal(extra.status, 'PENDING');
  const empty = await templateAnalytics(admin, {}, { action: 'save', keys: [extra.key] }, now);
  assert.equal(empty.lines[0].metrics.replyRate, null);
  revoked = true;
  assert.equal((await templateAnalytics(admin, {}, undefined, now)).catalog.some(item => item.key === extra.key), false);
  assert.equal(calls.length, 1);
  assert.equal((await templateAnalytics(user, {}, { action: 'save', keys: [] }, now)).lines.length, 0);
  assert.equal((await templateAnalytics(user, {}, { action: 'save', keys: [first.key] }, now)).overall.sent, 2);
  // 已过窗口的客户仍可按首发日回查，进展只追到首发后 30 天。
  const month = { range: 'custom', from: '2026-12-26', to: '2026-12-26' };
  const end = new Date(+sentAt + 30 * DAY);
  const later = new Date(+end + DAY);
  const good = customers[0];
  good.quotations = [{ sentAt: end }];
  good.orders = [{ orderDate: end }];
  const atLimit = await templateAnalytics(user, month, undefined, later);
  assert.equal(atLimit.overall.quoted, 1);
  assert.equal(atLimit.overall.ordered, 1);
  good.quotations = [{ sentAt: later }];
  good.orders = [{ orderDate: later }];
  const pastLimit = await templateAnalytics(user, month, undefined, later);
  assert.equal(pastLimit.overall.quoted, 0);
  assert.equal(pastLimit.overall.ordered, 0);
});

test('破冰模板 · 目录只读、分页，不把正文或图片串入结果，同 ID 多语言分开', async t => {
  const env = process.env;
  process.env = { ...env, CRM_BLOCK_EXTERNAL: '0', GUPSHUP_SOURCE_NUMBER: account, GUPSHUP_APP_NAME: 'TEST',
    GUPSHUP_APP_ID: 'mock-app', GUPSHUP_API_KEY: 'mock-key' };
  t.after(() => { process.env = env; });
  const { analysisCatalog } = await import('../services/template-analytics-catalog');
  const page1 = [
    { id: 'same', languageCode: 'en', elementName: 'one', templateType: 'TEXT', status: 'PENDING', data: 'hidden' },
    ...Array.from({ length: 99 }, (_, i) => ({ id: 'doc' + i, templateType: 'DOCUMENT' })),
  ];
  const page2 = [{ id: 'same', languageCode: 'fr', elementName: 'two', templateType: 'IMAGE', status: 'APPROVED', imageUrl: 'private' }];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    assert.ok(!init?.method || init.method === 'GET');
    calls++;
    if (calls > 2) return Response.json({ status: 'error' });
    return Response.json({ status: 'success', templates: url.includes('?pageNo=1') ? page2 : page1 });
  });
  assert.deepEqual(await analysisCatalog(), [
    { id: 'same', name: 'one', language: 'en', type: 'TEXT', status: 'PENDING' },
    { id: 'same', name: 'two', language: 'fr', type: 'IMAGE', status: 'APPROVED' },
  ]);
  assert.equal(calls, 2);
  await assert.rejects(analysisCatalog(), /保留上次同步结果/);
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'success', templates: page1 }));
  await assert.rejects(analysisCatalog(), /保留上次同步结果/);
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    status: 'success', templates: [{ id: 'unguessable', elementName: 'no_language', templateType: 'TEXT' }],
  }));
  await assert.rejects(analysisCatalog(), /保留上次同步结果/);
});
