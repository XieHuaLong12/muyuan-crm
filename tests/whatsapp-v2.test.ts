import { deleteTestCustomers } from './identity-test-cleanup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { parseGupshup, statusPredecessors } from '../lib/gupshup';
import { ingestWhatsAppWebhook } from '../services/whatsapp-webhook-service';
import { sendWhatsAppMessage, listWhatsAppMessages } from '../services/whatsapp-message-service';
import { draftProblems, generateWhatsAppReply, ConversationAnalysis } from '../services/whatsapp-ai-service';
import { translateForCustomer } from '../services/sales-copilot-service';
import { shouldApplyStage, updateWhatsAppStage } from '../services/whatsapp-stage-service';

const event = (id: string, phone = '15557770001', text = 'Please quote compressed sofa FOB price', timestamp = Date.now()) => ({
  app: 'TestApp', type: 'message', timestamp, version: 2,
  payload: { id, source: phone, type: 'text', sender: { phone, name: 'V2 Buyer' }, payload: { text } },
});
const analysis: ConversationAnalysis = { reply: 'Could you confirm model and quantity?', stage: 'QUOTED', confidence: 95, reason: '客户询价', evidence: 'FOB price', nextTask: { title:'Send quotation',type:'QUOTATION',dueInDays:1 } };

function encryptAccessToken(value: string, secret: string) {
  const iv = randomBytes(12);
  const key = createHash('sha256').update(secret).digest();
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(part => part.toString('base64')).join('.');
}

test('Gupshup V2: parses message milliseconds and prevents status regression', () => {
  const parsed = parseGupshup(event('message-1', undefined, undefined, 1750000000000));
  assert.equal(parsed.kind, 'message');
  if (parsed.kind === 'message') {
    assert.equal(parsed.sentAt.getTime(), 1750000000000);
    assert.equal(parsed.content, 'Please quote compressed sofa FOB price');
  }
  assert.throws(() => parseGupshup({ type: 'message', payload: {} }));
  assert.equal(parseGupshup({ type: 'user-event' }).kind, 'ignored');
  assert.ok(!statusPredecessors('SENT').includes('READ'));
  assert.ok(!statusPredecessors('FAILED').includes('DELIVERED'));
});

test('AI stage: protects terminal/manual stages, evidence and forward progression', () => {
  assert.equal(shouldApplyStage('NEW', analysis, 'FOB price'), false);
  for (const stage of ['WON', 'ORDER', 'LOST', 'PAUSED', 'INVALID', 'FOLLOW_UP']) assert.equal(shouldApplyStage(stage, analysis, 'FOB price'), false);
  assert.equal(shouldApplyStage('NEW', { ...analysis, confidence: 79 }, 'FOB price'), false);
  assert.equal(shouldApplyStage('NEW', analysis, 'Hello'), false);
});

test('AI draft rules: no Chinese to a foreign buyer, no wall of text, one question at a time', () => {
  assert.deepEqual(draftProblems('Hi, this is Jason from LVANJU. Would you like a container proposal or samples first?', false), []);
  assert.match(draftProblems('Bonjour et bienvenue chez 木远 !', false).map(p => p.zh).join(), /中文/);
  assert.deepEqual(draftProblems('您好，请问需要多少件？', true), [], 'a customer who writes Chinese may be answered in Chinese');
  assert.match(draftProblems('Welcome to Muyuan!', false).map(p => p.en).join(), /LVANJU/);
  assert.match(draftProblems('a'.repeat(401), false).map(p => p.zh).join(), /401 个字符/);
  assert.match(draftProblems('Which model? How many? Which port?', false).map(p => p.en).join(), /asks 3 questions/);
  assert.deepEqual(draftProblems('¿Qué modelo le interesa?', false), [], 'an opening ¿ is not a second question');
});

