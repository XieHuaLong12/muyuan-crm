import { Prisma, type ExpenseEntry, type ExpensePlan } from '@prisma/client';
import { z } from 'zod';
import { adAccountKey, accountDay } from '@/lib/ad-account';
import { adDayCount, shiftAdDate } from '@/lib/ad-dates';
import { accountCoverage } from '@/lib/ad-quality';
import { requireAdmin, HttpError, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import { expenseKinds, expenseLabel, expensePageSize, expenseStatuses } from '@/lib/expense';
import { expenseDefaults } from './expense-write-service';
import { metricKey, readMediaFacts, type MediaFact } from './ad-spend-service';
import { adsAnalytics } from './identity-analytics-service';

const workspaceId = 'system';
const text = (n: number) => z.string().trim().max(n).default('');
const filters = z.object({
  month: z
    .string()
    .regex(/^20\d{2}-(0[1-9]|1[0-2])$/, '月份应为 YYYY-MM')
    .optional(),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^$|^[A-Z]{3}$/)
    .default(''),
  businessLine: text(80),
  project: text(100),
  category: text(64),
  customerId: text(191),
  adId: text(191),
  adAccountId: text(191).transform(adAccountKey),
  orderId: text(191),
  kind: z.enum(['', 'EXPENSE', 'MEDIA', 'ESTIMATE', 'REFUND', 'REVERSAL', 'TOPUP']).default(''),
  status: z.enum(['', 'CONFIRMED', 'PENDING', 'MATCHED', 'ARCHIVED', 'REVERSED', 'VERIFIED']).default(''),
  q: text(100),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  group: z.enum(['category', 'project', 'adId', 'customerId', 'businessLine', 'channel', 'adAccountId']).default('category'),
});
type Query = z.infer<typeof filters>;
const dec = (value: string | number = 0) => new Prisma.Decimal(value);
const values = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh'));
const positive = (v: Prisma.Decimal) => Prisma.Decimal.max(0, v);

function monthRange(month: string) {
  const from = month + '-01';
  const to = shiftAdDate(shiftAdDate(from, 31).slice(0, 7) + '-01', -1);
  return { from, to };
}

type Manual = ExpenseEntry & {
  matches: { amount: Prisma.Decimal; factKey: string; metricDate: Date }[];
  _count: { receipts: number };
};
function manualLine(row: Manual, byFact: Map<string, MediaFact>) {
  const matched = row.matches.reduce((sum, m) => sum.add(m.amount), dec());
  const changed = row.matches.some((m) => byFact.has(m.factKey) && !m.amount.eq(byFact.get(m.factKey)!.amount));
  const net = ['REFUND', 'REVERSAL'].includes(row.kind) ? row.amount.negated() : row.amount;
  const allocated = ['REFUND', 'REVERSAL'].includes(row.kind) ? row.allocated.negated() : row.allocated;
  const included = ['CONFIRMED', 'REVERSED'].includes(row.status) && !['TOPUP', 'ESTIMATE'].includes(row.kind);
  const expense = included ? net : dec();
  const pending = row.status === 'PENDING' ? positive(row.amount.sub(matched)) : dec();
  return {
    id: row.id,
    date: metricKey(row.occurredOn),
    kind: row.kind,
    version: row.version,
    status: row.status,
    category: row.category,
    amount: net.toFixed(2),
    currency: row.currency,
    project: row.project,
    businessLine: row.businessLine,
    adId: row.adId || '',
    adAccountId: row.adAccountId || '',
    customerId: row.customerId || '',
    orderId: row.orderId || '',
    channel: row.channel,
    allocated: included ? allocated.toFixed(2) : '0.00',
    note: row.note,
    source: row.source,
    matched: matched.toFixed(2),
    changed,
    receipts: row._count.receipts,
    planId: row.planId,
    refundOf: row.refundOf,
    reversalOf: row.reversalOf,
    estimate: pending.toFixed(2),
    expense: expense.toFixed(2),
    funds: row.kind === 'TOPUP' && row.status === 'CONFIRMED' ? net.toFixed(2) : '0.00',
    exchangeRate: row.exchangeRate?.toString() || '',
    exchangeSource: row.exchangeSource || '',
    exchangeCurrency: row.exchangeCurrency || '',
    exchangeOn: row.exchangeOn ? metricKey(row.exchangeOn) : '',
    converted: row.exchangeRate ? net.mul(row.exchangeRate).toFixed(2) : null,
  };
}
type Line = ReturnType<typeof manualLine>;
function mediaLine(fact: MediaFact): Line {
  return {
    id: fact.id,
    date: fact.date,
    kind: 'MEDIA',
    version: 0,
    status: 'VERIFIED',
    category: '投流',
    amount: fact.amount,
    currency: fact.currency,
    project: '',
    businessLine: '',
    adId: fact.adId,
    adAccountId: fact.adAccountId,
    customerId: '',
    orderId: '',
    channel: 'META',
    allocated: '0.00',
    note: '账户日广告消耗',
    source: 'META_AD',
    matched: '0.00',
    changed: false,
    receipts: 0,
    planId: null,
    refundOf: null,
    reversalOf: null,
    estimate: '0.00',
    expense: fact.amount,
    funds: '0.00',
    exchangeRate: '',
    exchangeSource: '',
    exchangeCurrency: '',
    exchangeOn: '',
    converted: null,
  };
}

