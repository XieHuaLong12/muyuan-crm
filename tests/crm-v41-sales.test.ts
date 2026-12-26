import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { identityKey, metaLeadKey } from '../lib/contact-identity';
import { confirmedZone, salesWindow } from '../lib/sales-window';
import { deleteTestCustomers } from './identity-test-cleanup';
import { promiseDate, promisePreview, savePromise } from '../services/crm-promise-service';
import { salesActivity } from '../services/crm-activity-service';
import { todayDesk } from '../services/crm-today-service';
import { dayReview } from '../services/crm-day-review-service';
import { workCommand, readProfile } from '../services/crm-work-service';
import { batchCustomers } from '../services/customer-batch-service';
import { customerWorkspace } from '../services/customer-list-service';
import { moveCustomerStage } from '../services/bos-crm-service';
import { quoteResults, recordQuoteResult } from '../services/crm-quote-result-service';
import { revisitCandidates } from '../services/crm-revisit-service';
import { saveManualSource } from '../services/crm-source-service';
import { feedbackDiagnostics, growthLedger, handleIntake, intakePreview } from '../services/crm-growth-service';

import { claimIdentityLead, identityChain } from '../services/identity-chain-service';
import { handleWebhookPayload } from '../services/meta-lead-service';
import { recordWorkflowEvent } from '../services/workflow-service';
import { ensureConversation } from '../services/conversation-identity-service';
import { demandProfile, scanDemand, updateDemand } from '../services/demand-profile-service';

