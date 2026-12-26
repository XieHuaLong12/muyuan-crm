import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { db } from '../lib/db';
import { DAY } from '../lib/outreach';
import { deleteTestCustomers } from './identity-test-cleanup';
import { outreachDashboard } from '../services/outreach-analytics-service';
import { reviewList } from '../services/outreach-review-service';
import { reconcileOutreach } from '../services/outreach-engine-service';

const uid = () => randomUUID();
test('V4.1 X17 · 真实 T0 固定曝光、成熟分母、人工批发、低样本不以回复率选胜者、旧客和越权排除', async (t) => {
  const [admin, sales] = await Promise.all(
    ['ADMIN', 'SALES'].map((role) => db.user.findFirstOrThrow({ where: { role, isActive: true } })),
  );
  const { outreachStartedAt } = await db.setting.findUniqueOrThrow({
    where: { id: 'system' },
    select: { outreachStartedAt: true },
  });
  const start = Math.max(Date.parse('2026-11-01T00:00:00Z'), Date.now() + 3600000, +(outreachStartedAt || 0) + 3600000);
  const at = (day: number) => new Date(start + day * DAY);
  const tag = uid().slice(0, 6).toUpperCase(),
    ids: string[] = [];
  const businessId = uid();
  const policyKey = uid().replaceAll('-', '').repeat(2);
  const scripts = await Promise.all(
    ['A', 'B'].map((variant) =>
      db.outreachScript.create({
        data: {
          code: 'T0-' + tag + variant,
          grades: 'A',
          language: 'en',
          position: 'T0',
          createdBy: admin.id,
          content: 'Test ' + tag + ' ' + variant + ' catalog',
        },
      }),
    ),
  );
  t.after(async () => {
    await db.inboxBusinessPolicy.deleteMany({ where: { key: policyKey } });
    await db.quotation.deleteMany({ where: { customerId: { in: ids } } });
    await deleteTestCustomers({ where: { id: { in: ids } } });
    await db.outreachScript.deleteMany({ where: { id: { in: scripts.map((s) => s.id) } } });
    if (!outreachStartedAt) await db.setting.update({ where: { id: 'system' }, data: { outreachStartedAt: null } });
  });
  for (let i = 0; i < 10; i++) {
    const script = scripts[i < 4 ? 0 : 1],
      legacy = i === 9,
      sentAt = at(i === 8 ? 9 : 0);
    const customer = await db.customer.create({
      data: {
        name: '隔离实验 ' + tag + ' ' + i,
        ownerId: admin.id,
        country: '日本',
        productInterest: '沙发',
        leadGrade: 'A',
        inquiryAt: legacy ? new Date('2025-12-01T00:00:00Z') : at(-1),
        createdAt: at(-1),
        stage: i === 4 || i === 5 ? 'QUOTED' : 'NEW',
      },
    });
    const customerId = customer.id;
    ids.push(customerId);
    await db.outreachAssignment.create({
      data: { customerId, position: 'T0', cycle: 0, scriptId: script.id, grade: 'A', language: 'en', assignedAt: at(-0.1) },
    });
    await db.customerDemandField.create({
      data: {
        customerId,
        field: 'mode',
        source: 'HUMAN',
        status: 'CONFIRMED',
        value: i < 4 ? '个人自用' : '批发',
        confirmedById: admin.id,
        confirmedAt: at(1),
      },
    });
    const common = { customerId, providerAccountId: i ? 'lab' : businessId, waId: customerId, raw: '{}' };
    if (!i)
      await db.whatsAppMessage.create({
        data: { ...common, direction: 'OUTBOUND', status: 'FAILED', sentAt: at(-0.05), content: script.content },
      });
    await db.whatsAppMessage.create({
      data: { ...common, direction: 'OUTBOUND', status: 'SENT', sentAt, content: script.content },
    });
    if (i < 6)
      await db.whatsAppMessage.create({
        data: { ...common, direction: 'INBOUND', status: 'RECEIVED', sentAt: at(0.01), content: 'MOQ?' },
      });
    if (i === 4 || i === 5)
      await db.quotation.create({
        data: {
          customerId,
          product: '沙发',
          quantity: 1,
          unitPrice: 100,
          currency: 'USD',
          incoterm: 'FOB',
          notes: '',
          createdBy: admin.id,
          quoteNumber: uid(),
          status: 'SENT',
          sentAt: at(1),
        },
      });
    await reconcileOutreach(customerId, new Date(+sentAt + 3600000));
  }
  const first = await db.outreachExposure.findUniqueOrThrow({ where: { customerId: ids[0] } });
  assert.equal(first.assignedCode, scripts[0].code);
  await db.customer.update({ where: { id: ids[0] }, data: { country: '美国', productInterest: '床垫' } });
  await reconcileOutreach(ids[0], at(5));
  assert.deepEqual(await db.outreachExposure.findUniqueOrThrow({ where: { customerId: ids[0] } }), first);
  assert.equal(await db.outreachExposure.count({ where: { customerId: ids[9] } }), 0);
  await db.outreachTouch.updateMany({ where: { customerId: ids[7] }, data: { matchType: 'HEAVY', humanEdited: true } });
  const query = { range: '30', position: 'T0', observe: '7' };
  const report = await outreachDashboard(admin, query, at(10));
  const experiment = report.experiment!;
  const [a, b] = scripts.map((script) => experiment.rows.find((row) => row.id === script.id)!);
  assert.deepEqual([a.mature, a.replied.numerator, a.personal.numerator, a.wholesale.numerator], [4, 4, 4, 0]);
  assert.deepEqual([b.mature, b.replied.numerator, b.effectiveWholesale.numerator, b.quoted.numerator], [3, 2, 2, 2]);
  assert.equal(b.pending, 1);
  assert.equal(b.unknown, 1);
  assert.ok(experiment.reasons.some((r) => r.includes('成熟客户')));
  assert.equal(experiment.attempts.filter((f) => f.customerId === ids[0]).length, 1);
  assert.equal(experiment.people.find((p) => p.customerId === ids[0])!.country, '日本');
  assert.ok(
    report.ranking
      .filter((r) => scripts.some((s) => s.id === r.id))
      .every((r) => r.suggestion === 'INSUFFICIENT' && r.probability === null),
  );
  assert.ok(report.matrix.every((g) => !g.recommended));
  const restricted = await outreachDashboard(sales, query, at(10));
  assert.ok(restricted.experiment!.people.every((p) => !ids.includes(p.customerId)));
  assert.ok(restricted.ranking.filter((r) => scripts.some((s) => s.id === r.id)).every((r) => r.sent === 0));
  await db.outreachTouch.updateMany({ where: { customerId: ids[0] }, data: { judgeStatus: 'REVIEW' } });
  assert.ok((await reviewList(admin, { customerId: ids[0] })).touches.length);
  await db.inboxBusinessPolicy.create({
    data: {
      key: policyKey,
      provider: 'legacy',
      accountId: businessId,
      brand: '隔离',
      alias: '首联号',
      mode: 'REVOKED',
      updatedBy: admin.id,
    },
  });
  const hidden = await outreachDashboard(admin, query, at(10));
  assert.ok(hidden.experiment!.people.every((p) => p.customerId !== ids[0]));
  assert.ok(hidden.experiment!.attempts.every((p) => p.customerId !== ids[0]));
  assert.equal((await reviewList(admin, { customerId: ids[0] })).touches.length, 0);
  const blockedTouch = await db.outreachTouch.findMany({ where: { customerId: ids[0] } });
  assert.equal(await reconcileOutreach(ids[0], at(10)), null);
  assert.deepEqual(await db.outreachTouch.findMany({ where: { customerId: ids[0] } }), blockedTouch);
  assert.deepEqual(await db.outreachExposure.findUniqueOrThrow({ where: { customerId: ids[0] } }), first);
});
