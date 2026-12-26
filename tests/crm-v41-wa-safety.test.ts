import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { identityKey } from '../lib/contact-identity';
import { businessKey } from '../services/wa-business-service';
import { authorizeWaReceipt, WaAccountReview } from '../services/wa-receipt-account';
import { ingestWhatsAppWebhook } from '../services/whatsapp-webhook-service';
import { acceptWebhookReceipt, processWebhookReceipt } from '../services/webhook-receipt-service';
import { growthLedger, handleIntake, intakePreview } from '../services/crm-growth-service';
import { listTemplates, sendTemplateMessage } from '../services/whatsapp-template-service';
import { deleteTestCustomers } from './identity-test-cleanup';
import { registerWa } from './support/wa-integration';

const unique = () => randomUUID().replaceAll('-', '');
const phone = () => '+614' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const isStatus = (status: number) => (e: unknown) => (e as { status?: number }).status === status;
const review = (code: string) => (e: unknown) => e instanceof WaAccountReview && e.code === code;
const job = (id: string) => db.syncJob.findUniqueOrThrow({ where: { id } });

function configure(t: TestContext, business: string, app: string) {
  const config = {
    GUPSHUP_SOURCE_NUMBER: business,
    GUPSHUP_APP_NAME: app,
    GUPSHUP_API_KEY: 'NOT_A_REAL_CREDENTIAL',
    GUPSHUP_APP_ID: app,
    CRM_BLOCK_EXTERNAL: '0',
  };
  const before = new Map(Object.keys(config).map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const [k, v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  Object.assign(process.env, config);
}
async function fixture(t: TestContext) {
  const [admin, sales] = await Promise.all(
    ['ADMIN', 'SALES'].map((role) => db.user.findFirstOrThrow({ where: { role, isActive: true } })),
  );
  const account = phone(),
    peer = phone(),
    id = unique(),
    prefix = 'v41-wa-' + unique(),
    app = 'qa-' + unique();
  const keys: string[] = [],
    jobs: string[] = [],
    accounts = [account];
  t.after(async () => {
    await db.identityAudit.deleteMany({ where: { entityType: 'WA_RECEIPT_RECHECK', entityId: { in: jobs } } });
    await db.syncJob.deleteMany({ where: { id: { in: jobs } } });
    for (const n of accounts)
      await db.syncJob.deleteMany({
        where: { provider: 'GUPSHUP', jobType: 'WEBHOOK', detail: { path: '$.providerAccountId', equals: n } },
      });
    await db.whatsAppStatusReceipt.deleteMany({ where: { messageId: { startsWith: prefix } } });
    await db.whatsAppUnmatchedMessage.deleteMany({ where: { sourceMessageId: { startsWith: prefix } } });
    await db.inboxBusinessPolicy.deleteMany({ where: { key: { in: keys } } });
    await deleteTestCustomers({ where: { id } });
  });
  const customer = await db.customer.create({
    data: {
      id,
      ownerId: admin.id,
      name: 'Isolated buyer ' + prefix,
      phoneE164: peer,
      whatsapp: peer,
      whatsappNormalized: peer.slice(1),
      phone: peer,
      waId: peer.slice(1),
      autoTranslate: false,
    },
  });
  const policy = async (provider: string, accountId: string, mode: string) => {
    const key = businessKey(provider, accountId);
    keys.push(key);
    return db.inboxBusinessPolicy.upsert({
      where: { key },
      create: { key, provider, accountId, mode, updatedBy: admin.id, alias: 'WA QA', brand: 'Isolated' },
      update: { mode, version: { increment: 1 } },
    });
  };
  const receive = async (payload: unknown) => {
    const id = await acceptWebhookReceipt(payload, 'WHATSAPP');
    jobs.push(id);
    return id;
  };
  return { admin, sales, account, peer, prefix, app, customer, id, policy, receive, jobs, accounts };
}

const envelope = (accountId: string | undefined, from: string, messageId: string, waba?: string) => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      ...(waba === undefined ? {} : { id: waba }),
      changes: [
        {
          field: 'messages',
          value: {
            metadata: accountId ? { phone_number_id: accountId } : {},
            contacts: [{ wa_id: from.slice(1), profile: { name: 'TEST-ONLY' } }],
            messages: [
              {
                id: messageId,
                from: from.slice(1),
                type: 'text',
                text: { body: 'PRIVATE TEST MESSAGE' },
                timestamp: String(Math.floor(Date.now() / 1000)),
              },
            ],
            statuses: [{ id: messageId + '-status', status: 'read', timestamp: String(Math.floor(Date.now() / 1000)) }],
          },
        },
      ],
    },
  ],
});
const v2 = (app: string, source: string, id: string) => ({
  app,
  type: 'message',
  version: 2,
  timestamp: Date.now(),
  payload: { id, source, type: 'text', payload: { text: 'CONFIDENTIAL-NOT-FOR-LEDGER' } },
});