test('WhatsApp V2 integration: ingestion, Meta sends, receipts, scoped history and AI', async t => {
  const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@example.com' } });
  const actor = { id: admin.id, name: admin.name, email: admin.email, role: 'ADMIN' };
  const phone = `1555${String(Date.now()).slice(-7)}`;
  let customerId = '';
  const environment = { ...process.env };
  const previousIntegration = await db.whatsAppIntegration.findUnique({ where: { id: 'primary' } });
  try {
    process.env.AUTH_SECRET = 'meta-send-test-secret';
    process.env.GUPSHUP_SOURCE_NUMBER = '+19195550512';
    process.env.GUPSHUP_APP_NAME = 'TestApp';
    process.env.META_GRAPH_VERSION = 'v26.0';
    process.env.DEEPSEEK_API_KEY = 'test-ai';
    await db.whatsAppIntegration.upsert({
      where: { id: 'primary' },
      create: {
        id: 'primary',
        status: 'CONNECTED',
        connectionMode: 'COEXISTENCE',
        businessId: '111111',
        wabaId: '222222',
        phoneNumberId: '333333',
        displayPhoneNumber: '15550000000',
        verifiedName: 'Test Business',
        encryptedAccessToken: encryptAccessToken('test-meta-token', process.env.AUTH_SECRET),
        tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
        scopes: '',
        subscribedAt: new Date(),
        connectedAt: new Date(),
        lastVerifiedAt: new Date(),
        lastError: '',
      },
      update: {
        status: 'CONNECTED',
        connectionMode: 'COEXISTENCE',
        businessId: '111111',
        wabaId: '222222',
        phoneNumberId: '333333',
        displayPhoneNumber: '15550000000',
        verifiedName: 'Test Business',
        encryptedAccessToken: encryptAccessToken('test-meta-token', process.env.AUTH_SECRET),
        tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
        scopes: '',
        subscribedAt: new Date(),
        connectedAt: new Date(),
        lastVerifiedAt: new Date(),
        lastError: '',
      },
    });

    const seeded=await db.customer.create({data:{name:'V2 Buyer',ownerId:admin.id,whatsapp:phone,whatsappNormalized:phone}});customerId=seeded.id;
    const id = randomUUID();
    const results = await Promise.all([ingestWhatsAppWebhook(event(id, phone)), ingestWhatsAppWebhook(event(id, phone))]);
    assert.equal(results.reduce((sum, r) => sum + r.createdCustomers, 0), 0);
    assert.equal(results.reduce((sum, r) => sum + r.duplicateMessages, 0), 1);
    const inbound = await db.whatsAppMessage.findUniqueOrThrow({ where: { waMessageId: id } });
    customerId = inbound.customerId;
    assert.equal(inbound.sender, phone); assert.equal(inbound.status, 'RECEIVED');
    const first = await db.customer.findUniqueOrThrow({ where: { id: customerId } });
    await ingestWhatsAppWebhook(event(randomUUID(), phone, 'Earlier', Date.now() - 86400000));
    const second = await db.customer.findUniqueOrThrow({ where: { id: customerId } });
    assert.equal(first.lastContactAt?.getTime(), second.lastContactAt?.getTime());
    await assert.rejects(listWhatsAppMessages(customerId, { ...actor, id: 'other-sales', role: 'SALES' }), /访问权限/);
    await assert.rejects(sendWhatsAppMessage({ customerId, content: 'Hi', requestId: randomUUID() }, { ...actor, id: 'other-sales', role: 'SALES' }), /访问权限/);

    let calls = 0;
    const providerId = randomUUID();
    const fetchMock = t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options?: RequestInit) => {
      calls++;
      assert.equal(String(url), 'https://graph.facebook.com/v26.0/333333/messages');
      const headers = options?.headers as Record<string, string>;
      assert.equal(headers.Authorization, 'Bearer test-meta-token');
      const payload = JSON.parse(String(options?.body));
      assert.equal(payload.messaging_product, 'whatsapp');
      assert.equal(payload.recipient_type, 'individual');
      assert.equal(payload.to, phone);
      assert.equal(payload.type, 'text');
      assert.equal(payload.text.body, 'Hello buyer');
      return Response.json({ messages: [{ id: providerId }] });
    });

    await ingestWhatsAppWebhook({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{metadata:{phone_number_id:'333333'},messages:[{id:randomUUID(),from:phone,timestamp:String(Math.floor(Date.now()/1000)),type:'text',text:{body:'Hello from Cloud account'}}]}}]}]});
    // There are now two real rooms (Gupshup and Cloud). A bare customer id cannot authorize a sender.
    const {id:conversationId}=await db.whatsAppConversation.findFirstOrThrow({where:{contact:{customerId,provider:'cloud_api',accountId:'333333'}}});
    await assert.rejects(sendWhatsAppMessage({customerId,content:'Wrong room',requestId:randomUUID()},actor),/多个业务号|明确选择/);
    assert.equal(calls,0);
    const requestId = randomUUID();
    const sent = await sendWhatsAppMessage({ customerId, conversationId, content: 'Hello buyer', requestId }, actor);
    assert.equal(sent.message.status, 'ENQUEUED');
    assert.equal(sent.message.waMessageId, providerId);
    const repeated = await sendWhatsAppMessage({ customerId, conversationId, content: 'Hello buyer', requestId }, actor);
    assert.equal(repeated.message.id, sent.message.id); assert.equal(calls, 1);
    await assert.rejects(sendWhatsAppMessage({ customerId, conversationId, content: 'Different', requestId }, actor), /编号已使用/);

    const receipt = (status: string) => ({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: { metadata:{phone_number_id:'333333'}, statuses: [{ id: providerId, status }] } }] }],
    });
    await ingestWhatsAppWebhook(receipt('read')); await ingestWhatsAppWebhook(receipt('sent'));
    assert.equal((await db.whatsAppMessage.findUniqueOrThrow({ where: { id: sent.message.id } })).status, 'READ');

    fetchMock.mock.mockImplementation(async () => Response.json({ error: { message: 'Test rejection token=private-diagnostic-example', code: 100 } }, { status: 400 }));
    const failed = await sendWhatsAppMessage({ customerId, conversationId, content: 'Failed', requestId: randomUUID() }, actor);
    assert.equal(failed.message.status, 'FAILED');
    assert.match(failed.error || '', /发送失败 \[100\].*Meta WhatsApp.*核对/);
    assert.doesNotMatch(failed.error || '',/Test rejection|private-diagnostic-example/);

    fetchMock.mock.mockImplementation(async () => { throw new Error('timeout'); });
    const unknownId = randomUUID();
    assert.equal((await sendWhatsAppMessage({ customerId, conversationId, content: 'Timeout', requestId: unknownId }, actor)).message.status, 'UNKNOWN');
    const count = fetchMock.mock.callCount();
    await sendWhatsAppMessage({ customerId, conversationId, content: 'Timeout', requestId: unknownId }, actor);
    assert.equal(fetchMock.mock.callCount(), count);

    await db.whatsAppConversation.updateMany({where:{contact:{customerId,provider:'cloud_api',accountId:'333333'}},data:{lastCustomerMessageAt:new Date(Date.now()-2*86400000)}});
    await db.customer.update({ where: { id: customerId }, data: { lastInboundAt: new Date(Date.now() - 2 * 86400000) } });
    await assert.rejects(sendWhatsAppMessage({ customerId, conversationId, content: 'Expired', requestId: randomUUID() }, actor), /24 小时/);
    for (let i = 0; i < 52; i++) await db.whatsAppMessage.create({ data: { customerId, conversationId,source:'cloud_api',providerAccountId:'333333', waMessageId: randomUUID(), direction: 'INBOUND',
      content: `Message ${i} FOB price`, sentAt: new Date(Date.now() + i), raw: '{}' } });
    await assert.rejects(listWhatsAppMessages(customerId,actor),/指定会话/);
    const page1 = await listWhatsAppMessages(customerId, actor,undefined,conversationId);
    assert.equal(page1.messages.length, 50); assert.ok(page1.nextCursor); assert.equal(page1.configured, true);
    const page2 = await listWhatsAppMessages(customerId, actor, page1.nextCursor!,conversationId);
    assert.equal(page1.conversationId,conversationId);
    assert.equal(page2.conversationId,conversationId);
    assert.ok(page2.messages.length > 0);
    assert.ok(!page2.messages.some(m => page1.messages.some(n => n.id === m.id)));

    // The draft may cite the catalog and propose a quotation, but only for real catalog models.
    const model = (await db.product.findFirst({ where: { deletedAt: null, status: 'ACTIVE' }, select: { model: true } }))?.model;
    const drafted = { ...analysis, replyZh: '请确认型号和数量', nextStep: '发报价', quoteItems: [...(model ? [{ model: model.toLowerCase(), quantity: 50 }] : []), { model: 'NOT-A-MODEL-9', quantity: 3 }] };
    fetchMock.mock.mockImplementation(async (_url, options) => {
      const request = JSON.parse(String(options?.body));
      const context = JSON.parse(request.messages[1].content);
      if(context.messages)assert.equal(context.messages.length, 20);
      assert.equal('phone' in context.customer, false);
      if(!context.newMessages){
        assert.ok(Array.isArray(context.catalog), 'the draft sees the catalog');
        assert.ok(context.catalog.every((f: { moq: string }) => !/线上|线下/.test(f.moq)), 'the buyer is quoted one MOQ, never the internal channels');
        assert.equal(context.seller.name, admin.name, 'the draft introduces the owner by name');
        assert.equal(request.temperature, 0.2);
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify(context.newMessages?{score:88,intent:'HIGH',customerType:'WHOLESALE',products:['Y-601'],quantity:20,summary:'Wholesale buyer',quality:'A',confidence:95,nextAction:'确认目的港',suggestedStage:'QUOTED'}:drafted) } }] });
    });
    await assert.rejects(generateWhatsAppReply(customerId,actor),/多个会话/);
    const reply = await generateWhatsAppReply(customerId, actor,undefined,randomUUID(),false,conversationId);
    assert.equal(reply.reply, analysis.reply);
    assert.deepEqual([reply.replyZh, reply.nextStep], ['请确认型号和数量', '发报价']);
    assert.deepEqual(reply.quoteItems, model ? [{ model, quantity: 50 }] : [], 'invented models never reach a quotation');
    assert.equal(reply.quoteHref, model ? `/products/quotes/new?customerId=${encodeURIComponent(customerId)}&items=${encodeURIComponent(`${model}:50`)}` : null);
    assert.deepEqual(reply.warnings, []);
    await updateWhatsAppStage(customerId);
    assert.equal((await db.customer.findUniqueOrThrow({ where: { id: customerId } })).stage, 'NEW');
    assert.equal(await db.stageHistory.count({ where: { customerId, changedBy: 'AI:DeepSeek' } }), 0);
    await updateWhatsAppStage(customerId);
    assert.equal(await db.task.count({where:{customerId,source:'AI',type:'FOLLOW_UP'}}),1);
    assert.equal(await db.stageHistory.count({ where: { customerId, changedBy: 'AI:DeepSeek' } }), 0);
    // A draft that breaks a checkable rule is rewritten once with the problems named; what is still wrong is shown.
    const contexts: Record<string, unknown>[] = [];
    fetchMock.mock.mockImplementation(async (_url, options) => {
      const request = JSON.parse(String(options?.body));
      const context = JSON.parse(request.messages[1].content);
      contexts.push({ ...context, temperature: request.temperature });
      const reply = context.fix ? 'Hi, this is the LVANJU team. Which model would you like to start with?' : 'Bonjour et bienvenue chez 木远 ! Quel modèle ? Quelle quantité ?';
      return Response.json({ choices: [{ message: { content: JSON.stringify({ reply, replyZh: '你好', nextStep: '问型号', quoteItems: [] }) } }] });
    });
    const fixed = await generateWhatsAppReply(customerId, actor,undefined,randomUUID(),false,conversationId);
    assert.equal(fixed.reply, 'Hi, this is the LVANJU team. Which model would you like to start with?');
    assert.deepEqual(fixed.warnings, []);
    assert.equal(contexts.length, 2);
    assert.match((contexts[1].fix as string[]).join(' '), /Chinese characters.*Ask only one/);
    contexts.length = 0;
    fetchMock.mock.mockImplementation(async (_url, options) => {
      const request = JSON.parse(String(options?.body));
      contexts.push({ ...JSON.parse(request.messages[1].content), temperature: request.temperature });
      return Response.json({ choices: [{ message: { content: JSON.stringify({ reply: 'Quel modèle ? Quelle quantité ?', replyZh: '哪个型号？多少？', nextStep: '问型号' }) } }] });
    });
    const rewrite = await generateWhatsAppReply(customerId, actor, 'Bonjour !',randomUUID(),false,conversationId);
    assert.equal(contexts[0].previousDraft, 'Bonjour !');
    assert.equal(contexts[0].temperature, 0.9, '换一种说法 gets a freer draft');
    assert.deepEqual(rewrite.warnings, ['草稿一次问了 2 个问题']);
    // The salesperson's Chinese goes out in the customer's language, judged from what the customer writes.
    fetchMock.mock.mockImplementation(async (_url, options) => {
      const context = JSON.parse(JSON.parse(String(options?.body)).messages[1].content);
      assert.equal(context.text, '你好，请确认数量');
      assert.ok(context.recentCustomerMessages.length > 0 && context.recentCustomerMessages.length <= 5);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ translation: 'Hello, please confirm the quantity', language: '英语' }) } }] });
    });
    assert.deepEqual(await translateForCustomer(actor, { customerId, conversationId, text: '你好，请确认数量' }), { text: 'Hello, please confirm the quantity', language: '英语' });
    const deepSeekKey = process.env.DEEPSEEK_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    await assert.rejects(translateForCustomer(actor, { customerId, conversationId, text: '你好' }), (error: { status?: number }) => error.status === 503);
    process.env.DEEPSEEK_API_KEY = deepSeekKey;
  } finally {
    for (const key of ['AUTH_SECRET', 'META_GRAPH_VERSION', 'GUPSHUP_API_KEY', 'GUPSHUP_SOURCE', 'GUPSHUP_SOURCE_NUMBER', 'GUPSHUP_APP_NAME', 'DEEPSEEK_API_KEY']) {
      if (environment[key] === undefined) delete process.env[key]; else process.env[key] = environment[key];
    }
    if (previousIntegration) {
      await db.whatsAppIntegration.update({
        where: { id: 'primary' },
        data: {
          status: previousIntegration.status,
          connectionMode: previousIntegration.connectionMode,
          businessId: previousIntegration.businessId,
          wabaId: previousIntegration.wabaId,
          phoneNumberId: previousIntegration.phoneNumberId,
          displayPhoneNumber: previousIntegration.displayPhoneNumber,
          verifiedName: previousIntegration.verifiedName,
          encryptedAccessToken: previousIntegration.encryptedAccessToken,
          tokenExpiresAt: previousIntegration.tokenExpiresAt,
          scopes: previousIntegration.scopes,
          subscribedAt: previousIntegration.subscribedAt,
          connectedAt: previousIntegration.connectedAt,
          lastVerifiedAt: previousIntegration.lastVerifiedAt,
          lastError: previousIntegration.lastError,
        },
      });
    } else {
      await db.whatsAppIntegration.deleteMany({ where: { id: 'primary' } });
    }
    if (customerId) {
      await db.whatsAppMessage.deleteMany({ where: { customerId } });
      await db.stageHistory.deleteMany({ where: { customerId } });
      await deleteTestCustomers({ where: { id: customerId } });
    }
    await db.$disconnect();
  }
});
