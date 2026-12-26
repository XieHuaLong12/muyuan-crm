import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { db } from '../lib/db';
import { HttpError } from '../lib/auth';
import {
  createExpense,
  editExpense,
  getExpenseReceipt,
  uploadExpenseReceipt,
  expenseDetail,
  reconcileExpense,
  saveExpensePlan,
  confirmExpensePlan,
} from '../services/expense-write-service';
import { expenseCsv, getExpenses, csvExpenseField, expenseAcquisition } from '../services/expense-service';
import { mediaFactKey } from '../services/ad-spend-service';

const key = () => randomUUID();
const denied = (e: unknown) => e instanceof HttpError && e.status === 403;
const conflict = (e: unknown) => e instanceof HttpError && e.status === 409;
test('V4.1 X18/X19 · 原币月账、日消耗别名、防重核销、版本、归档冲销、凭证与预算', async (t) => {
  const [admin, sales] = await Promise.all(
    ['ADMIN', 'SALES'].map((role) => db.user.findFirstOrThrow({ where: { role, isActive: true } })),
  );
  const id = String(BigInt('0x' + key().slice(0, 8)) + 10000000000n),
    adId = key();
  const actors = await db.user.create({
    data: { email: key() + '@example.invalid', name: '费用隔离验收', passwordHash: 'not-a-login', role: 'ADMIN' },
  });
  const owner = { ...admin, id: actors.id };
  const at = '2021-11-03',
    month = '2021-11',
    day = new Date(at);
  const where = { accountId: { in: [id, 'act_' + id] } };
  const campaign = await db.campaign.create({ data: { channel: 'FACEBOOK', name: key(), createdBy: owner.id } });
  const customer = await db.customer.create({ data: { name: key(), ownerId: owner.id } });
  t.after(async () => {
    const expense = { actorId: owner.id };
    await db.expenseReceipt.deleteMany({ where: expense });
    await db.expenseMatch.deleteMany({ where: expense });
    await db.expenseChange.deleteMany({ where: expense });
    await db.expenseEntry.deleteMany({ where: expense });
    await db.expensePlan.deleteMany({ where: expense });
    await db.adDailyMetric.deleteMany({ where });
    await db.metaAdCoverage.deleteMany({ where });
    await db.metaAdAccount.deleteMany({ where: { externalId: where.accountId } });
    await db.adDimension.deleteMany({ where });
    await db.marketingMetric.deleteMany({ where: { campaignId: campaign.id } });
    await db.campaign.delete({ where: { id: campaign.id } });
    await db.customerLeadAttribution.deleteMany({ where: { customerId: customer.id } });
    await db.customer.delete({ where: { id: customer.id } });
    await db.user.delete({ where: { id: owner.id } });
  });
  await db.metaAdAccount.create({
    data: { externalId: 'act_' + id, name: '隔离账户', currency: 'USD', timezone: 'Australia/Sydney' },
  });
  await db.adDimension.create({
    data: {
      adId,
      accountId: id,
      adName: key(),
      adsetId: key(),
      adsetName: key(),
      campaignId: campaign.id,
      campaignName: campaign.name,
    },
  });
  await db.marketingMetric.create({ data: { campaignId: campaign.id, metricDate: day, spend: '100' } });
  await db.adDailyMetric.createMany({
    data: [
      { accountId: 'act_' + id, metricDate: day, adId, currency: 'USD', spend: '100' },
      { accountId: id, metricDate: day, adId, currency: 'USD', spend: '100', grain: 'COUNTRY', country: 'AU' },
      { accountId: id, metricDate: day, adId, currency: 'USD', spend: '100', grain: 'PLATFORM', platform: 'instagram' },
    ],
  });
  await db.metaAdCoverage.createMany({
    data: Array.from({ length: 30 }, (_, i) => ({
      accountId: id,
      grain: 'AD',
      runId: key(),
      metricDate: new Date(Date.UTC(2021, 10, i + 1)),
      rowCount: i === 2 ? 1 : 0,
      status: 'OK',
    })),
  });
  await db.customerLeadAttribution.create({
    data: {
      customerId: customer.id,
      leadKey: key(),
      adId,
      accountId: id,
      source: 'CTWA',
      status: 'MATCHED',
      occurredAt: new Date(at + 'T09:00:00Z'),
    },
  });
  const base = { occurredOn: at, currency: 'USD', adAccountId: 'act_' + id };
  const q = { month, adAccountId: id };
  const add = (amount: string, category: string, extra = {}) =>
    createExpense({ ...base, amount, category, requestId: key(), ...extra }, owner);
  const record = await add('100', '投流');
  await add('200', '投流', { kind: 'TOPUP' });
  const request = {
    ...base,
    amount: '20',
    category: '快递',
    allocated: '10',
    channel: 'META',
    note: '  =HYPERLINK("test")',
    requestId: key(),
  };
  const [freight, retry] = await Promise.all([createExpense(request, owner), createExpense(request, owner)]);
  assert.deepEqual(freight, retry);
  await assert.rejects(createExpense({ ...request, amount: '21' }, owner), conflict);
  const before = await getExpenses(q, owner);
  assert.deepEqual(
    [before.balances[0].total, before.balances[0].pending, before.balances[0].funds],
    ['120.00', '100.00', '200.00'],
  );
  const previewArgs = { op: 'PREVIEW', expenseId: record.id, version: 1 };
  const preview = await reconcileExpense(previewArgs, owner);
  assert.ok('selected' in preview);
  assert.deepEqual([preview.selected.length, preview.total, preview.manual], [1, '100.00', false]);
  assert.equal(preview.selected[0].id, mediaFactKey('act_' + id, at, adId, 'USD'));
  const confirm = { ...previewArgs, op: 'CONFIRM', token: preview.token, requestId: key() };
  const first = await reconcileExpense(confirm, owner);
  assert.deepEqual(first, await reconcileExpense(confirm, owner));
  await assert.rejects(reconcileExpense({ ...confirm, requestId: key() }, owner), conflict);
  for (let i = 0; i < 3; i++) {
    const fact = { accountId: id, metricDate: day, adId, grain: 'AD', country: 'ALL', platform: 'ALL' };
    await db.adDailyMetric.upsert({
      where: { accountId_adId_metricDate_grain_platform_country: fact },
      create: { ...fact, spend: '100', currency: 'USD' },
      update: { spend: '100', syncedAt: new Date() },
    });
    const result = await getExpenses(q, owner);
    assert.deepEqual(
      [result.balances[0].media, result.balances[0].total, result.balances[0].pending, result.balances[0].funds],
      ['100.00', '120.00', '0.00', '200.00'],
    );
    assert.equal(result.rows.filter((r) => r.kind === 'MEDIA').length, 1);
  }
  const chargeback = await add('5', '快递', { kind: 'REFUND', refundOf: freight.id });
  await assert.rejects(add('16', '快递', { kind: 'REFUND', refundOf: freight.id }), conflict);
  await add('30', '样品', { currency: 'CNY' });
  const net = await getExpenses(q, owner);
  assert.deepEqual(
    net.balances.map((r) => [r.currency, r.total, r.funds, r.refund]),
    [
      ['CNY', '30.00', '0.00', '0.00'],
      ['USD', '115.00', '200.00', '5.00'],
    ],
  );
  assert.equal(net.rows.find((r) => r.id === chargeback.id)?.allocated, '-2.50');
  const costs = await expenseAcquisition(q, owner);
  assert.deepEqual(
    costs.details.filter((x) => x.currency === 'USD').map((x) => [x.pure, x.combined, x.unallocated]),
    [['100.00', '107.50', '7.50']],
  );
  const csv = await expenseCsv(q, owner);
  assert.ok(csv.text.includes('"\'  =HYPERLINK') || csv.text.includes('"\'=HYPERLINK'));
  assert.equal(csv.text.trim().split('\r\n').length, net.total + 1);
  assert.ok(csv.text.includes(',-5.00,'));
  for (const s of ['=1', '    +tax', '-1+2', '@SUM(A1)', '\rformula', '\t=1', '＝1'])
    assert.ok(csvExpenseField(s).startsWith('"\''));
  const edit = await add('1.23', '快递', { businessLine: '隔离', project: '验收' });
  const changes = {
    op: 'UPDATE',
    version: 1,
    requestId: key(),
    values: {
      ...base,
      amount: '1.21',
      category: '快递',
      exchangeCurrency: 'CNY',
      exchangeRate: '7.0100',
      exchangeOn: at,
      exchangeSource: '经办确认',
    },
  };
  const edited = await editExpense(edit.id, changes, owner);
  assert.equal(edited.version, 2);
  await assert.rejects(editExpense(edit.id, { ...changes, requestId: key() }, owner), conflict);
  await assert.rejects(
    editExpense(
      edit.id,
      { ...changes, version: 2, values: { ...changes.values, exchangeOn: '2021-11-04' }, requestId: key() },
      owner,
    ),
    /汇率/,
  );
  const form = new FormData();
  form.set('version', '2');
  form.set('requestId', key());
  form.set('file', new File(['test'], 'bad.jpg', { type: 'image/jpeg' }));
  await assert.rejects(uploadExpenseReceipt(edit.id, form, owner), /格式/);
  form.set('file', new File(['%PDF-1.7\n%%EOF'], 'receipt.pdf', { type: 'application/pdf' }));
  const receipt = await uploadExpenseReceipt(edit.id, form, owner);
  const bytes = await getExpenseReceipt(edit.id, receipt.linkedId, owner);
  assert.equal(bytes.mime, 'application/pdf');
  await assert.rejects(getExpenseReceipt(record.id, receipt.linkedId, owner), /未找到/);
  for (const fn of [
    () => getExpenses(q, sales),
    () => expenseCsv(q, sales),
    () => createExpense(request, sales),
    () => saveExpensePlan({}, sales),
    () => getExpenseReceipt(edit.id, receipt.linkedId, sales),
    () => uploadExpenseReceipt(edit.id, form, sales),
    () => expenseDetail(edit.id, sales),
    () => expenseAcquisition(q, sales),
    () => editExpense(edit.id, changes, sales),
    () => reconcileExpense(previewArgs, sales),
  ])
    await assert.rejects(fn, denied);
  const reversed = await editExpense(
    edit.id,
    { op: 'REVERSE', version: 3, requestId: key(), reason: '重复报销', occurredOn: at },
    owner,
  );
  assert.ok(reversed.linkedId);
  assert.equal((await expenseDetail(edit.id, owner)).changes.length, 4);
  assert.equal((await getExpenses(q, owner)).balances.find((s) => s.currency === 'USD')?.total, '115.00');
  const subscription = await saveExpensePlan(
    { requestId: key(), title: '隔离订阅', kind: 'SUBSCRIPTION', startsOn: at, currency: 'USD', amount: '10' },
    owner,
  );
  const budget = await saveExpensePlan(
    { requestId: key(), title: '月预算', kind: 'BUDGET', startsOn: at, currency: 'USD', amount: '100' },
    owner,
  );
  const plans = (await getExpenses(q, owner)).plans;
  assert.equal(plans.find((plan) => plan.id === budget.id)?.alert, true);
  assert.equal(plans.find((plan) => plan.id === subscription.id)?.alert, true);
  const bill = { requestId: key(), planId: subscription.id, version: subscription.version, month, occurredOn: at };
  const paid = await confirmExpensePlan(bill, owner);
  assert.deepEqual(await confirmExpensePlan(bill, owner), paid);
  await assert.rejects(confirmExpensePlan({ ...bill, requestId: key() }, owner), conflict);
  assert.equal((await getExpenses(q, owner)).plans.find((plan) => plan.id === subscription.id)?.alert, false);
  const duplicate = await add('100', '投流');
  const unavailable = await reconcileExpense({ op: 'PREVIEW', expenseId: duplicate.id, version: 1 }, owner);
  assert.ok('candidates' in unavailable && unavailable.candidates.length === 0);
  await editExpense(duplicate.id, { op: 'ARCHIVE', requestId: key(), version: 1, reason: '重复记录' }, owner);
  assert.equal((await getExpenses({ ...q, status: 'ARCHIVED' }, owner)).total, 1);
  await editExpense(duplicate.id, { op: 'RESTORE', requestId: key(), version: 2, reason: '重新核对' }, owner);
  assert.equal((await getExpenses({ ...q, status: 'PENDING' }, owner)).total, 1);
  // Two cashiers see the same balance. The second transaction must re-read it after the row lock.
  const race = await Promise.allSettled([
    add('11', '快递', { kind: 'REFUND', refundOf: freight.id }),
    add('11', '快递', { kind: 'REFUND', refundOf: freight.id }),
  ]);
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(race.filter((r) => r.status === 'rejected' && conflict(r.reason)).length, 1);
  const check = await db.expenseEntry.aggregate({ where: { refundOf: freight.id }, _sum: { amount: true, allocated: true } });
  assert.deepEqual([check._sum.amount?.toString(), check._sum.allocated?.toString()], ['16', '8']);
  const monthly = await saveExpensePlan(
    { requestId: key(), title: '第二项隔离订阅', kind: 'SUBSCRIPTION', startsOn: at, currency: 'USD', amount: '19' },
    owner,
  );
  const paidRace = await Promise.allSettled(
    [1, 2].map(() => confirmExpensePlan({ ...bill, planId: monthly.id, requestId: key() }, owner)),
  );
  assert.equal(paidRace.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(paidRace.filter((r) => r.status === 'rejected' && conflict(r.reason)).length, 1);
});
