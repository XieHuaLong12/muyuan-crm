import { translateMessage, translateBatch, keepOriginal } from '../services/message-translation-service';
import { pendingReplies } from '../services/crm-pending-reply-service';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import type { Actor } from '../lib/auth';
import { emptyDraft, type MessageScope, type PrivateRoom, type RoomSearch } from '../lib/inbox-context';
import { compareTerms, templateHoles, unsafePublicText } from '../lib/inbox-guard';
import { inboxPrivate, purgeInboxPrivate, readLegacyWa } from '../services/inbox-private-service';
import { unifiedRooms } from '../services/inbox-rooms-service';
import { inboxConversations, inboxThread, unreadMessagesSince } from '../services/inbox-service';
import { translateInRoom } from '../services/inbox-translation-service';
import { confirmHandover, inboxAssist, inboxHealth, parseAssistant } from '../services/inbox-assist-service';
import { assertWaMediaReadable } from '../services/wa-business-service';
import { listWhatsAppMessages, sendWhatsAppMessage } from '../services/whatsapp-message-service';
import { changeWaBusiness, waBusinesses } from '../services/wa-business-service';
import { singleMessageScope } from '../services/inbox-context-service';
import { acceptWaTest, seedInboxFixture } from './support/inbox-fixture';
import { deleteTestCustomers } from './identity-test-cleanup';

const reply = (content: object) => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
const polishedVersions = [
  { label: '自然说明', text: "Here's the situation.", meaningZh: '情况是这样的。' },
  { label: '口语表达', text: "So, here's the thing.", meaningZh: '事情是这样的。' },
  { label: '简洁引入', text: 'Let me explain.', meaningZh: '我来解释一下。' },
];
const status = (code: number) => (err: unknown) => !!err && (err as { status: number }).status === code;
const read = (user: Actor, scope: MessageScope, ids: string[] = []) =>
  inboxPrivate(user, { scope, actorId: user.id, action: { op: 'load', ids } }) as Promise<PrivateRoom>;
const write = (user: Actor, scope: MessageScope, action: object) => inboxPrivate(user, { scope, actorId: user.id, action });
const save = (user: Actor, scope: MessageScope, p: PrivateRoom, text: string) =>
  write(user, scope, { op: 'save', snapshot: p.snapshot, version: p.version, draft: { ...emptyDraft, text } });

test('X10 X26 · 变量、数字、型号和公开敏感内容单独核对', () => {
  for (const text of ['{客户名}', '{{1}}', '[待填运费]', '<price>', 'TBD']) assert.ok(templateHoles(text));
  assert.equal(compareTerms('50 Queen / M-801, FOB USD 199', '50 Queen / M-801，FOB USD 199').changed, false);
  for (const edited of ['500 queen', '50 King', 'M-802', 'CIF EUR 199', 'FOB USD 198'])
    assert.ok(compareTerms('50 Queen / M-801, FOB USD 199', edited).changed);
  for (const text of [
    '+1 202 555 0184',
    'a@example.org',
    'Order #ABC',
    '31 Test Street',
    'Freight is 40',
    '内部底价',
    'USD 20',
    'In stock',
  ])
    assert.ok(unsafePublicText(text), text);
  assert.equal(unsafePublicText('Please send your delivery requirements by private message.'), '');
  assert.throws(
    () =>
      parseAssistant(
        'suggest',
        {
          draft: 'Shipping is $400.',
          reason: '核实',
          meaningZh: '假设',
          missingFacts: [],
          riskFlags: [],
          nextAction: '核实',
          sourceMessageIds: ['m'],
          sourceRecordIds: [],
        },
        { messages: [{ id: 'm', text: 'Freight?' }], records: [], selection: '', public: false },
      ),
    status(422),
  );
});

test('X11 · 每版优化话术都需要中文释义，仍校验重复及公开敏感内容', () => {
  const parse = (versions: unknown[]) =>
    parseAssistant('polish', { versions }, { messages: [], records: [], selection: '是这样的', public: true });
  const [first, second, third] = polishedVersions;
  for (const meaningZh of [undefined, '  ', 'Let me explain.']) {
    assert.throws(() => parse([first, second, { ...third, meaningZh }]), { status: 422, message: /中文释义/ });
  }
  assert.throws(() => parse([first, second, { ...third, text: first.text }]), status(422));
  assert.throws(() => parse([first, second, { ...third, text: 'Freight is 40' }]), status(422));
});

