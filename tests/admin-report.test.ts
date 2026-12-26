import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test, { type TestContext } from 'node:test';
import type { Prisma } from '@prisma/client';
import { NextRequest } from 'next/server';
import { GET as legacy } from '../app/api/bos/cockpit/route';
import { GET, POST } from '../app/api/bos/report/route';
import { POST as generate } from '../app/api/bos/report/generate/route';
import { GET as morning } from '../app/api/bos/report/morning/route';
import { HttpError, token, type Actor } from '../lib/auth';
import { db } from '../lib/db';
import { localDate } from '../lib/time';
import { metricIds } from '../lib/report-values';
import {
  adminReport,
  morningReport,
  refreshAdminReports,
  reportDetails,
  reportFacts,
  reportForQuestion,
  resolveReport,
  type AdminReport,
  type ReportSide,
} from '../services/admin-report-service';
import { deleteTestCustomers } from './identity-test-cleanup';

const origin = 'https://crm.example.test';
const url = origin + '/api/bos/report';
const get = (query = '') => GET(new Request(url + '?' + query));
const post = (body: unknown = {}) =>
  new Request(url, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const requests = [() => get(), () => POST(post()), () => generate(post()), () => morning()];
const reference = ({ id, query }: AdminReport) => ({ reportId: id, query });
const denied = (error: unknown) => error instanceof HttpError && error.status === 403;

function isolated() {
  const location = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  assert.ok(
    location.protocol === 'mysql:' &&
      ['127.0.0.1', 'localhost', 'mysql'].includes(location.hostname) &&
      location.pathname.endsWith('_test'),
    '仅允许本机或 CI 测试数据库',
  );
}

function requestContext(t: TestContext) {
  let session = '';
  t.mock.method(createRequire(import.meta.url)('next/headers'), 'cookies', async () => ({
    get: () => ({ value: session }),
  }));
  const external = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('报告验收禁止外部请求');
  });
  t.after(() => assert.equal(external.mock.callCount(), 0));
  return (user: { id: string; sessionVersion: number }) => {
    session = token(user.id, user.sessionVersion);
  };
}

async function setup(t: TestContext) {
  isolated();
  const login = requestContext(t);
  for (const [key, value] of Object.entries({ AUTH_SECRET: randomUUID(), CRM_BLOCK_EXTERNAL: '1' })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const select = { id: true, name: true, email: true, role: true, sessionVersion: true };
  const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@example.com' }, select });
  const sales = await db.user.findUniqueOrThrow({ where: { email: 'sales@example.com' }, select });
  const { timezone } = await db.setting.findUniqueOrThrow({
    where: { id: 'system' },
    select: { timezone: true },
  });
  const now = localDate('2026-12-26T16:30', timezone);
  t.mock.timers.enable({ apis: ['Date'], now: +now });
  login(admin);
  return { admin, sales, login, timezone, now };
}

async function read(query = ''): Promise<AdminReport> {
  const res = await get(query);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.equal(res.headers.get('vary'), 'Cookie');
  return (await res.json()).data;
}

test('R01 · 离线校验未登录请求及销售角色在任何报告查询前被拒绝', async (t) => {
  requestContext(t);
  for (const call of requests) {
    const res = await call();
    assert.equal(res.status, 401);
    assert.match(res.headers.get('cache-control') || '', /private, no-store/);
    assert.equal((await res.json()).data, undefined);
  }
  const actor: Actor = { id: 's', role: 'SALES', name: '销售', email: 'sales@example.test' };
  for (const query of [adminReport, reportFacts, reportDetails, reportForQuestion, resolveReport]) {
    await assert.rejects(query(actor, {}), denied);
  }
  await assert.rejects(morningReport(actor), denied);
});

test('R01/R10 · 切换至销售会话即失去报告访问权，原驾驶舱保留本人视角，今日晨报独立', async (t) => {
  const { sales, login } = await setup(t);
  const report = await read('range=lastWeek');
  const ref = reference(report);
  assert.equal((await POST(post(ref))).status, 200);
  const brief = await morning();
  assert.equal(brief.status, 200);
  assert.equal((await brief.json()).data.facts.date, report.today);
  const old = () => legacy(new NextRequest(origin + '/api/bos/cockpit?range=year'));
  const team = (await (await old()).json()).data;
  assert.equal(team.scope, '团队');
  assert.equal(team.selected.range, 'year');
  login(sales);
  for (const call of [...requests, () => POST(post(ref)), () => generate(post(ref))]) {
    const res = await call();
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.data, undefined);
    assert.ok(!JSON.stringify(body).includes(report.id));
  }
  const own = (await (await old()).json()).data;
  assert.equal(own.scope, '个人');
  assert.equal(own.kpis.grossProfit, null);
  assert.equal(own.selected.range, 'year');
});

