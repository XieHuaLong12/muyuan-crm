import { Prisma, type AssistantActionItem } from '@prisma/client';
import { db } from '@/lib/db';
import { Actor, HttpError, scope } from '@/lib/auth';
import type { ActionRequest, Values } from '@/lib/assistant-actions';
import { retryTransaction } from '@/lib/transaction-retry';
import { lockCustomer } from '../contact-identity-service';
import { addFollowUpInTx, patchCustomerFactsInTx } from '../customer-service';
import { tagCustomerInTx, tagsOf } from '../customer-tag-service';
import { moveCustomerStageInTx } from '../bos-crm-service';
import { visibleLegacyTasks } from '../wa-legacy-visibility';
import { createTaskInTx, updateTaskInTx } from '../task-service';
import { syncCustomerWorkflow } from '../workflow-service';
import { reviewDraftInTx } from '../daily-review-service';
import { asPlan, changed, distinct, epoch, type Plan, unavailable } from './actions-plan-service';
import { assistantFlags, requireAssistant } from './guard-service';

type Tx=Prisma.TransactionClient;
export type Run=Prisma.AssistantActionGetPayload<{include:{items:true}}>;
export type FaultHooks={
  afterItem?:(index:number)=>void;
  beforeGroup?:(index:number)=>Promise<void>;
  beforeSync?:()=>void;
};
export const json=(value:unknown):Prisma.InputJsonValue=>JSON.parse(JSON.stringify(value));
export const itemsByOrder={items:{orderBy:{position:'asc'}}} as const;
const quiet='记录已变动或不可用，请重新预览。';

/** 认领前整批检查。真正写入时在客户锁内逐组复核，任务和草稿另有条件更新。 */
export async function checkRows(tx:Tx,user:Actor,plans:Plan[]) {
  const ids=distinct(plans.flatMap(p=>p.customerId?[p.customerId]:[]));
  const taskIds=distinct(plans.flatMap(p=>p.taskId?[p.taskId]:[]));
  const logIds=distinct(plans.flatMap(p=>p.tool==='add_work_log'&&p.targetId?[p.targetId]:[]));
  const proofIds=plans.flatMap(p=>p.tool==='add_customer_tags'&&p.reverse?[p.reverse]:[]);
  const tagTargets=plans.flatMap(p=>p.tool==='add_customer_tags'&&p.customerId?[p.customerId]:[]);
  const linkedTags=await tagsOf(tagTargets,tx);
  const customers=ids.length?await tx.customer.findMany({where:{id:{in:ids},...scope(user)},select:{id:true,updatedAt:true,quantity:true,
    purchaseType:true,language:true,country:true,city:true,productModel:true,productInterest:true,purchaseTimeline:true,notes:true}}):[];
  const tasks=taskIds.length?await tx.task.findMany({where:{...await visibleLegacyTasks(user,tx),id:{in:taskIds}},include:{reminders:true}}):[];
  const logs=logIds.length?await tx.personalWorkLog.findMany({where:{id:{in:logIds},ownerId:user.id,archivedAt:null}}):[];
  const proofs=proofIds.length?await tx.assistantTagProof.findMany({where:{itemId:{in:proofIds}},include:{link:{select:{tag:{select:{name:true}}}}}}):[];
  if(customers.length!==ids.length || tasks.length!==taskIds.length || logs.length!==logIds.length) throw unavailable();
  for(const p of plans){
    const current=customers.find(c=>c.id===p.customerId);
    if(p.customerId && p.customerVersion!==current?.updatedAt.toISOString()) throw changed();
    if(p.tool==='update_customer' && current && Object.entries(p.before).some(([k,v])=>current[k as keyof typeof current]!==v)) throw changed();
    if(p.tool==='add_customer_tags'){
      const ids=(linkedTags.get(p.customerId!)??[]).map(t=>t.id).sort();
      if(JSON.stringify(ids)!==JSON.stringify(p.tagIds)) throw changed();
    }
    if(p.tool==='update_task'){
      const t=tasks.find(t=>t.id===p.taskId);
      if(!t||t.source!=='MANUAL'||t.automationKey||t.updatedAt.toISOString()!==p.targetVersion) throw changed();
      if(p.reverse && (t.status==='DONE'|| t.reminders.some(r=>r.status!=='PENDING'||r.remindAt<=new Date()) ||
        (p.after.remindAt && Date.parse(String(p.after.remindAt))<=Date.now())))
        throw new HttpError(409,'任务已完成或提醒已到期，请从任务页调整');
    }
    if(p.tool==='add_work_log'&&p.targetId&&p.targetVersion!==logs.find(l=>l.id===p.targetId)?.updatedAt.toISOString()) throw changed();
    if(p.tool==='save_review_draft'){
      const prior=await tx.dailyReview.findUnique({where:{userId_date:{userId:user.id,date:String(p.after.date)}}});
      if(user.role!=='ADMIN'||prior?.updatedAt.toISOString()!==p.targetVersion||(prior&&prior.status!=='DRAFT')) throw changed();
    }
    if(p.reverse && p.tool==='add_customer_tags'){
      const proof=proofs.find(v=>v.itemId===p.reverse);
      if(!proof || proof.customerId!==p.customerId || proof.tagId!==p.targetId || proof.link.tag.name!==p.tagName)
        throw new HttpError(409,'标签已移除、重建或改名，请在客户档案中核对');
    }
  }
}

