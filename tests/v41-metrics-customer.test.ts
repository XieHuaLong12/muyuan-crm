import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { db } from '../lib/db';
import { HttpError } from '../lib/auth';
import { profileStats } from '../services/crm-report-service';
import { cohort, highSpendSignals, stageProgress } from '../lib/customer-progress';

const uid = () => randomUUID();
const start = new Date('2026-10-15T03:00:00Z');
const at = (days: number) => new Date(+start + days * 86400000);
test('V4.1 A03/A09/A10 · 同期首询、真实事件、阶段重入、缺失与观察中、经营资格、禁联及角色', async (t) => {
  const [admin, sales] = await Promise.all(
    ['ADMIN', 'SALES'].map((role) => db.user.findFirstOrThrow({ where: { role, isActive: true } })),
  );
  await assert.rejects(profileStats(sales), (e) => e instanceof HttpError && e.status === 403);
  const product = uid(),
    base = {
      ownerId: admin.id,
      leadGrade: 'A',
      productInterest: product,
      source: 'FACEBOOK',
      country: '日本',
      inquiryAt: start,
    };
  const query = { range: 'custom', startDate: '2026-10-01', endDate: '2026-12-14', product };
  const ids: string[] = [];
  t.after(async () => {
    const customerId = { in: ids };
    await db.order.deleteMany({ where: { customerId } });
    await db.deal.deleteMany({ where: { customerId } });
    await db.quotation.deleteMany({ where: { customerId } });
    await db.workflowEvent.deleteMany({ where: { customerId } });
    await db.whatsAppMessage.deleteMany({ where: { customerId } });
    await db.stageHistory.deleteMany({ where: { customerId } });
    await db.customer.deleteMany({ where: { id: { in: ids } } });
  });
  const create = async (name: string, fields: Partial<typeof base> & Record<string, unknown> = {}) => {
    const row = await db.customer.create({ data: { ...base, name, ...fields } });
    ids.push(row.id);
    return row.id;
  };
  const customerId = await create('批发客户', { stage: 'FOLLOW_UP', firstContactAt: at(0.1), isQualified: false });
  const buyer = await create('个人客户', { stage: 'INVALID', invalidReason: '无采购需求', isQualified: true, lostAt: at(4) });
  const quoteId = await create('已报价未回', {
    stage: 'QUOTED',
    leadGrade: 'B',
    purchaseType: 'WHOLESALE',
    firstContactAt: at(0.2),
  });
  const uncontacted = await create('未首联');
  const stopped = await create('禁联', { whatsappOptInStatus: 'OPTED_OUT' });
  const watching = await create('观察中', { inquiryAt: at(58) });
  const outside = await create('上期', { inquiryAt: at(-30) });
  const estimated = await db.customer.create({
    data: { ...base, name: '首询缺失', createdAt: start, inquiryAt: null, leadGrade: 'C' },
  });
  ids.push(estimated.id);
  await db.customerDemandField.createMany({
    data: [
      {
        customerId,
        field: 'mode',
        value: '批发',
        source: 'HUMAN',
        confirmedAt: at(1),
        confirmedById: admin.id,
        status: 'CONFIRMED',
      },
      {
        customerId: buyer,
        field: 'mode',
        value: '个人自用',
        source: 'HUMAN',
        confirmedAt: at(2),
        confirmedById: admin.id,
        status: 'CONFIRMED',
      },
      { customerId: quoteId, field: 'mode', value: '批发', source: 'AI', status: 'SUGGESTED' },
    ],
  });
  await db.stageHistory.createMany({
    data: [
      { customerId, fromStage: 'NEW', toStage: 'FOLLOW_UP', changedAt: at(2), changedBy: admin.id },
      { customerId, fromStage: 'FOLLOW_UP', toStage: 'PAUSED', changedAt: at(4), changedBy: admin.id },
      { customerId, fromStage: 'PAUSED', toStage: 'FOLLOW_UP', changedAt: at(5), changedBy: admin.id },
    ],
  });
  const quote = {
    product: '沙发',
    quantity: 1,
    unitPrice: 120,
    currency: 'USD',
    incoterm: 'FOB',
    notes: '',
    createdBy: admin.id,
  };
  await db.quotation.createMany({
    data: [
      { ...quote, customerId, quoteNumber: uid(), status: 'DRAFT' },
      { ...quote, customerId, quoteNumber: uid(), status: 'SENT', sentAt: at(10) },
      { ...quote, customerId: quoteId, quoteNumber: uid(), status: 'SENT', sentAt: at(6) },
      { ...quote, customerId: outside, quoteNumber: uid(), status: 'SENT', sentAt: at(8) },
    ],
  });
  const order = { customerId, createdBy: admin.id, currency: 'USD', amountRMB: 100, notes: '', orderDate: at(3) };
  await db.order.create({ data: { ...order, orderNo: uid() } });
  await db.order.create({ data: { ...order, customerId: buyer, orderNo: uid(), status: 'CANCELLED' } });
  const messages = [
    ['main', 'OUTBOUND', 0.1, 'Hello'],
    ['other', 'INBOUND', 0.2, 'MOQ?'],
    ['main', 'INBOUND', 0.3, 'Price?'],
  ] as const;
  await db.whatsAppMessage.createMany({
    data: messages.map(([providerAccountId, direction, h, content]) => ({
      customerId,
      providerAccountId,
      direction,
      sentAt: at(h),
      content,
      raw: '{}',
      waId: customerId,
      status: direction === 'INBOUND' ? 'RECEIVED' : 'SENT',
    })),
  });
  const report = await profileStats(admin, query, at(61));
  const find = (id: string) => report.rows.find((c) => c.id === id)!;
  assert.equal(report.rows.length, 7);
  assert.equal(find(outside), undefined);
  assert.equal(report.previous.total, 1);
  assert.equal(find(customerId).events.replied, +at(0.3));
  assert.equal(find(customerId).progress.minutes, 56 * 1440);
  assert.deepEqual(find(customerId).progress.seen, ['NEW', 'FOLLOW_UP', 'PAUSED']);
  assert.equal(find(customerId).qualified, true);
  assert.equal(find(customerId).buyer, 'WHOLESALE');
  assert.equal(find(buyer).buyer, 'PERSONAL');
  assert.equal(find(buyer).qualified, false);
  assert.equal(find(quoteId).buyer, 'UNKNOWN');
  assert.equal(find(quoteId).action?.kind, 'quote');
  assert.equal(find(uncontacted).action?.kind, 'first');
  assert.equal(find(stopped).action, null);
  const subset = await profileStats(admin, { ...query, buyer: 'WHOLESALE' }, at(61));
  assert.deepEqual(
    subset.rows.map((c) => c.id),
    [customerId],
  );
  const week = cohort(report.rows, 7, report.now),
    month = cohort(report.rows, 30, report.now);
  assert.deepEqual(
    week.pending.map((c) => c.id),
    [watching],
  );
  assert.deepEqual(
    week.estimated.map((c) => c.id),
    [estimated.id],
  );
  assert.equal(week.mature.length, 5);
  assert.equal(week.steps.find((s) => s.key === 'quoted')!.numerator, 1);
  assert.equal(month.steps.find((s) => s.key === 'quoted')!.numerator, 2);
  assert.equal(week.steps.find((s) => s.key === 'ordered')!.numerator, 1);
  assert.equal(week.steps.find((s) => s.key === 'sample')!.numerator, 0);
  assert.equal(week.reasons[0][0], '无采购需求');
  assert.equal(JSON.stringify(report).includes('Price?'), false);
  assert.equal(stageProgress('NEW', [], start).minutes, null);
});

test('V4.1 A10 · 仅在同币、完整、至少两条各满 20 客户时提示高花费低有效', () => {
  const rows = [
    { id: 'a', currency: 'USD', verifiedSpend: '1000', customers: 20, qualified: 1 },
    { id: 'b', currency: 'USD', verifiedSpend: '300', customers: 25, qualified: 15 },
  ];
  assert.equal(highSpendSignals(rows, false).length, 0);
  assert.deepEqual(
    highSpendSignals(rows, true).map((s) => s.row.id),
    ['a'],
  );
  assert.equal(highSpendSignals([rows[0], { ...rows[1], currency: 'EUR' }], true).length, 0);
  assert.equal(highSpendSignals([{ ...rows[0], customers: 19 }, rows[1]], true).length, 0);
});
