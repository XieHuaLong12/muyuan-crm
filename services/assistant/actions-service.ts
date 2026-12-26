import { createHmac, timingSafeEqual } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Actor, HttpError, scope } from '@/lib/auth';
import { db } from '@/lib/db';
import { retryTransaction } from '@/lib/transaction-retry';
import { actionId, actionLabels, type ActionRequest, type ActionView } from '@/lib/assistant-actions';
import { localDate } from '@/lib/time';
import { tagsOf } from '../customer-tag-service';
import { visibleLegacyTasks } from '../wa-legacy-visibility';
import { assistantFlags, objectId, ownedThread, requireAssistant } from './guard-service';
import { asPlan, buildPlan, changed, digest, distinct, epoch, type Plan, targets, unavailable, zone } from './actions-plan-service';
import { checkRows, execute, type FaultHooks, itemsByOrder, json, recoverSync, type Run } from './action-execution-service';
import { assertCustomers, shiftDay } from './snapshot-service';
export {getWorkLog} from './actions-plan-service';

const confirmSchema=z.object({
  token:z.string().trim().regex(/^[\da-f]{64}$/,'确认凭证错误'),
  version:z.number().int().positive(),idempotencyKey:z.string().trim().min(8).max(80).regex(/^[a-zA-Z0-9_-]+$/),
}).strict();
const undoSchema=z.object({tool:z.enum(Object.keys(actionLabels) as [string,...string[]]).optional(),
  itemIds:z.array(actionId).min(1).max(400).optional()}).strict();
const pageSchema=z.object({cursor:objectId.optional(),take:z.coerce.number().int().min(1).max(100).default(25)});
const logQuery=pageSchema.extend({date:z.string().trim().max(10).date().optional(),q:z.string().trim().max(100).optional()}).strict();
const historyQuery=pageSchema.extend({threadId:objectId.optional()}).strict();