function selected(line: Line, q: Query) {
  if (!q.status && line.status === 'ARCHIVED') return false;
  if (
    q.q &&
    ![
      line.note,
      line.category,
      line.project,
      line.businessLine,
      line.adAccountId,
      line.adId,
      line.customerId,
      line.orderId,
    ].some((value) => value.toLocaleLowerCase().includes(q.q.toLocaleLowerCase()))
  )
    return false;
  return (
    [
      'currency',
      'category',
      'businessLine',
      'project',
      'customerId',
      'adId',
      'adAccountId',
      'orderId',
      'kind',
      'status',
    ] as const
  ).every((key) => !q[key] || q[key] === line[key]);
}

function emptyTotal() {
  return {
    media: dec(),
    other: dec(),
    total: dec(),
    pending: dec(),
    funds: dec(),
    allocated: dec(),
    unallocated: dec(),
    refund: dec(),
  };
}
function summary(rows: Line[], group?: Query['group']) {
  const buckets = new Map<string, { currency: string; key: string; count: number; totals: ReturnType<typeof emptyTotal> }>();
  for (const row of rows) {
    const key = group ? row[group] || '未分类' : '';
    const id = JSON.stringify([row.currency, key]);
    let bucket = buckets.get(id);
    if (!bucket) {
      bucket = { currency: row.currency, key, count: 0, totals: emptyTotal() };
      buckets.set(id, bucket);
    }
    bucket.count++;
    const t = bucket.totals;
    const column = row.kind === 'MEDIA' ? 'media' : 'other';
    t[column] = t[column].add(row.expense);
    t.total = t.total.add(row.expense);
    t.pending = t.pending.add(row.estimate);
    t.funds = t.funds.add(row.funds);
    t.allocated = t.allocated.add(row.allocated);
    if (row.kind !== 'MEDIA') t.unallocated = t.unallocated.add(row.expense).sub(row.allocated);
    if (row.kind === 'REFUND' || row.kind === 'REVERSAL') t.refund = t.refund.sub(row.expense);
  }
  return [...buckets.values()]
    .map(({ totals: t, ...row }) => ({
      ...row,
      total: t.total.toFixed(2),
      media: t.media.toFixed(2),
      other: t.other.toFixed(2),
      pending: t.pending.toFixed(2),
      funds: t.funds.toFixed(2),
      allocated: t.allocated.toFixed(2),
      unallocated: t.unallocated.toFixed(2),
      refund: t.refund.toFixed(2),
    }))
    .sort((a, b) => a.currency.localeCompare(b.currency) || dec(b.total).cmp(a.total));
}

