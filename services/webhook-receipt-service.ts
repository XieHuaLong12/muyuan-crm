import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { WaAccountReview,waReviewReasons,type WaReviewCode } from './wa-receipt-account';
import { businessKey } from './wa-business-service';
import { type Actor,HttpError,requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { gupshupSource } from '@/lib/gupshup';
import { validateWhatsAppWebhook, ingestWhatsAppWebhook } from './whatsapp-webhook-service';
import { syncCustomerWorkflow } from './workflow-service';
import { updateWhatsAppStage } from './whatsapp-stage-service';
import { archiveMessageMediaQuietly } from './whatsapp-media-service';

type ReceiptKind = 'WHATSAPP' | 'META_LEADS';
const kindSchema = z.enum(['WHATSAPP', 'META_LEADS']);

// A masked reference for policy checks. Neither raw phone IDs nor callback
// payloads are sent back by the administrator review projection.
function accountKeys(payload:Record<string,unknown>,providerAccountId:string|null){
  if(providerAccountId)return [businessKey('gupshup',providerAccountId)];
  const parsed=z.object({entry:z.array(z.object({changes:z.array(z.object({
    value:z.object({metadata:z.object({phone_number_id:z.string().optional()}).optional()}).optional(),
  })).optional()})).optional()}).safeParse(payload);
  const ids=parsed.success?parsed.data.entry?.flatMap(e=>e.changes?.flatMap(c=>c.value?.metadata?.phone_number_id||[])||[])||[]:[];
  return [...new Set(ids.map(id=>businessKey('cloud_api',id)))];
}
const detailSchema=z.object({kind:kindSchema,providerAccountId:z.string().nullish(),app:z.string().nullish(),payload:z.record(z.unknown())});
export const reviewReason=(value:string|null)=>value&&Object.hasOwn(waReviewReasons,value)
  ?waReviewReasons[value as WaReviewCode]:'接收账号需要重新核对';

// Persist authenticated evidence before 2xx. Only the payload is stored, never headers/secrets.
export async function acceptWebhookReceipt(input: unknown, kind: ReceiptKind) {
  kindSchema.parse(kind);
  const payload = kind === 'WHATSAPP' ? validateWhatsAppWebhook(input) : z.record(z.unknown()).parse(input);
  const provider = kind === 'META_LEADS' ? 'META' : payload.object !== 'whatsapp_business_account' || typeof payload.gs_app_id === 'string' ? 'GUPSHUP' : 'WHATSAPP';
  const providerAccountId=provider==='GUPSHUP'?gupshupSource():null;
  const app=provider==='GUPSHUP'?process.env.GUPSHUP_APP_NAME?.trim()||null:null;
  const receipt = await db.$transaction(tx => tx.syncJob.create({ data: {
    provider, jobType: 'WEBHOOK_INBOX', status: 'PENDING',
    detail: { kind, providerAccountId, app,accountKeys:kind==='WHATSAPP'?accountKeys(payload,providerAccountId):[],payload: payload as Prisma.InputJsonObject },
  } }));
  return receipt.id;
}

export async function processWebhookReceipt(id: string) {
  z.string().min(1).max(191).parse(id);
  const receipt = await db.syncJob.findFirstOrThrow({ where: { id, jobType: 'WEBHOOK_INBOX' } });
  if (receipt.status === 'OK'||receipt.status==='REVIEW') return;
  const detail=detailSchema.parse(receipt.detail);
  await db.syncJob.update({ where: { id }, data: { status: 'RUNNING', error: null } });
  try {
    if (detail.kind === 'META_LEADS') {
      const { handleWebhookPayload } = await import('./meta-lead-service');
      const result = await handleWebhookPayload(detail.payload);
      if (result.error) throw new Error('META_LEAD_PROCESSING_FAILED');
      await db.syncJob.update({ where: { id }, data: { status: 'OK', completedAt: new Date(), processed: result.accepted, succeeded: result.accepted } });
      try { await (await import('./lead-alert-service')).deliverLeadAlerts(); }
      catch { console.error('[Lead alerts] RETRY_PENDING'); }
      return;
    }
    const result = await ingestWhatsAppWebhook(detail.payload,{provider:receipt.provider,providerAccountId:detail.providerAccountId??null,app:detail.app});
    await db.syncJob.update({ where: { id }, data: {status:result.accountReview?'REVIEW':'OK',error:result.accountReview??null,
      completedAt:new Date(),processed:result.received+result.outboundEchoes,succeeded:result.matchedCustomers} });
    if((result.accountReview||result.revisions!==undefined)&&!result.messageCustomerIds.length&&!result.mediaMessageIds.length)return;
    // Copy photos, voice notes, videos and documents (received, or sent from the phone) before the provider's link expires; a failure is retried on viewing.
    await archiveMessageMediaQuietly(result.mediaMessageIds);
    // New WhatsApp leads ring the phones like ad forms do.
    try { await (await import('./lead-alert-service')).deliverLeadAlerts(); }
    catch { console.error('[Lead alerts] RETRY_PENDING'); }
    for (const customerId of new Set(result.customerIds)) {
      try { await syncCustomerWorkflow(customerId); }
      catch { console.error('[WhatsApp Workflow] RETRY_PENDING'); }
      {
        try { await updateWhatsAppStage(customerId); }
        catch { console.error('[WhatsApp Analysis] RETRY_PENDING'); }
      }
    }
    // Touch records and reply judgements, for customer messages and for what salespeople sent from the phone.
    await (await import('./outreach-engine-service')).processOutreachQuietly(result.messageCustomerIds);
  } catch (error) {
    if(error instanceof WaAccountReview){
      await db.syncJob.update({where:{id},data:{status:'REVIEW',error:error.code,completedAt:new Date()}});
      return;
    }
    // Acknowledged evidence remains available if background ingestion fails or the process stops; retryWebhookReceipts()
    // processes it again. `failed` counts the attempts.
    await db.syncJob.update({ where: { id }, data: { status: 'FAILED', completedAt: new Date(), failed: Math.max(receipt.failed, 1), error: 'WEBHOOK_PROCESSING_FAILED' } });
    console.error('[Webhook Background] WEBHOOK_PROCESSING_FAILED');
  }
}

/** Administrator-only recovery. The browser cannot supply another target
 * number, body or provider. Replay locally, without invoking delivery, AI,
 * push alerts or remote attachment fetches. A second click loses the claim. */
export async function recheckWaReceipt(user:Actor,id:string,version:string){
  requireAdmin(user);
  const where={id,jobType:'WEBHOOK_INBOX',status:'REVIEW',provider:{in:['WHATSAPP','GUPSHUP']},completedAt:new Date(version)};
  const row=await db.syncJob.findFirst({where,select:{provider:true,detail:true,error:true}});
  if(!row)throw new HttpError(409,'这条记录已变化，请刷新列表重新核对');
  const detail=detailSchema.parse(row.detail);
  if(detail.kind!=='WHATSAPP')throw new HttpError(409,'该记录不属于接收账号核对范围');
  const keys=accountKeys(detail.payload,detail.providerAccountId??null);
  if(await db.inboxBusinessPolicy.count({where:{mode:'REVOKED',key:{in:keys}}}))
    throw new HttpError(403,'接收账号已停用，不可处理');
  const now=new Date();
  const claim=await db.syncJob.updateMany({where,data:{status:'RUNNING',actorId:user.id,completedAt:now}});
  if(!claim.count)throw new HttpError(409,'该记录已在处理，请刷新列表');
  let problem:string|null=null,processed=0,succeeded=0;
  try{
    const result=await ingestWhatsAppWebhook(detail.payload,{provider:row.provider,providerAccountId:detail.providerAccountId??null,app:detail.app});
    processed=result.received+result.outboundEchoes;
    succeeded=result.matchedCustomers;
    problem=result.accountReview??null;
  }catch(error){problem=error instanceof WaAccountReview?error.code:'WA_RECHECK_ERROR';}
  await db.$transaction([
    db.syncJob.update({where:{id},data:{status:problem?'REVIEW':'OK',error:problem,completedAt:new Date(),processed,succeeded}}),
    db.identityAudit.create({data:{entityType:'WA_RECEIPT_RECHECK',entityId:id,actorId:user.id,reason:'重新核对到达时的接收账号',detail:{result:problem||'OK'}}}),
  ]);
  return {message:problem?'仍待核对 · '+reviewReason(problem):'已按原接收账号重新处理，未主动外发'};
}

const RETRY_AFTER_MS = 2 * 60_000, STALLED_MS = 10 * 60_000, MAX_ATTEMPTS = 6, KEEP_TRYING_MS = 7 * 86_400_000;
/**
 * Webhooks whose processing failed (a busy database) or never finished (the server restarted after acknowledging
 * them) are processed again, oldest first: their messages and receipts would otherwise never reach the chat.
 * Processing is idempotent (messages by source key, receipts by receipt key), and each receipt is claimed first, so
 * overlapping runs never process it twice. Up to five retries over a week; the open CRM and the scheduled jobs call it.
 */
export async function retryWebhookReceipts(limit = 20) {
  const now = Date.now();
  const rows = await db.syncJob.findMany({
    where: { provider: { in: ['GUPSHUP', 'WHATSAPP', 'META'] }, jobType: 'WEBHOOK_INBOX', startedAt: { gte: new Date(now - KEEP_TRYING_MS) }, failed: { lt: MAX_ATTEMPTS }, OR: [
      { status: 'FAILED', completedAt: { lt: new Date(now - RETRY_AFTER_MS) } },
      { status: { in: ['PENDING', 'RUNNING'] }, startedAt: { lt: new Date(now - STALLED_MS) }, OR: [{ completedAt: null }, { completedAt: { lt: new Date(now - STALLED_MS) } }] },
    ] },
    select: { id: true, status: true, completedAt: true, failed: true }, orderBy: { startedAt: 'asc' }, take: limit,
  });
  let retried = 0;
  for (const row of rows) {
    // completedAt marks the attempt, so a parallel run no longer matches this receipt.
    const claim = await db.syncJob.updateMany({ where: { id: row.id, status: row.status, completedAt: row.completedAt, failed: row.failed },
      data: { status: 'RUNNING', completedAt: new Date(), failed: { increment: 1 } } });
    if (!claim.count) continue;
    await processWebhookReceipt(row.id);
    retried++;
  }
  return { retried };
}