function credential(run:Run) {
  const secret=process.env.AUTH_SECRET;
  if(!secret) throw new HttpError(503,'登录配置不可用');
  return createHmac('sha256',secret).update(JSON.stringify(['assistant.confirm',run.ownerId,run.id,run.version,
    run.writeEpoch,run.expiresAt.toISOString()])).digest('hex');
}
const actionState=(r:Pick<Run,'status'|'expiresAt'|'writeEpoch'>)=>r.status==='PREVIEW' && (r.expiresAt<=new Date() || r.writeEpoch!==epoch()||!assistantFlags().writes)?'EXPIRED':r.status;
async function owned(user:Actor,id:unknown) {
  requireAssistant();
  const run=await db.assistantAction.findFirst({where:{id:objectId.parse(id),ownerId:user.id,role:user.role},include:itemsByOrder});
  if(!run) throw unavailable();
  return run;
}
async function authorized(user:Actor,run:Run) {
  const request=run.input as unknown as ActionRequest;
  const customerIds=distinct([...(request.customerIds??[]),...run.items.flatMap(i=>i.customerId?[i.customerId]:[])]);
  await assertCustomers(user,customerIds);
  const taskIds=distinct(run.items.flatMap(item=>item.taskId?[item.taskId]:[]));
  if(taskIds.length && await db.task.count({where:{...await visibleLegacyTasks(user),id:{in:taskIds}}})!==taskIds.length) throw unavailable();
}
async function view(user:Actor,run:Run):Promise<ActionView>{
  await authorized(user,run);
  const status=actionState(run);
  return {id:run.id,version:run.version,status,threadId:run.threadId,actor:user.name,timezone:await zone(),inverseOf:run.inverseOf,
    ...(status==='PREVIEW'?{token:credential(run)}:{}),
    ...(!run.inverseOf && ['PREVIEW','EXPIRED','CONFLICT','FAILED','PARTIAL'].includes(status)?{input:run.input as unknown as ActionRequest}:{}),
    createdAt:run.createdAt.toISOString(),expiresAt:run.expiresAt.toISOString(),
    rows:run.items.map(i=>{
      const p=asPlan(i);
      return {id:i.id,label:p.label,tool:p.tool,note:p.note,before:p.before,after:p.after,status:i.status,customerId:i.customerId,taskId:i.taskId,
        error:i.failure,reversible:!!p.reversible&&!i.reversedBy&&!p.reverse&&['READY','SUCCEEDED'].includes(i.status),syncPending:i.syncPending};
    })};
}
export async function getAction(user:Actor,id:unknown) { return view(user,await owned(user,id)); }
export async function getPreview(user:Actor,id:unknown) {
  // 会话保存最初的预览引用；修订、刷新后指向当前版本。历史端点仍可查看已取消版本。
  let run=await owned(user,id);
  for(let i=0;i<50&&run.status==='CANCELLED';i++){
    const next=await db.assistantAction.findFirst({where:{sourceId:run.id,ownerId:user.id,role:user.role,version:run.version+1},include:itemsByOrder});
    if(!next) break;
    run=next;
  }
  return view(user,run);
}
async function store(user:Actor,request:ActionRequest,rows:Plan[],options:{previous?:Run;inverse?:Run;retryOf?:Run}={}) {
  requireAssistant('writes');
  const {previous,inverse,retryOf}=options;
  const run=await retryTransaction(()=>db.$transaction(async tx=>{
    if(retryOf){
      // 同一失败批次最多有一条后续处理链。并发重试在原记录上串行检查，避免生成两份可执行提案。
      await tx.$queryRaw`SELECT id FROM AssistantAction WHERE id = ${retryOf.id} FOR UPDATE`;
      let root=retryOf.id;
      for(let depth=0;depth<50;depth++){
        const child:{id:string;status:string}|null=await tx.assistantAction.findFirst({where:{ownerId:user.id,sourceId:root},
          select:{id:true,status:true},orderBy:[{createdAt:'desc'},{id:'desc'}]});
        if(!child) break;
        if(child.status!=='CANCELLED'||depth===49) throw new HttpError(409,'已生成重试记录，请在操作历史核对最新方案');
        root=child.id;
      }
    }
    if(previous){
      const retired=await tx.assistantAction.updateMany({where:{id:previous.id,version:previous.version,ownerId:user.id,status:'PREVIEW'},data:{status:'CANCELLED'}});
      if(!retired.count) throw changed();
    }
    return tx.assistantAction.create({data:{
      ownerId:user.id,role:user.role,threadId:request.threadId,turnId:request.turnId,sourceId:previous?.id??retryOf?.id,inverseOf:inverse?.id,
      expiresAt:new Date(Date.now()+600000),writeEpoch:epoch(),version:previous?previous.version+1:1,input:json(request),
      items:{create:rows.map((p,position)=>({ownerId:user.id,tool:p.tool,customerId:p.customerId,taskId:p.taskId,position,
        artifactId:request.artifactId,nodeId:request.nodeId,status:p.skip?'SKIPPED':'READY',plan:json(p)}))},
    },include:itemsByOrder});
  }));
  return view(user,run);
}
export async function previewActions(user:Actor,raw:unknown) {
  const {request,rows}=await buildPlan(user,raw);
  return store(user,request,rows);
}
export async function revisePreview(user:Actor,id:unknown,raw:unknown) {
  const previous=await owned(user,id);
  await authorized(user,previous);
  if(previous.inverseOf || previous.status!=='PREVIEW') throw changed();
  const {request,rows}=await buildPlan(user,raw);
  if(request.threadId!==previous.threadId) throw unavailable();
  return store(user,request,rows,{previous});
}
export async function cancelPreview(user:Actor,id:unknown) {
  const run=await owned(user,id);
  await retryTransaction(()=>db.$transaction(async tx=>{
    if(run.status==='RUNNING'){
      await tx.assistantActionItem.updateMany({where:{actionId:run.id,ownerId:user.id,status:'READY'},data:{status:'CANCELLED'}});
      const done=await tx.assistantActionItem.count({where:{actionId:run.id,status:'SUCCEEDED'}});
      await tx.assistantAction.updateMany({where:{id:run.id,status:'RUNNING'},data:{status:done?'PARTIAL':'CANCELLED'}});
    }else if(run.status==='PREVIEW'){
      const updated=await tx.assistantAction.updateMany({where:{id:run.id,ownerId:user.id,status:'PREVIEW'},data:{status:'CANCELLED'}});
      if(!updated.count) throw changed();
    }
  }));
  return getAction(user,id);
}

