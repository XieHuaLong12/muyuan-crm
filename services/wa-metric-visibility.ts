import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { revokedWaMessages } from './wa-visibility';

/**
 * Old reply reviews, AI verdicts and outreach touches can contain text merged from
 * different accounts. The groupKey only references the first message. Do not
 * display or regenerate a mixed snapshot from an incomplete set of source rows.
 * Live conversation metrics still filter individual WhatsApp messages.
 */
export async function visibleWaHistory(tx:Prisma.TransactionClient=db):Promise<Prisma.CustomerWhereInput>{
  const blocked=await revokedWaMessages(tx);
  return blocked?{whatsappMessages:{none:blocked}}:{};
}

export async function restrictedWaHistory(ids:string[],tx:Prisma.TransactionClient=db){
  const blocked=await revokedWaMessages(tx);
  if(!blocked||!ids.length)return new Set<string>();
  const rows=await tx.whatsAppMessage.findMany({
    where:{customerId:{in:ids},...blocked},select:{customerId:true},distinct:['customerId'],
  });
  return new Set(rows.map(r=>r.customerId));
}
