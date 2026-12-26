import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { adDate, adDayCount, shiftAdDate } from '@/lib/ad-dates';
import { feedbackStates } from '@/lib/ad-feedback';
import { type Actor, HttpError, requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { isQualified } from '@/lib/metrics';
import { dayKey, localDate } from '@/lib/time';
import { accountDay } from '@/lib/ad-account';
import { verifiedAdBatch,metricKey } from './ad-spend-service';
import { socialEvidence } from './crm-touch-service';
import { accountPath, adsEnv, normalizeAccountId } from './meta-ads-service';
import { META_AD_ATTRIBUTION } from './meta-sync-rows';

const idPattern = /^[a-zA-Z0-9_-]{1,191}$/;
const query = z.object({
  from: adDate, to: adDate, adId: z.string().trim().regex(idPattern, '广告 ID 格式不正确').optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
}).strict('包含不支持的对账参数').refine(({ from, to }) =>
  from <= to && to < '9999-12-31' && adDayCount(from, to) <= 31, '请选择不超过 31 天的有效日期范围');

type Coverage = 'OK' | 'PARTIAL' | 'FAILED' | 'UNKNOWN' | 'OPEN';
export type AdReconciliationRow = {
  date: string; adId: string; currency: string | null; coverage: Coverage;
  platformLeads: number | null; spend: string | null;
  metaPurchases: string | null; metaPurchaseValue: string | null; metaPurchaseRoas: string | null; metaAttribution: string | null;
  crmLeads: number; matchedLeads: number; qualifiedCustomers: number;
  orders: number; revenue: string | null; feedback: Record<string, number>;
  leadDelta: number | null; purchaseDelta: string | null; valueDelta: string | null; gaps: string[];
};
export type AdReconciliation = {
  accountId: string; timezone: string; from: string; to: string; page: number; pageSize: number; total: number;
  unassignedLeads: number; unassignedOrders: number; rows: AdReconciliationRow[]; notes: string[];
};

// A frozen order must never follow a later change to the customer's current leads.
function frozenOwner(snapshot: Prisma.JsonValue, adId: string | null) {
  const source = snapshot as { lastTouch?: { accountId?: unknown; adId?: unknown }; ad?: { accountId?: unknown; adId?: unknown } } | null;
  for (const touch of [source?.lastTouch, source?.ad]) {
    // A contradictory lock is not missing evidence. Do not infer a different account from the current directory.
    if (touch?.adId && touch.adId !== adId) return '';
    if (typeof touch?.accountId === 'string' && touch.accountId.trim()) return normalizeAccountId(touch.accountId);
  }
  return null;
}

// Some historical leads have only an ad ID. Never infer ownership from a query
// already scoped to the selected account, which would hide ambiguous matches.
async function inferredOwners(adIds: string[]) {
  const owners = new Map<string, string | null>();
  if (!adIds.length) return owners;
  const where = { adId: { in: adIds } };
  const [directory, facts] = await Promise.all([
    db.adDimension.findMany({ where, select: { adId: true, accountId: true } }),
    db.adDailyMetric.groupBy({ by: ['accountId', 'adId'], where: { ...where, grain: 'AD' } }),
  ]);
  for (const entry of [...directory, ...facts]) {
    const owner = normalizeAccountId(entry.accountId);
    if (owner) owners.set(entry.adId, owners.has(entry.adId) && owners.get(entry.adId) !== owner ? null : owner);
  }
  return owners;
}

const metricSelect = {
  metricDate: true, adId: true, accountId:true, syncedAt:true,currency: true, spend: true, leads: true, metaPurchases: true,
  metaPurchaseValue: true, metaPurchaseRoas: true, metaAttribution: true,
} satisfies Prisma.AdDailyMetricSelect;
type Metric = Prisma.AdDailyMetricGetPayload<{ select: typeof metricSelect }>;
type Sales = { orders: number; revenue: Prisma.Decimal; feedback: Record<string, number>; duplicate: boolean; changed: boolean };
type DayAd = {
  date: string; adId: string; metric?: Metric; coverage: Coverage; crmLeads: number; matchedLeads: number;
  qualified: Set<string>; sales: Map<string | null, Sales>;
};
function emptySales(): Sales {
  const feedback = Object.fromEntries([...feedbackStates, 'MISSING', 'OTHER'].map(status => [status, 0]));
  return { orders: 0, revenue: new Prisma.Decimal(0), feedback, duplicate: false, changed: false };
}

function currencyCode(value: string) {
  const code = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

function rowsOf(day: DayAd, accountCurrency: string | null): AdReconciliationRow[] {
  const { date, adId, coverage } = day;
  // Assign spend and lead counts to one row only, including when the customer paid in another currency.
  const adCurrency = day.metric ? currencyCode(day.metric.currency) : accountCurrency;
  const currencies = new Set(day.sales.keys());
  if (day.metric || day.crmLeads) currencies.add(adCurrency);
  const mixed = currencies.size > 1;
  return [...currencies].map(currency => {
    const primary = currency === adCurrency;
    const metric = primary ? day.metric : undefined;
    const { orders, revenue, feedback, duplicate, changed } = day.sales.get(currency) ?? emptySales();
    const comparable = coverage === 'OK';
    const purchases = comparable ? metric : undefined;
    const compareSales = !mixed && !!currency;
    const gaps: string[] = [];
    if (coverage==='OPEN') gaps.push('广告账户日尚未结束，不比较差额');
    if (coverage==='FAILED'||coverage==='PARTIAL') gaps.push('同步未完成，平台基础指标沿用上次保存值，不比较差额');
    if (coverage === 'UNKNOWN') gaps.push('未记录同步覆盖情况');
    if (!day.metric) gaps.push('缺少广告日指标');
    if (purchases && (purchases.metaPurchases === null || purchases.metaPurchaseValue === null || purchases.metaPurchaseRoas === null)) {
      gaps.push('平台购买指标不完整');
    }
    if (mixed) gaps.push('币种不同，成交分列且不计算成交差额');
    if (!currency) gaps.push('币种未知');
    if (primary && day.crmLeads > day.matchedLeads) gaps.push(`${day.crmLeads - day.matchedLeads} 条留资未匹配`);
    if (duplicate) gaps.push('存在重复 Purchase，按订单去重');
    if (changed) gaps.push('Purchase 与当前成交记录不一致');
    if (feedback.MISSING) gaps.push('缺少 Purchase 回传记录');
    return {
      date, adId, currency, coverage,
      platformLeads: metric?.leads ?? null, spend: metric?.spend.toFixed(2) ?? null,
      metaPurchases: purchases?.metaPurchases?.toFixed() ?? null,
      metaPurchaseValue: purchases?.metaPurchaseValue?.toFixed(4) ?? null,
      metaPurchaseRoas: purchases?.metaPurchaseRoas?.toFixed(6) ?? null,
      metaAttribution: purchases?.metaAttribution === META_AD_ATTRIBUTION ? META_AD_ATTRIBUTION : null,
      crmLeads: primary ? day.crmLeads : 0, matchedLeads: primary ? day.matchedLeads : 0,
      qualifiedCustomers: primary ? day.qualified.size : 0,
      orders, revenue: currency && (orders || !mixed) ? revenue.toFixed(2) : null, feedback,
      leadDelta: comparable && metric ? metric.leads - day.crmLeads : null,
      purchaseDelta: compareSales ? purchases?.metaPurchases?.minus(orders).toFixed() ?? null : null,
      valueDelta: compareSales ? purchases?.metaPurchaseValue?.minus(revenue).toFixed(4) ?? null : null,
      gaps,
    };
  });
}

export async function adReconciliation(input: unknown, user: Actor, requestedId?:string): Promise<AdReconciliation> {
  requireAdmin(user);
  const { from, to, adId, page } = query.parse(input);
  const { accountId } = adsEnv(requestedId===undefined?undefined:accountPath.parse(requestedId));
  if (!idPattern.test(accountId)) throw new HttpError(400, '请先配置有效的 META_AD_ACCOUNT_ID');
  const aliases = [accountId, `act_${accountId}`];
  const account = await db.metaAdAccount.findFirst({
    where: { externalId: { in: aliases } }, orderBy: [{ syncedAt: 'desc' }, { updatedAt: 'desc' }],
    select: { timezone: true, currency: true },
  });
  if (!account?.timezone.trim()) throw new HttpError(400, '当前广告账户缺少时区，请先同步账户信息');
  const timezone = account.timezone.trim();
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }); }
  catch { throw new HttpError(400, '当前广告账户时区无效，请先同步账户信息'); }

  // DATE is a calendar label. Only CRM event timestamps need timezone conversion.
  const metricDate = { gte: new Date(from), lte: new Date(to) };
  const range = { gte: localDate(`${from}T00:00:00`, timezone), lt: localDate(`${shiftAdDate(to, 1)}T00:00:00`, timezone) };
  const ad = adId ? { adId } : {};
  const visible=(await socialEvidence(user)).leads;
  const [coverage, metrics, leads, orders, snapshots] = await db.$transaction([
    db.metaAdCoverage.findMany({ where: { accountId:{in:aliases}, grain: 'AD', metricDate }, select: { accountId:true,syncedAt:true,metricDate: true, status: true, rowCount: true } }),
    db.adDailyMetric.findMany({
      where: { accountId: { in: aliases }, metricDate, grain: 'AD', platform: 'ALL', country: 'ALL' },
      orderBy: [{ syncedAt: 'desc' }, { id: 'asc' }], select: metricSelect,
    }),
    db.customerLeadAttribution.findMany({
      where: { ...ad, occurredAt: range, AND: [visible,
        { OR: [{ accountId: { in: [...aliases, ''] } }, { accountId: null }] },
        { OR: [{ customerId: null }, { customer: { deletedAt: null } }] },
      ] },
      select: { occurredAt: true, accountId: true, adId: true, status: true, customerId: true,
        customer: { select: { stage: true, isQualified: true } } },
    }),
    db.order.findMany({
      where: { status: { not: 'CANCELLED' }, customer: { deletedAt: null }, deal: { dealDate: range },
        attribution: { status: 'ATTRIBUTED', ...ad } },
      select: {
        attribution: { select: { adId: true, snapshot: true } },
        deal: { select: { dealDate: true, dealAmount: true, currency: true } },
        feedback: { where: { eventName: 'Purchase' }, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          select: { status: true, value: true, currency: true, eventTime: true } },
      },
    }),
    db.adVerifiedDay.findMany({where:{accountId:{in:aliases},metricDate}}),
  ]);
  const locked = orders.flatMap(({ deal, attribution, feedback }) => deal && attribution
    ? [{ deal, adId: attribution.adId, owner: frozenOwner(attribution.snapshot, attribution.adId), feedback }] : []);
  const missingOwners = new Set<string>();
  for (const lead of leads) if (!lead.accountId && lead.adId) missingOwners.add(lead.adId);
  for (const order of locked) if (order.owner === null && order.adId) missingOwners.add(order.adId);
  const owners = await inferredOwners([...missingOwners]);
  const sourceKey=(m:Pick<Metric,'accountId'|'metricDate'|'adId'|'currency'>)=>
    JSON.stringify([m.accountId,metricKey(m.metricDate),m.adId,m.currency]);
  const source=new Map(metrics.map(m=>[sourceKey(m),m]));
  const batch=verifiedAdBatch(metrics.map(m=>({accountId:m.accountId,metricDate:m.metricDate,adId:m.adId,currency:m.currency,_max:{syncedAt:m.syncedAt},
    _sum:{spend:m.spend,leads:m.leads,impressions:null,clicks:null}})),coverage,
    [{externalId:accountId,name:'',timezone,currency:account.currency}],new Date(),snapshots);
  const dates = new Map(batch.scopedChecks.map(c=>[metricKey(c.metricDate),c.status==='COMPLETE'?'OK':c.status]));
  const groups = new Map<string, DayAd>();
  function group(date: string, id: string) {
    const key = `${date}:${id}`;
    const status = date>=batch.today(accountId)?'OPEN':dates.get(date);
    if (!groups.has(key)) groups.set(key, {
      date, adId: id, coverage: status === 'OK' || status === 'FAILED' || status === 'PARTIAL' || status==='OPEN'? status : 'UNKNOWN',
      crmLeads: 0, matchedLeads: 0, qualified: new Set(), sales: new Map(),
    });
    return groups.get(key)!;
  }
  for (const m of batch.unique) {
    if ((adId&&m.adId!==adId)||!idPattern.test(m.adId))continue;
    const day=group(metricKey(m.metricDate),m.adId);
    if(batch.retained.has(accountDay(m.accountId,m.metricDate))){
      day.metric={metricDate:m.metricDate,adId:m.adId,accountId:m.accountId,syncedAt:m._max.syncedAt!,
        currency:m.currency,spend:m._sum.spend!,leads:m._sum.leads!,
        metaPurchases:null,metaPurchaseValue:null,metaPurchaseRoas:null,metaAttribution:null};
    }else{
      day.metric=source.get(sourceKey(m));
    }
  }
  let unassignedLeads = 0, unassignedOrders = 0;
  for (const lead of leads) {
    const owner = lead.accountId ? normalizeAccountId(lead.accountId) : owners.get(lead.adId ?? '');
    if (owner && owner !== accountId) continue;
    if (!owner || !lead.adId || !idPattern.test(lead.adId) || !lead.occurredAt) { unassignedLeads++; continue; }
    const row = group(dayKey(lead.occurredAt, timezone), lead.adId);
    row.crmLeads++;
    if (lead.status === 'MATCHED' && lead.customer && lead.customerId) {
      row.matchedLeads++;
      if (isQualified(lead.customer)) row.qualified.add(lead.customerId);
    }
  }
  for (const order of locked) {
    const { deal, adId: id, feedback } = order;
    const owner = order.owner ?? owners.get(id ?? '');
    if (owner && owner !== accountId) continue;
    if (!owner || !id || !idPattern.test(id)) { unassignedOrders++; continue; }
    const row = group(dayKey(deal.dealDate, timezone), id);
    const currency = currencyCode(deal.currency);
    const sale = row.sales.get(currency) ?? emptySales();
    sale.orders++;
    sale.revenue = sale.revenue.plus(deal.dealAmount);
    // One order can have several legacy events. Prefer evidence of receipt, otherwise use the latest state.
    const event = feedback.find(e => e.status === 'SENT') ?? feedback[0];
    const status = !event ? 'MISSING' : feedbackStates.find(s => s === event.status) ?? 'OTHER';
    sale.feedback[status]++;
    sale.duplicate ||= feedback.length > 1;
    sale.changed ||= !!event && (!event.value?.equals(deal.dealAmount) || event.currency !== currency || +event.eventTime !== +deal.dealDate);
    row.sales.set(currency, sale);
  }
  const pageSize = 50;
  const rows = [...groups.values()].flatMap(day => rowsOf(day, currencyCode(account.currency)))
    .sort((a, b) => b.date.localeCompare(a.date) || a.adId.localeCompare(b.adId) || (a.currency ?? '').localeCompare(b.currency ?? ''));
  return {
    accountId, timezone, from, to, page, pageSize, total: rows.length, unassignedLeads, unassignedOrders,
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    notes: [
      'Meta 按曝光日及广告组归因设置统计，CRM 按留资日和成交日统计。差额为 Meta 减 CRM，单日差异仅供核对。',
      '有效客户按每日每个广告去重，成交按订单锁定归因，跨币种不合计。',
      'Purchase 的 SENT 仅代表 Meta 已接收回传，不能证明已归因到广告。',
    ],
  };
}