function without(values:Values,key:string) {
  const clean={...values}; delete clean[key]; return clean;
}
async function applyRow(tx:Tx,user:Actor,run:Run,item:AssistantActionItem) {
  const p=asPlan(item);
  const {after:a}=p;
  let resultId:string|undefined, resultVersion:Date|undefined, taskId=p.taskId;
  let inserted=true;
  if(p.reverse){
    const marked=await tx.assistantActionItem.updateMany({where:{ownerId:user.id,id:p.reverse,actionId:run.inverseOf!,status:'SUCCEEDED',reversedBy:null},data:{reversedBy:item.id}});
    if(!marked.count) throw changed();
  }
  switch(p.tool){
    case 'add_customer_tags': {
      if(p.reverse){
        // 关联锁防止同名标签在验权和删除之间被替换。
        await tx.$queryRaw`SELECT tagId FROM CustomerTagLink WHERE customerId = ${p.customerId!} AND tagId = ${p.targetId!} FOR UPDATE`;
        const remove=await tx.customerTagLink.deleteMany({where:{customerId:p.customerId!,tagId:p.targetId!,assistantProof:{itemId:p.reverse},tag:{name:p.tagName!}}});
        if(remove.count!==1) throw changed();
        resultId=p.targetId;
      }else{
        const action=(run.input as unknown as ActionRequest).actions.find(a=>a.tool==='add_customer_tags');
        if(!action||action.tool!=='add_customer_tags') throw changed();
        const outcome=await tagCustomerInTx(tx,{customerId:p.customerId,name:action.tagName,color:'green'},user);
        if(p.targetId&&p.targetId!==outcome.tag.id) throw changed();
        inserted=outcome.inserted;
        if(inserted) await tx.assistantTagProof.create({data:{itemId:item.id,customerId:p.customerId!,tagId:outcome.tag.id}});
        resultId=outcome.tag.id;
        p.targetId=resultId;
        // 精确保存库中的规范名称，包括同名大小写归一化。
        p.tagName=outcome.tag.name;
        p.after={tagName:[p.before.tagName,p.tagName].filter(Boolean).join('、')};
      }
      break;
    }
    case 'update_customer': {
      await patchCustomerFactsInTx(tx,p.customerId!,user,new Date(p.customerVersion!),a);
      resultId=p.customerId;
      break;
    }
    case 'update_customer_stage': {
      await moveCustomerStageInTx(tx,user,{customerId:p.customerId,fromStage:p.before.stage,toStage:a.stage,reason:a.reason},'ASSISTANT');
      resultId=p.customerId;
      break;
    }
    case 'add_followup': {
      const follow=await addFollowUpInTx(tx,p.customerId!,a,user,new Date(String(a.followUpAt)),a.nextFollowUpAt?new Date(String(a.nextFollowUpAt)):null);
      resultId=follow.id;
      break;
    }
    case 'create_task': {
      const t=await createTaskInTx(tx,{title:a.title,customerId:p.customerId??null,dueDate:a.dueDate,
        priority:a.priority,reminderMinutes:a.reminderMinutes,assigneeId:p.customerId?null:user.id},user);
      resultId=taskId=t.id;
      resultVersion=t.updatedAt;
      break;
    }
    case 'update_task': {
      const t=await updateTaskInTx(tx,p.taskId!,{...without(a,'remindAt'),updatedAt:p.targetVersion},user,true);
      resultId=t.id; resultVersion=t.updatedAt;
      break;
    }
    case 'add_work_log': {
      const data=a.archived ? {archivedAt:new Date()}:{content:String(a.content),occurredAt:new Date(String(a.occurredAt)),category:String(a.category)};
      if(p.targetId){
        const saved=await tx.personalWorkLog.updateMany({where:{ownerId:user.id,id:p.targetId,updatedAt:new Date(p.targetVersion!),archivedAt:null},data:{...data,revision:{increment:1}}});
        if(!saved.count) throw changed();
        resultId=p.targetId;
      }else{
        if(!('content' in data) || !data.content) throw changed();
        const log=await tx.personalWorkLog.create({data:{ownerId:user.id,threadId:run.threadId,sourceActionItemId:item.id,
          customerId:p.customerId,content:data.content,category:data.category,occurredAt:data.occurredAt}});
        resultId=log.id;
      }
      const log=await tx.personalWorkLog.findUniqueOrThrow({where:{id:resultId},select:{updatedAt:true}});
      resultVersion=log.updatedAt;
      break;
    }
    case 'save_review_draft': {
      const r=await reviewDraftInTx(tx,user,String(a.date),p.targetVersion?new Date(p.targetVersion):null,without(a,'date'));
      resultId=r.id;
      break;
    }
    default: throw changed();
  }
  await tx.assistantActionItem.update({where:{id:item.id},data:{status:inserted?'SUCCEEDED':'SKIPPED',resultId,resultVersion,
    nodeKey:p.nodeKey,taskId,plan:json(p),syncPending:!!p.pendingSync}});
}

