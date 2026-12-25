import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { db } from '../lib/db';
import { extractLeadgenEvents, handleWebhookPayload, needsHuman, retryDueMetaLeads } from '../services/meta-lead-service';
import { leadSourceInstant, resolveLeadSource } from '../services/meta-lead-source';
import { pollMetaLeads } from '../services/meta-lead-intake-service';
import { deleteTestCustomers } from './identity-test-cleanup';

const pageId = 'source-page', formId = 'source-' + randomUUID();
const created = 1716200000, submitted = new Date(created * 1000);
const push = (id: string, extra: object = {}) => ({ object: 'page', entry: [{ id: pageId, changes: [
  { field: 'leadgen', value: { leadgen_id: id, form_id: formId, ...extra } },
] }] });

test('Meta 留资时间支持秒、毫秒、时区，拒绝无效时间，不使用推送接收时间', () => {
  for (const value of [created, String(created), created * 1000, String(created * 1000), submitted.toISOString().replace('Z', '+0000')]) {
    assert.deepEqual(leadSourceInstant(value), submitted);
  }
  for (const value of [0, -1, '123', '2026-02-30T00:00:00Z', '2026-01-01', 'invalid', undefined]) {
    assert.equal(leadSourceInstant(value), null);
  }
  const event = extractLeadgenEvents(push('id', { created_time: created, ad_id: 'ad' }))[0];
  assert.equal(event.adId, 'ad');
  assert.equal(event.createdTime, created);
  const graph = { id: 'id', form_id: formId };
  const resolve = (changes: object) => resolveLeadSource({ event, graph: { ...graph, ...changes }, receipts: [event] });
  assert.equal(resolve({}).adId, 'ad');
  assert.deepEqual(resolve({}).occurredAt, submitted);
  assert.equal(resolve({ created_time: new Date(submitted.getTime() + 123).toISOString() }).occurredAt?.getMilliseconds(), 123);
  assert.equal(resolve({ created_time: created + 3600 }).occurredAt, null);
  for (const bad of [{ id: 'other' }, { form_id: 'other' }, { page_id: 'other' }]) {
    assert.equal(resolve(bad).identityConflict, true);
    assert.equal(resolve(bad).adId, null);
  }
  const anonymous = { leadgenId: 'id', pageId: '', formId: '', adId: 'wrong', createdTime: created };
  const unverified = resolveLeadSource({ event: anonymous, graph, receipts: [anonymous] });
  assert.equal(unverified.adId, null);
  assert.equal(unverified.occurredAt, null);
  assert.equal(resolveLeadSource({ event, receipts: [event], graph, configuredPageId: 'foreign' }).identityConflict, true);
  assert.equal(resolveLeadSource({ event, receipts: [event], graph: { id: 'id' } }).adId, null);
  assert.equal(resolveLeadSource({ event, receipts: [{ ...event, leadgenId: 'other' }], graph }).adId, null);
});

