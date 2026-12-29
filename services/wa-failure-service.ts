import { db } from '@/lib/db';
import { receiptError } from '@/lib/wa-receipt-error';
import type { FailureFact } from '@/lib/wa-delivery';
import { z } from 'zod';

// Keep sanitized diagnostics separate from replayable webhooks and message bodies.
// Keys are internal message ids (local rejection) or account-scoped receipt keys.
const kind = 'WA_DELIVERY_ERROR';
const idFor = (key: string) => 'wa_error_' + key;
const diagnostic = z.object({failureCode:z.string().max(32).nullable(),failureReason:z.string().max(500).nullable()});
export async function saveFailureDetail(key:string, failureCode:string|null|undefined, failureReason:string|null) {
  const id=idFor(key);
  const detail=diagnostic.parse({failureCode:failureCode??null,failureReason});
  await db.syncJob.upsert({where:{id},create:{id,provider:'WA_DELIVERY',jobType:kind,
    status:'OK',completedAt:new Date(),detail},update:{detail}});
}
export async function getFailureDetails(keys:string[]) {
  const facts=new Map<string, FailureFact>();
  if(!keys.length)return facts;
  const rows=await db.syncJob.findMany({where:{provider:'WA_DELIVERY',jobType:kind,id:{in:keys.map(idFor)}},select:{id:true,detail:true}});
  for(const row of rows){
    const result=diagnostic.safeParse(row.detail);
    if(result.success)facts.set(row.id.slice(idFor('').length),result.data);
  }
  return facts;
}
export async function rejectedSend(id:string, error:string, input?:unknown, httpStatus?:number){
  const {failureCode,failureReason}=input===undefined?{failureCode:'LOCAL_CHANGED',failureReason:null}:receiptError(input);
  const code=failureCode||((httpStatus && httpStatus>=400)?'HTTP_'+httpStatus:null);
  const message=await db.whatsAppMessage.update({where:{id},data:{status:'FAILED',failedAt:new Date()}});
  try { await saveFailureDetail(id,code,failureReason); }
  catch { console.warn('[WA] Failure detail unavailable'); }
  return {message,error:code&&!error.includes('['+code+']')&&code!=='LOCAL_CHANGED'?error+'（'+code+'）':error};
}