async function commitGroup(user:Actor,run:Run,group:AssistantActionItem[],hooks:FaultHooks){
  const customerIds=distinct(group.flatMap(item=>item.customerId?[item.customerId]:[])).sort();
  const ids=group.map(item=>item.id);
  return retryTransaction(()=>db.$transaction(async tx=>{
    const flags=assistantFlags();
    if(!flags.enabled||!flags.writes||epoch()!==run.writeEpoch) throw changed();
    // 只持有当前对象的短事务。P2034 重试重开事务，未提交认领会随事务一起回滚。
    const claim=await tx.assistantActionItem.updateMany({where:{id:{in:ids},ownerId:user.id,status:'READY'},data:{status:'RUNNING'}});
    if(!claim.count) return;
    if(claim.count!==ids.length) throw changed();
    for(const id of customerIds) await lockCustomer(tx,id);
    const taskIds=group.flatMap(item=>item.taskId?[item.taskId]:[]).sort();
    for(const id of taskIds) await tx.$queryRaw`SELECT id FROM Task WHERE id = ${id} FOR UPDATE`;
    for(const id of taskIds) await tx.$queryRaw`SELECT id FROM Reminder WHERE taskId = ${id} FOR UPDATE`;
    if(!await tx.assistantAction.count({where:{id:run.id,ownerId:user.id,status:'RUNNING'}}) ||
       !await tx.user.count({where:{id:user.id,isActive:true,role:run.role}})) throw unavailable();
    const input=run.input as unknown as ActionRequest;
    if(input.artifactId && !await tx.assistantArtifact.count({where:{id:input.artifactId,ownerId:user.id,archivedAt:null,revision:input.revision}})) throw changed();
    await checkRows(tx,user,group.map(asPlan));
    const sorted=[...group].sort((a,b)=>Number(b.tool==='update_customer')-Number(a.tool==='update_customer'));
    for(const [i,item] of sorted.entries()){
      await applyRow(tx,user,run,item);
      hooks.afterItem?.(i);
    }
    // 同一客户的复合修改可能触发多次时间戳更新，证明须取全部动作落库后的版本。
    for(const customerId of customerIds){
      const {updatedAt}=await tx.customer.findUniqueOrThrow({where:{id:customerId},select:{updatedAt:true}});
      await tx.assistantActionItem.updateMany({where:{id:{in:ids},customerId,tool:{in:['add_customer_tags','update_customer']}},data:{resultVersion:updatedAt}});
    }
  },{isolationLevel:'ReadCommitted',timeout:15000}));
}