test('Meta 补齐只使用同条推送，重试、补拉与历史重放不会重复写入回传', async t => {
  const env = { ...process.env }, ids: string[] = [];
  const email = (id: string) => id + '@example.test';
  const next = () => { const id = randomUUID(); ids.push(id); return id; };
  const lookup = (leadgenId: string) => db.metaLeadEvent.findUniqueOrThrow({ where: { leadgenId } });
  const attr = (id: string) => db.customerLeadAttribution.findUniqueOrThrow({ where: { leadKey: 'meta:' + id } });
  const detail = (id: string) => ({ id, form_id: formId, field_data: [{ name: 'email', values: [email(id)] }] });
  const data = new Map<string, object>();
  const polled: object[] = [];
  t.after(async () => {
    for (const key of ['META_PAGE_ID', 'META_PAGE_ACCESS_TOKEN', 'META_ADS_ACCESS_TOKEN']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    await db.metaLeadEvent.deleteMany({ where: { leadgenId: { in: ids } } });
    await db.metaLeadForm.deleteMany({ where: { formId } });
    await deleteTestCustomers({ where: { email: { in: ids.map(email) } } });
    await db.$disconnect();
  });
  delete process.env.META_PAGE_ID;
  process.env.META_PAGE_ACCESS_TOKEN = randomUUID();
  process.env.META_ADS_ACCESS_TOKEN = randomUUID();
  await db.metaLeadForm.create({ data: { formId, pageId, name: 'Source test', status: 'ACTIVE' } });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/leads')) return Response.json({ data: path.endsWith('/' + formId + '/leads') ? polled : [] });
    const id = path.split('/').at(-1)!;
    if (id.startsWith('ad-')) return Response.json({ id, account_id: 'account', campaign_id: 'campaign', creative: { id: 'creative' } });
    return data.has(id) ? Response.json(data.get(id)) : Response.json({ error: { code: 2 } }, { status: 503 });
  });

  const other = next(), retry = next();
  data.set(other, detail(other));
  await handleWebhookPayload({ entry: [
    ...push(other, { ad_id: 'ad-other', created_time: created + 100 }).entry,
    ...push(retry, { ad_id: 'ad-retry', created_time: created }).entry,
  ] });
  assert.equal((await lookup(retry)).status, 'FAILED');
  data.set(retry, detail(retry));
  await db.metaLeadEvent.update({ where: { leadgenId: retry }, data: { nextAttemptAt: new Date(0) } });
  await retryDueMetaLeads();
  const recovered = await lookup(retry);
  assert.equal(recovered.status, 'CREATED');
  assert.equal(recovered.adId, 'ad-retry');
  assert.equal(recovered.campaignId, 'campaign');
  assert.deepEqual(recovered.metaCreatedAt, submitted);
  assert.equal((await attr(retry)).creativeId, 'creative');
  assert.deepEqual((await attr(retry)).occurredAt, submitted);
  assert.deepEqual((await db.customer.findUniqueOrThrow({ where: { id: recovered.customerId! } })).inquiryAt, submitted);
  assert.deepEqual((await db.leadSubmission.findUniqueOrThrow({ where: { eventKey: 'meta:' + retry } })).occurredAt, submitted);

  const polledId = next();
  await handleWebhookPayload(push(polledId, { ad_id: 'ad-polled', created_time: submitted.toISOString() }));
  polled.push(detail(polledId));
  await pollMetaLeads();
  assert.equal((await attr(polledId)).adId, 'ad-polled');
  assert.deepEqual((await lookup(polledId)).metaCreatedAt, submitted);

  const untimed = next(), linked = next();
  data.set(untimed, detail(untimed));
  await handleWebhookPayload(push(untimed));
  const createdCustomer = (await lookup(untimed)).customerId!;
  assert.equal((await attr(untimed)).occurredAt, null);
  await handleWebhookPayload(push(untimed, { created_time: created * 1000 }));
  assert.deepEqual((await attr(untimed)).occurredAt, submitted);
  assert.deepEqual((await db.customer.findUniqueOrThrow({ where: { id: createdCustomer } })).inquiryAt, submitted);
  assert.deepEqual((await db.leadSubmission.findUniqueOrThrow({ where: { eventKey: 'meta:' + untimed } })).occurredAt, submitted);
  const contactPhone='+614'+String(Date.now()).slice(-8);
  await db.customer.update({where:{id:createdCustomer},data:{phoneE164:contactPhone,phone:contactPhone}});
  data.set(linked, { ...detail(untimed), id: linked, field_data:[...detail(untimed).field_data,{name:'phone_number',values:[contactPhone]}] });
  await handleWebhookPayload(push(linked));
  assert.equal((await lookup(linked)).status, 'LINKED');
  polled.push({ ...detail(untimed), id: linked, ad_id: 'ad-second', created_time: created + 200 });
  await pollMetaLeads();
  assert.equal((await attr(linked)).adId, 'ad-second');
  assert.deepEqual((await attr(linked)).occurredAt, new Date((created + 200) * 1000));
  assert.deepEqual((await db.customer.findUniqueOrThrow({ where: { id: createdCustomer } })).inquiryAt, submitted);

  const late = next();
  data.set(late, { ...detail(late), created_time: submitted.toISOString() });
  await handleWebhookPayload(push(late));
  const customerId = (await lookup(late)).customerId!;
  const before = await db.advertisingFeedback.findMany({ where: { customerId } });
  assert.equal(before.length, 1);
  for (let i = 0; i < 2; i++) await handleWebhookPayload(push(late, { ad_id: 'ad-late', created_time: created }));
  assert.equal((await attr(late)).adId, 'ad-late');
  assert.equal((await lookup(late)).adId, 'ad-late');
  assert.equal(await db.leadSubmission.count({ where: { customerId } }), 1);
  assert.deepEqual(await db.advertisingFeedback.findMany({ where: { customerId } }), before);
  await handleWebhookPayload(push(late, { ad_id: 'ad-conflict' }));
  assert.equal((await attr(late)).adId, 'ad-late');
  assert.match((await lookup(late)).error, /待人工核对/);

  const mixed = next();
  data.set(mixed, { ...detail(mixed), ad_id: 'ad-a', created_time: submitted.toISOString() });
  await handleWebhookPayload(push(mixed, { ad_id: 'ad-b', created_time: created }));
  const review = await lookup(mixed);
  assert.ok(needsHuman(review.error));
  assert.equal((await attr(mixed)).adId, null);
  assert.match(review.error, /ad_id/);
  assert.ok(!review.error.includes(email(mixed)));
  assert.ok(JSON.stringify(review.rawPayload).includes('ad-b'));
  assert.ok(JSON.stringify(review.rawPayload).includes('ad-a'));

  for (const wrong of [{ page_id: 'other-page' }, { form_id: 'other-form' }]) {
    const id = next();
    data.set(id, detail(id));
    await handleWebhookPayload(push(id, { ad_id: 'ad-wrong', created_time: created, ...wrong }));
    const failed = await lookup(id);
    assert.equal(failed.status, 'FAILED');
    assert.equal(failed.customerId, null);
    assert.equal(failed.nextAttemptAt, null);
    assert.ok(needsHuman(failed.error));
    assert.ok(!JSON.stringify(failed.rawPayload).includes(email(id)));
  }
});