const day = 86400000;
const unique = () => randomUUID().replaceAll('-', '');
const phone = () => '+614' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const person = (id: string) => db.customer.findUniqueOrThrow({ where: { id } });
const task = (id: string) => db.task.findUniqueOrThrow({ where: { id } });
const user = (role: string) => db.user.findFirstOrThrow({ where: { role, isActive: true } });
async function fixture(t: TestContext, count = 1) {
  const [admin, sales] = await Promise.all([user('ADMIN'), user('SALES')]);
  const prefix = 'v41' + unique();
  const ids = Array.from({ length: count }, () => unique());
  t.after(async () => {
    await db.identityAudit.deleteMany({ where: { OR: [{ entityId: { in: ids } }, { toCustomerId: { in: ids } }] } });
    await deleteTestCustomers({ where: { id: { in: ids } } });
  });
  await db.customer.createMany({
    data: ids.map((id, i) => ({
      id,
      name: prefix + String(i).padStart(2, '0'),
      ownerId: admin.id,
      phone: phone(),
      stage: 'QUOTED',
    })),
  });
  return { admin, sales, id: ids[0], ids, prefix };
}
test('T04 T05: message-relative dates, unknown zones and next office hours across DST', () => {
  const at = new Date('2026-03-06T16:23:00Z');
  assert.equal(promiseDate('明天给运费', at, 'Asia/Shanghai'), '2026-03-08');
  assert.equal(promiseDate('明天或后天', at, 'Asia/Shanghai'), '');
  assert.equal(promiseDate('2026-02-29', at, 'Asia/Shanghai'), '');
  assert.equal(promiseDate('day after tomorrow', at, 'America/New_York'), '2026-03-08');
  assert.equal(confirmedZone({ countryCode: 'US', city: 'Unknown' }).timezone, null);
  assert.equal(confirmedZone({ countryCode: 'US', city: 'Sydney' }).timezone, null);
  const a = salesWindow({ countryCode: 'US', city: 'New York', leadGrade: 'A' }, at);
  assert.equal(a?.open, true);
  assert.equal(a?.basis, 'CITY');
  assert.equal(a?.nextLocal, '03/09 09:00');
  assert.equal(a?.nextBeijing, '03/09 21:00');
  assert.equal(
    salesWindow({ contactTimezone: 'America/New_York', leadGrade: 'A', whatsappOptInStatus: 'OPTED_OUT' }, at)?.eligible,
    false,
  );
});
test('X05 X12 T03 T04 T06: save twice, reschedule and finish a promise, retaining the other task and both archived rooms', async (t) => {
  const { admin, sales, id } = await fixture(t);
  const at = new Date(Date.now() - 2 * day),
    now = new Date();
  const rows = ['A', 'A', 'A', 'B'].map((account, i) => ({
    id: unique(),
    direction: 'INBOUND',
    status: 'RECEIVED',
    sentAt: new Date(+at + i),
    providerAccountId: account,
    sourcePhone: phone(),
    customerId: id,
    content: '明天给运费',
    raw: '{}',
  }));
  rows.forEach((row) => {
    row.sourcePhone = rows[0].sourcePhone;
  });
  await db.whatsAppMessage.createMany({ data: rows });
  const other = await db.task.create({
    data: { customerId: id, createdBy: admin.id, description: '', dueDate: at, title: '原有计划' },
  });
  const ref = { source: 'whatsapp', customerId: id, messageId: rows[0].id };
  await assert.rejects(promisePreview(sales, ref), /不可用/);
  const preview = await promisePreview(admin, ref);
  assert.equal(preview.existing, null);
  const cmd = {
    ...ref,
    title: '核实运费',
    version: preview.version,
    confirmed: true,
    due: new Date(+now - 600000).toISOString(),
  };
  await assert.rejects(savePromise(admin, { ...cmd, confirmed: false }));
  await assert.rejects(savePromise(admin, { ...cmd, version: 'f'.repeat(64) }), /变化/);
  assert.equal(await db.task.count({ where: { customerId: id } }), 1);
  const values = await Promise.all([savePromise(admin, cmd), savePromise(admin, cmd)]);
  assert.equal(new Set(values.map((v) => v.id)).size, 1);
  assert.equal(values.filter((v) => v.repeated).length, 1);
  const key = values[0].id;
  assert.equal(await db.reminder.count({ where: { taskId: key } }), 2);
  assert.ok((await dayReview(admin, {}, now)).promises.some((v) => v.task === key));
  const next = await todayDesk(admin, { queue: 'reply', mine: '1', sort: 'newest' }, new Date());
  const me = next.rows.find((v) => v.id === id);
  assert.equal(me?.work.reply, 2);
  assert.equal(me?.work.follow, 2);
  assert.ok(me?.targets.every((v) => v.href.includes('archive=') && !v.href.includes(rows[0].sourcePhone)));
  const timeline = await salesActivity(admin, { customerId: id, category: 'work' });
  assert.ok(timeline.rows.find((v) => v.id === key)?.href.includes('archive=' + ref.messageId));
  const adjust = async (patch: object) =>
    workCommand(admin, {
      targets: [{ id, version: (await person(id)).updatedAt.toISOString() }],
      change: { taskId: key, action: 'adjust', updatedAt: (await task(key)).updatedAt.toISOString(), ...patch },
    });
  const due = new Date(+now + 2 * day);
  assert.equal((await adjust({ due: due.toISOString() })).results[0].ok, true);
  assert.equal(+(await task(key)).dueDate, +due);
  assert.equal((await adjust({ done: true })).results[0].ok, true);
  assert.equal((await task(other.id)).status, 'TODO');
  assert.equal((await person(id)).stage, 'QUOTED');
  assert.ok((await dayReview(admin, {})).missing.some((v) => v.task === key));
  await assert.rejects(savePromise(admin, cmd), /已处理/);
});
test('X13 C02 C03: identical full cohorts, independent board pages, stable sorting and no drag-to-win', async (t) => {
  const { admin, sales, prefix, ids } = await fixture(t, 27);
  await db.customer.updateMany({ where: { id: { in: ids.slice(0, 13) } }, data: { stage: 'NEW' } });
  await db.customer.updateMany({
    where: { id: { in: ids.slice(24) } },
    data: { ownerId: sales.id, inquiryAt: new Date('2025-02-01T00:00:00Z') },
  });
  const filter = { group: 'all', q: prefix, sort: 'name', dir: 'asc' };
  const [first, list, second] = await Promise.all([
    customerWorkspace(admin, { filter, columns: {} }),
    customerWorkspace(admin, { filter }),
    customerWorkspace(admin, { filter, columns: { NEW: 2 } }),
  ]);
  assert.equal(first.total, 27);
  assert.equal(list.total, first.total);
  assert.equal(list.rows.length, 10);
  assert.equal(
    first.board?.columns.reduce((n, c) => n + c.total, 0),
    27,
  );
  assert.equal(first.board?.columns.find((c) => c.key === 'NEW')?.pages, 2);
  assert.equal(first.rows.length, 20);
  assert.equal(second.rows.length, 13);
  assert.deepEqual(
    second.rows.filter((c) => c.stage === 'NEW').map((c) => c.id),
    ids.slice(10, 13),
  );
  assert.deepEqual(
    second.rows.filter((c) => c.stage === 'QUOTED').map((c) => c.id),
    ids.slice(13, 23),
  );
  assert.equal((await customerWorkspace(admin, { filter: { ...filter, group: 'current' } })).total, 24);
  assert.equal((await customerWorkspace(sales, { filter, columns: {} })).total, 3);
  await assert.rejects(moveCustomerStage(admin, { customerId: ids[0], fromStage: 'NEW', toStage: 'WON' }));
  assert.equal(await db.order.count({ where: { customerId: { in: ids } } }), 0);
});
test('C08 C09: quote decisions are reversible, idempotent and cannot create an order or rewrite delivery', async (t) => {
  const { admin, sales, id } = await fixture(t);
  const sentAt = new Date(Date.now() - 12 * day);
  const sent = await db.quotation.create({
    data: {
      customerId: id,
      quoteNumber: unique(),
      product: 'chair',
      quantity: 5,
      unitPrice: 9.9,
      currency: 'USD',
      incoterm: 'FOB',
      notes: '',
      status: 'SENT',
      sentAt,
      createdBy: admin.id,
    },
  });
  const state = (await quoteResults([sent], 'Asia/Shanghai')).get(sent.id)!;
  const revisit = async () => (await revisitCandidates(admin, { id }, 'Asia/Shanghai')).get(id);
  assert.equal(state.state, 'SENT');
  assert.equal((await revisit())?.group, 'quote');
  const input = { quoteId: sent.id, revision: state.revision, action: 'ACCEPTED', reason: '客户书面确定' };
  await assert.rejects(recordQuoteResult(sales, input), /无权/);
  const first = await recordQuoteResult(admin, input);
  assert.equal(first.state, 'ACCEPTED');
  assert.equal((await recordQuoteResult(admin, input)).history.length, 1);
  assert.equal(await revisit(), undefined);
  await assert.rejects(recordQuoteResult(admin, { ...input, action: 'WITHDRAWN' }), /已改变/);
  const second = await recordQuoteResult(admin, { ...input, revision: first.revision, action: 'RESTORED', reason: '更正误记' });
  assert.equal(second.history.length, 2);
  assert.equal(second.state, 'SENT');
  const history = await salesActivity(admin, { customerId: id, category: 'sale' });
  assert.equal(history.rows.filter((r) => r.source === 'decision' && r.href.endsWith(sent.id)).length, 2);
  const original = await db.quotation.findUniqueOrThrow({ where: { id: sent.id } });
  assert.equal(+original.sentAt!, +sentAt);
  assert.equal(original.status, 'SENT');
  assert.equal(await db.order.count({ where: { customerId: id } }), 0);
});
test('C09: distinguish samples, stock and repeat orders and suppress opted-out or already scheduled contacts', async (t) => {
  const { admin, ids } = await fixture(t, 5);
  const [sample, stock, repeat, optout, scheduled] = ids;
  const at = new Date(Date.now() - 150 * day);
  const old = await db.customerTag.findUnique({ where: { name: '等待补货' } });
  const tag = old || (await db.customerTag.create({ data: { name: '等待补货', createdBy: admin.id } }));
  if (!old)
    t.after(async () => {
      await db.customerTag.deleteMany({ where: { id: tag.id, customers: { none: {} } } });
    });
  await db.customerTagLink.createMany({
    data: [stock, optout, scheduled].map((customerId) => ({ customerId, tagId: tag.id, createdBy: admin.id })),
  });
  await db.customer.update({ where: { id: optout }, data: { whatsappOptInStatus: 'OPTED_OUT' } });
  await db.task.create({ data: { customerId: scheduled, dueDate: at, title: '复访', createdBy: admin.id, description: '' } });
  await db.workflowEvent.create({
    data: {
      customerId: sample,
      kind: 'SAMPLE_SENT',
      happenedAt: at,
      expectedAt: new Date(+at + day),
      description: '',
      createdBy: admin.id,
      requestId: unique(),
    },
  });
  await db.deal.create({
    data: { customerId: repeat, dealDate: at, dealAmount: 100, productCost: 80, grossProfit: 20, grossMargin: 0.2 },
  });
  const found = await revisitCandidates(admin, { id: { in: ids } }, 'Asia/Shanghai');
  assert.deepEqual(
    ids.map((id) => found.get(id)?.group),
    ['sample', 'stock', 'repeat', undefined, undefined],
  );
});
test('G08 C07: manual source rights, stale corrections and deterministic keyset pagination at equal timestamps', async (t) => {
  const { admin, sales, id } = await fixture(t);
  const at = new Date(Date.now() - day);
  const v = {
    customerId: id,
    requestId: randomUUID(),
    channel: 'UTM',
    description: '客户提供原始网址',
    occurredAt: at.toISOString(),
    utmSource: 'organic',
    utmMedium: 'website',
  };
  await assert.rejects(saveManualSource(sales, v), /无权/);
  const row = await saveManualSource(admin, v);
  assert.equal((await saveManualSource(admin, v)).repeated, true);
  await assert.rejects(saveManualSource(admin, { ...v, utmMedium: 'advertising' }), /请求已处理/);
  await assert.rejects(saveManualSource(admin, { ...v, requestId: randomUUID(), description: 'access_token=secret-test' }));
  const fix = {
    ...v,
    requestId: randomUUID(),
    description: '更正入口',
    correction: { leadKey: row.leadKey, revision: row.revision, reason: '客户已说明' },
  };
  await saveManualSource(admin, fix);
  await assert.rejects(saveManualSource(admin, { ...fix, requestId: randomUUID() }), /来源已改变/);
  const event = await db.customerLeadAttribution.findUniqueOrThrow({ where: { id: row.id } });
  assert.deepEqual([event.status, event.confidence, event.adId], ['MANUAL', 0, null]);
  const ledger = await growthLedger(admin, { channel: 'manual' });
  assert.equal(ledger.rows.find((v) => v.id === row.id)?.quality, 'manual');
  await assert.rejects(growthLedger(sales, {}), /管理员/);
  await db.whatsAppMessage.createMany({
    data: Array.from({ length: 6 }, () => ({
      customerId: id,
      direction: 'INBOUND',
      status: 'RECEIVED',
      sentAt: at,
      content: unique(),
      raw: '{}',
    })),
  });
  const all = await salesActivity(admin, { customerId: id, limit: 40 });
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const page = await salesActivity(admin, { customerId: id, limit: 2, cursor: cursor || undefined });
    seen.push(...page.rows.map((r) => r.id));
    cursor = page.next;
  } while (cursor && seen.length < 20);
  assert.equal(new Set(seen).size, 7);
  assert.deepEqual(
    seen,
    all.rows.map((r) => r.id),
  );
  await assert.rejects(salesActivity(sales, { customerId: id }), /无权/);
});
test('X04 G02 G03: an ignored incoming message is reversible, versioned and remains uncounted', async (t) => {
  const admin = await user('ADMIN');
  const p = phone();
  const m = await db.whatsAppUnmatchedMessage.create({
    data: {
      sourceKey: identityKey(unique()),
      userId: admin.id,
      accountPhone: '',
      provider: 'cloud_api',
      providerAccountId: 'local-v41',
      conversationId: p,
      sourceMessageId: unique(),
      peerPhone: p,
      peerName: 'isolated',
      direction: 'inbound',
      sentAt: new Date(),
      content: 'Quote?',
      attachments: '[]',
      reason: 'UNKNOWN_NUMBER',
    },
  });
  t.after(async () => {
    await db.whatsAppUnmatchedMessage.deleteMany({ where: { id: m.id } });
    await db.identityAudit.deleteMany({ where: { entityId: m.id } });
  });
  const input = { id: m.id, kind: 'wa' };
  const read = () => db.whatsAppUnmatchedMessage.findUniqueOrThrow({ where: { id: m.id } });
  const preview = await intakePreview(admin, input);
  assert.equal(preview.canCreate, true);
  await handleIntake(admin, { id: m.id, action: 'ignore', expected: preview.expected });
  const hidden = await read();
  assert.equal(hidden.status, 'IGNORED');
  assert.equal(
    (await growthLedger(admin, { group: 'ignored', channel: 'wa' })).rows.some((v) => v.id === m.id),
    true,
  );
  const restore = { action: 'restore', id: m.id, reason: '核对非骚扰', version: hidden.updatedAt.toISOString() };
  await handleIntake(admin, restore);
  await assert.rejects(handleIntake(admin, restore), /状态已变更/);
  await assert.rejects(handleIntake(admin, { id: m.id, action: 'ignore', expected: preview.expected }), /变化|变更|刷新/);
  assert.equal((await read()).status, 'PENDING');
  assert.equal((await read()).customerId, null);
  assert.equal(await db.customer.count({ where: { phoneE164: p } }), 0);
});