test('X22 Cloud requires the registered number, rejects missing/unknown/conflicting/expired/revoked before creating a customer, history or receipt', async (t) => {
  const { prefix, policy, peer, id } = await fixture(t);
  const number = 'cloud-' + unique(),
    other = phone();
  const integration = await registerWa(t, number);
  let seq = 0;
  async function reject(account: string | undefined, code: string, waba?: string) {
    const messageId = prefix + seq++;
    const payload = envelope(account, other, messageId, waba);
    Object.assign(payload.entry[0].changes[0].value.messages[0], {
      referral: { source_type: 'ad', source_id: 'ad-' + prefix },
    });
    await assert.rejects(ingestWhatsAppWebhook(payload), review(code));
    assert.equal(await db.customer.count({ where: { phoneE164: other } }), 0);
    assert.equal(await db.whatsAppMessage.count({ where: { sourceMessageId: messageId } }), 0);
    assert.equal(await db.whatsAppUnmatchedMessage.count({ where: { sourceMessageId: messageId } }), 0);
    assert.equal(await db.whatsAppStatusReceipt.count({ where: { messageId: messageId + '-status' } }), 0);
  }
  await reject(undefined, 'WA_ACCOUNT_MISSING');
  await reject('primary', 'WA_ACCOUNT_MISSING');
  await reject('unknown-' + unique(), 'WA_ACCOUNT_UNKNOWN');
  await reject(number, 'WA_WABA_CONFLICT', 'another-waba');
  await db.whatsAppIntegration.update({ where: { id: integration.ids[0] }, data: { tokenExpiresAt: new Date(0) } });
  await reject(number, 'WA_ACCOUNT_EXPIRED', integration.wabaId);
  await db.whatsAppIntegration.update({ where: { id: integration.ids[0] }, data: { tokenExpiresAt: null } });
  await policy('cloud_api', number, 'REVOKED');
  await reject(number, 'WA_ACCOUNT_REVOKED', integration.wabaId);
  await policy('cloud_api', number, 'READ_ONLY');
  const accepted = await ingestWhatsAppWebhook(envelope(number, peer, prefix + 'allowed', integration.wabaId));
  assert.equal(accepted.matchedCustomers, 1);
  const stored = await db.whatsAppMessage.findFirstOrThrow({ where: { sourceMessageId: prefix + 'allowed' } });
  assert.equal(stored.customerId, id);
  assert.equal(stored.providerAccountId, number);
  const duplicate = await ingestWhatsAppWebhook(envelope(number, peer, prefix + 'allowed'));
  assert.equal(
    duplicate.duplicateMessages,
    1,
    'legacy payload without entry.id is valid for a unique authorized receiving number',
  );
  await assert.rejects(
    authorizeWaReceipt({ provider: 'cloud_api', accountId: number, display: '+61412345678', wabaId: 'wrong' }),
    review('WA_WABA_CONFLICT'),
  );
});

