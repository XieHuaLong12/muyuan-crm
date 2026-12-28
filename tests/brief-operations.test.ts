import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { HttpError } from '../lib/auth';
import { db } from '../lib/db';
import { localDate } from '../lib/time';
import { reportDetails, reportFacts } from '../services/admin-report-service';
import { deleteTestCustomers } from './identity-test-cleanup';

test('经营简报 · 隔离库按获客期核对首联、分级、承诺与跟进，任务变化使旧报告失效', async (t) => {
  const target = new URL(process.env.DATABASE_URL ?? 'mysql://invalid/invalid');
  assert.ok(
    target.protocol === 'mysql:' &&
      ['127.0.0.1', 'localhost', 'mysql'].includes(target.hostname) &&
      target.pathname.endsWith('_test'),
    '仅允许隔离测试库',
  );
  const admin = await db.user.findUniqueOrThrow({
    where: { email: 'admin@example.com' },
    select: { id: true, name: true, email: true, role: true },
  });
  const { timezone } = await db.setting.findUniqueOrThrow({
    where: { id: 'system' },
    select: { timezone: true },
  });
  const now = localDate('2027-02-02T10:00', timezone);
  t.mock.timers.enable({ apis: ['Date'], now: +now });
  const inquiryAt = localDate('2027-01-15T12:00', timezone);
  const dueDate = localDate('2027-01-17T12:00', timezone);
  const query = { range: 'custom', startDate: '2027-01-15', endDate: '2027-01-15' };
  const ids = Array.from({ length: 4 }, () => 'brief-test-' + randomUUID());
  const [open, completed, deleted, unrelated] = ids;
  const base = { ownerId: admin.id, inquiryAt, firstContactDueAt: dueDate, leadGrade: 'A' };
  await db.customer.createMany({
    data: [
      { ...base, id: open, name: open, isQualified: true },
      { ...base, id: completed, name: completed, firstContactAt: inquiryAt, leadGrade: 'C' },
      { ...base, id: deleted, name: deleted, deletedAt: dueDate },
      { ...base, id: unrelated, name: unrelated, inquiryAt: dueDate },
    ],
  });
  t.after(async () => {
    await deleteTestCustomers({ where: { id: { in: ids } } });
    await db.$disconnect();
  });
  const task = {
    customerId: open,
    source: 'PROMISE',
    type: 'FOLLOW_UP',
    title: 'test',
    description: '',
    status: 'TODO',
    createdBy: admin.id,
    dueDate,
  };
  await db.task.createMany({
    data: [
      task,
      { ...task, source: 'MANUAL' },
      { ...task, customerId: completed, status: 'DONE' },
      { ...task, customerId: completed, deletedAt: dueDate },
      { ...task, customerId: completed, dueDate: new Date(+now + 3600_000) },
      { ...task, customerId: deleted },
      { ...task, customerId: unrelated },
    ],
  });
  const first = await reportFacts(admin, query);
  const reference = { reportId: first.id, query: first.query };
  const details = (await reportDetails(admin, reference)).current;
  for (const group of ['highGrade', 'overdue', 'promises', 'firstContact', 'unquoted'] as const) {
    assert.deepEqual(
      details.operations[group]?.filter((id) => ids.includes(id)),
      [open],
      group,
    );
    assert.ok(
      first.evidence.some((e) => e.group === group || (group === 'overdue' && e.group === 'promises')),
    );
  }
  assert.doesNotMatch(JSON.stringify(first), /brief-test-/);
  await db.task.updateMany({ where: { customerId: open }, data: { status: 'DONE', completedAt: now } });
  await assert.rejects(reportDetails(admin, reference), (e) => e instanceof HttpError && e.status === 409);
  const latest = await reportFacts(admin, query);
  assert.notEqual(first.dataVersion, latest.dataVersion);
  const next = (await reportDetails(admin, { reportId: latest.id, query: latest.query })).current.operations;
  assert.equal(next.overdue?.includes(open), false);
  assert.equal(next.promises?.includes(open), false);
});