test('G01 G04 X03: two ads and five replays keep exactly two distinct raw inquiries on the same protected profile', async (t) => {
  const { admin, sales, id, ids } = await fixture(t, 2);
  const p = phone(),
    leadIds = [unique(), unique()];
  await db.customer.update({
    where: { id },
    data: {
      phone: p,
      phoneE164: p,
      productInterest: '客户手工核实的型号',
      manualFields: { productInterest: { source: 'manual' } },
    },
  });
  t.after(async () => {
    await db.metaLeadEvent.deleteMany({ where: { leadgenId: { in: leadIds } } });
    await db.customerLeadAttribution.deleteMany({ where: { leadId: { in: leadIds } } });
  });
  for (const [index, leadId] of leadIds.entries()) {
    const leadKey = metaLeadKey(leadId);
    const answers = {
      id: leadId,
      field_data: [
        { name: 'full_name', values: ['Test Buyer'] },
        { name: 'phone_number', values: [p] },
        { name: 'product_interest', values: ['chairs ' + index] },
        { name: 'quantity', values: [String(15 + index)] },
      ],
    };
    const occurredAt = new Date(Date.now() - day + index * 60000);
    await db.metaLeadEvent.create({
      data: {
        leadgenId: leadId,
        pageId: 'page-test',
        formId: 'form-test',
        status: 'FAILED',
        error: 'AMBIGUOUS',
        rawPayload: {},
      },
    });
    const source = await db.customerLeadAttribution.create({
      data: {
        leadKey,
        leadId,
        occurredAt,
        phoneE164: p,
        phoneRaw: p,
        formId: 'form-test',
        source: 'WEBHOOK',
        adId: 'ad-' + index,
        answers,
        status: 'AMBIGUOUS',
      },
    });
    const claim = { customerId: id, leadKey, reason: '核对原始表单与联系方式' };
    await assert.rejects(claimIdentityLead(claim, sales), /管理员/);
    const [a, b] = await Promise.all([claimIdentityLead(claim, admin), claimIdentityLead(claim, admin)]);
    assert.equal(a.customerId, b.customerId);
    await assert.rejects(claimIdentityLead({ ...claim, customerId: ids[1] }, admin), /已有归属/);
    assert.equal(await db.identityAudit.count({ where: { entityType: 'META_LEAD', entityId: source.id } }), 1);
  }
  const before = await db.task.count({ where: { customerId: id } });
  const body = {
    object: 'page',
    entry: [
      {
        id: 'page-test',
        changes: [
          {
            field: 'leadgen',
            value: {
              leadgen_id: leadIds[0],
              page_id: 'page-test',
              form_id: 'form-test',
              created_time: 1795000000,
            },
          },
        ],
      },
    ],
  };
  for (let i = 0; i < 5; i++) {
    const result = await handleWebhookPayload(body, unique());
    assert.equal(result.results[0]?.status, 'SKIPPED');
  }
  assert.equal(await db.task.count({ where: { customerId: id } }), before);
  assert.equal((await person(id)).productInterest, '客户手工核实的型号');
  assert.equal(await db.customer.count({ where: { phoneE164: p } }), 1);
  assert.equal(await db.customerLeadAttribution.count({ where: { customerId: id } }), 2);
  const submissions = await db.leadSubmission.findMany({ where: { customerId: id }, orderBy: { ordinal: 'asc' } });
  assert.deepEqual(
    submissions.map((s) => JSON.parse(s.raw).id),
    leadIds,
  );
  assert.deepEqual(
    submissions.map((s) => s.ordinal),
    [1, 2],
  );
  assert.equal(await db.identityAudit.count({ where: { entityType: 'META_REPLAY', toCustomerId: id } }), 5);
  const duplicate = await growthLedger(admin, { group: 'duplicate', channel: 'form' });
  assert.equal(duplicate.rows.filter((v) => v.customerId === id).length, 5);
  const linked = await growthLedger(admin, { group: 'linked', channel: 'form' });
  assert.equal(linked.rows.filter((v) => v.customerId === id && v.submissionId).length, 2);
});
test('C04 C06 X12: selected WhatsApp conversation only, human correction keeps evidence, stale requests rejected', async (t) => {
  const { admin, sales, id } = await fixture(t);
  const p = phone();
  await db.customer.update({ where: { id }, data: { phone: p, phoneE164: p, waId: p.slice(1) } });
  const rooms = [];
  for (const [accountId, qty] of [
    ['v41-one', '35'],
    ['v41-two', '125'],
  ]) {
    const linked = await db.$transaction((tx) =>
      ensureConversation(tx, {
        provider: 'cloud_api',
        accountId,
        peerId: p,
        phone: p,
        externalId: p,
        sentAt: new Date(),
        direction: 'INBOUND',
        sourceMessageId: unique(),
      }),
    );
    assert.equal(linked.customerId, id);
    rooms.push(linked.conversation.id);
    await db.whatsAppMessage.create({
      data: {
        customerId: id,
        conversationId: linked.conversation.id,
        direction: 'INBOUND',
        sentAt: new Date(),
        content: 'Wholesale buyer. I need ' + qty + ' pcs, please',
        status: 'RECEIVED',
        raw: '{}',
      },
    });
  }
  await assert.rejects(scanDemand(admin, id), /先选择/);
  await assert.rejects(scanDemand(sales, id, randomUUID(), rooms[0]), /无权/);
  await assert.rejects(scanDemand(admin, id, randomUUID(), 'missing'), /归属/);
  const first = await demandProfile(admin, id);
  assert.equal(first.aiConfigured, false, 'isolated test database must not be configured for provider calls');
  const scanned = await scanDemand(admin, id, randomUUID(), rooms[0]);
  const quantity = scanned.fields.find((v) => v.field === 'quantity')!;
  assert.match(quantity.evidence, /35 pcs/);
  assert.doesNotMatch(quantity.evidence, /125/);
  const confirmed = await updateDemand(admin, {
    customerId: id,
    revision: scanned.revision,
    action: 'set',
    field: 'quantity',
    value: '42 件',
  });
  const edited = confirmed.fields.find((v) => v.field === 'quantity')!;
  assert.equal(edited.status, 'CONFIRMED');
  assert.equal(edited.source, 'HUMAN');
  assert.equal(edited.evidence, quantity.evidence);
  await assert.rejects(
    updateDemand(admin, { customerId: id, revision: scanned.revision, action: 'set', field: 'mode', value: '零售' }),
    /已被修改/,
  );
  const mode = await updateDemand(admin, {
    customerId: id,
    revision: confirmed.revision,
    action: 'set',
    field: 'mode',
    value: '批发',
  });
  assert.equal(mode.fields.find((v) => v.field === 'mode')?.status, 'CONFIRMED');
  const second = await scanDemand(admin, id, randomUUID(), rooms[1]);
  assert.equal(second.fields.find((v) => v.field === 'quantity')?.value, '42 件');
  assert.equal((await person(id)).stage, 'QUOTED');
});
test('X02 C04 C07: historic links do not grant access to disconnected social accounts or ads', async (t) => {
  const { admin, id, prefix } = await fixture(t);
  const secret = 'private-' + unique();
  const normalized = 'social:' + unique();
  const channel = await db.crmChannel.create({
    data: { customerId: id, source: 'SOCIAL_REVIEW', kind: 'Facebook', value: secret, normalized },
  });
  await db.contactIdentity.create({
    data: { customerId: id, kind: 'SOCIAL', normalized, source: 'SOCIAL_REVIEW', rawValue: secret },
  });
  await db.customerLeadAttribution.create({
    data: {
      customerId: id,
      source: 'SOCIAL',
      status: 'MATCHED',
      leadKey: 'social:' + unique(),
      confidence: 100,
      adName: secret,
      adId: secret,
      occurredAt: new Date(),
    },
  });
  const profile = await readProfile(admin, { customerId: id });
  assert.equal(profile.customer.crmChannels.length, 0);
  assert.doesNotMatch(JSON.stringify(profile), new RegExp(secret));
  assert.doesNotMatch(JSON.stringify(await identityChain({ customerId: id }, admin)), new RegExp(secret));
  assert.doesNotMatch(JSON.stringify(await salesActivity(admin, { customerId: id })), new RegExp(secret));
  assert.equal((await customerWorkspace(admin, { filter: { group: 'all', q: prefix, ad: secret } })).total, 0);
  const result = await workCommand(admin, {
    targets: [{ id, version: profile.customer.updatedAt.toISOString() }],
    change: {
      action: 'channel',
      channelId: channel.id,
      channelVersion: channel.updatedAt.toISOString(),
      values: {
        kind: channel.kind,
        value: secret,
        valid: true,
        blocked: false,
        available: true,
        note: '',
        primaryContact: true,
      },
    },
  });
  assert.equal(result.results[0].ok, false);
  assert.equal((await db.crmChannel.findUniqueOrThrow({ where: { id: channel.id } })).primaryContact, false);
});
test('G09: feedback diagnostics expose allowed fields only and never retry or trigger delivery', async (t) => {
  const { admin, sales, id } = await fixture(t);
  const secret = unique();
  const feedback = await db.advertisingFeedback.create({
    data: {
      customerId: id,
      eventId: unique(),
      eventName: 'Contacted',
      eventTime: new Date(),
      payload: { access_token: secret },
      response: { error: 'raw details ' + secret },
      retryCount: 2,
      status: 'FAILED',
    },
  });
  await assert.rejects(feedbackDiagnostics(sales, {}), /管理员/);
  const report = await feedbackDiagnostics(admin, { status: 'FAILED' });
  assert.ok(report.rows.some((r) => r.id === feedback.id && r.retries === 2));
  assert.doesNotMatch(JSON.stringify(report), new RegExp(secret));
  assert.deepEqual(await db.advertisingFeedback.findUnique({ where: { id: feedback.id } }), feedback);
});

