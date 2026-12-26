import { enrichLead } from './crm-fields-service';
import { createHmac } from 'node:crypto';
import { safeEqual } from '@/lib/secret';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { Actor,requireAdmin } from '@/lib/auth';
import { canonicalEmail, canonicalPhone, metaLeadKey } from '@/lib/contact-identity';
import { extractLeadgenEvents, leadReceipts, receiptPayload, resolveLeadSource, SOURCE_REVIEW, type LeadgenEvent } from './meta-lead-source';
import { lockIdentity, resolveContact, rememberCustomerContacts, recordLeadAttribution } from './contact-identity-service';
import { retryTransaction } from '@/lib/transaction-retry';
import { mapLeadFields, type LeadField } from '@/lib/meta-lead-fields';
import { AD_LEAD_FRESH_HOURS } from '@/lib/constants';
import { fetchLeadAdSnapshot } from './meta-lead-ad-snapshot';
import { withPhoneCountry } from '@/lib/phone-country';
import { graphVersion } from '@/lib/meta-graph';

/**
 * Meta Facebook Lead Ads 接入
 *
 * 流程：Meta 推送 leadgen → 校验签名 → Graph API 取详情 → 映射 CRM 字段
 *       → 按 leadgenId 去重 → 关联或创建客户（阶段 NEW）
 *
 * 两道防线：
 *   1. X-Hub-Signature-256（HMAC SHA256，用 META_APP_SECRET）——防伪造推送
 *   2. MetaLeadEvent.leadgenId 唯一约束 —— 防 Meta 重复推送造成重复客户
 */

const DAY = 86_400_000;
const CLAIM_TIMEOUT_MS = 5 * 60_000;

function safeReason(value: unknown) {
  if (value instanceof Prisma.PrismaClientKnownRequestError) {
    const column = typeof value.meta?.column_name === 'string' ? ` column ${value.meta.column_name}` : '';
    return `Prisma ${value.code}${column}`;
  }
  const message = value instanceof Error ? value.message : String(value);
  const token = process.env.META_PAGE_ACCESS_TOKEN;
  return (token ? message.replaceAll(token, '[redacted]') : message).slice(0, 2000);
}

export { graphVersion, extractLeadgenEvents, type LeadgenEvent };

/**
 * R2：校验 Meta 的 X-Hub-Signature-256。
 * 用原始请求体做 HMAC，任何解析后的对象都不行 —— 必须传 raw body。
 */