function planSummary(plan: ExpensePlan, month: string, today: string, lines: Line[]) {
  const { from, to } = monthRange(month),
    start = metricKey(plan.startsOn);
  const due = month + '-' + start.slice(-2) > to ? to : month + '-' + start.slice(-2);
  const paid = lines.find((l) => l.planId === plan.id);
  const spent = lines
    .filter(
      (l) =>
        l.currency === plan.currency &&
        (!plan.businessLine || l.businessLine === plan.businessLine) &&
        (!plan.category || l.category === plan.category),
    )
    .reduce((sum, line) => sum.add(line.expense), dec());
  const ratio = spent.mul(100).div(plan.amount);
  const current = plan.kind === 'SUBSCRIPTION' ? start <= to : start >= from && start <= to;
  const alert =
    plan.enabled &&
    current &&
    (plan.kind === 'SUBSCRIPTION' ? !paid && today >= shiftAdDate(due, -plan.reminderDays) : ratio.gte(plan.threshold));
  return {
    ...plan,
    startsOn: start,
    amount: plan.amount.toFixed(2),
    due,
    current,
    paid: paid?.status || null,
    alert,
    spent: spent.toFixed(2),
    percent: ratio.toFixed(1),
  };
}

async function monthLedger(input: unknown, user: Actor, now = new Date()) {
  requireAdmin(user);
  const q = filters.parse(input);
  const defaults = await expenseDefaults(user, now);
  const month = q.month || defaults.today.slice(0, 7);
  const { from, to } = monthRange(month);
  const [items, batch, plans, accounts, categoryOptions] = await Promise.all([
    db.expenseEntry.findMany({
      where: {
        workspaceId,
        occurredOn: { gte: new Date(from), lte: new Date(to) },
        ...(q.currency ? { currency: q.currency } : {}),
      },
      include: {
        matches: { where: { releasedAt: null }, select: { amount: true, factKey: true, metricDate: true } },
        _count: { select: { receipts: true } },
      },
      take: 50001,
      orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }],
    }),
    readMediaFacts({ from, to, currency: q.currency }, db, now),
    db.expensePlan.findMany({
      where: {
        workspaceId,
        ...(q.currency ? { currency: q.currency } : {}),
        ...(q.businessLine ? { businessLine: q.businessLine } : {}),
        OR: [
          { kind: 'SUBSCRIPTION', startsOn: { lte: new Date(to) } },
          { kind: 'BUDGET', startsOn: { gte: new Date(from), lte: new Date(to) } },
        ],
      },
      orderBy: [{ enabled: 'desc' }, { startsOn: 'asc' }],
    }),
    db.metaAdAccount.findMany({
      select: { externalId: true, name: true, currency: true, timezone: true },
      orderBy: [{ syncedAt: 'asc' }, { updatedAt: 'asc' }],
    }),
    db.expenseEntry.findMany({
      where: { workspaceId },
      select: { category: true },
      distinct: ['category'],
      orderBy: { category: 'asc' },
      take: 200,
    }),
  ]);
  if (items.length > 50000) throw new HttpError(400, '单月明细超过 5 万笔，请分币种筛选');
  const byFact = new Map(batch.facts.map((f) => [f.id, f]));
  const full = [...items.map((row) => manualLine(row, byFact)), ...batch.facts.map(mediaLine)];
  const lines = full.filter((row) => selected(row, q)).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  const aliasMap = new Map(
    accounts.map((row) => [adAccountKey(row.externalId), { ...row, externalId: adAccountKey(row.externalId) }]),
  );
  const accountIds = values([
    ...aliasMap.keys(),
    ...batch.scopedChecks.map((r) => adAccountKey(r.accountId)),
    ...batch.unique.map((r) => adAccountKey(r.accountId)),
  ]);
  const coverage = accountIds
    .filter((id) => !q.adAccountId || id === q.adAccountId)
    .map((id) => {
      const today = batch.today(id);
      const last = to >= today ? shiftAdDate(today, -1) : to;
      const days = last < from ? 0 : adDayCount(from, last);
      const attempts = batch.scopedChecks.filter((r) => adAccountKey(r.accountId) === id);
      const report = accountCoverage([id], attempts, from, days)[0];
      const issues = attempts
        .filter((r) => ['FAILED', 'PARTIAL'].includes(r.status))
        .map((r) => ({
          day: metricKey(r.metricDate),
          status: r.status,
          attempt: r.syncedAt.toISOString(),
          retainedAt: batch.retainedAt.get(accountDay(id, r.metricDate))?.toISOString() || null,
        }))
        .sort((a, b) => b.attempt.localeCompare(a.attempt));
      return { ...report, issues, timezone: aliasMap.get(id)?.timezone || '', last, open: to >= today };
    });
  const balances = summary(lines);
  const groupRows = summary(lines, q.group);
  const planRows = plans.map((plan) => planSummary(plan, month, defaults.today, full));
  return {
    query: { ...q, month },
    defaults: { ...defaults, from, to },
    accounts: accountIds.map((externalId) => aliasMap.get(externalId) ?? { externalId, name: '', currency: '', timezone: '' }),
    categories: values(categoryOptions.map((c) => c.category)),
    lines: values(full.map((r) => r.businessLine)),
    projects: values(full.map((r) => r.project)),
    balances,
    groups: groupRows,
    plans: planRows,
    coverage,
    total: lines.length,
    rows: lines,
    skippedMedia:
      batch.unique.filter(
        (m) => (!q.adAccountId || q.adAccountId === adAccountKey(m.accountId)) && (!q.adId || q.adId === m.adId),
      ).length -
      batch.facts.filter((f) => (!q.adAccountId || q.adAccountId === f.adAccountId) && (!q.adId || q.adId === f.adId)).length,
  };
}