test('C07 T03: a real sample registration adds one editable follow-up and a source event without changing sales stage', async (t) => {
  const { admin, id } = await fixture(t);
  const expectedAt = new Date(Date.now() + day);
  const v = {
    kind: 'SAMPLE_SENT',
    customerId: id,
    description: '核实样品签收',
    expectedAt: expectedAt.toISOString(),
    requestId: randomUUID(),
  };
  const [a, b] = await Promise.all([recordWorkflowEvent(v, admin), recordWorkflowEvent(v, admin)]);
  assert.equal(a.id, b.id);
  const profile = await readProfile(admin, { customerId: id });
  assert.equal(profile.customer.tasks.length, 1);
  const plan = profile.customer.tasks[0];
  assert.equal(plan.automationKey, 'event:' + a.id + ':sample');
  const activity = await salesActivity(admin, { customerId: id });
  assert.equal(activity.rows.filter((r) => r.source === 'sample' && r.id === a.id).length, 1);
  const done = await workCommand(admin, {
    targets: [{ id, version: profile.customer.updatedAt.toISOString() }],
    change: { action: 'adjust', taskId: plan.id, updatedAt: plan.updatedAt.toISOString(), done: true },
  });
  assert.equal(done.results[0].ok, true);
  assert.equal((await task(plan.id)).status, 'DONE');
  assert.equal((await person(id)).stage, 'QUOTED');
});