test('R03 · 跨分钟追问沿用页面的本期与对比期截止时刻，未来时间和跨日引用均拒绝', async (t) => {
  const { admin, now } = await setup(t);
  const report = await read();
  t.mock.timers.tick(62000);
  const asked = await reportForQuestion(admin, reference(report), report.asOf);
  assert.deepEqual(asked.facts.period, report.period);
  assert.deepEqual(asked.facts.comparison, report.comparison);
  assert.equal(asked.facts.asOf, report.asOf);
  for (const delta of [-86400000, 3600000])
    await assert.rejects(
      reportForQuestion(admin, reference(report), new Date(+now + delta).toISOString()),
      (e: unknown) => e instanceof HttpError && e.status === 409,
    );
});

function checkSide(side: ReportSide, start: string, end: string) {
  assert.deepEqual([side.startKey, side.endKey], [start, end]);
  assert.deepEqual(Object.keys(side.values).sort(), [...metricIds].sort());
  assert.ok(side.funnel && side.actual && side.demand && side.ads);
  assert.equal(side.values.amount, side.actual.amount);
  assert.equal(side.values.customers, side.actual.customers);
  assert.equal(side.values.qualified, side.funnel.qualified);
  assert.equal(side.values.leads, side.funnel.leads);
  assert.equal(side.values.cost, side.ads.cost);
  assert.equal(side.values.spend, side.ads.spend);
  assert.equal(
    side.markets.country.reduce((n, row) => n + row.count, 0),
    side.values.qualified,
  );
  assert.equal(
    side.trend.reduce((n, row) => n + (row.values.leads ?? 0), 0),
    side.values.leads,
  );
  assert.equal(
    side.trend.reduce((n, row) => n + (row.values.qualified ?? 0), 0),
    side.values.qualified,
  );
  assert.equal(side.trend[0].from, side.from);
  assert.equal(side.trend.at(-1)?.to, side.to);
  for (const [index, row] of side.trend.entries()) {
    if (index > 0) assert.equal(side.trend[index - 1].to, row.from);
    assert.ok(row.from < row.to);
  }
}

