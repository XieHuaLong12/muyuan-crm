import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { GET, POST } from '../app/api/whatsapp/templates/route';
import { WA02_IMAGE_URL, WA02_SENDER } from '../lib/wa02-image';
import { token } from '../lib/auth';
import { db } from '../lib/db';
import { businessKey } from '../services/wa-business-service';
import { deleteTestCustomers } from './identity-test-cleanup';

const endpoint = 'https://crm.example.test/api/whatsapp/templates';
const longText =
  "Hi {{1}}, Jason here from LVANJU Furniture. Thanks for your {{5}} inquiry about {{2}} for {{3}}. For your initial order of around {{4}} units, I've picked a few popular models. Can I send you some photos?";
// Model positional substitution using only the form data captured at the HTTP boundary.
function deliveredBody(post: URLSearchParams) {
  const { params } = JSON.parse(post.get('template')!) as { params: string[] };
  return longText.replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1]);
}

const shortText = "Hi {{1}}, I'm Jason from LVANJU. Thanks for filling out the form in our {{2}} ad!";
const approved = { templateType: 'TEXT', languageCode: 'en', category: 'MARKETING', status: 'APPROVED' };
const imageUrl = 'https://cdn.example.test/approved/mattress-v1.jpg';
const reviewSample = {
  exampleMedia: 'https://review.example.test/only-for-approval.jpg',
  handle: 'review-only-media-handle',
};
const templates = [
  { ...approved, id: 'ig-hi', elementName: 'lvanju_hi_ig_fr', data: 'Bonjour {{1}} Instagram' },
  { ...approved, id: 'fb-hi', elementName: 'lvanju_hi_fb_fr', data: 'Bonjour {{1}} Facebook' },
  { ...approved, id: 'short', elementName: 'pb_mattress_english_c', data: shortText },
  { ...approved, id: 'long', elementName: '01_pb_mattress_english', data: longText },
  {
    ...approved,
    ...reviewSample,
    templateType: 'IMAGE',
    id: 'image',
    elementName: '02_pb_mattress_english',
    data: longText,
  },
  {
    ...approved,
    ...reviewSample,
    templateType: 'IMAGE',
    id: 'other',
    elementName: '02_pb_sofa_english',
    data: longText,
  },
];
type Preview = {
  templates: { id: string; imageUrl?: string | null }[];
  suggestion: { templateId: string } | null;
  fills: Record<string, { value: string }[]>;
  previews: Record<string, string>;
};
const values = (result: Preview, id: string) => result.fills[id].map((fill) => fill.value);
const contact = (phone: string) => ({
  phone,
  phoneE164: phone,
  whatsapp: phone,
  whatsappNormalized: phone.slice(1),
  waId: phone.slice(1),
  contactKeysAt: new Date(),
});