export async function getExpenses(input: unknown, user: Actor, now = new Date()) {
  const ledger = await monthLedger(input, user, now);
  const { page } = ledger.query;
  return { ...ledger, rows: ledger.rows.slice((page - 1) * expensePageSize, page * expensePageSize) };
}
export type ExpenseReport = Awaited<ReturnType<typeof getExpenses>>;

/** 月账只对同范围已核实的投流和可归属的独立客户计算。其他业务费独立列出。 */
export async function expenseAcquisition(input: unknown, user: Actor, now = new Date()) {
  requireAdmin(user);
  const q = filters.parse(input);
  const unsupported = ['category', 'customerId', 'orderId', 'businessLine', 'project', 'q', 'kind', 'status'].some(
    (k) => q[k as keyof Query],
  );
  if (unsupported) throw new HttpError(400, '此筛选不对应平台花费粒度。计算获客成本请只保留月份、币种、账户和广告。');
  const ledger = await monthLedger(input, user, now);
  const from = ledger.defaults.from;
  const ended =
    ledger.coverage
      .map((c) => c.last)
      .filter(Boolean)
      .sort()[0] || shiftAdDate(ledger.defaults.today, -1);
  const to = ended < ledger.defaults.to ? ended : ledger.defaults.to;
  if (to < from) throw new HttpError(400, '该月还没有所有账户都已结束的自然日');
  const report = await adsAnalytics({ preset: 'custom', from, to, accountId: q.adAccountId, adId: q.adId }, user);
  const closed = ledger.rows.filter((r) => r.date <= to);
  const details = summary(closed).map((row) => {
    const ads = report.current.summaries.find((a) => a.currency === row.currency);
    const spend = dec(row.media);
    const other = closed
      .filter((r) => r.currency === row.currency && r.channel === 'META')
      .reduce((sum, r) => sum.add(r.allocated), dec());
    const customers = ads?.customers ?? 0;
    const reason = report.current.incomplete
      ? '存在未核实的账户日'
      : !ads || ads.verifiedSpend === null
        ? '没有可比的核实花费'
        : !dec(ads.verifiedSpend).eq(spend)
          ? '数据已变更，请重新核对'
          : !customers
            ? '没有可归因的独立客户'
            : '';
    return {
      currency: row.currency,
      media: row.media,
      acquisition: other.toFixed(2),
      otherChannels: dec(row.allocated).sub(other).toFixed(2),
      unallocated: row.unallocated,
      customers,
      reason,
      pure: reason ? null : spend.div(customers).toFixed(2),
      combined: reason ? null : spend.add(other).div(customers).toFixed(2),
    };
  });
  return {
    from,
    to,
    details,
    allocations: closed
      .filter((r) => !dec(r.allocated).isZero())
      .map((r) => ({
        id: r.id,
        date: r.date,
        category: r.category,
        currency: r.currency,
        allocated: r.allocated,
        channel: r.channel,
      })),
  };
}

