import { db } from '@/lib/db';
import { describeDelivery, matchesReceipt, type DeliveryMessage, type DeliveryDiagnostic } from '@/lib/wa-delivery';
import { getFailureDetails } from './wa-failure-service';
import { isWithdrawnWa } from './wa-visibility';

export const deliveryFields={
  id:true,source:true,providerAccountId:true,providerMessageId:true,waMessageId:true,status:true,
  direction:true,messageType:true,sentAt:true,failedAt:true,deliveredAt:true,readAt:true,
} as const;
type Message = DeliveryMessage & {direction:string;messageType:string};

/** Call only after the conversation/customer read guard. One batch per page of messages. */
export async function deliveryForPage(page:Message[],admin:boolean){
  const result=new Map<string,DeliveryDiagnostic>();
  const rows=page.filter(m=>m.direction==='OUTBOUND'&&!isWithdrawnWa(m)&&['cloud_api','gupshup'].includes(m.source)&&m.providerAccountId);
  if(!rows.length)return result;
  const ids=[...new Set(rows.flatMap(m=>[m.providerMessageId,m.waMessageId].filter((s):s is string=>!!s)))];
  const receipts=ids.length?await db.whatsAppStatusReceipt.findMany({where:{
    provider:{in:[...new Set(rows.map(m=>m.source))]},accountId:{in:[...new Set(rows.map(m=>m.providerAccountId!))]},
    OR:[{gsId:{in:ids}},{messageId:{in:ids}}]}}):[];
  const failures=rows.filter(m=>m.status.toUpperCase()==='FAILED');
  const details=await getFailureDetails(failures.flatMap(m=>[m.id,...receipts.filter(r=>r.status==='FAILED'&&matchesReceipt(m,r)).map(r=>r.receiptKey)]));
  for(const m of rows){
    const matched=receipts.filter(r=>matchesReceipt(m,r)).sort((a,b)=>+b.createdAt-+a.createdAt);
    const problem=matched.find(r=>r.status==='FAILED'&&details.has(r.receiptKey));
    const d=describeDelivery(m,matched,details.get(problem?.receiptKey??m.id));
    if(!admin){d.providerMessageId=null;d.waMessageId=null;}
    result.set(m.id,d);
  }
  return result;
}