/** 只提交不可变的已签发方案。重试只读已有结果，未结束的请求可显式恢复未提交明细。 */
export async function confirmPreview(user:Actor,id:unknown,raw:unknown,hooks:FaultHooks={}) {
  const run=await owned(user,id);
  const parsed=confirmSchema.safeParse(raw);
  if(!parsed.success) throw new HttpError(400,'确认信息不正确，请重新预览');
  const {token,version,idempotencyKey}=parsed.data;
  const confirmation=digest(run.id,String(version),token);
  const prior=await db.assistantAction.findUnique({where:{ownerId_idempotencyKey:{ownerId:user.id,idempotencyKey}}});
  if(prior && prior.confirmation!==confirmation) throw new HttpError(409,'操作编号已用于其他方案');
  if(run.version!==version || !timingSafeEqual(Buffer.from(credential(run)),Buffer.from(token))) throw new HttpError(409,'确认凭证已失效');
  if(run.confirmation===confirmation) return view(user,run);
  if(!assistantFlags().writes){
    await db.$transaction([db.assistantAction.updateMany({where:{ownerId:user.id,status:'PREVIEW'},data:{status:'CANCELLED'}})]);
    requireAssistant('writes');
  }
  if(actionState(run)!=='PREVIEW') throw changed();
  if(!run.inverseOf) await targets(user,run.input as unknown as ActionRequest);
  else await ownedThread(user,run.threadId);
  await authorized(user,run);
  const claimed=await retryTransaction(()=>db.$transaction(async tx=>{
    const changed=await tx.assistantAction.updateMany({where:{
      id:run.id,ownerId:user.id,status:'PREVIEW',version,expiresAt:{gt:new Date()},writeEpoch:epoch(),
    },data:{status:'RUNNING',confirmation,idempotencyKey}});
    if(!changed.count) return false;
    await checkRows(tx,user,run.items.map(asPlan));
    return true;
  })).catch(e=>{
    if(e instanceof Prisma.PrismaClientKnownRequestError && e.code==='P2002') throw new HttpError(409,'操作编号已用于其他方案');
    throw e;
  });
  if(claimed) await execute(user,run,hooks);
  else if((await owned(user,id)).confirmation!==confirmation) throw changed();
  return getAction(user,id);
}

export async function resumeAction(user:Actor,id:unknown) {
  const run=await owned(user,id);
  await authorized(user,run);
  if(run.status==='RUNNING'&&run.confirmation) await execute(user,run);
  else await recoverSync(user,run.id);
  return getAction(user,run.id);
}

/** 原提案中只有当前失败、冲突的目标进入新的预览。已提交对象不重放。 */
export async function retryPreview(user:Actor,id:unknown) {
  const run=await owned(user,id);
  await authorized(user,run);
  if(run.inverseOf||!['PARTIAL','CONFLICT','FAILED'].includes(run.status)) throw changed();
  const failed=run.items.filter(i=>['CONFLICT','FAILED'].includes(i.status));
  if(!failed.length) throw changed();
  const request=run.input as unknown as ActionRequest;
  request.actions=request.actions.filter(a=>failed.some(i=>i.tool===a.tool)).map(a=>a.tool==='update_task'?
    {...a,taskIds:a.taskIds.filter(taskId=>failed.some(i=>i.taskId===taskId))}:a);
  const ids=distinct(failed.flatMap(i=>i.customerId?[i.customerId]:[]));
  request.customerIds=ids.length?ids:undefined;
  const updated=await buildPlan(user,request);
  const remaining=updated.rows.filter(p=>failed.some(i=>i.tool===p.tool && i.customerId===(p.customerId??null) && i.taskId===(p.taskId??null)));
  if(!remaining.length) throw changed();
  return store(user,updated.request,remaining,{retryOf:run});
}

export async function undoPreview(user:Actor,id:unknown,raw:unknown={}) {
  requireAssistant('writes');
  const {tool,itemIds}=undoSchema.parse(raw);
  const original=await owned(user,id);
  if(original.inverseOf||!['SUCCEEDED','PARTIAL'].includes(original.status)) throw changed();
  await ownedThread(user,original.threadId);
  await authorized(user,original);
  const items=original.items.filter(item=>item.status==='SUCCEEDED'&&!item.reversedBy&&asPlan(item).reversible&&
    (!tool||item.tool===tool)&&(!itemIds||itemIds.includes(item.id)));
  if(!items.length|| (itemIds && items.length!==itemIds.length)) throw new HttpError(409,'没有可安全撤销的明细，请在原记录核对');
  const currentTags=await tagsOf(items.flatMap(item=>item.tool==='add_customer_tags'&&item.customerId?[item.customerId]:[]));
  const rows=items.map(item=>{
    const p=asPlan(item);
    const row:Plan={...p,reverse:item.id,reversible:false,nodeKey:undefined,before:p.after,after:p.before,note:'将恢复为操作前的值，不修改其他记录。'};
    if(p.tool==='add_customer_tags' || p.tool==='update_customer'){
      row.customerVersion=item.resultVersion?.toISOString();
      if(p.tool==='add_customer_tags'){
        const tags=currentTags.get(p.customerId!)??[];
        row.tagIds=tags.map(t=>t.id).sort();
        row.before={tagName:tags.map(t=>t.name).join('、')};
        row.after={tagName:tags.filter(t=>t.id!==p.targetId).map(t=>t.name).join('、')};
        row.note='只移除本次新增关联，保留共享标签定义、原有标签、日志与任务。';
      }
    }else{
      row.targetVersion=item.resultVersion?.toISOString();
      if(p.tool==='add_work_log') row.targetId=item.resultId!;
    }
    return row;
  });
  await checkRows(db,user,rows);
  return store(user,{threadId:original.threadId,actions:[]},rows,{inverse:original});
}

