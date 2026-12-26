import { ledgerReturn } from '../lib/expense';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { token } from '../lib/auth';
import { db } from '../lib/db';
import { GET as expenses, POST as createExpense } from '../app/api/expenses/route';
import { GET as detail, PATCH as editExpense } from '../app/api/expenses/[id]/route';
import { POST as saveReceipt } from '../app/api/expenses/[id]/receipts/route';
import { GET as downloadReceipt } from '../app/api/expenses/[id]/receipts/[receiptId]/route';
import { POST as links } from '../app/api/expenses/links/route';
import { POST as reconcile } from '../app/api/expenses/reconcile/route';
import { POST as plan } from '../app/api/expenses/plans/route';
import { POST as pay } from '../app/api/expenses/plans/confirm/route';
import { GET as accounts } from '../app/api/meta/ads/accounts/route';
import { GET as coverage, POST as backfill } from '../app/api/meta/ads/accounts/[accountId]/history/route';
import { POST as verify } from '../app/api/meta/ads/accounts/[accountId]/verify/route';
import { GET as compare } from '../app/api/meta/ads/accounts/[accountId]/reconciliation/route';
import { POST as creative } from '../app/api/analytics/ads/creative/route';
import { POST as facts } from '../app/api/analytics/ads/facts/route';
import { GET as social } from '../app/api/analytics/social/route';
import { GET as windows } from '../app/api/analytics/contact-windows/route';

const get = (query = '') => new Request('https://example.test/?' + query);
const post = (data: unknown = {}) => new Request('https://example.test/', { method: 'POST', body: JSON.stringify(data) });

test('V4.1 X19 · 新增接口拒绝匿名、未授权销售及跨记录凭证，账本 CSV 与附件响应保持私有', async (t) => {
  const accountId = '4199' + Date.now(),
    id = randomUUID(),
    receiptId = randomUUID();
  const context = { params: Promise.resolve({ accountId, id, receiptId }) };
  const env = { AUTH_SECRET: randomUUID(), META_AD_ACCOUNT_ID: accountId, META_ADS_ACCESS_TOKEN: randomUUID() };
  const saved = Object.keys(env).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  const admin = await db.user.create({
    data: { name: '记账接口隔离验收', email: randomUUID() + '@example.invalid', passwordHash: 'none', role: 'ADMIN' },
  });
  const sales = await db.user.findFirstOrThrow({ where: { role: 'SALES', isActive: true } });
  t.after(async () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    const where = { actorId: admin.id };
    await db.expenseReceipt.deleteMany({ where });
    await db.expenseChange.deleteMany({ where });
    await db.expenseEntry.deleteMany({ where });
    await db.user.delete({ where: { id: admin.id } });
  });
  let session = '';
  t.mock.method(createRequire(import.meta.url)('next/headers'), 'cookies', async () => ({ get: () => ({ value: session }) }));
  const external = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('验收禁止外网请求');
  });
  const checks = [
    () => expenses(get()),
    () => expenses(get('format=csv')),
    () => expenses(get('view=cost')),
    () => createExpense(post()),
    () => detail(get(), context),
    () => editExpense(post(), context),
    () => saveReceipt(post(), context),
    () => downloadReceipt(get(), context),
    () => links(post()),
    () => reconcile(post()),
    () => plan(post()),
    () => pay(post()),
    () => accounts(),
    () => coverage(get(), context),
    () => backfill(post(), context),
    () => verify(post(), context),
    () => compare(get(), context),
    () => creative(post()),
    () => facts(post()),
    () => social(get()),
    () => windows(get()),
  ];
  for (const status of [401, 403]) {
    if (status === 403) session = token(sales.id, sales.sessionVersion);
    for (const request of checks) assert.equal((await request()).status, status);
  }
  session = token(admin.id, admin.sessionVersion);
  const list = await accounts();
  assert.equal(list.status, 200);
  assert.equal((await list.text()).includes(env.META_ADS_ACCESS_TOKEN), false);
  assert.equal((await backfill(post({ accountId: 'act_1' }), context)).status, 400);
  assert.equal((await expenses(get('month=notvalid'))).status, 400);
  const input = {
    amount: '7.83',
    currency: 'EUR',
    category: '快递',
    occurredOn: '2021-05-02',
    note: '=BAD()',
    requestId: randomUUID(),
  };
  const savedExpense = await createExpense(post(input));
  assert.equal(savedExpense.status, 201);
  const expense = (await savedExpense.json()).data;
  assert.equal((await (await createExpense(post(input))).json()).data.id, expense.id);
  const params = Promise.resolve({ id: expense.id });
  const form = new FormData();
  const pdf = '%PDF-1.7\n%%EOF';
  form.set('version', '1');
  form.set('requestId', randomUUID());
  form.set('file', new File([pdf], '隔离测试.pdf', { type: 'application/pdf' }));
  const req = new Request('https://example.test/', { method: 'POST', body: form });
  req.headers.set('content-length', String((await req.clone().arrayBuffer()).byteLength));
  const savedFile = await saveReceipt(req, { params });
  assert.equal(savedFile.status, 201);
  const receipt = (await savedFile.json()).data.linkedId;
  const wrong = await downloadReceipt(get(), { params: Promise.resolve({ id, receiptId: receipt }) });
  assert.equal(wrong.status, 404);
  const download = await downloadReceipt(get(), { params: Promise.resolve({ id: expense.id, receiptId: receipt }) });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'application/pdf');
  assert.match(download.headers.get('content-disposition')!, /^attachment/);
  assert.match(download.headers.get('cache-control')!, /private, no-store/);
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await download.text(), pdf);
  const csv = await expenses(get('month=2021-05&currency=EUR&format=csv'));
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('cache-control')!, /private, no-store/);
  assert.ok((await csv.text()).includes('"\'=BAD()'));
  assert.equal(external.mock.callCount(), 0);
});

test('V4.1 记账反查广告只保留合法月份与币种，不传备注或跳转地址', () => {
  const valid = { ledgerMonth: '2026-12', ledgerCurrency: 'USD' };
  assert.deepEqual(ledgerReturn({ ...valid, note: 'private', next: 'https://example.com' }), {
    params: valid,
    href: '/expenses?month=2026-12&currency=USD',
  });
  assert.equal(ledgerReturn({ ...valid, ledgerCurrency: 'USD&next=//example.com' }).href, '/expenses?month=2026-12');
  assert.deepEqual(ledgerReturn({ ...valid, ledgerMonth: '2026-13' }), { params: {}, href: '' });
});
