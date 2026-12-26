import type { CustomerDemandField, Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { HttpError, scope, type Actor } from '@/lib/auth';
import { taskScope } from '@/lib/task-scope';
import { allowedWaMessages,revokedWaMessages } from './wa-visibility';
import { restrictedWaHistory } from './wa-metric-visibility';
import { socialThreadScope } from './social-policy';

type Tx=Prisma.TransactionClient;

/** Keep imported rows with no canonical conversation. A linked room must still belong to this customer. */
export async function legacyWaRows(customerId:string,user?:Actor,tx:Tx=db):Promise<Prisma.WhatsAppMessageWhereInput>{
  return {customerId,customer:user?scope(user):{deletedAt:null},...await allowedWaMessages(tx),
    OR:[{conversationId:null},{conversation:{contact:{customerId,status:{in:['MANUAL','MATCHED']}}}}]};
}

/** Incremental analysis stores a whole-customer cursor. A partial rebuild would overwrite the
 * original summary and permanently lose messages before that cursor if access later returned. */
export async function requireFullWaHistory(user:Actor,customerId:string,tx:Tx=db){
  const owned=await tx.customer.count({where:{id:customerId,...scope(user)}});
  if(!owned)throw new HttpError(404,'客户不存在或无权访问');
  if((await restrictedWaHistory([customerId],tx)).size)throw new HttpError(403,'历史包含已停用业务号，暂不可使用合并分析');
}

/** Combines with role and ownership filters. This clause alone never grants access. */
export async function visibleLegacyTaskSource(tx:Tx=db):Promise<Prisma.TaskWhereInput>{
  const blocked=await revokedWaMessages(tx);
  return blocked?{NOT:{AND:[{source:'AI'},{customer:{is:{whatsappMessages:{some:blocked}}}}]}}:{};
}
export async function visibleLegacyTasks(user:Actor,tx:Tx=db):Promise<Prisma.TaskWhereInput>{
  return {...taskScope(user),...await visibleLegacyTaskSource(tx)};
}

/** Confirmed handovers keep private quotations. WA operation keys are SHA-256 business
 * identifiers. A social handover additionally requires live DM access to the same customer.
 * V4.1 notes have no immutable list of source ids, so suppress older notes after a withdrawal
 * on that thread. No follow-up or audit marker is deleted. */
export async function visibleLegacyFollowUps(user?:Actor,tx:Tx=db):Promise<Prisma.FollowUpWhereInput>{
  const markers=await tx.inboxOperation.findMany({where:{action:'HANDOVER'},
    select:{assetId:true,threadId:true,reference:true,audience:true,createdAt:true}});
  if(!markers.length)return {};
  const hidden=new Set(markers.filter(m=>m.audience!=='DM').map(m=>m.reference));
  const isWa=(m:typeof markers[number])=>/^[a-f0-9]{64}$/.test(m.assetId);
  const wa=markers.filter(isWa);
  const social=markers.filter(m=>!isWa(m));
  if(wa.length){
    const [policies,blocked]=await Promise.all([
      tx.inboxBusinessPolicy.findMany({where:{mode:'REVOKED'},select:{key:true}}),revokedWaMessages(tx),
    ]);
    const disabled=new Set(policies.map(p=>p.key));
    const rooms=blocked?await tx.whatsAppMessage.findMany({
      where:{...blocked,conversationId:{in:wa.map(m=>m.threadId)}},select:{conversationId:true},distinct:['conversationId'],
    }):[];
    const mixed=new Set(rooms.map(r=>r.conversationId));
    for(const m of wa)if(disabled.has(m.assetId)||mixed.has(m.threadId))hidden.add(m.reference);
  }
  if(social.length){
    const [threads,notes]=await Promise.all([
      user?tx.socialThread.findMany({
        where:{AND:[socialThreadScope(user),{id:{in:social.map(m=>m.threadId)},kind:'DM',purgePending:false,
          visitor:{customerId:{not:null}},asset:{purgePending:false},messages:{some:{deletedAt:null}}}]},
        select:{id:true,assetId:true,visitor:{select:{customerId:true}},
          messages:{where:{deletedAt:{not:null}},orderBy:{deletedAt:'desc'},take:1,select:{deletedAt:true}}},
      }):[],
      tx.followUp.findMany({where:{id:{in:social.map(m=>m.reference)}},select:{id:true,customerId:true}}),
    ]);
    const viewed=new Map(threads.map(t=>[t.id,t])),owners=new Map(notes.map(n=>[n.id,n.customerId]));
    for(const m of social){
      const thread=viewed.get(m.threadId),withdrawn=thread?.messages[0]?.deletedAt;
      if(!thread||thread.assetId!==m.assetId||thread.visitor.customerId!==owners.get(m.reference)
        ||(withdrawn&&withdrawn>=m.createdAt))hidden.add(m.reference);
    }
  }
  return hidden.size?{id:{notIn:[...hidden]}}:{};
}

const normalized=(s:string)=>s.trim().toLowerCase().replace(/\s+/gu,' ');

/** V3 demand rows have no message id. When a customer has inaccessible history, show a machine
 * field only if its own dated quote can be matched to a still-visible inbound. Human-entered
 * corrections remain CRM facts. Any stale quotation retained alongside them must be hidden. */
export async function visibleDemandFields(customerId:string,tx:Tx=db,all?:CustomerDemandField[]){
  const rows=all??await tx.customerDemandField.findMany({where:{customerId}});
  if(!rows.length||!(await restrictedWaHistory([customerId],tx)).size)return rows;
  const dates=rows.flatMap(row=>row.evidence&&row.evidenceAt?[row.evidenceAt]:[]);
  const allowed=dates.length?await tx.whatsAppMessage.findMany({
    where:{...await legacyWaRows(customerId,undefined,tx),direction:'INBOUND',messageType:'TEXT',sentAt:{in:dates}},
    select:{content:true,sentAt:true},
  }):[];
  return rows.flatMap(row=>{
    const quote=normalized(row.evidence);
    if(quote&&row.evidenceAt&&allowed.some(m=>+m.sentAt===+row.evidenceAt!&&normalized(m.content).includes(quote)))return [row];
    return row.source==='HUMAN'?[{...row,evidence:'',evidenceAt:null}]:[];
  });
}
