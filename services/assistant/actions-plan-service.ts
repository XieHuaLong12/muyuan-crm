import { createHash } from 'node:crypto';
import type { AssistantActionItem } from '@prisma/client';
import { Actor, HttpError, requireAdmin, scope } from '@/lib/auth';
import { actionId, requestSchema, type ActionInput, type ActionRequest, type Values } from '@/lib/assistant-actions';
import { db } from '@/lib/db';
import { stageQualifies } from '@/lib/constants';
import { dayKey, localDate } from '@/lib/time';
import { inquiryDate } from '@/lib/customer-date';
import { reasonRequiredStages } from '@/lib/validation';
import { visibleLegacyTasks } from '../wa-legacy-visibility';
import { tagsOf } from '../customer-tag-service';
import { ownedThread, requireAssistant } from './guard-service';
import { readSnapshot } from './snapshot-service';

export type Plan = {
  tool:ActionInput['tool']; before:Values; after:Values; label:string; note:string;
  customerId?:string; customerVersion?:string; taskId?:string; targetId?:string; targetVersion?:string;
  nodeKey?:string; tagIds?:string[]; tagName?:string; reverse?:string; skip?:boolean; reversible?:boolean; pendingSync?:boolean;
};
export const unavailable = () => new HttpError(404,'记录不可用，请返回原页面核对');
export const changed = () => new HttpError(409,'记录已变动或已处理，请重新预览或到原页面核对');
export const asPlan = (item:AssistantActionItem) => item.plan as unknown as Plan;
export const distinct = <T>(items:T[])=>[...new Set(items)];
const setOf = (v:string[])=> new Set(v);
export const digest = (...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const epoch = ()=>digest(process.env.AI_ASSISTANT_WRITE_EPOCH || '');
export async function zone() {
  return (await db.setting.findUniqueOrThrow({where:{id:'system'},select:{timezone:true}})).timezone;
}

export async function targets(user:Actor,request:ActionRequest) {
  await ownedThread(user,request.threadId);
  if(request.turnId && !await db.assistantTurn.count({where:{id:request.turnId,threadId:request.threadId,ownerId:user.id}})) throw unavailable();
  let ids = request.customerIds;
  const restrict=(allowed:string[])=>{
    const allowedSet=setOf(allowed);
    if(ids?.some(id=>!allowedSet.has(id))) throw unavailable();
    ids ??= distinct(allowed);
  };
  if(request.nodeId && request.artifactId){
    requireAssistant('canvas');
    if(!await db.assistantArtifact.count({where:{id:request.artifactId,threadId:request.threadId,ownerId:user.id,archivedAt:null}})) throw unavailable();
    const node=await (await import('./artifacts-service')).resolveNode(user,request.artifactId,request.nodeId,request.revision);
    restrict(node.customerIds);
  }
  if(request.selectionRef){
    const snap=await readSnapshot(user,request.selectionRef);
    if(snap.threadId!==request.threadId) throw unavailable();
    restrict(snap.rows.map(row=>row.id));
    if(!ids?.length) throw new HttpError(400,'选择为空，请先选择客户');
  }
  const selected=distinct(ids ?? []);
  if(selected.length>100) throw new HttpError(400,`命中 ${selected.length} 位客户，请分批确认，每批最多 100 位`);
  return selected;
}

const projection = {
  id:true, name:true,city:true,companyName:true,ownerId:true,owner:{select:{name:true}},
  updatedAt:true,stage:true,isQualified:true,createdAt:true,inquiryAt:true,nextFollowUpAt:true,
  purchaseType:true,quantity:true,purchaseTimeline:true,productInterest:true,productModel:true,language:true,
  country:true,notes:true,deals:{select:{id:true},take:1},
} as const;
const customersFor=(user:Actor,ids:string[])=>db.customer.findMany({where:{id:{in:ids},...scope(user)},select:projection});
type Customer = Awaited<ReturnType<typeof customersFor>>[number];
function base(tool:Plan['tool'],customer?:Customer):Plan {
  return {tool,label:customer ? [customer.name, customer.companyName, customer.city].filter(Boolean).join(' · ') : '本人',
    customerId:customer?.id,customerVersion:customer?.updatedAt.toISOString(),before:{},after:{},note:''};
}
function patch(action:Extract<ActionInput,{tool:'update_customer'}>, c:Customer, bulk:boolean) {
  const p=base(action.tool,c);
  if(bulk && (Object.keys(action.fields).length>1 || action.fields.appendNotes))
    throw new HttpError(400,'批量操作仅允许统一更正一个普通字段，备注请逐条追加');
  for(const key of Object.keys(action.fields) as (keyof typeof action.fields)[]){
    const field=key==='appendNotes'?'notes':key;
    const next=field==='notes'?[c.notes,action.fields.appendNotes].filter(Boolean).join('\n'):action.fields[key]!;
    if(field==='notes' && Buffer.byteLength(String(next),'utf8')>65535) throw new HttpError(400,'备注太长，请缩短后重试');
    if(c[field]!==next) {p.before[field]=c[field]; p.after[field]=next;}
  }
  p.reversible=true;
  p.skip=!Object.keys(p.after).length;
  p.note='保留未指定字段及联系标识，核对后更新客户资料。';
  return p;
}
function stage(action:Extract<ActionInput,{tool:'update_customer_stage'}>, c:Customer) {
  const p=base(action.tool,c);
  if(c.stage==='WON'||action.stage==='WON'||c.deals.length) throw new HttpError(400,'成交请在原客户档案办理');
  if(reasonRequiredStages.includes(action.stage) && (action.reason?.length??0)<2) throw new HttpError(400,'请填写阶段变更原因，至少 2 个字');
  if(stageQualifies(action.stage) && c.isQualified!==true)
    throw new HttpError(409,'这一步会触发广告有效性回传，请到原客户档案手动办理');
  p.before={stage:c.stage}; p.after={stage:action.stage,...(action.reason?{reason:action.reason}:{})};
  p.note='人工变更会写入阶段历史，更新对应时间、有效性和自动跟进；已联系会记首联。请在客户档案人工纠正。';
  p.skip=c.stage===action.stage; p.pendingSync=true;
  return p;
}
function follow(action:Extract<ActionInput,{tool:'add_followup'}>, c:Customer, tz:string) {
  const p=base(action.tool,c);
  const at=localDate(action.followUpAt,tz);
  if(at>new Date() || at<inquiryDate(c)) throw new HttpError(400,'跟进时间须在询盘与当前时刻之间');
  if(action.nextFollowUpAt && localDate(action.nextFollowUpAt,tz)<=at) throw new HttpError(400,'下次安排须晚于本次跟进');
  p.before={nextFollowUpAt:c.nextFollowUpAt?.toISOString()??null};
  p.after={type:action.type,content:action.content,followUpAt:at.toISOString(),nextFollowUpAt:action.nextFollowUpAt??p.before.nextFollowUpAt};
  p.note='仅登记已发生的接触，可能记为首联、完成联系请求并同步自动任务。最近一次记录决定下次跟进。需在原页面更正。';
  p.pendingSync=true;
  return p;
}
const remind = (date:string,minutes:number)=>new Date(Date.parse(date)-minutes*60000).toISOString();
async function taskChanges(user:Actor,a:Extract<ActionInput,{tool:'update_task'}>) {
  const ids=distinct(a.taskIds);
  const tasks=await db.task.findMany({where:{...await visibleLegacyTasks(user),id:{in:ids}},
    include:{customer:{select:{updatedAt:true,owner:{select:{name:true}}}}},orderBy:{id:'asc'}});
  if(tasks.length!==ids.length) throw unavailable();
  return tasks.map(t=>{
    if(t.source!=='MANUAL'||t.automationKey) throw new HttpError(400,'自动任务请到原业务页面处理');
    const p=base(a.tool);
    p.label=t.title; p.taskId=t.id; p.customerId=t.customerId??undefined; p.customerVersion=t.customer?.updatedAt.toISOString();
    p.targetVersion=t.updatedAt.toISOString();
    for(const key of ['title','dueDate','priority','status','reminderMinutes'] as const){
      const old=key==='dueDate'?t.dueDate.toISOString():t[key];
      const next=a[key];
      if(next!==undefined && next!==old){p.before[key]=old; p.after[key]=next;}
    }
    if(!Object.keys(p.after).length) p.skip=true;
    p.reversible=!p.after.status && !p.after.title && t.status!=='DONE';
    if(p.after.dueDate||p.after.reminderMinutes!==undefined){
      p.before.remindAt=remind(t.dueDate.toISOString(),t.reminderMinutes);
      p.after.remindAt=remind(a.dueDate??t.dueDate.toISOString(),a.reminderMinutes??t.reminderMinutes);
    }
    p.note='仅更新手工任务，改期或重开会重设同一任务的提醒，完成会关闭提醒。';
    return p;
  });
}
async function newTasks(user:Actor,a:Extract<ActionInput,{tool:'create_task'}>,req:ActionRequest,customers:Customer[]) {
  const entries: (Customer|undefined)[]=a.personal||!customers.length?[undefined]:customers;
  if(!a.personal&&!customers.length&&!req.nodeId && req.selectionRef) throw unavailable();
  const keys=entries.map(c=>req.nodeId&&req.artifactId?digest(user.id,req.artifactId,req.nodeId,c?.id??''):undefined);
  const existing=req.nodeId ? await db.assistantActionItem.findMany({
    where:{ownerId:user.id,nodeKey:{in:keys.filter((v):v is string=>!!v)}},select:{taskId:true,nodeKey:true},
  }) : [];
  const known=new Map(existing.map(item=>[item.nodeKey,item.taskId]));
  return entries.map((c,index)=>{
    const p=base(a.tool,c);
    p.nodeKey=keys[index];
    if(p.nodeKey && known.has(p.nodeKey)){ p.taskId=known.get(p.nodeKey)??undefined; p.skip=true; }
    const minutes=a.reminderMinutes??30;
    p.after={title:a.title,priority:a.priority??'MEDIUM',dueDate:a.dueDate,reminderMinutes:minutes,remindAt:remind(a.dueDate,minutes),assignee:c?.owner.name??user.name};
    p.note=p.skip?'此节点已有任务，不再创建。':c&&c.ownerId!==user.id?'此客户由其他人负责。请核对执行人，或改建本人独立任务。':'请核对建议的截止时间与提醒时间。仅创建手工任务及提前、到期提醒。';
    return p;
  });
}
async function workLog(user:Actor,a:Extract<ActionInput,{tool:'add_work_log'}>,c?:Customer) {
  const previous=a.logId?await getWorkLog(user,a.logId):null;
  if(previous&&c&&previous.customerId!==c.id) throw changed();
  if(previous?.customerId&&!c) c=(await customersFor(user,[previous.customerId]))[0];
  if(previous?.customerId&&!c) throw unavailable();
  const p=base(a.tool,c);
  if(previous){
    p.targetId=previous.id; p.targetVersion=previous.updatedAt.toISOString();
    p.before={category:previous.category,content:previous.content,occurredAt:previous.occurredAt.toISOString()};
  } else p.before={archived:true};
  p.after={category:a.category??previous?.category??'工作记录',content:a.content,occurredAt:a.occurredAt??previous?.occurredAt.toISOString()??new Date().toISOString()};
  if(Date.parse(String(p.after.occurredAt))>Date.now()) throw new HttpError(400,'日志只能记录已发生的事项，未来安排请创建任务');
  p.reversible=true;
  p.note='仅本人可见。不记首联、不计客户跟进，不影响正式复盘。';
  return p;
}
export async function getWorkLog(user:Actor,id:unknown) {
  requireAssistant();
  const row=await db.personalWorkLog.findFirst({where:{ownerId:user.id,id:actionId.parse(id),archivedAt:null}});
  if(!row || (row.customerId && !await db.customer.count({where:{id:row.customerId,...scope(user)}}))) throw unavailable();
  return row;
}
async function review(user:Actor,a:Extract<ActionInput,{tool:'save_review_draft'}>,timezone:string) {
  requireAdmin(user);
  const date=dayKey(new Date(),timezone);
  const prior=await db.dailyReview.findUnique({where:{userId_date:{userId:user.id,date}}});
  if(prior && prior.status!=='DRAFT') throw new HttpError(409,'今日复盘已锁定，请保留为私人报告');
  const p=base(a.tool); p.label='今日复盘 '+date;
  p.targetVersion=prior?.updatedAt.toISOString();
  p.before={date};p.after={date};
  for(const key of ['wins','problems','improvement'] as const){
    if(a[key]!==undefined){p.before[key]=prior?.[key]??'';p.after[key]=a[key];}
  }
  if(Object.keys(p.after).length===1) throw new HttpError(400,'请填写复盘内容');
  p.note='仅保存本人今日草稿，不提交、不修改明日计划和统计。';
  return p;
}

export async function buildPlan(user:Actor,raw:unknown) {
  requireAssistant('writes');
  const parsed=requestSchema.safeParse(raw);
  if(!parsed.success) throw new HttpError(400,parsed.error.issues.find(issue=>issue.code==='custom')?.message??'操作字段、选中记录或日期不正确，请核对后重试');
  const request=parsed.data;
  const ids=await targets(user,request);
  const customers=ids.length?await customersFor(user,ids):[];
  if(customers.length!==ids.length) throw unavailable();
  customers.sort((a,b)=>ids.indexOf(a.id)-ids.indexOf(b.id));
  if(ids.length) request.customerIds=ids;
  const timezone=await zone();
  const rows:Plan[]=[];
  for(const action of request.actions){
    if(action.tool==='add_work_log') rows.push(await workLog(user,action,customers.length===1?customers[0]:undefined));
    else if(action.tool==='save_review_draft') rows.push(await review(user,action,timezone));
    else if(action.tool==='create_task') rows.push(...await newTasks(user,action,request,customers));
    else if(action.tool==='update_task') rows.push(...await taskChanges(user,action));
    else {
      if(!customers.length) throw new HttpError(400,'请先选择客户');
      if(customers.length>1 && ['add_followup','update_customer_stage'].includes(action.tool)) throw new HttpError(400,'请只选一位客户');
      if(action.tool==='add_customer_tags'){
        const [tags,tag]=await Promise.all([tagsOf(ids),db.customerTag.findUnique({where:{name:action.tagName}})]);
        for(const c of customers){
          const p=base(action.tool,c);
          const existing=tags.get(c.id)??[];
          p.skip=existing.some(t=>t.id===tag?.id);
          p.targetId=tag?.id; p.tagIds=existing.map(t=>t.id).sort();
          p.before={tagName:existing.map(t=>t.name).join('、')};
          p.after={tagName:[...existing.map(t=>t.name),...(p.skip?[]:[tag?.name??action.tagName])].join('、')};
          p.note=tag?'保留原有标签，仅追加所选标签。':'将创建同名共享标签，撤销只移除本次新增关联。';
          p.reversible=true;
          rows.push(p);
        }
      } else for(const c of customers){
        if(action.tool==='update_customer') rows.push(patch(action,c,customers.length>1));
        if(action.tool==='update_customer_stage') rows.push(stage(action,c));
        if(action.tool==='add_followup') rows.push(follow(action,c,timezone));
      }
    }
  }
  if(rows.length>400 || distinct(rows.map(row=>row.customerId??row.taskId??'private')).length>100)
    throw new HttpError(400,'请缩小选择范围，每批最多处理 100 个对象、400 个明细');
  const followRow=rows.find(r=>r.tool==='add_followup');
  if(followRow?.after.nextFollowUpAt && rows.some(r=>r.tool==='create_task' && r.customerId===followRow.customerId &&
    [r.after.dueDate,r.after.remindAt].some(t=>Date.parse(String(t))===Date.parse(String(followRow.after.nextFollowUpAt)))))
    throw new HttpError(400,'已安排相同时间的下次跟进，无需重复创建任务');
  return {request,rows};
}
