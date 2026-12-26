import type {Prisma} from '@prisma/client';
import {db} from '@/lib/db';

type Tx=Prisma.TransactionClient;
const revoked=(tx:Tx)=>tx.inboxBusinessPolicy.findMany({where:{mode:'REVOKED'},select:{provider:true,accountId:true}});

/** A business can be recorded on the original row, on the canonical contact or both.
 * Honour a revocation on either path. Keep records with no identity read-only. */
export async function revokedWaMessages(tx:Tx=db):Promise<Prisma.WhatsAppMessageWhereInput|null>{
  const keys=await revoked(tx);
  return keys.length?{OR:[
    ...keys.map(k=>({source:k.provider,providerAccountId:k.accountId})),
    {conversation:{contact:{OR:keys}}},
  ]}:null;
}
export async function allowedWaMessages(tx:Tx=db):Promise<Prisma.WhatsAppMessageWhereInput>{
  const blocked=await revokedWaMessages(tx);
  return blocked?{NOT:blocked}:{};
}
export async function allowedUnmatched(tx:Tx=db):Promise<Prisma.WhatsAppUnmatchedMessageWhereInput>{
  const keys=await revoked(tx);
  return keys.length?{NOT:{OR:[
    ...keys.flatMap(k=>[
      {provider:k.provider,providerAccountId:k.accountId},
      {provider:k.provider,providerAccountId:null,accountPhone:k.accountId},
    ]),
    {canonicalConversation:{contact:{OR:keys}}},
  ]}}:{};
}
export async function allowedWaContacts(tx:Tx=db):Promise<Prisma.WhatsAppContactWhereInput>{
  const keys=await revoked(tx);
  return keys.length?{NOT:{OR:keys}}:{};
}