test('Gupshup replay pins the arrival number and app, exposes only a safe reason and permits rechecking only the original source', async (t) => {
  const { admin, sales, account, peer, prefix, app, receive, accounts, id } = await fixture(t);
  const next = phone();
  accounts.push(next);
  configure(t, account, app);
  let external = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    external++;
    throw new Error('external access forbidden');
  });
  const receipt = await receive(v2(app, peer, prefix));
  process.env.GUPSHUP_SOURCE_NUMBER = next;
  await processWebhookReceipt(receipt);
  const pending = await job(receipt);
  assert.equal(pending.status, 'REVIEW');
  assert.equal(pending.error, 'WA_ACCOUNT_CHANGED');
  assert.equal(await db.whatsAppMessage.count({ where: { sourceMessageId: prefix } }), 0);
  assert.equal(await db.whatsAppContact.count({ where: { customerId: id } }), 0);
  assert.equal((await job(receipt)).processed, 0);
  const claim = { action: 'recheck', id: receipt, version: pending.completedAt!.toISOString() };
  await assert.rejects(handleIntake(sales, claim), isStatus(403));
  const snapshot = (await growthLedger(admin, { channel: 'wa', group: 'pending' })).rows.find((r) => r.id === receipt)!;
  assert(snapshot);
  assert.equal(snapshot.kind, 'callback');
  for (const secret of [prefix, peer, peer.slice(1), account, next, app, 'CONFIDENTIAL-NOT-FOR-LEDGER'])
    assert(!JSON.stringify(snapshot).includes(secret));
  await processWebhookReceipt(receipt);
  assert.equal((await job(receipt)).status, 'REVIEW');
  process.env.GUPSHUP_SOURCE_NUMBER = account;
  process.env.GUPSHUP_APP_NAME = app + '-changed';
  assert.match((await handleIntake(admin, claim)).message, /仍待核对/);
  const wrongApp = await job(receipt);
  assert.equal(wrongApp.error, 'WA_APP_CHANGED');
  assert.equal(await db.whatsAppMessage.count({ where: { sourceMessageId: prefix } }), 0);
  delete process.env.GUPSHUP_APP_NAME;
  await handleIntake(admin, { ...claim, version: wrongApp.completedAt!.toISOString() });
  const lostApp = await job(receipt);
  assert.equal(lostApp.error, 'WA_APP_CHANGED');
  assert.equal(await db.whatsAppMessage.count({ where: { sourceMessageId: prefix } }), 0);
  process.env.GUPSHUP_APP_NAME = app;
  const mismatched = await receive(v2(app + '-other', peer, prefix + '-wrong-app'));
  await processWebhookReceipt(mismatched);
  assert.equal((await job(mismatched)).error, 'WA_APP_CHANGED');
  assert.equal(await db.whatsAppMessage.count({ where: { sourceMessageId: prefix + '-wrong-app' } }), 0);
  const verified = { ...claim, version: lostApp.completedAt!.toISOString() };
  const outcomes = await Promise.allSettled([handleIntake(admin, verified), handleIntake(admin, verified)]);
  assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await job(receipt)).status, 'OK');
  assert.equal(await db.whatsAppMessage.count({ where: { sourceMessageId: prefix } }), 1);
  assert.equal((await db.whatsAppMessage.findFirstOrThrow({ where: { sourceMessageId: prefix } })).providerAccountId, account);
  await assert.rejects(handleIntake(admin, verified), isStatus(409));
  assert.equal(external, 0);
  const old = await receive(v2(app, peer, prefix + '-old'));
  await db.syncJob.update({
    where: { id: old },
    data: { detail: { kind: 'WHATSAPP', payload: v2(app, peer, prefix + '-old') } },
  });
  await processWebhookReceipt(old);
  assert.equal(
    (await job(old)).error,
    'WA_ACCOUNT_MISSING',
    'the customer number cannot stand in for an absent V2 business identity',
  );
  assert.equal(await db.whatsAppMessage.count({ where: { sourceMessageId: prefix + '-old' } }), 0);
});

test('X22 X23: mixed Cloud callbacks preserve valid entries and quarantine the rest, including their status events', async (t) => {
  const { prefix, peer, receive, policy, admin } = await fixture(t);
  const valid = 'cloud-' + unique(),
    unverified = 'unknown-' + unique();
  const { wabaId } = await registerWa(t, valid);
  const first = envelope(valid, peer, prefix + 'a', wabaId);
  first.entry.push(...envelope(unverified, peer, prefix + 'b').entry);
  const receipt = await receive(first);
  await processWebhookReceipt(receipt);
  const stored = await job(receipt);
  assert.equal(stored.status, 'REVIEW');
  assert.equal(stored.error, 'WA_ACCOUNT_UNKNOWN');
  assert.equal(stored.processed, 1);
  assert.equal(await db.whatsAppMessage.count({ where: { sourceMessageId: { startsWith: prefix } } }), 1);
  assert.equal(await db.whatsAppStatusReceipt.count({ where: { messageId: { startsWith: prefix } } }), 1);
  const pending = async () =>
    !!(await growthLedger(admin, { group: 'pending', channel: 'wa' })).rows.find((r) => r.id === receipt);
  assert.equal(await pending(), true);
  await policy('cloud_api', unverified, 'REVOKED');
  assert.equal(await pending(), false, 'revoked evidence cannot be exposed by aggregate or direct review');
  await assert.rejects(
    handleIntake(admin, { action: 'recheck', id: receipt, version: stored.completedAt!.toISOString() }),
    isStatus(403),
  );
});