test('C03: cross-page recycle preview catches stale rows and atomic restore preserves related records', async (t) => {
  const { admin, ids } = await fixture(t, 2);
  const data = async () => ({
    ids,
    versions: await Promise.all(ids.map(async (id) => ({ id, at: (await person(id)).updatedAt.toISOString() }))),
  });
  const before = await data();
  const msg = await db.whatsAppMessage.create({
    data: { customerId: ids[0], content: 'retained', direction: 'INBOUND', status: 'RECEIVED', sentAt: new Date(), raw: '{}' },
  });
  const plan = await db.task.create({
    data: { customerId: ids[0], createdBy: admin.id, title: '跟进', description: '', dueDate: new Date() },
  });
  await db.customer.update({ where: { id: ids[1] }, data: { updatedAt: new Date(Date.now() + 500) } });
  const preview = await batchCustomers({ ...before, preview: true }, admin);
  assert.equal(preview.count, 1);
  assert.deepEqual(
    preview.results?.map((r) => r.ok),
    [true, false],
  );
  await assert.rejects(batchCustomers(before, admin), /状态已变化/);
  assert.equal((await person(ids[0])).deletedAt, null);
  const valid = await data();
  assert.equal((await batchCustomers(valid, admin)).count, 2);
  assert.equal(await db.customer.count({ where: { deletedAt: { not: null }, id: { in: ids } } }), 2);
  const restore = await data();
  assert.equal((await batchCustomers({ ...restore, preview: true }, admin, true)).count, 2);
  assert.equal((await batchCustomers(restore, admin, true)).count, 2);
  assert.equal((await task(plan.id)).customerId, ids[0]);
  assert.equal((await db.whatsAppMessage.findUniqueOrThrow({ where: { id: msg.id } })).customerId, ids[0]);
  assert.equal(await db.identityAudit.count({ where: { entityId: { in: ids }, reason: { in: ['recycle', 'restore'] } } }), 4);
});

