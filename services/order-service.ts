import {quoteResults} from './crm-quote-result-service';
import { freezeOrderAttribution, type DealTimeSource } from './order-attribution-service';
import { hideClickId } from './ctwa-attribution-service';
import { quotationAmount } from '@/lib/quotation-amount';
import { purchaseFeedback } from './advertising-feedback-service';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { Actor, HttpError, scope, requireAdmin } from '@/lib/auth';
import { ORDER_MILESTONES,ORDER_STAGES,ORDER_STATUS,PAYMENT_STATUS,PRODUCTION_STATUS,SHIPPING_STATUS,stageProgress,type OrderMilestone,type OrderStatus } from '@/lib/order-status';
import { retryTransaction } from '@/lib/transaction-retry';
import { dayKey, localDate } from '@/lib/time';
import { isBusinessDate } from '@/lib/customer-date';
// 供 API 与导出复用
export { ORDER_STAGES,ORDER_STATUS,PAYMENT_STATUS,PRODUCTION_STATUS,SHIPPING_STATUS,stageProgress };
export type { OrderStatus };

export const orderMilestoneInput = z.object({
  status: z.enum(ORDER_MILESTONES),
  expectedUpdatedAt: z.string().datetime({ offset: true }),
});

const milestoneFields: Record<OrderMilestone, { productionStatus: string; shippingStatus: string }> = {
  PENDING_PAYMENT: { productionStatus: 'NOT_STARTED', shippingStatus: 'NOT_SHIPPED' },
  PRODUCING: { productionStatus: 'IN_PROGRESS', shippingStatus: 'NOT_SHIPPED' },
  SHIPPED: { productionStatus: 'DONE', shippingStatus: 'SHIPPED' },
  IN_TRANSIT: { productionStatus: 'DONE', shippingStatus: 'IN_TRANSIT' },
  COMPLETED: { productionStatus: 'DONE', shippingStatus: 'DELIVERED' },
};

/** 只更新有权限查看的单笔订单；版本条件避免覆盖另一位销售刚做的修改。 */
export async function changeOrderMilestone(user: Actor, id: string, input: unknown) {
  const { status, expectedUpdatedAt } = orderMilestoneInput.parse(input);
  const current = await db.order.findFirst({ where: orderWhere(user, { id }), select: { status: true, updatedAt: true } });
  if (!current) throw new HttpError(404, '订单不存在或无权修改');
  if (current.status === 'CANCELLED') throw new HttpError(409, '已取消订单不能切换阶段');
  // 完成意味着客户已收货、款项结清，由管理员确认；销售可推进生产、发货与运输。
  if (user.role !== 'ADMIN' && (status === 'COMPLETED' || current.status === 'COMPLETED')) throw new HttpError(403, '订单完成需要管理员确认');
  if (current.updatedAt.toISOString() !== expectedUpdatedAt) throw new HttpError(409, '订单已被其他人更新，请刷新后重试');
  if (current.status !== status) {
    const result = await retryTransaction(() => db.order.updateMany({
      where: orderWhere(user, { id, updatedAt: current.updatedAt, status: { not: 'CANCELLED' } }),
      data: { status, ...milestoneFields[status] },
    }));
    if (result.count !== 1) throw new HttpError(409, '订单已被其他人更新，请刷新后重试');
  }
  const updated = await db.order.findFirstOrThrow({ where: orderWhere(user, { id }), select: { status: true, updatedAt: true } });
  return { status: updated.status, statusLabel: ORDER_STATUS[updated.status as OrderStatus] ?? updated.status, updatedAt: updated.updatedAt.toISOString(), progress: stageProgress(updated.status) };
}

/**
 * 订单管理
 *
 * 订单由 CRM 产生：客户阶段变成「已成交」时（在当前系统里只能通过新增成交订单触发）
 * 自动为该笔成交创建订单，并关联客户、国家、联系方式与成交记录。
 * 一笔成交对应一张订单（Order.dealId 唯一），复购产生新成交因而产生新订单。
 *
 * 七段固定流程：下单 → 付款 → 生产 → 发货 → 运输 → 清关 → 收货
 * 进度由 status 推导，不另存冗余字段，避免两者不一致。
 *
 * 本阶段不含物流 API、支付系统与 AI 分析。
 */