/** 事务外只重试原来就幂等的同步，不重放业务行或调用模型。 */
export async function recoverSync(user:Actor,id:string,hooks:FaultHooks={}){
  requireAssistant();
  const pending=await db.assistantActionItem.findMany({where:{actionId:id,ownerId:user.id,syncPending:true,status:'SUCCEEDED'},select:{customerId:true}});
  for(const customerId of distinct(pending.map(item=>item.customerId))){
    if(!customerId||!await db.customer.count({where:{id:customerId,...scope(user)}})) continue;
    try{
      hooks.beforeSync?.();
      await syncCustomerWorkflow(customerId);
      await db.$transaction([db.assistantActionItem.updateMany({where:{ownerId:user.id,actionId:id,customerId,syncPending:true},data:{syncPending:false}})]);
    }catch{ /* 已有提交凭证，保留待同步标记供显式恢复 */ }
  }
}

export async function execute(user:Actor,run:Run,hooks:FaultHooks={}){
  requireAssistant('writes');
  const groups=new Map<string,AssistantActionItem[]>();
  const ready=run.items.filter(item=>item.status==='READY');
  for(const item of ready){
    const key=item.customerId??item.taskId??'private';
    groups.set(key,[...groups.get(key)??[],item]);
  }
  for(const [index,group] of [...groups.values()].entries()){
    try{
      await hooks.beforeGroup?.(index);
      await commitGroup(user,run,group,hooks);
    }catch(e){
      const conflict=e instanceof HttpError || e instanceof Prisma.PrismaClientKnownRequestError && e.code==='P2002';
      await db.$transaction([db.assistantActionItem.updateMany({where:{id:{in:group.map(i=>i.id)},ownerId:user.id,status:'READY'},
        data:{status:conflict?'CONFLICT':'FAILED',failure:conflict?quiet:'事务未提交，请重新预览。'}})]);
    }
  }
  await db.$transaction(async tx=>{
    const rows=await tx.assistantActionItem.findMany({where:{actionId:run.id,ownerId:user.id},select:{status:true}});
    if(rows.some(r=>r.status==='READY'||r.status==='RUNNING')) return;
    const bad=rows.some(r=>['CONFLICT','FAILED','CANCELLED'].includes(r.status));
    const status=!bad?'SUCCEEDED':rows.some(r=>r.status==='SUCCEEDED')?'PARTIAL':
      rows.some(r=>r.status==='FAILED')?'FAILED':rows.some(r=>r.status==='CANCELLED')?'CANCELLED':'CONFLICT';
    await tx.assistantAction.updateMany({where:{id:run.id,ownerId:user.id,status:'RUNNING'},data:{status}});
  });
  await recoverSync(user,run.id,hooks);
}