test('G03 X22: revocation hides earlier unmatched rows and blocks preview, direct action and restore', async (t) => {
  const { admin, prefix, policy } = await fixture(t);
  const number = 'cloud-' + unique();
  const ids = [unique(), unique()];
  t.after(async () => {
    await db.whatsAppUnmatchedMessage.deleteMany({ where: { id: { in: ids } } });
  });
  await db.whatsAppUnmatchedMessage.createMany({
    data: ids.map((id, i) => ({
      id,
      provider: 'cloud_api',
      providerAccountId: number,
      accountPhone: '',
      sourceKey: identityKey(prefix, id),
      userId: admin.id,
      conversationId: id,
      sourceMessageId: prefix + i,
      content: 'ISOLATED-PAYLOAD',
      attachments: '{}',
      direction: 'inbound',
      reason: 'NO_MATCH',
      status: i ? 'IGNORED' : 'PENDING',
      sentAt: new Date(),
    })),
  });
  const rows = await db.whatsAppUnmatchedMessage.findMany({ where: { id: { in: ids } } });
  const version = (id: string) => rows.find((r) => r.id === id)!.updatedAt.toISOString();
  const before = await growthLedger(admin, { channel: 'wa' });
  assert.equal(before.rows.filter((r) => ids.includes(r.id)).length, 2);
  await policy('cloud_api', number, 'REVOKED');
  const after = await growthLedger(admin, { channel: 'wa' });
  assert.equal(before.totals.all - after.totals.all, 2);
  assert(!after.rows.some((r) => ids.includes(r.id)));
  await assert.rejects(intakePreview(admin, { id: ids[0], kind: 'wa' }), isStatus(409));
  await assert.rejects(
    handleIntake(admin, { action: 'ignore', id: ids[0], expected: [{ id: ids[0], version: version(ids[0]) }] }),
    isStatus(409),
  );
  await assert.rejects(
    handleIntake(admin, { action: 'restore', id: ids[1], version: version(ids[1]), reason: 'QA restore' }),
    isStatus(409),
  );
});

test('X22 template approval lookup cannot race a change of business, credentials or mode into a send', async (t) => {
  const { admin, account, app, id, policy } = await fixture(t);
  configure(t, account, app);
  let posts = 0,
    scenario = 'mode';
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts++;
      throw new Error('POST forbidden');
    }
    assert.equal(String(input), 'https://api.gupshup.io/wa/app/' + app + '/template');
    if (scenario === 'mode') await policy('gupshup', account, 'READ_ONLY');
    else if (scenario === 'credentials') process.env.GUPSHUP_API_KEY = 'another-credential';
    else process.env.GUPSHUP_SOURCE_NUMBER = phone();
    return Response.json({ status: 'success', templates: [{ id: 'approved', status: 'APPROVED', data: 'Hello' }] });
  });
  const attempt = () =>
    sendTemplateMessage(
      { customerId: id, templateId: 'approved', params: [], expectedText: 'Hello', requestId: randomUUID() },
      admin,
    );
  await assert.rejects(attempt(), isStatus(403));
  await policy('gupshup', account, 'NORMAL');
  scenario = 'credentials';
  await assert.rejects(attempt(), isStatus(409));
  scenario = 'source';
  await assert.rejects(listTemplates(admin, { customerId: id, refresh: '1' }), isStatus(409));
  assert.equal(posts, 0);
  assert.equal(await db.whatsAppMessage.count({ where: { customerId: id, direction: 'OUTBOUND' } }), 0);
});

test('X22 template permission lost after bindSend records FAILED locally and never invokes the provider', async (t) => {
  const { admin, account, app, id, policy } = await fixture(t);
  configure(t, account, app);
  const key = businessKey('gupshup', account);
  const initial = await policy('gupshup', account, 'NORMAL');
  let posts = 0,
    revoked = false;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts++;
      throw new Error('POST forbidden');
    }
    assert.equal(String(input), 'https://api.gupshup.io/wa/app/' + app + '/template');
    return Response.json({ status: 'success', templates: [{ id: 'approved', status: 'APPROVED', data: 'Hello' }] });
  });
  const requestId = randomUUID();
  // A real policy change triggered at the first read after the outbound row
  // commits. Both the policy read and message write still use isolated MySQL.
  const delegate = db.inboxBusinessPolicy;
  const lookup = delegate.findUnique;
  Reflect.set(delegate, 'findUnique', async (args: Parameters<typeof lookup>[0]) => {
    if (!revoked && args.where.key === key && (await db.whatsAppMessage.count({ where: { requestId, status: 'PENDING' } }))) {
      await policy('gupshup', account, 'REVOKED');
      revoked = true;
    }
    return lookup(args);
  });
  try {
    const result = await sendTemplateMessage(
      {
        customerId: id,
        templateId: 'approved',
        params: [],
        expectedText: 'Hello',
        businessKey: key,
        businessVersion: initial.version,
        requestId,
      },
      admin,
    );
    assert(revoked);
    assert.equal(posts, 0);
    assert.equal(result.message.status, 'FAILED');
    assert('error' in result && /未提交/.test(result.error || ''));
    const message = await db.whatsAppMessage.findUniqueOrThrow({ where: { requestId } });
    assert.equal(message.providerMessageId, null);
    assert.equal(message.confirmedAt, null);
    assert(message.failedAt);
    assert.equal((await db.customer.findUniqueOrThrow({ where: { id } })).firstContactAt, null);
  } finally {
    Reflect.set(delegate, 'findUnique', lookup);
  }
});