export const orderQuery = z.object({
  tab: z.enum(['ALL', 'PENDING_PAYMENT', 'PRODUCING', 'SHIPPED', 'IN_TRANSIT', 'COMPLETED', 'CANCELLED']).default('ALL'),
  payment: z.enum(['ALL', 'UNPAID']).default('ALL'),
  q: z.string().trim().max(100).default(''),
  country: z.string().trim().max(60).default(''),
  from: z.string().trim().max(20).default(''),
  to: z.string().trim().max(20).default(''),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});

const PAGE_SIZE = 20;
// The CSV export takes every matching order; this only guards against an accidental runaway query.
const EXPORT_LIMIT = 10_000;

const dayOnly = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && isBusinessDate(value);
const nextDay = (value: string) => { const date = new Date(`${value}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + 1); return date.toISOString().slice(0, 10); };

/** From / to are whole days in the company timezone, the same days the order list shows. */
function dateRange(from: string, to: string, timezone: string) {
  const range: Prisma.DateTimeFilter = {};
  if (dayOnly(from)) range.gte = localDate(`${from}T00:00`, timezone);
  if (dayOnly(to)) range.lt = localDate(`${nextDay(to)}T00:00`, timezone);
  return Object.keys(range).length ? range : undefined;
}

/** 订单只读权限与客户一致：管理员看全部，销售只看自己的客户。 */
function orderWhere(user: Actor, extra: Prisma.OrderWhereInput = {}): Prisma.OrderWhereInput {
  return { customer: scope(user), ...extra };
}

export async function orderList(user: Actor, input: unknown = {}, options: { all?: boolean } = {}) {
  const query = orderQuery.parse(input);
  const { timezone } = await db.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { timezone: true } });
  const range = dateRange(query.from, query.to, timezone);
  const paymentFilter: Prisma.OrderWhereInput = query.payment === 'UNPAID' ? { paymentStatus: 'UNPAID', status: { not: 'CANCELLED' } } : {};

  const base: Prisma.OrderWhereInput = {
    AND: [paymentFilter],
    ...(query.tab === 'ALL' ? {} : { status: query.tab }),
    ...(query.country ? { customer: { ...scope(user), country: query.country } } : {}),
    ...(range ? { orderDate: range } : {}),
    ...(query.q
      ? {
          OR: [
            { orderNo: { contains: query.q } },
            { customer: { ...scope(user), OR: [{ name: { contains: query.q } }, { companyName: { contains: query.q } }, { country: { contains: query.q } }] } },
          ],
        }
      : {}),
  };

  const where = orderWhere(user, base);
  const now = new Date();

  const [rows, total, tabCounts, countries] = await Promise.all([
    db.order.findMany({
      where,
      include: {
        customer: { select: { id: true, name: true, companyName: true, country: true, whatsapp: true, email: true, phone: true } },
        attribution: true,
      deal: { select: { id: true, orderNumber: true, dealDate: true, currency: true, dealAmount: true } },
      },
      orderBy: [{ orderDate: 'desc' }, { id: 'asc' }],
      skip: options.all ? 0 : (query.page - 1) * PAGE_SIZE,
      take: options.all ? EXPORT_LIMIT : PAGE_SIZE,
    }),
    db.order.count({ where }),
    Promise.all(
      (Object.keys(ORDER_STATUS) as OrderStatus[]).map(async key => ({
        key,
        count: await db.order.count({ where: orderWhere(user, { AND: [paymentFilter, { status: key }] }) }),
      })),
    ),
    db.order.findMany({
      where: orderWhere(user),
      select: { customer: { select: { country: true } } },
      distinct: ['customerId'],
    }),
  ]);

  const orderAll = await db.order.findMany({ where: orderWhere(user), select: { status: true, paymentStatus: true, estimatedDelivery: true } });
  const reminders = {
    // 待付款：定金未付
    pendingPayment: orderAll.filter(o => o.paymentStatus === 'UNPAID' && o.status !== 'CANCELLED').length,
    // 待发货：生产已完成或进行中，尚未发货
    pendingShipment: orderAll.filter(o => o.status === 'PRODUCING').length,
    // 物流异常：运输中但预计到货已过
    shippingException: orderAll.filter(o => o.status === 'IN_TRANSIT' && o.estimatedDelivery && o.estimatedDelivery < now).length,
    // 待收款：定金已付、尾款未收
    pendingCollection: orderAll.filter(o => o.paymentStatus === 'DEPOSIT_PAID' && o.status !== 'CANCELLED').length,
  };

  return {
    query,
    pageSize: PAGE_SIZE,
    total,
    tabs: (Object.keys(ORDER_STATUS) as OrderStatus[]).map(key => ({
      key,
      label: ORDER_STATUS[key],
      count: tabCounts.find(t => t.key === key)?.count ?? 0,
    })),
    allCount: tabCounts.reduce((sum, t) => sum + t.count, 0),
    countries: [...new Set(countries.map(c => c.customer.country).filter(Boolean))].sort(),
    reminders,
    orders: rows.map(order => ({
      id: order.id,
      orderNo: order.orderNo,
      amountRMB: order.amountRMB.toFixed(2),
      currency: order.currency,
      sourceAmount: order.sourceAmount ? order.sourceAmount.toFixed(2) : null,
      status: order.status,
      statusLabel: ORDER_STATUS[order.status as OrderStatus] ?? order.status,
      updatedAt: order.updatedAt.toISOString(),
      paymentStatus: order.paymentStatus,
      paymentLabel: PAYMENT_STATUS[order.paymentStatus as keyof typeof PAYMENT_STATUS] ?? order.paymentStatus,
      productionLabel: PRODUCTION_STATUS[order.productionStatus as keyof typeof PRODUCTION_STATUS] ?? order.productionStatus,
      shippingLabel: SHIPPING_STATUS[order.shippingStatus as keyof typeof SHIPPING_STATUS] ?? order.shippingStatus,
      // The business day in the company timezone: a deal dated 3 Feb in Shanghai is stored as 2 Feb 16:00 UTC.
      orderDate: dayKey(order.orderDate, timezone),
      estimatedDelivery: order.estimatedDelivery ? order.estimatedDelivery.toISOString() : null,
      overdue: Boolean(order.estimatedDelivery && order.estimatedDelivery < now && order.status !== 'COMPLETED' && order.status !== 'CANCELLED'),
      customer: {
        id: order.customer.id,
        name: order.customer.name,
        companyName: order.customer.companyName,
        country: order.customer.country,
        whatsapp: order.customer.whatsapp,
        email: order.customer.email,
        phone: order.customer.phone,
      },
      progress: stageProgress(order.status),
    })),
  };
}

export async function orderDetail(user: Actor, id: string) {
  const order = await db.order.findFirst({
    where: orderWhere(user, { id }),
    include: {
      attribution: true,
      customer: {
        select: { id: true, name: true, companyName: true, country: true, countryCode: true, city: true, whatsapp: true, email: true, phone: true, language: true, stage: true },
      },
      deal: { select: { id: true, orderNumber: true, dealDate: true, currency: true, dealAmount: true, product: true, productModel: true, quantity: true } },
    },
  });
  if (!order) throw new HttpError(404, '订单不存在或无权查看');
  const { timezone } = await db.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { timezone: true } });

  const quotations = await db.quotation.findMany({
    where: { customerId: order.customerId, customer:scope(user) },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: { id: true, quoteNumber: true, product: true, quantity: true, unitPrice: true, totalAmount: true, currency: true, status: true, sentAt: true, createdAt: true,updatedAt:true,validUntil:true },
  });

  const results=await quoteResults(quotations,timezone);
  hideClickId(order.attribution?.snapshot);
  return {
    id: order.id,
    orderNo: order.orderNo,
    amountRMB: order.amountRMB.toFixed(2),
    currency: order.currency,
    sourceAmount: order.sourceAmount ? order.sourceAmount.toFixed(2) : null,
    status: order.status,
    updatedAt: order.updatedAt.toISOString(),
    statusLabel: ORDER_STATUS[order.status as OrderStatus] ?? order.status,
    paymentLabel: PAYMENT_STATUS[order.paymentStatus as keyof typeof PAYMENT_STATUS] ?? order.paymentStatus,
    productionLabel: PRODUCTION_STATUS[order.productionStatus as keyof typeof PRODUCTION_STATUS] ?? order.productionStatus,
    shippingLabel: SHIPPING_STATUS[order.shippingStatus as keyof typeof SHIPPING_STATUS] ?? order.shippingStatus,
    // 30% 定金 / 70% 尾款：由 paymentStatus 推导，不额外存字段
    deposit: order.paymentStatus === 'UNPAID' ? '未付' : '已付',
    balance: order.paymentStatus === 'PAID' ? '已付' : '未付',
    orderDate: dayKey(order.orderDate, timezone),
    estimatedDelivery: order.estimatedDelivery ? order.estimatedDelivery.toISOString() : null,
    notes: order.notes,
    progress: stageProgress(order.status),
    customer: order.customer,
    deal: order.deal
      ? {
          id: order.deal.id,
          orderNumber: order.deal.orderNumber,
          dealDate: dayKey(order.deal.dealDate, timezone),
          currency: order.deal.currency,
          dealAmount: order.deal.dealAmount.toFixed(2),
          product: order.deal.product,
          productModel: order.deal.productModel,
          quantity: order.deal.quantity,
        }
      : null,
    attribution: user.role==='ADMIN'?order.attribution:null,
    quotations: quotations.map(q => ({
      id: q.id,outcomeLabel:results.get(q.id)!.label,
      quoteNumber: q.quoteNumber,
      product: q.product,
      quantity: q.quantity,
      unitPrice: q.unitPrice.toFixed(2),
      amount: quotationAmount(q).toFixed(2),
      itemized: q.totalAmount !== null,
      currency: q.currency,
      status: q.status,
      sentAt: q.sentAt ? q.sentAt.toISOString() : null,
      createdAt: q.createdAt.toISOString(),
    })),
  };
}

/** 订单号：LV + 日期 + 三位序号，例如 LV20260925-001。 */
export async function nextOrderNo(date: Date): Promise<string> {
  const day = date.toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `LV${day}-`;
  const last = await db.order.findFirst({
    where: { orderNo: { startsWith: prefix } },
    orderBy: { orderNo: 'desc' },
    select: { orderNo: true },
  });
  const seq = last ? Number(last.orderNo.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(seq).padStart(3, '0')}`;
}

/**
 * 客户成交后自动建单。按 dealId 幂等：重复调用不会产生第二张订单。
 * 在成交事务内调用，保证「有成交必有订单」。
 */
export async function ensureOrderForDeal(
  tx: Prisma.TransactionClient,
  input: { dealId: string; customerId: string; amount: Prisma.Decimal | number; currency: string; orderDate: Date; createdBy: string; historical?: boolean; timeSource?: DealTimeSource },
) {
  const existing = await tx.order.findUnique({ where: { dealId: input.dealId }, select: { id: true } });
  if (existing) return existing;

  const source = new Prisma.Decimal(input.amount);
  const amountRMB = await amountInRMB(tx, source, input.currency);

  const orderNo = await nextOrderNoInTx(tx, input.orderDate);
  const order = await tx.order.create({
    data: {
      orderNo,
      customerId: input.customerId,
      dealId: input.dealId,
      amountRMB: amountRMB.toDecimalPlaces(2),
      currency: input.currency,
      sourceAmount: source.toDecimalPlaces(2),
      status: 'PENDING_PAYMENT',
      paymentStatus: 'UNPAID',
      productionStatus: 'NOT_STARTED',
      shippingStatus: 'NOT_SHIPPED',
      orderDate: input.orderDate,
      notes: '',
      createdBy: input.createdBy,
    },
    select: { id: true, orderNo: true },
  });
  // Upgrade backfills run before legacy lead reconciliation. Do not prematurely lock unknown attribution or emit an old Purchase.
  if(!input.historical){
    await freezeOrderAttribution(tx,order.id,input.customerId,input.orderDate,input.timeSource);
    await purchaseFeedback(tx,order.id);
  }
  return order;
}

/** nextOrderNo 的事务版本，避免在成交事务里再开一个连接。 */
async function nextOrderNoInTx(tx: Prisma.TransactionClient, date: Date): Promise<string> {
  const day = date.toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `LV${day}-`;
  const last = await tx.order.findFirst({
    where: { orderNo: { startsWith: prefix } },
    orderBy: { orderNo: 'desc' },
    select: { orderNo: true },
  });
  const seq = last ? Number(last.orderNo.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(seq).padStart(3, '0')}`;
}

/** 金额统一以人民币展示：人民币成交直接采用，美元按设置里的汇率换算，其他币种保留原值。 */
async function amountInRMB(tx: Prisma.TransactionClient, source: Prisma.Decimal, currency: string) {
  if (currency !== 'USD') return source;
  const setting = await tx.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { usdCnyRate: true } });
  return source.mul(setting.usdCnyRate);
}

/** 成交更正后同步订单金额、币种与下单日期；已取消订单保持原样。 */
export async function syncOrderForDeal(tx: Prisma.TransactionClient, deal: { id: string; dealAmount: Prisma.Decimal; currency: string; dealDate: Date }) {
  const order = await tx.order.findUnique({ where: { dealId: deal.id }, select: { id: true, status: true } });
  if (!order || order.status === 'CANCELLED') return;
  const amountRMB = await amountInRMB(tx, deal.dealAmount, deal.currency);
  await tx.order.update({
    where: { id: order.id },
    data: { amountRMB: amountRMB.toDecimalPlaces(2), sourceAmount: deal.dealAmount.toDecimalPlaces(2), currency: deal.currency, orderDate: deal.dealDate },
  });
  // Corrections must not create new Purchase events for historical orders that were intentionally backfilled without one.
  await purchaseFeedback(tx, order.id, { existingOnly: true });
}

/** 取消订单：广告回传队列会把该订单的 Purchase 标记为业务取消，不再外发。 */
export async function cancelOrderInTx(tx: Prisma.TransactionClient, orderId: string) {
  await tx.order.update({ where: { id: orderId }, data: { status: 'CANCELLED' } });
}

const cancelInput = z.object({ reason: z.string().trim().min(2, '请填写取消原因').max(500), expectedUpdatedAt: z.string().datetime({ offset: true }) });

/** 管理员取消订单。有关联成交时等同于作废该成交，避免「订单已取消但成交仍计入业绩」。 */
export async function cancelOrder(user: Actor, id: string, input: unknown) {
  requireAdmin(user, '只有管理员可以取消订单');
  const v = cancelInput.parse(input);
  const order = await db.order.findUnique({ where: { id }, select: { id: true, status: true, dealId: true, customerId: true, updatedAt: true } });
  if (!order) throw new HttpError(404, '订单不存在');
  if (order.status === 'CANCELLED') return { status: 'CANCELLED' };
  if (order.updatedAt.toISOString() !== v.expectedUpdatedAt) throw new HttpError(409, '订单已被其他人更新，请刷新后重试');
  if (order.dealId) {
    await (await import('./customer-service')).voidDeal(order.customerId, order.dealId, { reason: v.reason }, user);
    return { status: 'CANCELLED' };
  }
  await retryTransaction(() => db.$transaction(async tx => {
    const changed = await tx.order.updateMany({ where: { id, updatedAt: order.updatedAt, status: { not: 'CANCELLED' } }, data: { status: 'CANCELLED' } });
    if (changed.count !== 1) throw new HttpError(409, '订单已被其他人更新，请刷新后重试');
    await tx.identityAudit.create({ data: { entityType: 'ORDER', entityId: id, actorId: user.id, reason: v.reason, detail: { action: 'CANCELLED', previousStatus: order.status } } });
  }));
  return { status: 'CANCELLED' };
}
