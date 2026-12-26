import { createHash } from 'node:crypto';
import { Prisma, type AdvertisingFeedback, type Deal } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { allowedWaMessages } from './wa-visibility';
import { Actor, HttpError, scope, requireAdmin } from '@/lib/auth';
import { graphVersion } from '@/lib/meta-graph';
import { canonicalPhone, canonicalEmail } from '@/lib/contact-identity';
import { retryTransaction } from '@/lib/transaction-retry';

export function feedbackConnection() {
  return process.env.META_FEEDBACK_ENABLED === 'true' && !!process.env.META_DATASET_ID?.trim() && !!process.env.META_CAPI_ACCESS_TOKEN?.trim();
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const queuedStatuses = ['PENDING', 'FAILED', 'NOT_CONNECTED'];
const feedbackLeadFields = {
  leadKey: true, source: true, customerId: true, status: true, occurredAt: true,
  phoneE164: true, emailNormalized: true, answers: true,
} as const;
type FeedbackLead = Prisma.CustomerLeadAttributionGetPayload<{ select: typeof feedbackLeadFields }>;

/** Only the exact, immutable referral is evidence of a WhatsApp ad click. Never derive it from a phone or ad ID. */
function channelPayload(
  event: { leadKey?: string | null; customerId: string; eventTime: Date },
  lead: FeedbackLead | null,
  payload: Prisma.JsonObject,
): { payload: Prisma.JsonObject; error?: string } {
  const userData = payload.user_data as Prisma.JsonObject | undefined;
  const ctwa = event.leadKey?.startsWith('ctwa:') || lead?.source === 'CTWA'
    || payload.action_source === 'business_messaging' || payload.messaging_channel || userData?.ctwa_clid;
  if (event.leadKey || ctwa) {
    if (!lead || lead.leadKey !== event.leadKey || lead.customerId !== event.customerId || lead.status !== 'MATCHED') {
      return { payload, error: ctwa ? 'CTWA_LEAD_MISMATCH' : 'LEAD_MISMATCH' };
    }
    if (!lead.occurredAt || lead.occurredAt > event.eventTime) {
      return { payload, error: ctwa ? 'CTWA_TIME_MISMATCH' : 'LEAD_TIME_MISMATCH' };
    }
  }
  if (!ctwa) return { payload };
  if (lead?.source !== 'CTWA' || !lead.leadKey.startsWith('ctwa:')) return { payload, error: 'CTWA_LEAD_MISMATCH' };
  const referral = (lead.answers as Prisma.JsonObject | null)?.referral as Prisma.JsonObject | undefined;
  if (referral?.sourceType && referral.sourceType !== 'ad') return { payload, error: 'CTWA_NOT_AD' };
  const click = referral?.ctwaClid;
  if (typeof click !== 'string' || !click || /\s/.test(click) || /^(null|undefined)$/i.test(click)) {
    return { payload, error: 'CTWA_CLICK_ID_MISSING' };
  }
  const page = process.env.META_PAGE_ID?.trim();
  if (!page) return { payload, error: 'CTWA_PAGE_ID_MISSING' };
  // Old system_generated snapshots can be upgraded. Never switch a captured click or page on retry.
  if ((userData?.ctwa_clid && userData.ctwa_clid !== click) || (userData?.page_id && userData.page_id !== page)
    || userData?.lead_id || (payload.messaging_channel && payload.messaging_channel !== 'whatsapp')) {
    return { payload, error: 'CTWA_IDENTIFIERS_CHANGED' };
  }
  return { payload: { ...payload, action_source: 'business_messaging', messaging_channel: 'whatsapp',
    user_data: { ...userData, ctwa_clid: click, page_id: page } } };
}

export async function enqueueFeedback(tx: Prisma.TransactionClient, input: {
  eventId: string; eventName: string; customerId: string; eventTime: Date; orderId?: string; leadKey?: string | null;
  value?: Prisma.Decimal; currency?: string;
}) {
  const customer = await tx.customer.findUniqueOrThrow({ where: { id: input.customerId }, select: { phoneE164: true, emailNormalized: true, phone: true, whatsapp: true, countryCode: true, email: true } });
  const lead = input.leadKey ? await tx.customerLeadAttribution.findUnique({ where: { leadKey: input.leadKey }, select: feedbackLeadFields }) : null;
  const matched = lead && lead.leadKey === input.leadKey && lead.customerId === input.customerId
    && lead.status === 'MATCHED' && lead.occurredAt && lead.occurredAt <= input.eventTime ? lead : null;
  const phone = matched?.phoneE164 || customer.phoneE164 || canonicalPhone(customer.phone,customer.countryCode) || canonicalPhone(customer.whatsapp,undefined,true);
  const email = matched?.emailNormalized || customer.emailNormalized || canonicalEmail(customer.email);
  const leadId = matched?.leadKey.startsWith('meta:') ? matched.leadKey.slice(5) : null;
  const { payload, error } = channelPayload(input, lead, { event_name: input.eventName === 'LeadQualified' ? 'QualifiedLead' : input.eventName,
    event_id: input.eventId, event_time: Math.floor(input.eventTime.getTime() / 1000), action_source: 'system_generated',
    user_data: { ...(leadId ? { lead_id: leadId } : {}), ...(phone ? { ph: [sha(phone.slice(1))] } : {}),
      ...(email ? { em: [sha(email)] } : {}) },
    custom_data: { ...(input.value ? { value: Number(input.value.toFixed(2)), currency: input.currency } : {}),
      ...(input.orderId ? { order_id: input.orderId } : {}) } });
  const status = error === 'CTWA_PAGE_ID_MISSING' || !feedbackConnection() ? 'NOT_CONNECTED' : error ? 'FAILED' : 'PENDING';
  return tx.advertisingFeedback.upsert({ where: { eventId: input.eventId }, create: { ...input, payload,
    status, ...(error ? { response: { error } } : {}) }, update: {} });
}

export async function leadFeedback(tx:Prisma.TransactionClient,lead:{leadKey:string;customerId:string|null;status:string;occurredAt:Date|null}) {
  if(!lead.customerId||lead.status!=='MATCHED'||!lead.occurredAt)return null;
  return enqueueFeedback(tx,{eventId:`lead:${sha(lead.leadKey)}:v1`,eventName:'Lead',customerId:lead.customerId,leadKey:lead.leadKey,eventTime:lead.occurredAt});
}

export async function contactedFeedback(tx:Prisma.TransactionClient,customerId:string,eventTime:Date) {
  const lead=await tx.customerLeadAttribution.findFirst({where:{customerId,status:'MATCHED',occurredAt:{lte:eventTime}},orderBy:[{occurredAt:'desc'},{leadKey:'desc'}]});
  return enqueueFeedback(tx,{eventId:`contacted:${customerId}:v1`,eventName:'Contacted',customerId,leadKey:lead?.leadKey,eventTime});
}

const purchaseDealFields = { dealAmount: true, currency: true, dealDate: true } as const;

// Preserve the original event ID, attribution and user_data even when the customer has since changed contacts.
function purchaseCorrection(row: AdvertisingFeedback, deal: Pick<Deal, 'dealAmount' | 'currency' | 'dealDate'>) {
  const payload = row.payload as Prisma.JsonObject;
  const custom = payload?.custom_data as Prisma.JsonObject | undefined;
  const eventTime = deal.dealDate;
  const seconds = Math.floor(eventTime.getTime() / 1000);
  const value = deal.dealAmount.toDecimalPlaces(2);
  const currency = deal.currency;
  if (row.value?.equals(value) && row.currency === currency && row.eventTime.getTime() === eventTime.getTime()
    && payload?.event_time === seconds && custom?.value === value.toNumber() && custom.currency === currency) return null;
  return {
    value, currency, eventTime,
    payload: { ...payload, event_time: seconds, custom_data: { ...custom, value: value.toNumber(), currency } },
  };
}

export async function purchaseFeedback(tx: Prisma.TransactionClient, orderId: string, options: { existingOnly?: boolean } = {}) {
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: {
    id: true, customerId: true, status: true, deal: { select: purchaseDealFields }, attribution: { select: { lastLeadKey: true } },
  } });
  if (!order.deal || order.status === 'CANCELLED') return null;
  const eventId = `purchase:${order.id}:v1`;
  const queued = await tx.advertisingFeedback.findUnique({ where: { eventId } });
  if (queued) {
    if (queued.sentAt || !queuedStatuses.includes(queued.status)) return queued;
    const correction = purchaseCorrection(queued, order.deal);
    if (!correction) return queued;
    // A concurrent worker may already have claimed this version. Never rewrite its payload or reset retry history.
    await tx.advertisingFeedback.updateMany({
      where: { id: queued.id, status: queued.status, sentAt: null, updatedAt: queued.updatedAt, retryCount: queued.retryCount }, data: correction,
    });
    return tx.advertisingFeedback.findUniqueOrThrow({ where: { eventId } });
  }
  if (options.existingOnly) return null;
  return enqueueFeedback(tx, { eventId, eventName: 'Purchase', customerId: order.customerId,
    orderId: order.id, leadKey: order.attribution?.lastLeadKey, eventTime: order.deal.dealDate,
    value: order.deal.dealAmount, currency: order.deal.currency });
}