export function verifyMetaSignature(rawBody: string, header: string | null) {
  const secret = process.env.META_APP_SECRET;
  if (!secret) return { ok: false, reason: 'META_APP_SECRET 未配置' } as const;
  if (!header) return { ok: false, reason: '缺少 x-hub-signature-256 请求头' } as const;

  const expected = `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
  return safeEqual(expected, header) ? ({ ok: true } as const) : ({ ok: false, reason: '签名不匹配' } as const);
}

/** RECEIVED is pending work, not a completed import. Only completed states can be skipped. */
export function shouldSkipProcessedLead(status: string): boolean {
  return status === 'CREATED' || status === 'LINKED';
}

const graphLead = z.object({
  id: z.string().min(1),
  page_id: z.string().optional(),
  created_time: z.union([z.string(), z.number()]).nullish(),
  ad_id: z.string().nullish(),
  adset_id: z.string().optional(),
  campaign_id: z.string().optional(),
  ad_name: z.string().optional(),
  adset_name: z.string().optional(),
  campaign_name: z.string().optional(),
  form_id: z.string().optional(),
  platform: z.string().optional(),
  field_data: z.array(
    z.object({
      name: z.string().default(''),
      values: z.array(z.string()).default([]),
    }),
  ).default([]),
});

export type GraphLead = z.infer<typeof graphLead>;
/** Validates one lead row returned by GET /{form_id}/leads (same shape as the single-lead read). */
export function parseGraphLead(row: unknown) {
  const parsed = graphLead.safeParse(row);
  return parsed.success ? parsed.data : null;
}
export const GRAPH_LEAD_FIELDS = 'id,created_time,field_data,form_id,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,platform';

/** Leads made by Meta's Lead Ads Testing Tool carry placeholders such as "<test lead: dummy data for email>". */
export const TEST_LEAD_NOTE = 'Meta 线索测试工具生成的占位数据，没有真实联系方式；能看到这条说明接入已打通';
export function isTestLead(lead: { field_data: { values: string[] }[] }) {
  return lead.field_data.some(field => field.values.some(value => /test lead|dummy data/i.test(value)));
}

/** Failures caused by the lead's own data need a person; everything else is retried automatically. */
export function needsHuman(error: string) {
  return error.includes(SOURCE_REVIEW) || /AMBIGUOUS|缺少可确认|回收站/.test(error);
}
/** 1, 2, 4 … minutes between automatic retries, capped at one hour. */
export function retryDelayMs(attempts: number) {
  return Math.min(60, 2 ** Math.max(0, attempts - 1)) * 60_000;
}

/**
 * 调用 Graph API 取线索详情。
 * 失败时返回错误原因而不是抛异常 —— 调用方要把失败落库，便于排查。
 */
export async function fetchLead(leadgenId: string) {
  const token = process.env.META_PAGE_ACCESS_TOKEN;
  if (!token) return { ok: false as const, error: 'META_PAGE_ACCESS_TOKEN 未配置' };

  const url = new URL(`https://graph.facebook.com/${graphVersion()}/${encodeURIComponent(leadgenId)}`);
  url.searchParams.set('fields', GRAPH_LEAD_FIELDS);

  try {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${token}` } });
    const text = await response.text();
    if (!response.ok) {
      let graphCode: number | undefined;
      let graphSubcode: number | undefined;
      let graphMessage = '请求失败';
      try {
        const responseError = JSON.parse(text) as { error?: { code?: number; error_subcode?: number; message?: string } };
        graphCode = responseError.error?.code;
        graphSubcode = responseError.error?.error_subcode;
        graphMessage = responseError.error?.message || graphMessage;
      } catch { /* Non-JSON error response: HTTP status remains diagnostic. */ }
      const error = safeReason(`Graph API HTTP ${response.status}${graphCode === undefined ? '' : ` code ${graphCode}`}${graphSubcode === undefined ? '' : ` subcode ${graphSubcode}`}: ${graphMessage}`);
      return { ok: false as const, error, httpStatus: response.status, graphCode };
    }
    const parsed = graphLead.safeParse(JSON.parse(text));
    if (!parsed.success) return { ok: false as const, error: `Graph API HTTP ${response.status}: 返回格式异常` };
    return { ok: true as const, lead: parsed.data, raw: text };
  } catch (error) {
    return { ok: false as const, error: `Graph API 请求失败: ${safeReason(error)}` };
  }
}

/** 收件管理员：自动线索的操作人；负责人由分配规则在事务内决定（待分配池或轮流分配）。 */
async function defaultActor(): Promise<Actor> {
  return (await import('./lead-assignment-service')).intakeAdmin();
}

async function mark(id: string, claimedAt: Date, status: 'FAILED' | 'LINKED', customerId: string | null, error = '', rawPayload?: Prisma.InputJsonValue) {
  const reason = safeReason(error);
  const current = await db.metaLeadEvent.findUnique({ where: { leadgenId: id }, select: { attempts: true } });
  const attempts = (current?.attempts ?? 0) + (status === 'FAILED' ? 1 : 0);
  const result = await db.metaLeadEvent.updateMany({
    where: { leadgenId: id, status: 'PROCESSING', processingStartedAt: claimedAt },
    data: { rawPayload, status, customerId, error: reason, processingStartedAt: null, attempts,
      nextAttemptAt: status === 'FAILED' && !needsHuman(reason) ? new Date(Date.now() + retryDelayMs(attempts)) : null },
  });
  if (result.count !== 1) throw new Error('Meta lead processing claim expired');
}

const recordedSource = { leadId: true, formId: true, adId: true, occurredAt: true, customerId: true } as const;

/** Replays only fill holes in an existing match. No reassignment, new submission, order update or feedback delivery. */
async function completeRecordedSource(event: LeadgenEvent, payload: unknown, polled?: GraphLead) {
  return retryTransaction(() => db.$transaction(async tx => {
    await lockIdentity(tx);
    const leadKey = metaLeadKey(event.leadgenId);
    const stored = await tx.metaLeadEvent.findUniqueOrThrow({ where: { leadgenId: event.leadgenId } });
    if (!shouldSkipProcessedLead(stored.status) || stored.error.includes(SOURCE_REVIEW)) return stored.error;
    const recorded = await tx.customerLeadAttribution.findUnique({ where: { leadKey }, select: recordedSource });
    if (!stored.customerId || !recorded || recorded.customerId !== stored.customerId) {
      const error = SOURCE_REVIEW + '：历史留资与客户关联缺失或不一致，待人工核对';
      await tx.metaLeadEvent.update({ where: { id: stored.id }, data: { error } });
      return error;
    }
    const raw = z.record(z.unknown()).safeParse(stored.rawPayload);
    const previous = raw.success ? raw.data : {};
    const receipts = leadReceipts(event.leadgenId, stored.rawPayload, payload);
    const graph = polled ?? parseGraphLead(previous.lead) ?? { id: event.leadgenId };
    const form = await tx.metaLeadForm.findUnique({ where: { formId: stored.formId || event.formId }, select: { pageId: true } });
    const source = resolveLeadSource({ event, graph, receipts, stored, recorded, formPageId: form?.pageId,
      configuredPageId: process.env.META_PAGE_ID?.trim(), polledFormId: polled && event.formId });
    const { adId, occurredAt, reason } = source;
    const rawPayload = { ...previous, webhook: receiptPayload(receipts), review: source.review } as Prisma.InputJsonValue;
    if (reason) {
      await tx.metaLeadEvent.update({ where: { id: stored.id }, data: { error: reason, rawPayload } });
      return reason;
    }
    if ((!adId || (stored.adId && recorded.adId)) && (!occurredAt || (stored.metaCreatedAt && recorded.occurredAt))) return '';
    await tx.metaLeadEvent.update({ where: { id: stored.id }, data: {
      adId: stored.adId || adId, metaCreatedAt: stored.metaCreatedAt || occurredAt, rawPayload,
    } });
    // Never use today's ad directory to invent a historical creative.
    if ((!recorded.adId && adId) || (!recorded.occurredAt && occurredAt)) {
      await tx.customerLeadAttribution.update({ where: { leadKey }, data: {
        adId: recorded.adId || adId, occurredAt: recorded.occurredAt || occurredAt,
      } });
    }
    if (!recorded.occurredAt && !stored.metaCreatedAt && occurredAt) {
      // Legacy imports used their processing time when Graph omitted created_time. Never edit a CSV submission.
      await tx.leadSubmission.updateMany({ where: { eventKey: leadKey, customerId: stored.customerId,
        filename: { in: ['Meta webhook', 'Meta 定时补拉'] } }, data: { occurredAt } });
      if (stored.status === 'CREATED') await tx.customer.updateMany({
        where: { id: stored.customerId, inquiryAt: null, deletedAt: null }, data: { inquiryAt: occurredAt },
      });
    }
    return '';
  }));
}

/** 处理单条 leadgen 事件，校验归属后再关联或创建客户。 */
export async function handleLeadgenEvent(event: LeadgenEvent, payload: unknown, requestId?: string, options: { prefetched?: { lead: GraphLead; raw: string } } = {}) {
  const existing = await db.metaLeadEvent.findUniqueOrThrow({ where: { leadgenId: event.leadgenId } });
  if (shouldSkipProcessedLead(existing.status)) {
    const reason = existing.error.includes(SOURCE_REVIEW) ? existing.error
      : await completeRecordedSource(event, payload, options.prefetched?.lead);
    return { leadgenId: event.leadgenId, status: 'SKIPPED' as const, customerId: existing.customerId, reason: reason || '已处理过该 leadgen_id' };
  }
  if (existing.error.includes(SOURCE_REVIEW)) {
    return { leadgenId: event.leadgenId, status: 'FAILED' as const, customerId: existing.customerId, reason: existing.error };
  }

  const receipts = leadReceipts(event.leadgenId, existing.rawPayload, payload);
  const webhook = receiptPayload(receipts);
  const claimedAt = new Date();
  const claim = await db.metaLeadEvent.updateMany({
    where: {
      leadgenId: event.leadgenId,
      NOT: { error: { contains: SOURCE_REVIEW } },
      OR: [
        { status: { in: ['RECEIVED', 'FAILED'] } },
        { status: 'PROCESSING', processingStartedAt: { lt: new Date(claimedAt.getTime() - CLAIM_TIMEOUT_MS) } },
      ],
    },
    data: { status: 'PROCESSING', processingStartedAt: claimedAt, error: '',
      ...(receipts.length > 0 && { rawPayload: { webhook } }) },
  });
  if (claim.count !== 1) {
    const current = await db.metaLeadEvent.findUniqueOrThrow({ where: { leadgenId: event.leadgenId }, select: { status: true, customerId: true } });
    if (shouldSkipProcessedLead(current.status)) {
      const reason = await completeRecordedSource(event, payload, options.prefetched?.lead);
      return { leadgenId: event.leadgenId, status: 'SKIPPED' as const, customerId: current.customerId, reason: reason || '已处理过该 leadgen_id' };
    }
    return { leadgenId: event.leadgenId, status: 'FAILED' as const, customerId: null, reason: '同一 leadgen_id 正在处理，稍后重试' };
  }

  try {
    // The form poll already holds the full lead; the webhook and retries read it from Graph.
    const lead = options.prefetched ? { ok: true as const, ...options.prefetched } : await fetchLead(event.leadgenId);
    if (!lead.ok) {
      console.error('[meta-lead] graph api failed', { requestId, leadgenId: event.leadgenId, httpStatus: lead.httpStatus, graphCode: lead.graphCode });
      await mark(event.leadgenId, claimedAt, 'FAILED', null, lead.error);
      return { leadgenId: event.leadgenId, status: 'FAILED' as const, customerId: null, reason: lead.error };
    }
    console.info('[meta-lead] lead fetched', { requestId, leadgenId: event.leadgenId });

    const [formSnapshot, recorded] = await Promise.all([
      db.metaLeadForm.findUnique({ where: { formId: lead.lead.form_id || event.formId || existing.formId }, select: { name: true, pageId: true } }),
      db.customerLeadAttribution.findUnique({ where: { leadKey: metaLeadKey(event.leadgenId) }, select: recordedSource }),
    ]);
    const source = resolveLeadSource({ event, receipts, graph: lead.lead, stored: existing, recorded,
      configuredPageId: process.env.META_PAGE_ID?.trim(), formPageId: formSnapshot?.pageId,
      polledFormId: options.prefetched && event.formId });
    if (source.identityConflict) {
      // Do not persist answers belonging to a different Page, form or lead.
      await mark(event.leadgenId, claimedAt, 'FAILED', null, source.reason, { webhook, review: source.review });
      return { leadgenId: event.leadgenId, status: 'FAILED' as const, customerId: null, reason: source.reason };
    }
    const { adId, occurredAt, formId } = source;
    // Legacy reconciliation also reads the archived submission. Only archive confirmed source values there.
    const archived = JSON.parse(lead.raw);
    if (source.review?.conflicts.includes('ad_id')) {
      for (const key of ['ad_id','ad_name','campaign_id','campaign_name','adset_id','adset_name'] as const) {
        delete archived[key];
        delete lead.lead[key];
      }
    }
    if (source.review?.conflicts.includes('created_time')) delete archived.created_time;
    const submissionSource = { ...archived, ...(adId && { ad_id: adId }), ...(occurredAt && { created_time: occurredAt.toISOString() }) };
    const fields: LeadField[] = lead.lead.field_data.flatMap(item =>
      item.values.map(value => ({ name: item.name, label: item.name, value })),
    );
    const mapped = mapLeadFields(fields, { leadgenId: event.leadgenId, formId });
    const actor = await defaultActor();
    const region=/^[a-z]{2}$/i.test(mapped.country)?mapped.country:undefined;
    const candidatePhones=[canonicalPhone(mapped.whatsapp,region,true),canonicalPhone(mapped.phone,region,true)].filter((p):p is string=>!!p);
    const phoneE164=candidatePhones[0]||null;
    const emailNormalized=canonicalEmail(mapped.email);
    const adSnapshot = await fetchLeadAdSnapshot(adId || undefined);
    const attribution = { adId, formId, pageId: source.pageId, campaignId: lead.lead.campaign_id || adSnapshot?.campaign_id || null,
      rawPayload: { webhook, lead: archived, ...(source.review && { review: source.review }) } as Prisma.InputJsonValue };
    return await retryTransaction(()=>db.$transaction(async tx=>{
      await lockIdentity(tx);
      const resolved=await resolveContact({leadId:event.leadgenId,phones:candidatePhones,email:mapped.email},tx);
      let customerId:string|null=resolved.status==='MATCHED'?resolved.customerId:null;
      let status:'CREATED'|'LINKED'|'FAILED'=customerId?'LINKED':'FAILED';
      if(customerId){
        const active=await tx.customer.findUniqueOrThrow({where:{id:customerId},select:{deletedAt:true}});
        if(active.deletedAt)throw new Error('该留资关联回收站客户，请人工恢复后重试');
      }
      const assignment=await import('./lead-assignment-service');
      let intake:Awaited<ReturnType<typeof assignment.resolveIntakeOwner>>|null=null;
      if(resolved.status==='UNMATCHED'&&(phoneE164||emailNormalized)){
        const settings=await tx.setting.findUniqueOrThrow({where:{id:'system'}});
        intake=await assignment.resolveIntakeOwner(tx);
        const customer=await tx.customer.create({data:{name:mapped.name,companyName:mapped.companyName,...withPhoneCountry({country:mapped.country,countryCode:region||'',phone:mapped.phone,whatsapp:mapped.whatsapp}),
          whatsappNormalized:phoneE164?.slice(1)||'',email:emailNormalized||'',
          source:['ig','instagram'].includes(lead.lead.platform?.toLowerCase()??'')?'INSTAGRAM':'FACEBOOK',sourceDetail:lead.lead.ad_name||'Facebook Ads',purchaseType:mapped.purchaseType,productInterest:mapped.productInterest,
          quantity:mapped.quantity,purchaseTimeline:mapped.purchaseTimeline,notes:mapped.notes,stage:'NEW',stageSource:'SYSTEM',ownerId:intake.ownerId,currency:settings.currency,inquiryAt:occurredAt}});
        customerId=customer.id;status='CREATED';
        await tx.stageHistory.create({data:{customerId,toStage:'NEW',changedBy:actor.id,note:'Meta Lead webhook'}});
      }
      await recordLeadAttribution(tx,{leadKey:metaLeadKey(event.leadgenId),leadId:event.leadgenId,customerId,status:customerId?'MATCHED':resolved.status,
        matchMethod:customerId?(status==='CREATED'?'CREATED':resolved.method):resolved.method,confidence:customerId?100:0,
        occurredAt,phoneRaw:mapped.whatsapp||mapped.phone,phoneE164,emailNormalized,platform:lead.lead.platform||null,
        accountId:adSnapshot?.account_id||null,campaignId:lead.lead.campaign_id||adSnapshot?.campaign_id||null,campaignName:lead.lead.campaign_name||adSnapshot?.campaign?.name||null,adsetId:lead.lead.adset_id||adSnapshot?.adset_id||null,adsetName:lead.lead.adset_name||adSnapshot?.adset?.name||null,
        adId,adName:lead.lead.ad_name||adSnapshot?.name||null,creativeId:adSnapshot?.creative?.id||null,creativeName:adSnapshot?.creative?.name||null,formId:formId||null,formName:formSnapshot?.name||null,source:'WEBHOOK',answers:archived},
        [mapped.phone,mapped.whatsapp].flatMap(raw=>{const normalized=canonicalPhone(raw,undefined,true);return normalized?[{raw,normalized}]:[];}));
      let repeatSubmission=false;
      if(customerId){
        await rememberCustomerContacts(tx,customerId,'META_WEBHOOK');
        const submission=await tx.leadSubmission.findUnique({where:{eventKey:metaLeadKey(event.leadgenId)}});
        if(!submission){
          if(status==='LINKED')await enrichLead(tx,customerId,{...mapped},metaLeadKey(event.leadgenId),occurredAt||new Date());
          const previous=await tx.leadSubmission.aggregate({where:{customerId},_max:{ordinal:true}});
          await tx.leadSubmission.create({data:{customerId,eventKey:metaLeadKey(event.leadgenId),leadId:event.leadgenId,ordinal:(previous._max.ordinal||0)+1,
            occurredAt:occurredAt||new Date(),values:JSON.stringify(mapped),raw:JSON.stringify(submissionSource),filename:options.prefetched?'Meta 定时补拉':'Meta webhook',fileHash:'',translationPending:'[]'}});
          // A backfilled old submission is recorded but does not ask the owner to call within minutes.
          repeatSubmission=status==='LINKED'&&(!occurredAt||Date.now()-occurredAt.getTime()<AD_LEAD_FRESH_HOURS*3600_000);}
      }
      // Assignment runs after the lead ledger exists, so a fresh ad lead gets the short first-contact deadline.
      if(status==='CREATED'&&customerId&&intake)await assignment.enterIntake(tx,customerId,actor.id,intake,'Meta 线索表单');
      if(repeatSubmission&&customerId)await assignment.flagRepeatSubmission(tx,customerId,{leadKey:event.leadgenId,formName:formSnapshot?.name||null,adName:lead.lead.ad_name||adSnapshot?.name||null},actor.id);
      const contactIssue=customerId?'':resolved.status==='AMBIGUOUS'?'AMBIGUOUS：联系方式对应多个客户，等待人工认领'
        :isTestLead(lead.lead)?`缺少可确认的手机号或邮箱：${TEST_LEAD_NOTE}`:'缺少可确认的手机号或邮箱，等待人工认领';
      const reason = [source.reason, contactIssue].filter(Boolean).join('；');
      const updated=await tx.metaLeadEvent.updateMany({where:{leadgenId:event.leadgenId,status:'PROCESSING',processingStartedAt:claimedAt},
        data:{...attribution,status,customerId,error:reason,processingStartedAt:null,metaCreatedAt:occurredAt,nextAttemptAt:null}});
      if(updated.count!==1)throw new Error('Meta lead processing claim expired');
      return {leadgenId:event.leadgenId,status,customerId,reason};
    }));
  } catch (error) {
    const reason = safeReason(error);
    console.error('[meta-lead] customer processing failed', { requestId, leadgenId: event.leadgenId, errorType: error instanceof Error ? error.name : 'unknown' });
    await mark(event.leadgenId, claimedAt, 'FAILED', null, reason);
    return { leadgenId: event.leadgenId, status: 'FAILED' as const, customerId: null, reason };
  }
}

/** 先登记，再等待处理完成才 ACK；Graph 或数据库失败由 Meta 重试。 */
export async function handleWebhookPayload(body: unknown, requestId?: string) {
  let events: LeadgenEvent[];
  try {
    events = extractLeadgenEvents(body);
  } catch (error) {
    return { accepted: 0, results: [], error: error instanceof Error ? error.message : String(error) };
  }
  console.info('[meta-lead] payload parsed', { requestId, accepted: events.length });
  if (!events.length) return { accepted: 0, results: [], error: '' };

  // Keep each registration independent of the other leads in this signed batch.
  const grouped = new Map<string, LeadgenEvent[]>();
  for (const event of events) {
    const rows = grouped.get(event.leadgenId) ?? [];
    rows.push(event);
    grouped.set(event.leadgenId, rows);
  }
  const receipts = new Map<string, ReturnType<typeof receiptPayload>>();
  for (const [id, rows] of grouped) {
    const event = rows[0];
    const rawPayload = receiptPayload(rows);
    receipts.set(id, rawPayload);
    await db.metaLeadEvent.upsert({
      where: { leadgenId: event.leadgenId },
      create: { leadgenId: event.leadgenId, pageId: event.pageId, formId: event.formId, rawPayload, error: '' },
      update: {},
    });
  }

  // Await processing before ACK: detached promises can be terminated after the HTTP response
  // on short-lived hosting runtimes. Meta can retry a failed request; completed leads are idempotent.
  const results = [];
  for (const event of events) {
    results.push(await handleLeadgenEvent(event, receipts.get(event.leadgenId), requestId));
    const result=results.at(-1)!;
    // Preserve the delivery outcome independently of the one logical inquiry. Neither
    // downstream assignment nor advertising feedback is replayed for this receipt.
    if(result.status==='SKIPPED')await db.identityAudit.create({data:{
      entityType:'META_REPLAY',entityId:event.leadgenId,toCustomerId:result.customerId,
      actorId:'SYSTEM',reason:'同一表单事件已处理，未重复建档或创建任务',
    }});
  }

  if(results.some(r=>r.customerId&&r.status!=='SKIPPED'))try{await (await import('./identity-chain-service')).reconcilePendingIdentityMessages({limit:50},await defaultActor());}catch{console.error('[meta-lead] conversation reconciliation remains pending');}
  const failures = results.filter(result => result.status === 'FAILED');
  return {
    accepted: events.length,
    results,
    error: failures.length ? `${failures.length} leadgen event(s) failed; see MetaLeadEvent.error` : '',
  };
}

/** 供测试与排查：读取最近的 Meta 线索事件。 */
export async function recentMetaLeadEvents(limit = 20) {
  return db.metaLeadEvent.findMany({
    orderBy: { createdAt: 'desc' },
    take: Math.min(limit, 100),
    select: { id: true, leadgenId: true, formId: true, status: true, error: true, customerId: true, createdAt: true },
  });
}

/** Recover persisted failures even after a provider's retry window has ended. */
export async function retryPendingMetaLeads(input:unknown,user:Actor){
  requireAdmin(user, '留资重试需要管理员权限');
  const {limit,eventId}=z.object({limit:z.coerce.number().int().min(1).max(50).default(3),eventId:z.string().trim().min(1).max(191).optional()}).parse(input);
  if(!process.env.META_PAGE_ACCESS_TOKEN)return {status:'NOT_CONNECTED',succeeded:0,failed:0};
  const rows=await db.metaLeadEvent.findMany({where:{...(eventId?{id:eventId}:{}),OR:[{status:'RECEIVED'},{status:'FAILED',NOT:[{error:{contains:SOURCE_REVIEW}},{error:{contains:'AMBIGUOUS'}},{error:{contains:'缺少可确认'}},{error:{contains:'回收站'}}]},{status:'PROCESSING',processingStartedAt:{lt:new Date(Date.now()-CLAIM_TIMEOUT_MS)}}]},orderBy:{createdAt:'asc'},take:limit});
  const job=await db.syncJob.create({data:{provider:'META',jobType:'LEAD_RETRY',status:'RUNNING',actorId:user.id}});
  let succeeded=0,failed=0;
  for(const row of rows)try{const result=await handleLeadgenEvent({leadgenId:row.leadgenId,pageId:row.pageId,formId:row.formId},row.rawPayload);if(result.status==='FAILED')failed++;else succeeded++;}catch{failed++;}
  await db.syncJob.update({where:{id:job.id},data:{status:failed?'PARTIAL':'OK',completedAt:new Date(),processed:rows.length,succeeded,failed,error:failed?'LEAD_RETRY_FAILED':null}});
  return {status:'CONNECTED',succeeded,failed};
}

/**
 * Scheduled retry honouring each event's back-off. Also picks up webhook registrations that never
 * finished (the request died after RECEIVED) and stale processing claims.
 */
export async function retryDueMetaLeads(limit=20){
  if(!process.env.META_PAGE_ACCESS_TOKEN)return {status:'NOT_CONNECTED' as const,succeeded:0,failed:0};
  const now=new Date();
  const rows=await db.metaLeadEvent.findMany({where:{OR:[
    {status:'RECEIVED',createdAt:{lt:new Date(now.getTime()-2*60_000)}},
    {status:'FAILED',OR:[{nextAttemptAt:{lte:now}},{nextAttemptAt:null,attempts:0}],NOT:[{error:{contains:SOURCE_REVIEW}},{error:{contains:'AMBIGUOUS'}},{error:{contains:'缺少可确认'}},{error:{contains:'回收站'}}]},
    {status:'PROCESSING',processingStartedAt:{lt:new Date(now.getTime()-CLAIM_TIMEOUT_MS)}},
  ]},orderBy:{createdAt:'asc'},take:limit});
  let succeeded=0,failed=0;
  for(const row of rows){
    try{const result=await handleLeadgenEvent({leadgenId:row.leadgenId,pageId:row.pageId,formId:row.formId},row.rawPayload);if(result.status==='FAILED')failed++;else succeeded++;}
    catch{failed++;}
  }
  return {status:'CONNECTED' as const,succeeded,failed};
}

export { DAY };