export async function listActions(user:Actor,raw:unknown={}) {
  requireAssistant();
  const {threadId,take,cursor}=historyQuery.parse(raw);
  const where={ownerId:user.id,role:user.role,threadId};
  if(cursor&&!await db.assistantAction.count({where:{id:cursor,...where}})) throw unavailable();
  const runs=await db.assistantAction.findMany({where,orderBy:[{createdAt:'desc'},{id:'desc'}],take:take+1,...(cursor?{cursor:{id:cursor},skip:1}:{}),
    select:{id:true,threadId:true,status:true,expiresAt:true,writeEpoch:true,createdAt:true,inverseOf:true,input:true,
      items:{select:{tool:true,status:true,taskId:true,customerId:true,syncPending:true},orderBy:{position:'asc'}}}});
  const entries=[];
  const selected=runs.slice(0,take);
  const threads=await db.assistantThread.findMany({where:{ownerId:user.id,id:{in:distinct(selected.map(s=>s.threadId))},archivedAt:null},
    select:{id:true,title:true}});
  const dependencies=selected.map(run=>({
    customers:distinct([...((run.input as unknown as ActionRequest).customerIds??[]),...run.items.flatMap(i=>i.customerId?[i.customerId]:[])]),
    tasks:distinct(run.items.flatMap(i=>i.taskId?[i.taskId]:[])),
  }));
  const selectedCustomers=distinct(dependencies.flatMap(d=>d.customers)),selectedTasks=distinct(dependencies.flatMap(d=>d.tasks));
  const allowedCustomers=new Set((await db.customer.findMany({where:{...scope(user),id:{in:selectedCustomers}},select:{id:true}})).map(c=>c.id));
  const allowedTasks=new Set((await db.task.findMany({where:{...await visibleLegacyTasks(user),id:{in:selectedTasks}},select:{id:true}})).map(t=>t.id));
  for(const [index,run] of selected.entries()){
      const refs=dependencies[index];
      if(refs.customers.some(id=>!allowedCustomers.has(id))||refs.tasks.some(id=>!allowedTasks.has(id))) continue;
      entries.push({id:run.id,threadId:run.threadId,threadTitle:threads.find(t=>t.id===run.threadId)?.title,status:actionState(run),createdAt:run.createdAt,tools:distinct(run.items.map(i=>i.tool)),
        count:run.items.length,failed:run.items.filter(i=>i.status==='CONFLICT'||i.status==='FAILED').length,inverseOf:run.inverseOf,
        syncPending:run.items.some(i=>i.syncPending)});

  }
  return {actions:entries,nextCursor:runs.length>take?runs[take-1].id:null};
}
export async function getNodeTasks(user:Actor,artifactId:unknown) {
  requireAssistant('canvas');
  const links=await db.assistantActionItem.findMany({where:{artifactId:objectId.parse(artifactId),ownerId:user.id,nodeKey:{not:null},status:'SUCCEEDED'},
    select:{nodeId:true,taskId:true,customerId:true}});
  const tasks=await db.task.findMany({where:{id:{in:links.flatMap(i=>i.taskId?[i.taskId]:[])},...await visibleLegacyTasks(user)},select:{id:true,status:true,customerId:true}});
  return links.flatMap(i=>{
    const t=tasks.find(t=>t.id===i.taskId&&t.customerId===i.customerId);
    return i.nodeId && t?[{nodeId:i.nodeId,taskId:t.id,customerId:i.customerId,status:t.status}]:[];
  });
}
export async function listWorkLogs(user:Actor,raw:unknown={}) {
  requireAssistant();
  const {cursor,take,date,q}=logQuery.parse(raw);
  const timezone=await zone();
  const where:Prisma.PersonalWorkLogWhereInput={ownerId:user.id,archivedAt:null,
    ...(q?{OR:[{content:{contains:q}},{category:{contains:q}}]}:{}),
    ...(date?{occurredAt:{gte:localDate(date+'T00:00',timezone),lt:localDate(shiftDay(date,1)+'T00:00',timezone)}}:{})};
  if(cursor&&!await db.personalWorkLog.count({where:{...where,id:cursor}})) throw unavailable();
  const logs=await db.personalWorkLog.findMany({where,orderBy:[{occurredAt:'desc'},{id:'desc'}],take:take+1,...(cursor?{cursor:{id:cursor},skip:1}:{})});
  const ids=distinct(logs.flatMap(l=>l.customerId?[l.customerId]:[]));
  const allowed=new Set((await db.customer.findMany({where:{id:{in:ids},...scope(user)},select:{id:true}})).map(c=>c.id));
  return {logs:logs.slice(0,take).filter(l=>!l.customerId||allowed.has(l.customerId)),nextCursor:logs.length>take?logs[take-1].id:null};
}