test('R03/R07 · 冻结至业务区 2026-12-26 16:30，六种日期经同一 GET 返回对齐数据，读取不生成 AI', async (t) => {
  const { admin, timezone, now } = await setup(t);
  const cases = [
    ['month', '2026-12-01', '2026-12-26', '2026-11-01', '2026-11-26', 'day', 26],
    ['yesterday', '2026-12-25', '2026-12-25', '2026-12-24', '2026-12-24', 'hour', 24],
    ['lastWeek', '2026-12-14', '2026-12-20', '2026-12-07', '2026-12-13', 'day', 7],
    ['lastMonth', '2026-11-01', '2026-11-30', '2026-10-01', '2026-10-31', 'day', 30],
    ['rollingYear', '2025-12-26', '2026-12-25', '2024-12-26', '2025-12-25', 'month', 13],
    ['custom', '2026-11-27', '2026-12-04', '2026-11-19', '2026-11-26', 'day', 8],
  ] as const;
  const activity = () => Promise.all([db.aiUsageLog.count(), db.dailyAdInsight.count()]);
  const before = await activity();
  const ids = new Set<string>();
  for (const [range, start, end, from, to, grain, count] of cases) {
    const query =
      range === 'month'
        ? ''
        : range === 'custom'
          ? 'range=custom&startDate=' + start + '&endDate=' + end
          : 'range=' + range;
    const report = await read(query);
    assert.equal(report.viewerId, admin.id);
    assert.equal(report.query.range, range);
    assert.equal(report.asOf, now.toISOString());
    assert.equal(report.timezone, timezone);
    assert.equal(report.grain, grain);
    assert.equal(report.current.trend.length, count);
    assert.equal(report.period.start, start + ' 00:00');
    assert.equal(report.comparison.start, from + ' 00:00');
    const stop = range === 'month' ? ' 16:30' : ' 24:00';
    assert.equal(report.period.end, end + stop);
    assert.equal(report.comparison.end, to + stop);
    checkSide(report.current, start, end);
    checkSide(report.previous, from, to);
    assert.ok(report.evidence.some((e) => e.id === 'sales'));
    assert.equal(report.ai.status, 'blocked');
    assert.equal(report.ai.reportId, report.id);
    assert.equal(report.ai.canGenerate, false);
    assert.ok(!('people' in report.current || 'deals' in report.current));
    if (range === 'rollingYear') {
      assert.match(report.current.trend[0].label, /\*/);
      assert.match(report.current.trend.at(-1)!.label, /\*/);
    }
    ids.add(report.id);
  }
  assert.equal(ids.size, cases.length);
  const year = await read('range=year');
  assert.equal(year.current.startKey, '2026-01-01');
  assert.ok(!ids.has(year.id));
  assert.deepEqual(await activity(), before);
});

test('R07 · 同份报告重复读取稳定，迟到成交、改价、取消、有效性变动和跨日使旧快照失效', async (t) => {
  const { admin, timezone } = await setup(t);
  const customerId = 'report-' + randomUUID();
  const day = (key: string) => localDate(key + 'T12:00', timezone);
  const query = 'range=custom&startDate=2008-02-27&endDate=2008-02-29&view=cohort&currency=CNY';
  await db.customer.create({
    data: {
      id: customerId,
      name: customerId,
      ownerId: admin.id,
      country: '日本',
      inquiryAt: day('2008-02-28'),
      isQualified: true,
    },
  });
  t.after(async () => {
    await deleteTestCustomers({ where: { id: customerId } });
  });
  const before = await read(query);
  const repeated = await read(query);
  assert.notEqual(before.requestId, repeated.requestId);
  assert.equal(before.id, repeated.id);
  assert.equal(before.dataVersion, repeated.dataVersion);
  const updated = async (prior: AdminReport) => {
    const current = await read(query);
    assert.notEqual(current.id, prior.id);
    assert.notEqual(current.dataVersion, prior.dataVersion);
    assert.equal((await POST(post(reference(prior)))).status, 409);
    return current;
  };
  const deal = await db.deal.create({
    data: {
      customerId,
      dealDate: day('2008-03-02'),
      dealAmount: 100,
      productCost: 1,
      grossProfit: 99,
      grossMargin: 0.99,
    },
  });
  const late = await updated(before);
  assert.deepEqual(late.current.actual, before.current.actual);
  assert.equal(late.current.values.amount, (before.current.values.amount ?? 0) + 100);
  assert.equal(late.current.cohort!.after.amount, (before.current.cohort!.after.amount ?? 0) + 100);
  assert.equal(late.current.trend[1].values.amount, (before.current.trend[1].values.amount ?? 0) + 100);
  const detail = await reportDetails(admin, reference(late));
  const row = detail.current.deals.find((d) => d.id === deal.id);
  assert.ok(row?.cohort && row.after && !row.actual);
  await db.deal.update({ where: { id: deal.id }, data: { dealAmount: 125 } });
  const changed = await updated(late);
  assert.equal(changed.current.values.customers, late.current.values.customers);
  assert.equal(changed.current.values.amount, late.current.values.amount! + 25);
  await db.order.create({
    data: {
      customerId,
      dealId: deal.id,
      orderNo: randomUUID(),
      status: 'CANCELLED',
      amountRMB: 125,
      notes: '',
      createdBy: admin.id,
    },
  });
  const cancelled = await updated(changed);
  assert.equal(cancelled.current.values.amount, before.current.values.amount);
  await db.customer.update({ where: { id: customerId }, data: { isQualified: false } });
  const revised = await updated(cancelled);
  assert.equal(revised.current.values.qualified, cancelled.current.values.qualified! - 1);
  t.mock.timers.setTime(+localDate('2026-12-27T00:01', timezone));
  const tomorrow = await read(query);
  assert.deepEqual(tomorrow.period, revised.period);
  assert.notEqual(tomorrow.id, revised.id);
  assert.equal((await POST(post(reference(revised)))).status, 409);
});

