import { createHash } from 'node:crypto';
import { Prisma, type ExpenseEntry, type ExpensePlan } from '@prisma/client';
import { z } from 'zod';
import { HttpError, requireAdmin, scope, type Actor } from '@/lib/auth';
import { adAccountKey, adAccountAliases } from '@/lib/ad-account';
import { adDate, adDayCount } from '@/lib/ad-dates';
import { dayKey } from '@/lib/time';
import { retryTransaction } from '@/lib/transaction-retry';
import { db } from '@/lib/db';
import { expenseReceiptSize } from '@/lib/expense';
import { metricKey, readMediaFacts, type MediaFact } from './ad-spend-service';

type Tx = Prisma.TransactionClient;
const workspaceId = 'system';
export const expenseId = z.string().trim().min(1).max(191);
const requestId = z.string().regex(/^[A-Za-z0-9_.:-]{8,100}$/, '请重新载入后重试');
const version = z.coerce.number().int().positive();
const currency = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, '请填写三位币种代码');
const numberString = z.union([z.string().trim(), z.number().finite().transform(String)]);
const money = numberString.pipe(z.string().regex(/^\d{1,12}(?:\.\d{1,2})?$/, '金额最多两位小数'));
const positive = money.refine((v) => new Prisma.Decimal(v).isPositive() && !new Prisma.Decimal(v).isZero(), '金额必须大于零');
const optionalText = (length: number) => z.string().trim().max(length).optional().default('');
const empty = (v: unknown) => (v === '' || v === null ? undefined : v);
const optionalId = z.preprocess(empty, expenseId.optional());
const dateField = z.preprocess(empty, adDate.optional());
const kind = z.enum(['EXPENSE', 'ESTIMATE', 'TOPUP', 'REFUND']).default('EXPENSE');
const entryInput = z
  .object({
    amount: positive,
    category: z.string().trim().min(1, '请选择分类').max(64),
    kind,
    occurredOn: dateField,
    currency: z.preprocess(empty, currency.optional()),
    businessLine: optionalText(80),
    project: optionalText(100),
    note: optionalText(2000),
    adAccountId: optionalId,
    adId: optionalId,
    customerId: optionalId,
    orderId: optionalId,
    refundOf: optionalId,
    channel: optionalText(40),
    allocated: z.preprocess(empty, money.optional().default('0')),
    exchangeRate: z.preprocess(
      empty,
      numberString.pipe(z.string().regex(/^\d{1,10}(?:\.\d{1,8})?$/, '汇率最多八位小数')).optional(),
    ),
    exchangeOn: dateField,
    exchangeCurrency: z.preprocess(empty, currency.optional()),
    exchangeSource: optionalText(120),
  })
  .strict();
const createInput = entryInput.extend({ requestId });
const editInput = z.discriminatedUnion('op', [
  z.object({ requestId, version, op: z.literal('UPDATE'), values: entryInput, reason: optionalText(255) }).strict(),
  z
    .object({
      requestId,
      version,
      op: z.literal('REVERSE'),
      reason: z.string().trim().min(1, '请填写冲销原因').max(255),
      occurredOn: dateField,
    })
    .strict(),
  ...(['ARCHIVE', 'RESTORE', 'UNMATCH'] as const).map((op) =>
    z.object({ requestId, version, op: z.literal(op), reason: z.string().trim().min(1, '请填写操作原因').max(255) }).strict(),
  ),
]);
const planInput = z
  .object({
    requestId,
    id: optionalId,
    version: version.optional(),
    title: z.string().trim().min(1).max(100),
    amount: positive,
    kind: z.enum(['BUDGET', 'SUBSCRIPTION']),
    businessLine: optionalText(80),
    category: optionalText(64),
    startsOn: adDate,
    currency,
    threshold: z.coerce.number().int().min(1).max(100).default(80),
    reminderDays: z.coerce.number().int().min(0).max(31).default(7),
    enabled: z.boolean().default(true),
  })
  .strict();
const confirmPlanInput = z
  .object({ requestId, planId: expenseId, version, month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), occurredOn: adDate })
  .strict();