test('WhatsApp 模板接口按客户填充、区分批发和零售、过期校验和幂等发送', async (t) => {
  const target = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  assert.ok(
    target.protocol === 'mysql:' &&
      ['127.0.0.1', 'localhost', 'mysql'].includes(target.hostname) &&
      target.pathname.endsWith('_test'),
    '仅允许本机或 CI 测试数据库',
  );
  const stem = '+614' + String(randomInt(10_000_000)).padStart(7, '0');
  const business = stem + '0';
  const key = businessKey('gupshup', business);
  const appId = 'qa-' + randomUUID();
  const posts: URLSearchParams[] = [];
  const unexpected: string[] = [];
  t.mock.method(globalThis, 'fetch', async (resource: RequestInfo | URL, init?: RequestInit) => {
    const url = String(resource);
    if (url === 'https://api.gupshup.io/wa/app/' + appId + '/template' && (init?.method ?? 'GET') === 'GET')
      return Response.json({ status: 'success', templates });
    if (url === 'https://api.gupshup.io/wa/api/v1/template/msg' && init?.method === 'POST') {
      posts.push(new URLSearchParams(String(init.body)));
      if (posts.at(-1)?.has('message'))
        return Response.json({ status: 'success', messageId: 'qa-' + randomUUID() }, { status: 202 });
      return Response.json({ status: 'submitted', messageId: 'qa-' + randomUUID() });
    }
    unexpected.push(new URL(url).pathname);
    throw new Error('测试禁止外部请求');
  });
  const env = {
    AUTH_SECRET: randomUUID(),
    GUPSHUP_APP_ID: appId,
    GUPSHUP_APP_NAME: 'WA_AUTOFILL_TEST',
    GUPSHUP_API_KEY: 'NOT_A_REAL_CREDENTIAL',
    GUPSHUP_SOURCE_NUMBER: business,
    GUPSHUP_MATTRESS_TEMPLATE_IMAGE_URL: '',
    CRM_BLOCK_EXTERNAL: '0',
  };
  const saved = Object.keys(env).map((name) => [name, process.env[name]] as const);
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    assert.deepEqual(unexpected, []);
  });
  Object.assign(process.env, env);

  const sales = await db.user.findFirstOrThrow({ where: { role: 'SALES', isActive: true } });
  const session = token(sales.id, sales.sessionVersion);
  t.mock.method(createRequire(import.meta.url)('next/headers'), 'cookies', async () => ({
    get: () => ({ value: session }),
  }));
  const fb = randomUUID();
  const ig = randomUUID();
  const imageBuyer = randomUUID();
  const originalBuyer = randomUUID();
  t.after(async () => {
    await deleteTestCustomers({ where: { id: { in: [fb, ig, imageBuyer, originalBuyer] } } });
  });
  const profile = {
    language: 'en',
    country: '澳大利亚',
    countryCode: 'AU',
    ownerId: sales.id,
    productInterest: 'vacuum-packed mattresses',
    assignedAt: new Date(),
  };
  await db.customer.createMany({
    data: [
      {
        ...profile,
        id: fb,
        name: 'Taylor Lee',
        source: 'FACEBOOK',
        purchaseType: 'WHOLESALE',
        quantity: 0,
        ...contact(stem + '1'),
      },
      {
        ...profile,
        id: ig,
        name: 'Casey Li',
        source: 'INSTAGRAM',
        purchaseType: 'PERSONAL',
        quantity: 0,
        ...contact(stem + '2'),
      },
      {
        ...profile,
        id: imageBuyer,
        name: 'Morgan Lin',
        source: 'INSTAGRAM',
        purchaseType: 'WHOLESALE',
        quantity: 90,
        ...contact(stem + '4'),
      },
      {
        ...profile,
        id: originalBuyer,
        name: 'Jamie Lee',
        source: 'FACEBOOK',
        purchaseType: 'WHOLESALE',
        quantity: 50,
        ...contact(stem + '5'),
      },
    ],
  });

  async function preview(customerId: string, selected = key): Promise<Preview> {
    const query = new URLSearchParams({ customerId, businessKey: selected });
    const response = await GET(new NextRequest(endpoint + '?' + query));
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    return result.data;
  }
  function payload(customerId: string, data: Preview, templateId: string, params = values(data, templateId)) {
    const text = templateId === 'short' ? shortText : longText;
    return {
      customerId,
      templateId,
      params,
      businessKey: key,
      businessVersion: 0,
      revision: 0,
      basedOnMessageId: null,
      requestId: randomUUID(),
      previewKey: data.previews[templateId],
      expectedText: text.replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1]),
    };
  }
  async function submit(body: unknown, expected = 200) {
    const response = await POST(
      new NextRequest(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    const result = await response.json();
    assert.equal(response.status, expected, result.error);
    return result.data;
  }

  // A returning lead on a different platform must not get a hard-coded Facebook greeting.
  const eventKey = randomUUID();
  await db.customer.update({ where: { id: fb }, data: { language: 'fr' } });
  await db.leadSubmission.create({
    data: {
      customerId: fb,
      eventKey,
      filename: 'synthetic',
      fileHash: '',
      translationPending: '[]',
      values: '{}',
      ordinal: 1,
      occurredAt: new Date(),
      raw: JSON.stringify({ platform: 'ig' }),
    },
  });
  assert.equal((await preview(fb)).suggestion?.templateId, 'ig-hi');
  await db.leadSubmission.update({
    where: { eventKey },
    data: { raw: JSON.stringify({ platform: 'other' }) },
  });
  assert.equal((await preview(fb)).suggestion, null);
  await db.leadSubmission.delete({ where: { eventKey } });
  await db.customer.update({ where: { id: fb }, data: { language: 'en' } });
  const incomplete = await preview(fb);
  assert.equal(incomplete.suggestion?.templateId, 'long', '批发客户缺少数量仍应推荐批发模板');
  assert.equal(values(incomplete, 'long')[3], '');
  await submit(payload(fb, incomplete, 'long'), 400);
  const retail = await preview(ig);
  assert.equal(retail.suggestion?.templateId, 'short');
  assert.deepEqual(values(retail, 'short'), ['Casey', 'Instagram']);
  await db.customer.update({ where: { id: fb }, data: { quantity: 30 } });
  await db.customer.update({ where: { id: ig }, data: { quantity: 2 } });
  const full = await preview(fb);
  const brief = await preview(ig);
  assert.equal(full.suggestion?.templateId, 'long');
  assert.deepEqual(values(full, 'long'), [
    'Taylor',
    'vacuum-packed mattresses',
    'Australia',
    '30',
    'Facebook',
  ]);
  assert.deepEqual(values(full, 'short'), ['Taylor', 'Facebook']);
  assert.equal(brief.suggestion?.templateId, 'short', '已填写数量的零售客户仍优先推荐零售模板');
  assert.deepEqual(values(brief, 'short'), ['Casey', 'Instagram']);
  assert.ok(full.previews.long && full.previews.short && brief.previews.short);
  assert.notEqual(full.previews.long, full.previews.short);
  assert.notEqual(full.previews.short, brief.previews.short);
  assert.equal(posts.length, 0, '读取、推荐或变量不完整时不能发送');

  await submit({ ...payload(ig, brief, 'short'), previewKey: full.previews.short }, 409);
  await db.customer.update({ where: { id: fb }, data: { quantity: 45 } });
  await submit(payload(fb, full, 'long'), 409);
  const updated = await preview(fb);
  await submit({ ...payload(fb, updated, 'long'), previewKey: undefined }, 409);
  await submit(payload(fb, updated, 'long', ['Taylor', 'mattresses', 'Australia', '0', 'Facebook']), 400);
  await submit(payload(fb, updated, 'long', ['Taylor', 'mattresses', 'Australia', '50', 'WhatsApp']), 400);
  assert.equal(values(updated, 'long')[3], '45');
  await db.customer.update({ where: { id: fb }, data: contact(stem + '3') });
  await submit(payload(fb, updated, 'long'), 409);
  assert.equal(posts.length, 0, '预览过期或客户不匹配时不触发平台请求');
  assert.equal(await db.whatsAppMessage.count({ where: { customerId: { in: [fb, ig] } } }), 0);

  const current = await preview(fb);
  const edited = values(current, 'long');
  edited[0] = 'Taylor Lee';
  const request = payload(fb, current, 'long', edited);
  const sent = await submit(request);
  assert.equal(sent.message.status, 'ENQUEUED');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].get('source'), business.slice(1));
  assert.equal(posts[0].get('destination'), stem.slice(1) + '3');
  assert.equal(posts[0].has('message'), false, '01 文字模板不能附加图片');
  // {{5}} 在正文中排第二，实际发送时仍须使用第 5 个参数。
  assert.deepEqual(JSON.parse(posts[0].get('template')!), {
    id: 'long',
    params: ['Taylor Lee', 'vacuum-packed mattresses', 'Australia', '45', 'Facebook'],
  });
  const message = await db.whatsAppMessage.findUniqueOrThrow({ where: { id: sent.message.id } });
  assert.equal(message.content, request.expectedText);
  assert.equal(deliveredBody(posts[0]), message.content);
  assert.match(message.content, /Facebook inquiry about vacuum-packed mattresses for Australia/);
  assert.equal(JSON.parse(message.raw).template.parameterBinding, 'numbered-v2');
  assert.equal(message.sentById, sales.id);
  assert.equal(message.customerId, fb);
  assert.equal((await db.customer.findUniqueOrThrow({ where: { id: fb } })).firstContactAt, null);

  await db.customer.update({ where: { id: fb }, data: { quantity: 60 } });
  assert.equal((await submit(request)).message.id, message.id, '同一请求重试应回放已保存的结果');
  assert.equal(posts.length, 1);
  const simple = await submit(payload(ig, brief, 'short'));
  assert.equal(simple.message.status, 'ENQUEUED');
  assert.equal(posts.length, 2);
  assert.equal(posts[1].get('destination'), stem.slice(1) + '2');
  assert.deepEqual(JSON.parse(posts[1].get('template')!), { id: 'short', params: ['Casey', 'Instagram'] });

  const missingImage = await preview(imageBuyer);
  const disabled = missingImage.templates.find((item) => item.id === 'image');
  assert.ok(disabled, '未配置正式图片时保留 02 模板供销售查看');
  assert.equal(disabled.imageUrl ?? null, null);
  assert.equal(missingImage.suggestion?.templateId, 'long');
  assert.equal(
    missingImage.templates.some((item) => item.id === 'other'),
    false,
  );
  for (const sample of Object.values(reviewSample)) {
    assert.ok(!JSON.stringify(missingImage).includes(sample), '不能把审核样图或句柄作为正式素材');
  }
  await submit(payload(imageBuyer, missingImage, 'image'), 409);

  process.env.GUPSHUP_MATTRESS_TEMPLATE_IMAGE_URL = 'https://cdn.example.test/approved/mattress-v0.jpg';
  const previous = await preview(imageBuyer);
  assert.equal(
    previous.templates.find((item) => item.id === 'image')?.imageUrl,
    process.env.GUPSHUP_MATTRESS_TEMPLATE_IMAGE_URL,
  );
  assert.ok(previous.previews.image);
  process.env.GUPSHUP_MATTRESS_TEMPLATE_IMAGE_URL = imageUrl;
  await submit(payload(imageBuyer, previous, 'image'), 409);
  const ready = await preview(imageBuyer);
  assert.equal(ready.templates.find((item) => item.id === 'image')?.imageUrl, imageUrl);
  assert.ok(ready.previews.image);
  assert.notEqual(ready.previews.image, previous.previews.image);
  assert.deepEqual(values(ready, 'image'), [
    'Morgan',
    'vacuum-packed mattresses',
    'Australia',
    '90',
    'Instagram',
  ]);
  assert.equal(
    ready.templates.some((item) => item.id === 'other'),
    false,
  );
  const withImage = payload(imageBuyer, ready, 'image');
  const oldClient = await GET(new NextRequest(endpoint + '?customerId=' + imageBuyer));
  assert.equal(oldClient.status, 200);
  assert.ok(
    (await oldClient.json()).data.templates.every(
      (t: { imageUrl?: string | null }) => t.imageUrl === undefined,
    ),
  );
  await submit({ ...withImage, previewKey: undefined }, 409);
  await submit({ ...withImage, businessKey: undefined }, 409);
  await submit({ ...withImage, templateId: 'other', requestId: randomUUID() }, 404);
  assert.equal(posts.length, 2, '缺少正式图片、图片变化或未支持的图片模板均不可发送');
  assert.equal(await db.whatsAppMessage.count({ where: { customerId: imageBuyer } }), 0);

  const imageResult = await submit(withImage);
  assert.equal(imageResult.message.status, 'ENQUEUED');
  assert.equal(posts.length, 3);
  assert.equal(posts[2].get('destination'), stem.slice(1) + '4');
  assert.deepEqual(JSON.parse(posts[2].get('message')!), { type: 'image', image: { link: imageUrl } });
  assert.deepEqual(JSON.parse(posts[2].get('template')!), {
    id: 'image',
    params: ['Morgan', 'vacuum-packed mattresses', 'Australia', '90', 'Instagram'],
  });
  const imageMessage = await db.whatsAppMessage.findUniqueOrThrow({ where: { id: imageResult.message.id } });
  assert.equal(imageMessage.content, withImage.expectedText);
  assert.equal(deliveredBody(posts[2]), imageMessage.content);
  assert.match(imageMessage.content, /Instagram inquiry about vacuum-packed mattresses for Australia/);
  assert.equal(JSON.parse(imageMessage.raw).template.parameterBinding, 'numbered-v2');
  assert.equal((await submit(withImage)).message.id, imageMessage.id);
  assert.equal(posts.length, 3, '重试图片模板不能重复提交');

  // Switch only the sender. All provider I/O remains intercepted, including the final submission.
  delete process.env.GUPSHUP_MATTRESS_TEMPLATE_IMAGE_URL;
  process.env.GUPSHUP_SOURCE_NUMBER = WA02_SENDER.slice(1);
  const originalKey = businessKey('gupshup', WA02_SENDER);
  const original = await preview(originalBuyer, originalKey);
  assert.deepEqual(original.templates.filter(t => t.imageUrl).map(t => [t.id, t.imageUrl]), [
    ['image', WA02_IMAGE_URL],
  ]);
  assert.deepEqual(values(original, 'image'), ['Jamie', 'vacuum-packed mattresses', 'Australia', '50', 'Facebook']);
  assert.deepEqual(values(original, 'image'), values(original, 'long'));
  const direct = { ...payload(originalBuyer, original, 'image'), businessKey: originalKey };
  assert.equal(posts.length, 3, '预览不会触发发送');
  process.env.GUPSHUP_MATTRESS_TEMPLATE_IMAGE_URL = imageUrl;
  await submit(direct, 409);
  process.env.GUPSHUP_MATTRESS_TEMPLATE_IMAGE_URL = '';
  process.env.GUPSHUP_SOURCE_NUMBER = business;
  assert.equal((await preview(originalBuyer)).templates.find(t => t.id === 'image')?.imageUrl, null);
  await submit(direct, 409);
  assert.equal(posts.length, 3, '更换配图或业务号后拒绝旧预览');
  process.env.GUPSHUP_SOURCE_NUMBER = WA02_SENDER;
  const submitted = await submit({ ...direct, imageUrl: reviewSample.exampleMedia });
  assert.equal(submitted.message.status, 'ENQUEUED');
  assert.equal(posts[3].get('source'), WA02_SENDER.slice(1));
  assert.equal(posts[3].get('destination'), stem.slice(1) + '5');
  assert.deepEqual(JSON.parse(posts[3].get('message')!), { type: 'image', image: { link: WA02_IMAGE_URL } });
  assert.deepEqual(JSON.parse(posts[3].get('template')!), {
    id: 'image',
    params: ['Jamie', 'vacuum-packed mattresses', 'Australia', '50', 'Facebook'],
  });
  assert.equal((await submit(direct)).message.id, submitted.message.id);
  assert.equal(posts.length, 4);
  const stored = await db.whatsAppMessage.findUniqueOrThrow({ where: { id: submitted.message.id } });
  assert.equal(JSON.parse(stored.raw).template.imageUrl, WA02_IMAGE_URL);
  assert.equal(stored.content, direct.expectedText);
  assert.equal(deliveredBody(posts[3]), stored.content);
  assert.equal(JSON.parse(stored.raw).template.parameterBinding, 'numbered-v2');
});