export async function qualifiedFeedback(tx:Prisma.TransactionClient,customerId:string,eventTime:Date) {
  const lead=await tx.customerLeadAttribution.findFirst({where:{customerId,status:'MATCHED',occurredAt:{lte:eventTime}},orderBy:[{occurredAt:'desc'},{leadKey:'desc'}]});
  return enqueueFeedback(tx,{eventId:`qualified:${customerId}:v1`,eventName:'LeadQualified',customerId,leadKey:lead?.leadKey,eventTime});
}

export async function recomputeAdvertisingFeedback(input: unknown, user: Actor) {
  const { customerId } = z.object({ customerId: z.string().trim().min(1).max(191) }).parse(input);
  return retryTransaction(()=>db.$transaction(async tx => {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM Setting WHERE id = 'system' FOR UPDATE`);
    const c = await tx.customer.findFirst({where:{id:customerId,...scope(user)},include:{intelligence:true}});
    if(!c)throw new HttpError(404,'客户不存在或无访问权限');
    const leads=await tx.customerLeadAttribution.findMany({where:{customerId,status:'MATCHED'},orderBy:[{occurredAt:'desc'},{leadKey:'desc'}],
      select:{customerId:true,leadKey:true,status:true,occurredAt:true}});
    for(const source of leads)await leadFeedback(tx,source);
    // Keep an existing event and its locked lead, even when its source number is no longer readable.
    const firstOutbound=await tx.whatsAppMessage.findFirst({
      where:{...await allowedWaMessages(tx),customerId,direction:'OUTBOUND',
        OR:[{countsContact:true},{countsContact:null}],status:{notIn:['FAILED','PENDING','UNKNOWN','ENQUEUED','DELETED']}},
      orderBy:[{sentAt:'asc'},{id:'asc'}],select:{sentAt:true},
    });
    if(firstOutbound)await contactedFeedback(tx,customerId,firstOutbound.sentAt);
    const touchAt = (at: Date) => leads.find(lead => lead.occurredAt && lead.occurredAt <= at)?.leadKey;
    if (c.isQualified === true) await enqueueFeedback(tx, { eventId: `qualified:${customerId}:v1`, eventName: 'LeadQualified', customerId, leadKey: touchAt(c.updatedAt), eventTime: c.updatedAt });
    const manual = c.intelligence?.humanOverrides as Record<string, unknown> | null;
    if (manual?.intent === 'HIGH' && c.intelligence) await enqueueFeedback(tx, { eventId: `intent:${customerId}:v1`, eventName: 'HighIntentLead', customerId, leadKey: touchAt(c.intelligence.updatedAt), eventTime: c.intelligence.updatedAt });
    const quotes = await tx.quotation.findMany({ where: { customerId, status: 'SENT', sentAt: { not: null } } });
    for (const quote of quotes) await enqueueFeedback(tx, { eventId: `quote:${quote.id}:v1`, eventName: 'QuoteSent', customerId, leadKey: touchAt(quote.sentAt!), eventTime: quote.sentAt! });
    const orders = await tx.order.findMany({ where: { customerId, dealId: { not: null } }, select: { id: true } });
    for (const order of orders) await purchaseFeedback(tx, order.id);
    return tx.advertisingFeedback.findMany({ where: { customerId }, omit: { payload: true, response: true }, orderBy: { eventTime: 'desc' }, take: 100 });
  }));
}

/** At-least-once transport + stable event_id. Network calls are outside DB transactions. */
export async function deliverAdvertisingFeedback(input: unknown, user: Actor) {
  requireAdmin(user, '广告反馈投递需要管理员权限');
  const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(input);
  if (!feedbackConnection()) return { status: 'NOT_CONNECTED', sent: 0, failed: 0 };
  const now = new Date();
  const rows = await db.advertisingFeedback.findMany({ where: { customer: scope(user), sentAt: null, OR: [
    { status: { in: queuedStatuses }, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
    { status: 'PROCESSING', processingStartedAt: { lt: new Date(now.getTime() - 300_000) } },
  ] }, orderBy: { createdAt: 'asc' }, take: limit });
  return deliverRows(rows);
}

/** Manual retry overrides backoff for one failed row only. Never fall through to the batch selector. */
export async function retryFailedFeedback(id: string, user: Actor) {
  requireAdmin(user, '广告反馈重试需要管理员权限');
  const key = z.string().trim().min(1).max(191).parse(id);
  const row = await db.advertisingFeedback.findUnique({ where: { id: key, customer: scope(user) } });
  if (!row || row.id !== key) throw new HttpError(404, '广告反馈事件不存在');
  if (row.status !== 'FAILED' || row.sentAt) throw new HttpError(409, '只能重试未送达的失败事件');
  if (!feedbackConnection()) throw new HttpError(503, '广告反馈未启用或缺少数据集、回传令牌');
  return deliverRows([row], true);
}

async function deliverRows(rows: AdvertisingFeedback[], targeted = false) {
  let sent = 0, failed = 0;
  for (const row of rows) {
    let correction: ReturnType<typeof purchaseCorrection> = null;
    let orderVersion: Date | undefined;
    // retryCount also separates two FAILED versions written within the same millisecond.
    const version = { id: row.id, status: row.status, sentAt: null, updatedAt: row.updatedAt,
      retryCount: row.retryCount, customer: { deletedAt: null } };
    if (row.orderId || row.eventName === 'Purchase') {
      const order = row.orderId ? await db.order.findUnique({ where: { id: row.orderId },
        select: { customerId: true, status: true, updatedAt: true, deal: { select: purchaseDealFields } } }) : null;
      if (!order?.deal || order.status === 'CANCELLED' || order.customerId !== row.customerId) {
        await db.advertisingFeedback.updateMany({ where: version, data: { status: 'BUSINESS_CANCELLED', processingStartedAt: null } });
        if (targeted) throw new HttpError(409, '订单已取消或成交关联失效，无法重试');
        continue;
      }
      orderVersion = order.updatedAt;
      if (row.eventName === 'Purchase') correction = purchaseCorrection(row, order.deal);
    }
    const where = { ...version, ...(orderVersion ? { order: { updatedAt: orderVersion, status: { not: 'CANCELLED' } } } : {}) };
    const eventTime = correction?.eventTime ?? row.eventTime;
    const now = Date.now();
    if (eventTime.getTime() < now - 7 * 86400000 || eventTime.getTime() > now) {
      await db.advertisingFeedback.updateMany({ where, data: { ...correction, status: 'STALE', processingStartedAt: null } });
      if (targeted) throw new HttpError(409, '事件已过期或时间在未来，无法重试');
      continue;
    }
    const lead = row.leadKey ? await db.customerLeadAttribution.findUnique({ where: { leadKey: row.leadKey }, select: feedbackLeadFields }) : null;
    const snapshot = (correction?.payload ?? row.payload) as Prisma.JsonObject;
    const { payload, error } = snapshot?.event_id !== row.eventId
      ? { payload: snapshot, error: 'EVENT_ID_MISMATCH' }
      : channelPayload({ customerId: row.customerId, leadKey: row.leadKey, eventTime }, lead, snapshot);
    if (error) {
      // A blocked CTWA event must not silently fall back to a generic conversion. Defer it so other rows can drain.
      const unconfigured = error === 'CTWA_PAGE_ID_MISSING';
      const blocked = await db.advertisingFeedback.updateMany({ where, data: {
        ...correction, status: unconfigured ? 'NOT_CONNECTED' : 'FAILED', response: { error },
        processingStartedAt: null, nextAttemptAt: new Date(now + 3_600_000),
      } });
      if (targeted) throw new HttpError(unconfigured ? 503 : 409,
        unconfigured ? 'WhatsApp 回传缺少 META_PAGE_ID' : '事件或广告归因校验未通过，无法重试', { error });
      failed += blocked.count;
      continue;
    }
    const claim = new Date();
    // Repair legacy snapshots atomically with the claim. A concurrent order edit invalidates the read.
    const locked = await db.advertisingFeedback.updateMany({
      where, data: { ...correction, payload, status: 'PROCESSING', processingStartedAt: claim, retryCount: { increment: 1 } },
    });
    if (!locked.count) {
      if (targeted) throw new HttpError(409, '事件已被其他任务处理或订单已更新，请刷新');
      continue;
    }
    let accepted = false, result: Prisma.InputJsonValue = {};
    try {
      const response = await fetch(`https://graph.facebook.com/${graphVersion()}/${encodeURIComponent(process.env.META_DATASET_ID!)}/events`, {
        method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${process.env.META_CAPI_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: [payload] }), signal: AbortSignal.timeout(20_000),
      });
      const body = await response.json() as { events_received?: number; error?: { code?: number }; fbtrace_id?: string };
      accepted = response.ok && !body.error && body.events_received === 1;
      // Store diagnostics, never provider error prose that could contain a credential.
      result = { httpStatus: response.status, eventsReceived: body.events_received ?? 0, code: body.error?.code ?? null, traceId: body.fbtrace_id ?? null };
    } catch { result = { error: 'NETWORK_OR_RESPONSE_ERROR' }; }
    await db.advertisingFeedback.updateMany({ where: { id: row.id, status: 'PROCESSING', processingStartedAt: claim }, data: {
      status: accepted ? 'SENT' : 'FAILED', response: result, processingStartedAt: null, sentAt: accepted ? new Date() : null,
      nextAttemptAt: accepted ? null : new Date(Date.now() + Math.min(3600000, 60000 * 2 ** Math.min(row.retryCount, 6))),
    } });
    if (accepted) sent++; else failed++;
  }
  return { status: 'CONNECTED', sent, failed };
}