test('X05 X09–11 X22 X26 · 跨平台会话、权限、缓存与迟到结果', async (t) => {
  const initialEnv = { ...process.env },
    fetchBefore = globalThis.fetch;
  const tag = String(Math.floor(Math.random() * 1e7)).padStart(7, '0'),
    phone = '+6140' + tag;
  Object.assign(process.env, {
    CRM_ISOLATED: '1',
    CRM_BLOCK_EXTERNAL: '0',
    SOCIAL_GRAPH_ENABLED: 'false',
    SOCIAL_SEND_ENABLED: 'false',
    META_APP_ID: '498000' + tag,
    AI_MODEL_MANAGEMENT_ENABLED: 'false',
    AI_MANAGED_CALLS_PAUSED: 'false',
    DEEPSEEK_API_KEY: 'test-only-stub',
  });
  globalThis.fetch = async () => {
    throw new Error('禁止测试连接外网');
  };
  t.after(() => {
    globalThis.fetch = fetchBefore;
    for (const k in process.env) if (!(k in initialEnv)) delete process.env[k];
    Object.assign(process.env, initialEnv);
  });
  const { admin, sales, customer, rooms, keys, social, accounts } = await seedInboxFixture(tag, phone);
  const customerId = customer.id;
  t.after(async () => {
    const ids = { in: social.assets };
    for (const assetId of [...keys, ...social.assets]) await purgeInboxPrivate({ assetId });
    await db.inboxOperation.deleteMany({ where: { assetId: { in: [...keys, ...social.assets] } } });
    await db.inboxBusinessPolicy.deleteMany({ where: { key: { in: keys } } });
    await db.socialEvent.deleteMany({ where: { assetId: ids } });
    await db.socialAction.deleteMany({ where: { assetId: ids } });
    await db.socialReadState.deleteMany({ where: { thread: { assetId: ids } } });
    await db.socialMessage.deleteMany({ where: { thread: { assetId: ids } } });
    await db.socialThread.deleteMany({ where: { assetId: ids } });
    await db.socialPost.deleteMany({ where: { assetId: ids } });
    await db.socialVisitor.deleteMany({ where: { assetId: ids } });
    await db.socialGrant.deleteMany({ where: { assetId: ids } });
    await db.socialAudit.deleteMany({ where: { assetId: ids } });
    await db.socialAsset.deleteMany({ where: { id: ids } });
    await db.crmInbound.deleteMany({ where: { customerId } });
    await deleteTestCustomers({ where: { id: customerId } });
  });
  const [a, b] = rooms.map(({ id }, i): MessageScope => ({
    platform: 'WHATSAPP',
    customerId,
    conversationId: id,
    businessKey: keys[i],
    audience: 'DM',
  }));
  const pub: MessageScope = { platform: 'SOCIAL', assetId: social.facebookId, threadId: social.commentId, audience: 'PUBLIC' };
  const invite: MessageScope = { ...pub, audience: 'INVITE' };
  const first = await read(sales, a),
    second = await read(sales, b);
  const id = first.latest!,
    other = second.latest!;
  await t.test('X05 X22 · 两个业务号、四个社交账号，消息按会话，人数按档案去重，翻页无漏项', async () => {
    const list = await unifiedRooms(admin, { q: customer.companyName });
    const times = list.items.map((room) => Date.parse(room.lastAt));
    assert.deepEqual(times, [...times].sort((a, b) => b - a), '会话默认按最近消息排序');
    assert.equal(list.counts.customers, 1);
    assert.equal(list.counts.total, 4);
    assert.equal(list.counts.pendingDm, 3);
    assert.equal(list.counts.pendingComments, 1);
    assert.equal((await unifiedRooms(sales, { assetId: social.assets[3] })).counts.total, 0);
    assert.equal((await unifiedRooms(admin, { assetId: social.assets[3] })).counts.total, 1);
    const unique = new Set<string>();
    let page = await unifiedRooms(admin, { q: customer.companyName, limit: 1 });
    for (let i = 0; i < 8; i++) {
      for (const r of page.items) unique.add(r.id);
      if (!page.next) break;
      page = await unifiedRooms(admin, { q: customer.companyName, limit: 1, ...page.next });
    }
    assert.equal(unique.size, 4);
    assert.equal((await unifiedRooms(sales, { assetId: keys[0], status: 'PENDING,UNREAD' })).counts.total, 1);
    assert.equal((await inboxThread(sales, { customerId, conversationId: rooms[0].id })).messages.length, 3);
    await assert.rejects(singleMessageScope(customerId, sales), status(409));
    await assert.rejects(inboxThread(sales, { customerId }), status(409));
    await assert.rejects(listWhatsAppMessages(customerId, sales), status(409));
    assert.equal((await inboxThread(sales, { customerId, businessKey: keys[0] })).messages.length, 3);
    assert.deepEqual(
      (await listWhatsAppMessages(customerId, sales, undefined, undefined, keys[1])).messages.map((m) => m.id),
      [other],
    );
    await assert.rejects(listWhatsAppMessages(customerId, sales, other, undefined, keys[0]), status(400));
    await assert.rejects(translateBatch(sales, { customerId, messageIds: [other, id] }), status(409));
    const unread = async () =>
      (await unreadMessagesSince(sales, new Date(Date.now() - 86400000))).filter((x) => x.customerId === customerId);
    assert.equal((await unread()).length, 2);
    const readAt = new Date().toISOString();
    await assert.rejects(readLegacyWa(sales, { customerId, readAt }), status(409));
    await assert.rejects(readLegacyWa({ ...sales, id: admin.id }, { customerId, readAt }), status(404));
    await readLegacyWa(sales, { customerId, readAt, conversationId: rooms[0].id });
    assert.deepEqual(
      (await unread()).map((row) => row.conversationId),
      [rooms[1].id],
    );
    assert.equal(await db.whatsAppReadState.count({ where: { customerId, userId: sales.id } }), 0);
    await write(sales, a, { op: 'read', through: id });
    assert.deepEqual(
      (await unread()).map((x) => x.conversationId),
      [rooms[1].id],
    );
    assert.equal((await unifiedRooms(sales, { q: customer.companyName, status: 'PENDING' })).counts.total, 4);
    assert.equal((await unifiedRooms(sales, { q: customer.companyName, status: 'UNREAD' })).counts.total, 3);
  });
  await t.test('X09 · 用户与业务号隔离、加密恢复、并发冲突、星标、内部注释与全文检索', async () => {
    assert.equal(first.preference.suggested, '英语');
    assert.equal(second.preference.suggested, '法语');
    await save(sales, a, first, 'Only A, promise');
    await assert.rejects(save(sales, a, first, 'stale override'), status(409));
    assert.equal((await read(sales, a)).draft.text, 'Only A, promise');
    assert.equal((await read(admin, a)).draft.text, '');
    assert.equal((await read(sales, b)).draft.text, '');
    assert.ok(!(await db.inboxDraft.findFirstOrThrow({ where: { threadId: rooms[0].id } })).ciphertext.includes('promise'));
    await assert.rejects(read(sales, { ...a, businessKey: keys[1] } as MessageScope), status(409));
    await assert.rejects(
      write(sales, a, { op: 'annotate', messageId: other, starred: true, note: 'private', version: 0 }),
      status(404),
    );
    await write(sales, a, { op: 'annotate', messageId: id, starred: true, note: '内部底价绝不出站', version: 0 });
    assert.equal((await read(sales, a, [id])).notes[0].note, '内部底价绝不出站');
    assert.equal((await read(admin, a, [id])).notes.length, 0);
    for (const kind of ['STAR', 'QUOTE']) {
      const hits = (await write(sales, a, {
        op: 'search',
        kind,
        q: 'Sydney',
        from: new Date(Date.now() - 86400000).toISOString(),
      })) as RoomSearch;
      assert.equal(hits.items.length, 1);
      assert.equal(hits.items[0].id, id);
    }
    assert.equal(((await write(sales, b, { op: 'search', kind: 'ANY', q: 'Sydney' })) as RoomSearch).items.length, 0);
    await assert.rejects(inboxPrivate(admin, { actorId: sales.id, scope: a, action: { op: 'load' } }), status(401));
  });
  await t.test('X10 · 单消息并发抢占、译文复用、超时可读、人工重试，窗口与错号保护', async () => {
    const params = { scope: a, actorId: sales.id, messageId: id, snapshot: first.snapshot, requestId: randomUUID() };
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return reply({ translation: '请为运到悉尼的 50 张 Queen 床垫报价。' });
    };
    await Promise.all([translateInRoom(sales, params), translateInRoom(sales, { ...params, requestId: randomUUID() })]);
    const translated = await translateInRoom(admin, {
      ...params,
      actorId: admin.id,
      snapshot: (await read(admin, a)).snapshot,
    });
    assert.equal(calls, 1);
    assert.match(translated.text, /50 张 Queen/);
    assert.equal((await read(sales, a, [id])).translations[0].provider, 'deepseek');
    const fail = { ...params, scope: b, snapshot: second.snapshot, messageId: other, requestId: randomUUID() };
    globalThis.fetch = async () => {
      calls++;
      throw new DOMException('timeout', 'TimeoutError');
    };
    assert.match((await translateInRoom(sales, fail)).error, /超时/);
    assert.equal((await translateInRoom(sales, fail)).state, 'FAILED');
    assert.equal(calls, 2);
    globalThis.fetch = async () => reply({ translation: '请问有沙发目录吗？' });
    assert.equal((await translateInRoom(sales, { ...fail, requestId: randomUUID(), retry: true })).state, 'READY');
    await assert.rejects(
      sendWhatsAppMessage(
        { customerId, content: 'Hi', requestId: randomUUID(), conversationId: rooms[0].id, businessKey: keys[1] },
        sales,
      ),
      status(409),
    );
    await assert.rejects(
      sendWhatsAppMessage(
        { customerId, content: 'Hi', requestId: randomUUID(), conversationId: rooms[1].id, businessKey: keys[1] },
        sales,
      ),
      status(409),
    );
    assert.equal(await db.whatsAppMessage.count({ where: { customerId, direction: 'OUTBOUND' } }), 0);
  });
  await t.test('M06 X11 · 表单首联仅取必要事实，禁止追问已有邮编，新增询盘使旧建议失效', async () => {
    const c = await db.customer.create({
      data: {
        name: '表单首联 ' + tag,
        ownerId: sales.id,
        inquiryAt: new Date(),
        country: 'Australia',
        notes: '不向模型透露的备注',
      },
    });
    const form = async (ordinal: number) =>
      db.leadSubmission.create({
        data: {
          customerId: c.id,
          ordinal,
          occurredAt: new Date(),
          eventKey: randomUUID(),
          values: '{}',
          filename: 'QA.csv',
          fileHash: randomUUID(),
          translationPending: '',
          raw: JSON.stringify({
            field_data: [
              ['which_models', 'Queen / M-801'],
              ['quantity', '50'],
              ['phone_number', '+61409123456'],
              ['postcode', '2189'],
              ['full_address', '10 Private Place'],
              ['supplier_cost', 'USD 81'],
              ['comment', 'private@example.test'],
            ].map(([name, value]) => ({ name, values: [value] })),
          }),
        },
      });
    const requestId = randomUUID(),
      late = randomUUID(),
      repeat = randomUUID();
    try {
      const lead = await form(1);
      const scope: MessageScope = { platform: 'WHATSAPP', customerId: c.id, audience: 'DM' };
      const { snapshot } = await read(sales, scope);
      const val = { actorId: sales.id, scope, snapshot, requestId, mode: 'suggest', language: '英语' };
      const answer = {
        draft: 'Thank you for asking about 50 Queen mattresses. Is delivery to a warehouse or store?',
        meaningZh: '感谢询问，送货到仓库还是门店？',
        reason: '客户已留数量和尺寸',
        nextAction: '核实送货场所',
        riskFlags: [],
        missingFacts: ['送货场所'],
        sourceMessageIds: [],
        sourceRecordIds: [lead.id],
      };
      let modelInput = '';
      globalThis.fetch = async (_url, init) => {
        modelInput = String(init?.body);
        return reply(answer);
      };
      const data = await inboxAssist(sales, val);
      assert.deepEqual(data.sourceRecordIds, [lead.id]);
      assert.equal(data.basedOnMessageId, null);
      for (const relevant of ['M-801', 'Queen', '50', 'hasPostcode', lead.id])
        assert.ok(modelInput.includes(relevant), relevant);
      for (const privateValue of [
        '不向模型透露',
        '61409123456',
        '\\"2189\\"',
        'Private Place',
        'USD 81',
        'private@example.test',
      ])
        assert.ok(!modelInput.includes(privateValue), privateValue);
      globalThis.fetch = async () => reply({ ...answer, draft: 'Could you share your postcode?' });
      await assert.rejects(inboxAssist(sales, { ...val, requestId: repeat }), status(422));
      globalThis.fetch = async () => {
        await form(2);
        return reply(answer);
      };
      await assert.rejects(inboxAssist(sales, { ...val, requestId: late }), status(409));
      assert.notEqual((await read(sales, scope)).snapshot, snapshot);
      await assert.rejects(read({ ...sales, id: admin.id }, scope), status(404));
      assert.equal(await db.whatsAppMessage.count({ where: { customerId: c.id } }), 0);
      const after = await db.customer.findUniqueOrThrow({ where: { id: c.id } });
      assert.equal(after.firstContactAt, null);
      assert.equal(after.contactedAt, null);
      assert.equal(after.stage, c.stage);
    } finally {
      await db.inboxOperation.deleteMany({ where: { reference: { in: [requestId, late, repeat] } } });
      await deleteTestCustomers({ where: { id: c.id } });
    }
  });
  await t.test('X11 · 建议和插入只记操作，润色只看选区，逐项确认交接后写入一次', async () => {
    const req = { actorId: sales.id, scope: a, snapshot: first.snapshot, requestId: randomUUID(), mode: 'suggest' };
    const answer = {
      draft: 'Could you share the delivery postcode and confirm warehouse or store for the 50 Queen mattresses?',
      meaningZh: '请确认邮编及送货场所。',
      reason: '缺少收货条件',
      missingFacts: ['邮编'],
      riskFlags: ['运费未核实'],
      nextAction: '查询运价',
      sourceMessageIds: [id],
      sourceRecordIds: [],
    };
    let body = '';
    globalThis.fetch = async (_url, init) => {
      body = String(init?.body);
      return reply(answer);
    };
    const data = await inboxAssist(sales, req);
    assert.ok(!body.includes('内部底价') && !body.includes('Bonjour') && !body.includes('Only A'));
    assert.ok(body.includes('Sydney'));
    assert.equal(data.draft, answer.draft);
    await assert.rejects(inboxAssist(sales, req), status(409));
    await write(sales, a, { op: 'insert', requestId: req.requestId, snapshot: first.snapshot });
    assert.equal(await db.whatsAppMessage.count({ where: { customerId, direction: 'OUTBOUND' } }), 0);
    globalThis.fetch = async (_url, init) => {
      body = String(init?.body);
      return reply({ versions: polishedVersions });
    };
    const polished = await inboxAssist(sales, { ...req, requestId: randomUUID(), text: '是这样的', mode: 'polish' });
    assert.deepEqual(polished.versions, polishedVersions);
    assert.ok(body.includes('meaningZh'));
    assert.ok(!body.includes('Sydney'));
    const summary = ['上次谈到', '客户需求', '尚待确认', '下一问'].map((label) => ({
      label,
      text: '50 张 Queen 床垫',
      sourceMessageIds: [id],
    }));
    globalThis.fetch = async () => reply({ summary });
    const out = await inboxAssist(sales, { ...req, mode: 'summary', requestId: randomUUID() });
    const confirmed = { ...req, summary, selected: [1], proof: out.proof, requestId: out.requestId, confirmed: true };
    const confirm = {
      actorId: confirmed.actorId,
      scope: a,
      snapshot: first.snapshot,
      summary,
      selected: [1],
      proof: out.proof,
      requestId: out.requestId,
      confirmed: true,
    };
    await assert.rejects(
      confirmHandover(sales, { ...confirm, summary: summary.map((line) => ({ ...line, text: 'tampered' })) }),
      status(409),
    );
    assert.equal((await confirmHandover(sales, confirm)).existing, false);
    assert.equal((await confirmHandover(sales, confirm)).existing, true);
    assert.equal(await db.followUp.count({ where: { customerId } }), 1);
    assert.equal((await db.customer.findUniqueOrThrow({ where: { id: customerId } })).stage, customer.stage);
    assert.equal((await inboxHealth(sales)).personal, true);
  });
  await t.test('X09 · 模型进行中到达新消息，旧建议过期，不动原稿', async () => {
    globalThis.fetch = async () => {
      await acceptWaTest({ phone, account: accounts[0], text: 'My postcode is 2000.', id: randomUUID(), at: Date.now() });
      return reply({
        draft: 'Thank you',
        meaningZh: '感谢',
        reason: '确认',
        missingFacts: [],
        riskFlags: [],
        nextAction: '确认',
        sourceMessageIds: [id],
        sourceRecordIds: [],
      });
    };
    await assert.rejects(
      inboxAssist(sales, { actorId: sales.id, scope: a, snapshot: first.snapshot, requestId: randomUUID(), mode: 'suggest' }),
      status(409),
    );
    const p = await read(sales, a);
    assert.ok(p.stale);
    assert.equal(p.draft.text, 'Only A, promise');
  });
  await t.test('X26 · 公开与邀请两个草稿，公开模型隔离，撤权后拒读', async () => {
    const p = await read(sales, pub),
      i = await read(sales, invite);
    await save(sales, pub, p, 'Only public');
    await save(sales, invite, i, 'Secret invitation');
    assert.equal((await read(sales, pub)).draft.text, 'Only public');
    assert.equal((await read(sales, invite)).draft.text, 'Secret invitation');
    await assert.rejects(read(sales, { ...pub, audience: 'DM' }), status(409));
    let context = '';
    globalThis.fetch = async (_url, init) => {
      context = String(init?.body);
      return reply({
        draft: 'Please message us privately.',
        meaningZh: '请私信',
        reason: '上下文',
        riskFlags: [],
        missingFacts: [],
        nextAction: '等私信',
        sourceRecordIds: [],
        sourceMessageIds: [p.latest],
      });
    };
    await inboxAssist(sales, {
      actorId: sales.id,
      scope: pub,
      snapshot: p.snapshot,
      mode: 'suggest',
      previous: 'Secret invitation',
      requestId: randomUUID(),
      language: '英语',
    });
    for (const text of ['Sydney', 'Secret invitation', '内部底价', 'Bonjour', 'size chart'])
      assert.ok(!context.includes(text), text);
    assert.ok(context.includes('container'));
    await db.socialGrant.updateMany({
      where: { userId: sales.id, assetId: social.facebookId },
      data: { revokedAt: new Date() },
    });
    await assert.rejects(read(sales, pub), status(404));
    await purgeInboxPrivate({ assetId: social.facebookId, threadId: social.commentId });
    assert.equal(await db.inboxDraft.count({ where: { threadId: social.commentId } }), 0);
    await db.whatsAppMessage.update({ where: { id: other }, data: { mediaUrl: '/api/whatsapp/media/' + other } });
    await assertWaMediaReadable(other);
    await keepOriginal(other, '已缓存的内部内容');
    await changeWaBusiness(admin, { key: keys[1], version: 1, brand: '测试', alias: '只读', mode: 'REVOKED', confirmed: true });
    await assert.rejects(read(sales, b), status(403));
    assert.equal(
      (await waBusinesses(sales)).some((b) => b.key === keys[1]),
      false,
    );
    assert.equal((await waBusinesses(admin)).find((b) => b.key === keys[1])?.mode, 'REVOKED');
    assert.equal(
      (await unifiedRooms(sales, {})).businesses.some((b) => b.key === keys[1]),
      false,
    );
    await assert.rejects(
      readLegacyWa(sales, { customerId, conversationId: rooms[1].id, readAt: new Date().toISOString() }),
      status(403),
    );
    assert.equal((await unifiedRooms(sales, { assetId: keys[1] })).counts.total, 0);
    await assert.rejects(assertWaMediaReadable(other), status(403));
    await assert.rejects(assertWaMediaReadable(other, 'message'), status(403));
    await assert.rejects(listWhatsAppMessages(customerId, sales, undefined, rooms[1].id), status(403));
    await assert.rejects(translateMessage(sales, { messageId: other }), status(403));
    await assert.rejects(translateBatch(sales, { customerId, messageIds: [other] }), status(403));
    const legacyPage = await inboxConversations(sales, { q: customer.companyName });
    assert.ok(!legacyPage.conversations.some((row) => row.lastMessage?.preview.includes('Bonjour')));
    const pending = (await pendingReplies({ id: customerId })).get(customerId) || [];
    assert.equal(pending.length, 1);
    assert.equal(pending[0].conversationId, rooms[0].id);
    const legacy = await listWhatsAppMessages(customerId, sales);
    assert.ok(legacy.messages.some((m) => m.id === id));
    assert.ok(!legacy.messages.some((m) => m.id === other));
  });
});