export function csvExpenseField(value: string) {
  const safe = /^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/u.test(value) || /^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export async function expenseCsv(input: unknown, user: Actor) {
  const ledger = await monthLedger(input, user);
  const header = [
    '发生日',
    '原币',
    '金额',
    '类别',
    '性质',
    '状态',
    '计入费用',
    '待核对',
    '资金流',
    '业务线',
    '项目',
    '账户',
    '广告',
    '客户',
    '订单',
    '获客渠道',
    '获客分摊',
    '备注',
    '来源',
    '记录 ID',
    '汇率',
    '汇率来源',
    '换算币种',
    '换算金额',
  ];
  const lines = ledger.rows.map((row) => [
    row.date,
    row.currency,
    row.amount,
    row.category,
    expenseLabel(expenseKinds, row.kind),
    expenseLabel(expenseStatuses, row.status),
    row.expense,
    row.estimate,
    row.funds,
    row.businessLine,
    row.project,
    row.adAccountId,
    row.adId,
    row.customerId,
    row.orderId,
    row.channel,
    row.allocated,
    row.note,
    row.source,
    row.id,
    row.exchangeRate,
    row.exchangeSource,
    row.exchangeCurrency,
    row.converted || '',
  ]);
  const numeric = new Set([2, 6, 7, 8, 16, 20, 23]);
  const csv = [
    header.map(csvExpenseField).join(','),
    ...lines.map((line) =>
      line
        .map((field, index) => (numeric.has(index) && /^-?\d+(?:\.\d+)?$/.test(field) ? field : csvExpenseField(field)))
        .join(','),
    ),
  ];
  return { name: 'expenses-' + ledger.query.month + '.csv', text: '\ufeff' + csv.join('\r\n') + '\r\n' };
}

export async function expenseReferences(input: unknown, user: Actor) {
  requireAdmin(user);
  const query = z
    .object({ kind: z.enum(['adId', 'customerId', 'orderId']), q: z.string().trim().min(1).max(90), adAccountId: text(191) })
    .strict()
    .parse(input);
  const term = { contains: query.q };
  if (query.kind === 'customerId') {
    const results = await db.customer.findMany({
      where: { deletedAt: null, OR: [{ id: query.q }, { name: term }, { companyName: term }, { remarkName: term }] },
      select: { id: true, name: true, remarkName: true, companyName: true },
      orderBy: { updatedAt: 'desc' },
      take: 12,
    });
    return results.map((r) => ({ id: r.id, label: [r.remarkName || r.name, r.companyName].filter(Boolean).join(' · ') }));
  }
  if (query.kind === 'orderId') {
    const results = await db.order.findMany({
      where: { customer: { deletedAt: null }, OR: [{ orderNo: term }, { id: query.q }] },
      select: { id: true, orderNo: true, customer: { select: { name: true } } },
      orderBy: { orderDate: 'desc' },
      take: 12,
    });
    return results.map((r) => ({ id: r.id, label: r.orderNo + ' · ' + r.customer.name }));
  }
  const results = await db.adDimension.findMany({
    where: {
      OR: [{ adId: term }, { adName: term }],
      ...(query.adAccountId
        ? { accountId: { in: [adAccountKey(query.adAccountId), 'act_' + adAccountKey(query.adAccountId)] } }
        : {}),
    },
    select: { adId: true, adName: true, accountId: true },
    orderBy: { syncedAt: 'desc' },
    take: 12,
  });
  return results.map((r) => ({ id: r.adId, label: r.adName + ' · ' + r.adId + ' · ' + adAccountKey(r.accountId) }));
}
