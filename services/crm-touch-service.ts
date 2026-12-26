import type {Prisma} from '@prisma/client';
import type {Actor} from '@/lib/auth';
import {db} from '@/lib/db';
import {socialThreadScope} from './social-policy';

/**
 * Social contact labels and linked ads are backed by restricted assets. Customer
 * ownership by itself does not grant access to the asset. The link keys are read
 * from *currently* visible threads, never from a cached task, audit or summary.
 */
export async function socialEvidence(user:Actor|undefined,ids?:string[],tx:Prisma.TransactionClient=db){
  const rows=user&&(!ids||ids.length)?await tx.socialThread.findMany({
    where:{AND:[socialThreadScope(user),{visitor:{customerId:ids?{in:ids}:{not:null}}}]},
    select:{visitor:{select:{key:true}},inquiryId:true},
  }):[];
  const normalized=[...new Set(rows.map(t=>'social:'+t.visitor.key))];
  const inquiries=[...new Set(rows.flatMap(t=>t.inquiryId?[t.inquiryId]:[]))];
  const leads:Prisma.CustomerLeadAttributionWhereInput={OR:[
    {source:{not:'SOCIAL'}},{source:'SOCIAL',id:{in:inquiries}},
  ]};
  const channels:Prisma.CrmChannelWhereInput={OR:[
    {source:{notIn:['SOCIAL_REVIEW','SOCIAL_UNLINKED']},NOT:{normalized:{startsWith:'social:'}}},
    {source:'SOCIAL_REVIEW',normalized:{in:normalized}},
  ]};
  const contacts:Prisma.ContactIdentityWhereInput={OR:[
    {kind:{not:'SOCIAL'}},{kind:'SOCIAL',normalized:{in:normalized},source:'SOCIAL_REVIEW'},
  ]};
  return {leads,channels,contacts};
}