const matchBase = z.object({
  expenseId,
  version,
  from: dateField,
  to: dateField,
  factKeys: z
    .array(z.string().regex(/^[a-z0-9]{64}$/))
    .max(2000)
    .optional(),
});
const matchInput = z.discriminatedUnion('op', [
  matchBase.extend({ op: z.literal('PREVIEW') }).strict(),
  matchBase.extend({ op: z.literal('CONFIRM'), requestId, token: z.string().length(64), reason: optionalText(255) }).strict(),
]);
const uploadInput = z.object({ requestId, version }).strict();

export async function expenseDefaults(user: Actor, now = new Date()) {
  requireAdmin(user);
  const [settings, recent] = await Promise.all([
    db.setting.findUnique({ where: { id: workspaceId }, select: { timezone: true, currency: true } }),
    db.expenseEntry.findFirst({
      where: { workspaceId, actorId: user.id, status: 'CONFIRMED' },
      select: { currency: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
  ]);
  const timezone = settings?.timezone || 'Asia/Shanghai';
  return { timezone, today: dayKey(now, timezone), currency: recent?.currency || settings?.currency || 'CNY' };
}

const date = (value: string) => new Date(value + 'T00:00:00.000Z');
const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const decimal = (v: string | number) => new Prisma.Decimal(v);
const snapshot = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
const conflict = () => new HttpError(409, '记录已变更，请重新载入核对后再保存。输入内容已保留。');
type Result = { id: string; version: number; resource: string; linkedId?: string };
type Write = {
  entry?: ExpenseEntry;
  plan?: ExpensePlan;
  before?: unknown;
  reason?: string;
  detail?: unknown;
  linkedId?: string;
};
async function operation(user: Actor, key: string, op: string, payload: unknown, write: (tx: Tx) => Promise<Write>) {
  requireAdmin(user);
  const digest = hash({ op, payload });
  const actorId = user.id;
  const where = { workspaceId_actorId_requestId: { workspaceId, actorId, requestId: key } };
  const replay = async (tx: Pick<Tx, 'expenseChange'>) => {
    const previous = await tx.expenseChange.findUnique({ where, select: { digest: true, after: true } });
    if (!previous) return null;
    if (previous.digest !== digest) throw new HttpError(409, '操作编号已用于不同内容，请先核对保存结果');
    return (previous.after as { result: Result }).result;
  };
  try {
    return await retryTransaction(() =>
      db.$transaction(
        async (tx) => {
          const known = await replay(tx);
          if (known) return known;
          const r = await write(tx);
          const row = r.entry || r.plan!;
          const result: Result = {
            id: row.id,
            version: row.version,
            resource: r.entry ? 'expense' : 'plan',
            ...(r.linkedId ? { linkedId: r.linkedId } : {}),
          };
          await tx.expenseChange.create({
            data: {
              workspaceId,
              actorId,
              requestId: key,
              digest,
              operation: op,
              expenseId: r.entry?.id,
              planId: r.plan?.id,
              reason: r.reason || '',
              before: r.before ? snapshot(r.before) : undefined,
              after: snapshot({ result, row, detail: r.detail }),
            },
          });
          return result;
        },
        { timeout: 20000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      ),
    );
  } catch (error) {
    const duplicate = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
    if (duplicate || (error instanceof HttpError && error.status === 409)) {
      const previous = await replay(db);
      if (previous) return previous;
      if (duplicate) throw new HttpError(409, '此笔记录或广告消耗已登记，请刷新明细核对');
    }
    throw error;
  }
}

async function lockEntry(tx: Tx, id: string, v?: number) {
  await tx.$queryRaw`SELECT id FROM ExpenseEntry WHERE id=${id} AND workspaceId=${workspaceId} FOR UPDATE`;
  const row = await tx.expenseEntry.findFirst({ where: { workspaceId, id } });
  if (!row) throw new HttpError(404, '未找到费用记录');
  if (v !== undefined && row.version !== v) throw conflict();
  return row;
}

async function mutate(tx: Tx, entry: ExpenseEntry, fields: Prisma.ExpenseEntryUpdateManyMutationInput) {
  const write = await tx.expenseEntry.updateMany({
    where: { workspaceId, id: entry.id, version: entry.version },
    data: { ...fields, version: { increment: 1 } },
  });
  if (write.count !== 1) throw conflict();
  return tx.expenseEntry.findUniqueOrThrow({ where: { id: entry.id } });
}

async function validatedEntry(
  tx: Tx,
  input: z.infer<typeof entryInput>,
  user: Actor,
  defaults: { currency: string; today: string },
) {
  const { amount, category, project, businessLine, note, adId, orderId, channel, refundOf } = input;
  const occurredOn = date(input.occurredOn || defaults.today);
  const code = input.currency || defaults.currency;
  const kind = category === '投流' && input.kind === 'EXPENSE' ? 'ESTIMATE' : input.kind;
  const sum = decimal(amount);
  let adAccountId = input.adAccountId ? adAccountKey(input.adAccountId) : undefined;
  let customerId = input.customerId;
  if (kind === 'ESTIMATE' && category !== '投流') throw new HttpError(400, '投流暂估请使用投流分类');
  if (input.refundOf && kind !== 'REFUND') throw new HttpError(400, '只有退款可以关联原费用');
  if (orderId) {
    const order = await tx.order.findFirst({ where: { id: orderId, customer: scope(user) }, select: { customerId: true } });
    if (!order || (customerId && customerId !== order.customerId)) throw new HttpError(404, '订单与客户关系无法核对');
    customerId = order.customerId;
  }
  if (customerId && !(await tx.customer.findFirst({ where: { id: customerId, ...scope(user) }, select: { id: true } })))
    throw new HttpError(404, '找不到可访问的客户');
  if (adId) {
    const matches = await tx.adDimension.findMany({
      where: { adId, ...(adAccountId ? { accountId: { in: adAccountAliases(adAccountId) } } : {}) },
      select: { accountId: true },
    });
    const keys = [...new Set(matches.map((row) => adAccountKey(row.accountId)))];
    if (keys.length !== 1) throw new HttpError(400, '广告尚未同步或对应多个账户，请核对广告目录及账户');
    adAccountId = keys[0];
  }
  if (adAccountId && !adId) {
    const ids = { in: adAccountAliases(adAccountId) };
    const known =
      (await tx.metaAdAccount.findFirst({ where: { externalId: ids }, select: { id: true } })) ??
      (await tx.adDailyMetric.findFirst({ where: { accountId: ids }, select: { id: true } }));
    if (!known) throw new HttpError(400, '广告账户尚未同步，请先核对账户');
  }
  let allocated = decimal(input.allocated);
  if (allocated.gt(sum) || (allocated.gt(0) && (!channel || !['EXPENSE', 'REFUND'].includes(kind))))
    throw new HttpError(400, '只有已指定渠道的业务费用或退款可分摊，分摊不得高于金额');
  if (allocated.gt(0) && adAccountId && channel !== 'META') throw new HttpError(400, '已关联 Meta 广告的获客分摊请选择 Meta');
  if (input.exchangeRate || input.exchangeCurrency || input.exchangeSource || input.exchangeOn) {
    if (
      !input.exchangeRate ||
      decimal(input.exchangeRate).lte(0) ||
      !input.exchangeCurrency ||
      input.exchangeCurrency === code ||
      !input.exchangeSource ||
      input.exchangeOn !== metricKey(occurredOn)
    )
      throw new HttpError(400, '请确认发生日、正汇率、不同的目标币种和汇率来源');
  }
  let allocationChannel = channel;
  if (refundOf) {
    const original = await lockEntry(tx, refundOf);
    if (
      original.kind !== 'EXPENSE' ||
      original.status !== 'CONFIRMED' ||
      original.currency !== code ||
      occurredOn < original.occurredOn
    )
      throw new HttpError(400, '退款只可关联同币种、未冲销且发生日期不晚于退款的原费用');
    const previous = await tx.expenseEntry.aggregate({
      where: { workspaceId, refundOf, status: 'CONFIRMED' },
      _sum: { amount: true, allocated: true },
    });
    const prior = previous._sum.amount ?? decimal(0);
    if (sum.add(prior).gt(original.amount)) throw new HttpError(409, '累计退款不能超过原费用');
    const cumulative = original.allocated.mul(sum.add(prior)).div(original.amount).toDecimalPlaces(2);
    allocated = cumulative.sub(previous._sum.allocated ?? 0);
    allocationChannel = original.channel;
    if (
      category !== original.category ||
      project !== original.project ||
      businessLine !== original.businessLine ||
      (customerId || null) !== original.customerId ||
      (adAccountId || null) !== original.adAccountId ||
      (adId || null) !== original.adId ||
      (orderId || null) !== original.orderId
    )
      throw new HttpError(400, '关联退款应沿用原费用的分类、项目、业务线及归属');
    // 使并发退款和冲销发生版本冲突，同时保留原费用的变更记录。
    await mutate(tx, original, {});
  }
  return {
    occurredOn,
    currency: code,
    amount: sum,
    category,
    kind,
    project,
    businessLine,
    note,
    adAccountId: adAccountId || null,
    adId: adId || null,
    orderId: orderId || null,
    customerId: customerId || null,
    refundOf: refundOf || null,
    channel: allocationChannel,
    allocated,
    status: kind === 'ESTIMATE' ? 'PENDING' : 'CONFIRMED',
    exchangeRate: input.exchangeRate ? decimal(input.exchangeRate) : null,
    exchangeOn: input.exchangeOn ? date(input.exchangeOn) : null,
    exchangeCurrency: input.exchangeCurrency || null,
    exchangeSource: input.exchangeSource || null,
  };
}

export async function createExpense(input: unknown, user: Actor) {
  requireAdmin(user);
  const v = createInput.parse(input);
  const defaults = await expenseDefaults(user);
  return operation(user, v.requestId, v.kind === 'REFUND' ? 'REFUND' : 'CREATE', v, async (tx) => {
    const data = await validatedEntry(tx, v, user, defaults);
    const entry = await tx.expenseEntry.create({
      data: { ...data, workspaceId, actorId: user.id, externalKey: hash([user.id, v.requestId]) },
    });
    return { entry };
  });
}

export async function editExpense(rawId: unknown, input: unknown, user: Actor) {
  requireAdmin(user);
  const id = expenseId.parse(rawId);
  const v = editInput.parse(input);
  const defaults = v.op === 'REVERSE' && !v.occurredOn ? await expenseDefaults(user) : null;
  return operation(user, v.requestId, v.op, { id, ...v }, async (tx) => {
    const old = await lockEntry(tx, id, v.version);
    if (v.op === 'UNMATCH') {
      if (!['PENDING', 'MATCHED'].includes(old.status)) throw conflict();
      const result = await tx.expenseMatch.updateMany({
        where: { expenseId: id, releasedAt: null },
        data: { releasedAt: new Date(), activeKey: null },
      });
      if (!result.count) throw new HttpError(409, '这笔费用尚未核销');
      return {
        entry: await mutate(tx, old, { status: 'PENDING' }),
        before: old,
        reason: v.reason,
        detail: { released: result.count },
      };
    }
    if (['MATCHED', 'REVERSED'].includes(old.status) || old.kind === 'REVERSAL')
      throw new HttpError(409, '核销或冲销后不可直接修改');
    if (await tx.expenseMatch.count({ where: { expenseId: id, releasedAt: null } }))
      throw new HttpError(409, '请先撤销已有核销再操作');
    if (await tx.expenseEntry.count({ where: { workspaceId, refundOf: id, status: 'CONFIRMED' } }))
      throw new HttpError(409, '已有退款，请先核对退款记录');
    if (v.op === 'RESTORE') {
      if (old.status !== 'ARCHIVED' || old.refundOf) throw new HttpError(409, '此记录不能直接恢复，请重新核实原费用');
      return {
        entry: await mutate(tx, old, { status: old.kind === 'ESTIMATE' ? 'PENDING' : 'CONFIRMED' }),
        before: old,
        reason: v.reason,
      };
    }
    if (old.status === 'ARCHIVED') throw conflict();
    if (v.op === 'ARCHIVE') {
      if (old.planId) throw new HttpError(409, '确认的固定费用请使用冲销');
      return { entry: await mutate(tx, old, { status: 'ARCHIVED' }), before: old, reason: v.reason };
    }
    if (v.op === 'REVERSE') {
      if (old.kind !== 'EXPENSE' || old.status !== 'CONFIRMED') throw new HttpError(409, '只能冲销已确认且无退款的支出');
      const occurredOn = date(v.occurredOn || defaults!.today);
      if (occurredOn < old.occurredOn) throw new HttpError(400, '冲销日期早于原始费用');
      const link = await tx.expenseEntry.create({
        data: {
          actorId: user.id,
          workspaceId,
          occurredOn,
          currency: old.currency,
          amount: old.amount,
          category: old.category,
          businessLine: old.businessLine,
          project: old.project,
          adAccountId: old.adAccountId,
          adId: old.adId,
          orderId: old.orderId,
          customerId: old.customerId,
          allocated: old.allocated,
          channel: old.channel,
          kind: 'REVERSAL',
          source: 'REVERSAL',
          externalKey: old.id,
          reversalOf: old.id,
          note: v.reason,
          status: 'CONFIRMED',
        },
      });
      return {
        entry: await mutate(tx, old, { status: 'REVERSED' }),
        before: old,
        reason: v.reason,
        linkedId: link.id,
        detail: link,
      };
    }
    if (v.op !== 'UPDATE' || old.refundOf || old.planId || v.values.refundOf)
      throw new HttpError(409, '关联退款或固定费用不可直接重写');
    const fields = await validatedEntry(tx, v.values, user, { today: metricKey(old.occurredOn), currency: old.currency });
    return { entry: await mutate(tx, old, fields), before: old, reason: v.reason };
  });
}

export async function saveExpensePlan(input: unknown, user: Actor) {
  requireAdmin(user);
  const v = planInput.parse(input);
  if (v.kind === 'SUBSCRIPTION' && v.category === '投流')
    throw new HttpError(400, '平台广告消耗按核实事实归集，不作为固定订阅');
  return operation(user, v.requestId, 'SAVE_PLAN', v, async (tx) => {
    const fields = {
      kind: v.kind,
      title: v.title,
      category: v.category,
      businessLine: v.businessLine,
      amount: decimal(v.amount),
      currency: v.currency,
      startsOn: date(v.startsOn),
      threshold: v.threshold,
      reminderDays: v.reminderDays,
      enabled: v.enabled,
    };
    if (!v.id) return { plan: await tx.expensePlan.create({ data: { ...fields, workspaceId, actorId: user.id } }) };
    if (!v.version) throw conflict();
    const before = await tx.expensePlan.findFirst({ where: { id: v.id, workspaceId } });
    if (!before || before.kind !== v.kind) throw new HttpError(404, '找不到该提醒');
    const result = await tx.expensePlan.updateMany({
      where: { id: v.id, workspaceId, version: v.version },
      data: { ...fields, version: { increment: 1 } },
    });
    if (result.count !== 1) throw conflict();
    return { plan: await tx.expensePlan.findUniqueOrThrow({ where: { id: v.id } }), before };
  });
}

export async function confirmExpensePlan(input: unknown, user: Actor) {
  requireAdmin(user);
  const v = confirmPlanInput.parse(input);
  return operation(user, v.requestId, 'CONFIRM_PLAN', v, async (tx) => {
    await tx.$queryRaw`SELECT id FROM ExpensePlan WHERE id=${v.planId} AND workspaceId=${workspaceId} FOR UPDATE`;
    const plan = await tx.expensePlan.findFirst({ where: { id: v.planId, workspaceId, kind: 'SUBSCRIPTION', enabled: true } });
    if (!plan || plan.version !== v.version || v.occurredOn.slice(0, 7) !== v.month || v.occurredOn < metricKey(plan.startsOn))
      throw conflict();
    const entry = await tx.expenseEntry.create({
      data: {
        workspaceId,
        actorId: user.id,
        occurredOn: date(v.occurredOn),
        currency: plan.currency,
        amount: plan.amount,
        category: plan.category || '软件订阅',
        businessLine: plan.businessLine,
        kind: 'EXPENSE',
        source: 'SUBSCRIPTION',
        externalKey: plan.id + ':' + v.month,
        note: plan.title,
        planId: plan.id,
        status: 'CONFIRMED',
      },
    });
    return { entry, plan };
  });
}

type MatchFields = z.infer<typeof matchInput>;
async function matching(tx: Tx | typeof db, row: ExpenseEntry, v: MatchFields) {
  if (row.kind !== 'ESTIMATE' || row.status !== 'PENDING' || !row.adAccountId || row.version !== v.version)
    throw new HttpError(409, '请选择有广告账户、待核对的投流暂估并确认版本');
  const originalDate = metricKey(row.occurredOn);
  const from = v.from || originalDate,
    to = v.to || originalDate;
  if (to < from || adDayCount(from, to) > 31) throw new HttpError(400, '一次可核对连续 31 个自然日');
  const [batch, prior] = await Promise.all([
    readMediaFacts({ from, to, adAccountId: row.adAccountId, adId: row.adId, currency: row.currency }, tx),
    tx.expenseMatch.findMany({ where: { expenseId: row.id, releasedAt: null }, select: { amount: true } }),
  ]);
  const available = batch.facts.filter((f) => decimal(f.amount).gt(0)).sort((a, b) => a.id.localeCompare(b.id));
  if (available.length > 2000) throw new HttpError(400, '候选超过 2000 笔，请按广告或缩短日期核对');
  const occupied = await tx.expenseMatch.findMany({
    where: { activeKey: { in: available.map((f) => f.id) } },
    select: { activeKey: true },
  });
  const taken = new Set(occupied.map((m) => m.activeKey));
  const candidates = available.filter((f) => !taken.has(f.id));
  const previous = prior.reduce((sum, r) => sum.add(r.amount), decimal(0));
  const target = row.amount.sub(previous);
  const wanted = new Set(v.factKeys ?? []);
  const exact = candidates.filter((f) => f.date === originalDate && decimal(f.amount).eq(target));
  const selected = v.factKeys ? candidates.filter((f) => wanted.has(f.id)) : exact.length === 1 ? exact : [];
  if (v.factKeys && selected.length !== v.factKeys.length) throw new HttpError(409, '候选消耗已变化或已被核销，请重新预览');
  const total = selected.reduce((sum, r) => sum.add(r.amount), decimal(0));
  const remaining = Prisma.Decimal.max(0, target.sub(total));
  const manual = exact.length !== 1 || selected.length !== 1 || exact[0]?.id !== selected[0]?.id;
  return {
    expenseId: row.id,
    version: row.version,
    from,
    to,
    target: target.toFixed(2),
    matched: previous.toFixed(2),
    candidates,
    selected,
    manual,
    total: total.toFixed(2),
    remaining: remaining.toFixed(2),
    difference: target.sub(total).toFixed(2),
    token: hash({ id: row.id, version: row.version, from, to, selected, manual, previous: previous.toFixed(2) }),
  };
}

export async function reconcileExpense(input: unknown, user: Actor) {
  requireAdmin(user);
  const v = matchInput.parse(input);
  if (v.op === 'PREVIEW') {
    const row = await db.expenseEntry.findFirst({ where: { workspaceId, id: v.expenseId } });
    if (!row) throw new HttpError(404, '未找到费用记录');
    return matching(db, row, v);
  }
  return operation(user, v.requestId, 'MATCH', v, async (tx) => {
    const row = await lockEntry(tx, v.expenseId, v.version);
    const preview = await matching(tx, row, v);
    if (!preview.selected.length || preview.token !== v.token) throw new HttpError(409, '请选择消耗并重新核对最新金额');
    if (preview.manual && !v.reason) throw new HttpError(400, '多笔、跨日或不等额核销请填写依据');
    await tx.expenseMatch.createMany({
      data: preview.selected.map((f: MediaFact) => ({
        expenseId: row.id,
        factKey: f.id,
        activeKey: f.id,
        actorId: user.id,
        amount: decimal(f.amount),
        currency: f.currency,
        metricDate: date(f.date),
        adAccountId: f.adAccountId,
        adId: f.adId,
      })),
    });
    const entry = await mutate(tx, row, { status: preview.remaining === '0.00' ? 'MATCHED' : 'PENDING' });
    return { entry, before: row, reason: v.reason, detail: { selected: preview.selected, difference: preview.difference } };
  });
}

function receiptSignature(bytes: Uint8Array) {
  const data = Buffer.from(bytes);
  if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && data.subarray(-8).toString('hex') === '49454e44ae426082')
    return 'image/png';
  if (data.subarray(0, 3).toString('hex') === 'ffd8ff' && data.subarray(-2).toString('hex') === 'ffd9') return 'image/jpeg';
  if (data.subarray(0, 5).toString('ascii') === '%PDF-' && data.subarray(-1024).toString('latin1').includes('%%EOF'))
    return 'application/pdf';
  return null;
}

export async function uploadExpenseReceipt(rawId: unknown, form: FormData, user: Actor) {
  requireAdmin(user);
  const id = expenseId.parse(rawId);
  const v = uploadInput.parse({ requestId: form.get('requestId'), version: form.get('version') });
  const file = form.get('file');
  if (!file || typeof file === 'string' || !file.size || file.size > expenseReceiptSize)
    throw new HttpError(400, '请选择一份 4 MB 以内的 PDF、PNG 或 JPEG 凭证');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = receiptSignature(bytes);
  if (!mime || file.type !== mime) throw new HttpError(400, '凭证格式无效，请上传 PDF、PNG 或 JPEG');
  const filename =
    file.name
      .replace(/[\x00-\x1f\u007f/\\]/g, '_')
      .slice(0, 140)
      .replace(/\.[^.]*$/, '') + (mime === 'application/pdf' ? '.pdf' : mime === 'image/png' ? '.png' : '.jpg');
  const digest = createHash('sha256').update(bytes).digest('hex');
  return operation(user, v.requestId, 'RECEIPT', { ...v, id, filename, digest }, async (tx) => {
    const old = await lockEntry(tx, id, v.version);
    if (old.status === 'ARCHIVED') throw conflict();
    const receipt = await tx.expenseReceipt.create({
      data: { expenseId: id, actorId: user.id, filename, mime, bytes, size: file.size },
      select: { id: true, filename: true, mime: true, size: true },
    });
    return { entry: await mutate(tx, old, {}), before: old, detail: receipt, linkedId: receipt.id };
  });
}

export async function getExpenseReceipt(rawId: unknown, rawReceipt: unknown, user: Actor) {
  requireAdmin(user);
  const id = expenseId.parse(rawId),
    receiptId = expenseId.parse(rawReceipt);
  const receipt = await db.expenseReceipt.findFirst({
    where: { expenseId: id, id: receiptId, expense: { workspaceId } },
    select: { filename: true, mime: true, bytes: true },
  });
  if (!receipt) throw new HttpError(404, '未找到该凭证');
  return receipt;
}

export async function expenseDetail(rawId: unknown, user: Actor) {
  requireAdmin(user);
  const id = expenseId.parse(rawId);
  const record = await db.expenseEntry.findFirst({
    where: { id, workspaceId },
    include: {
      receipts: {
        select: { id: true, filename: true, mime: true, size: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      },
      matches: { orderBy: { createdAt: 'desc' } },
      changes: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          actorId: true,
          operation: true,
          reason: true,
          createdAt: true,
          before: true,
          after: true,
        },
      },
    },
  });
  if (!record) throw new HttpError(404, '未找到费用记录');
  const linked = await db.expenseEntry.findMany({
    where: { workspaceId, OR: [{ refundOf: id }, { reversalOf: id }] },
    select: { id: true, amount: true, occurredOn: true, status: true, kind: true, actorId: true },
  });
  const operators = await db.user.findMany({
    where: { id: { in: [record.actorId, ...record.changes.map((c) => c.actorId), ...linked.map((c) => c.actorId)] } },
    select: { id: true, name: true },
  });
  return { ...record, linked, operators };
}