test('C04: contact correction archives historical numbers and adding the alias cannot bypass a block', async (t) => {
  const { admin, id } = await fixture(t);
  const number = phone(),
    replacement = phone();
  const basic = {
    kind: 'WhatsApp',
    value: number,
    available: true,
    blocked: false,
    valid: true,
    primaryContact: true,
    note: '已核实',
  };
  const apply = async (change: object) =>
    workCommand(admin, {
      targets: [{ id, version: (await person(id)).updatedAt.toISOString() }],
      change: { action: 'channel', ...change },
    }).then((v) => v.results[0]);
  assert.equal((await apply({ values: basic })).ok, true);
  const linked = await db.$transaction((tx) =>
    ensureConversation(tx, {
      provider: 'cloud_api',
      accountId: 'local-sales-v41',
      peerId: number,
      phone: number,
      externalId: number,
      sentAt: new Date(),
      direction: 'INBOUND',
      sourceMessageId: unique(),
    }),
  );
  const source = await db.whatsAppMessage.create({
    data: {
      customerId: id,
      conversationId: linked.conversation.id,
      content: 'old room',
      direction: 'INBOUND',
      status: 'RECEIVED',
      sentAt: new Date(),
      raw: '{}',
    },
  });
  const lookup = (value: string) => db.crmChannel.findFirstOrThrow({ where: { customerId: id, value } });
  const original = await lookup(number);
  const edit = {
    channelId: original.id,
    channelVersion: original.updatedAt.toISOString(),
    values: { ...basic, value: replacement },
  };
  assert.equal((await apply(edit)).ok, false);
  assert.equal((await apply({ ...edit, reason: '对方确认新号码' })).ok, true);
  assert.equal((await person(id)).whatsapp, replacement);
  assert.equal((await lookup(number)).valid, false);
  assert.equal(
    (await db.whatsAppMessage.findUniqueOrThrow({ where: { id: source.id } })).conversationId,
    linked.conversation.id,
  );
  const current = await lookup(replacement);
  const block = {
    channelId: current.id,
    channelVersion: current.updatedAt.toISOString(),
    values: { ...basic, primaryContact: false, value: replacement, blocked: true, note: '对方拒绝联系' },
  };
  assert.equal((await apply(block)).ok, true);
  assert.equal((await apply({ values: { ...basic, value: replacement } })).ok, false);
  assert.equal((await lookup(replacement)).blocked, true);
});