test('R07/R10 · 每日刷新优先本月和昨天，单次写入失败可恢复，重跑不重复写入或调用模型', async (t) => {
  const { now } = await setup(t);
  const count = await db.user.count({ where: { role: 'ADMIN', isActive: true } });
  assert.ok(count > 0);
  const usage = await db.aiUsageLog.count();
  const prefix = 'qa-' + randomUUID() + ':';
  const where = { reportKey: { startsWith: prefix } };
  const table = db.dailyAdInsight;
  const { findUnique, upsert } = table;
  const attempts: string[] = [];
  // Namespace only this invocation's keys, preserving real read, upsert and uniqueness semantics.
  // No preexisting morning brief, report or model receipt can be overwritten or removed.
  t.after(async () => {
    table.findUnique = findUnique;
    table.upsert = upsert;
    await table.deleteMany({ where });
  });
  const key = (raw?: string) => {
    assert.ok(raw?.startsWith('cockpit:daily:'));
    return prefix + raw;
  };
  table.findUnique = new Proxy(findUnique, {
    apply(target, self, [args]: [Prisma.DailyAdInsightFindUniqueArgs]) {
      return Reflect.apply(target, self, [{ ...args, where: { reportKey: key(args.where.reportKey) } }]);
    },
  });
  table.upsert = new Proxy(upsert, {
    apply(target, self, [args]: [Prisma.DailyAdInsightUpsertArgs]) {
      const reportKey = key(args.where.reportKey);
      assert.equal(args.create.reportKey, args.where.reportKey);
      attempts.push((args.create.evidence as { range: string }).range);
      if (attempts.length === 1) throw new Error('隔离测试指定第一次写入失败');
      return Reflect.apply(target, self, [
        { ...args, where: { reportKey }, create: { ...args.create, reportKey } },
      ]);
    },
  });
  const ranges = ['month', 'yesterday', 'lastWeek', 'lastMonth', 'rollingYear'];
  const expected = ranges.flatMap((range) => Array<string>(count).fill(range));
  const date = '2026-12-26';
  assert.deepEqual(await refreshAdminReports(now), { date, refreshed: expected.length - 1, failed: 1 });
  assert.deepEqual(attempts, expected);
  assert.equal(await table.count({ where }), expected.length - 1);
  assert.deepEqual(await refreshAdminReports(now), { date, refreshed: 1, failed: 0 });
  assert.deepEqual(await refreshAdminReports(now), { date, refreshed: 0, failed: 0 });
  assert.deepEqual(attempts, [...expected, 'month']);
  const rows = await table.findMany({ where });
  assert.equal(rows.length, expected.length);
  for (const row of rows) {
    assert.equal(row.model, 'rules');
    assert.equal(row.reportDate.toISOString().slice(0, 10), date);
    assert.doesNotMatch(JSON.stringify(row.evidence), /"people"|"deals"|"customerId"|@example/);
  }
  assert.equal(await db.aiUsageLog.count(), usage);
});
