import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import fixture from './fixtures/assistant-uat.json';
import { Actor, HttpError } from '../lib/auth';
import type { ActionView } from '../lib/assistant-actions';
import { db } from '../lib/db';
import { dayKey } from '../lib/time';
import { deleteTestCustomers } from './identity-test-cleanup';
import { tagCustomer,untagCustomer } from '../services/customer-tag-service';
import { newRefs, workReport } from '../services/assistant/queries-service';
import { createArtifact,getArtifact,restoreArtifact } from '../services/assistant/artifacts-service';
import { createSnapshot } from '../services/assistant/snapshot-service';
import { sameOrigin } from '../services/assistant/guard-service';
import {
  getAction, getNodeTasks, getWorkLog, listWorkLogs, previewActions, confirmPreview, cancelPreview, undoPreview,
  revisePreview, resumeAction, retryPreview, listActions,
} from '../services/assistant/actions-service';

const suffix=randomUUID().slice(0,8);
const {expected:{S1:expected}}=fixture;
let sales:Actor,other:Actor,admin:Actor,threadId:string,adminThread:string;
const now=Date.parse(fixture.clock.now);
const tagName='运费-'+suffix;
const tag={tool:'add_customer_tags',tagName};
const task={tool:'create_task',title:'核对运费 '+suffix,dueDate:expected.acceptedDueAt,reminderMinutes:30};
const change={tool:'update_customer',fields:{quantity:50,appendNotes:'追加说明'}};
const follow={tool:'add_followup',type:'PHONE',content:'已联系客户',followUpAt:new Date(now-3600000).toISOString()};
const input=(ids:string[],...actions:unknown[])=>({threadId,customerIds:ids,actions});
const preview=(ids:string[],...actions:unknown[])=>previewActions(sales,input(ids,...actions));
const auth=(p:ActionView,key:string=randomUUID())=>({version:p.version,token:p.token!,idempotencyKey:key});
const confirm=(p:ActionView)=>confirmPreview(sales,p.id,auth(p));
const refused=(status:number)=>(e:unknown)=>e instanceof HttpError && e.status===status;
const get=(id:string)=>db.customer.findUniqueOrThrow({where:{id}});
async function make(index=0){
  const sample=fixture.customers[index];
  return db.customer.create({data:{ownerId:sales.id,name:sample.displayName,city:sample.city,country:sample.country,
    source:'FACEBOOK',inquiryAt:new Date(sample.inquiryAt??sample.createdAt),createdAt:new Date(sample.createdAt),purchaseType:sample.purchaseType,
    language:'en',currency:'USD',quantity:20,stageSource:'SYSTEM',quotedAmount:'59.23',notes:'保留',
    nextFollowUpAt:new Date(now+3*86400000)}});
}
before(async()=>{
  const url=new URL(process.env.DATABASE_URL!);
  assert.ok(['127.0.0.1','localhost','mysql'].includes(url.hostname)&&url.pathname.endsWith('_test')&&fixture.syntheticOnly);
  Object.assign(process.env,{AI_ASSISTANT_ENABLED:'true',AI_ASSISTANT_WRITES_ENABLED:'true',AI_ASSISTANT_CANVAS_ENABLED:'true'});
  const user=(name:string,role='SALES')=>db.user.create({data:{name,email:name+suffix+'@example.test',role,passwordHash:'test'}});
  sales=await user('S1');other=await user('S2');admin=await user('A1','ADMIN');
  threadId=(await db.assistantThread.create({data:{ownerId:sales.id,title:'隔离操作'}})).id;
  adminThread=(await db.assistantThread.create({data:{ownerId:admin.id,title:'复盘'}})).id;
});
after(async()=>{
  if(!sales||!other||!admin) return;
  const ownerId={in:[sales.id,other.id,admin.id]};
  await deleteTestCustomers({where:{ownerId}});
  await db.task.deleteMany({where:{createdBy:ownerId}});
  await db.customerTag.deleteMany({where:{createdBy:ownerId}});
  await db.dailyReview.deleteMany({where:{userId:ownerId}});
  await db.personalWorkLog.deleteMany({where:{ownerId}});
  await db.assistantActionItem.deleteMany({where:{ownerId}});
  await db.assistantAction.deleteMany({where:{ownerId}});
  await db.assistantRevision.deleteMany({where:{createdBy:ownerId}});
  await db.assistantArtifact.deleteMany({where:{ownerId}});
  await db.assistantSnapshot.deleteMany({where:{ownerId}});
  await db.assistantThread.deleteMany({where:{ownerId}});
  await db.user.deleteMany({where:{id:ownerId}});
});

test('B13 客户局部修改保留报价、阶段、归属，安全补偿恢复',async()=>{
  const c=await make();
  const p=await preview([c.id],change);
  assert.deepEqual(p.rows[0].before,{quantity:20,notes:'保留'});
  assert.equal((await get(c.id)).quantity,20);
  const done=await confirm(p);
  assert.equal(done.status,'SUCCEEDED');
  const saved=await get(c.id);
  assert.equal(saved.notes,'保留\n追加说明');
  assert.equal(saved.quantity,50);
  for(const key of ['stage','stageSource','source','ownerId','inquiryAt','nextFollowUpAt','currency','quotedAmount','purchaseType'] as const)
    assert.deepEqual(saved[key],c[key]);
  await confirm(await undoPreview(sales,p.id));
  assert.equal((await get(c.id)).quantity,20);
  assert.equal((await get(c.id)).notes,'保留');
});
test('B14 拦截成交、缺原因、负责人和回传；人工阶段沿用原有历史',async()=>{
  const c=await make();
  const stage=(stage:string)=>preview([c.id],{tool:'update_customer_stage',stage});
  await assert.rejects(stage('WON'),refused(400));
  await assert.rejects(stage('INVALID'),refused(400));
  await assert.rejects(stage('REPLIED'),refused(409));
  await assert.rejects(preview([c.id],{...change,fields:{ownerId:other.id}}),refused(400));
  assert.equal((await get(c.id)).stage,'NEW');
  await confirm(await stage('CONTACTED'));
  assert.equal((await get(c.id)).stage,'CONTACTED');
  assert.equal(await db.stageHistory.count({where:{customerId:c.id}}),1);
  assert.equal(await db.advertisingFeedback.count({where:{customerId:c.id}}),0);
});
test('B15 取消、过期、文本、附带业务值、伪凭证和跨站请求不得写入',async()=>{
  const c=await make();
  const p=await preview([c.id],change,task);
  await assert.rejects(confirmPreview(sales,p.id,'同意'),refused(400));
  await assert.rejects(confirmPreview(sales,p.id,{...auth(p),customerId:c.id}),refused(400));
  await assert.rejects(confirmPreview(sales,p.id,{...auth(p),token:'0'.repeat(64)}),refused(409));
  assert.throws(()=>sameOrigin(new Request('https://crm.example.test/',{headers:{origin:'https://evil.example.test'}})),refused(403));
  await cancelPreview(sales,p.id);
  await assert.rejects(confirm(p),refused(409));
  const expired=await preview([c.id],task);
  await db.assistantAction.update({where:{id:expired.id},data:{expiresAt:new Date(0)}});
  assert.equal((await getAction(sales,expired.id)).status,'EXPIRED');
  await assert.rejects(confirm(expired),refused(409));
  assert.equal((await get(c.id)).quantity,20);
  assert.equal(await db.task.count({where:{customerId:c.id}}),0);
});
test('B16 客户变化、转交、软删除使预览失效，禁止读取他人的操作记录',async()=>{
  for(const data of [{quantity:31},{ownerId:other.id},{deletedAt:new Date()}]){
    const c=await make(); const p=await preview([c.id],change);
    await assert.rejects(getAction(other,p.id),refused(404));
    await db.customer.update({where:{id:c.id},data});
    await assert.rejects(confirm(p),refused(data.quantity?409:404));
    if(!data.quantity) await assert.rejects(getAction(sales,p.id),refused(404));
    assert.notEqual((await get(c.id)).quantity,50);
  }
});
test('B17 并发双击、修订、重连查询、重放、幂等键换载荷',async()=>{
  const c=await make();
  const old=await preview([c.id],task);
  const p=await revisePreview(sales,old.id,input([c.id],{...task,title:'新标题'}));
  await assert.rejects(confirm(old),refused(409));
  const data=auth(p);
  const submit=()=>confirmPreview(sales,p.id,data);
  const pair=await Promise.all([submit(),submit()]);
  assert.equal(pair[0].id,pair[1].id);
  await db.$disconnect();
  assert.equal((await submit()).status,'SUCCEEDED');
  assert.equal(await db.task.count({where:{customerId:c.id,title:'新标题'}}),1);
  const fresh=await preview([c.id],task);
  await assert.rejects(confirmPreview(sales,fresh.id,auth(fresh,data.idempotencyKey)),refused(409));
});
test('B17 确认后工作进程中断，新进程恢复未提交组，重复恢复不写第二份',async()=>{
  const ids=[(await make()).id,(await make(1)).id];
  const p=await preview(ids,task);
  const env={...process.env,ASSISTANT_RESTART_CASE:JSON.stringify({user:sales,id:p.id,credential:auth(p)})};
  const worker=(mode:string)=>promisify(execFile)(process.execPath,['--import','./scripts/test-database-guard.mjs',
    '--import','tsx','tests/assistant-actions-worker.ts',mode],{env,timeout:30000});
  const count=()=>db.task.count({where:{customerId:{in:ids},source:'MANUAL'}});
  await worker('interrupt');
  assert.equal(await count(),1);
  assert.equal((await getAction(sales,p.id)).status,'RUNNING');
  await worker('resume');
  await worker('resume');
  assert.equal((await getAction(sales,p.id)).status,'SUCCEEDED');
  assert.equal(await count(),2);
  assert.equal(await db.assistantAction.count({where:{id:p.id,ownerId:sales.id}}),1);
});
test('B18 已有标签、逐客部分失败、仅重试未落库项、逆向预览只撤标签',async()=>{
  const c1=await make(),c2=await make(1);
  await tagCustomer({customerId:c1.id,name:tagName,color:'blue'},sales);
  await tagCustomer({customerId:c2.id,name:'样品-'+suffix,color:'blue'},sales);
  const p=await preview([c1.id,c2.id],tag,task);
  assert.equal(p.rows.filter(r=>r.status==='SKIPPED').length,1);
  const result=await confirmPreview(sales,p.id,auth(p),{beforeGroup:async i=>{if(i===0) await db.customer.update({where:{id:c2.id},data:{city:'修改后'}});}});
  assert.equal(result.status,'PARTIAL');
  const races=await Promise.allSettled([retryPreview(sales,p.id),retryPreview(sales,p.id)]);
  assert.equal(races.filter(r=>r.status==='fulfilled').length,1);
  const retry=races.find(r=>r.status==='fulfilled')!.value;
  assert.equal(new Set(retry.rows.map(r=>r.customerId)).size,1);
  assert.equal((await confirm(retry)).status,'SUCCEEDED');
  await assert.rejects(retryPreview(sales,p.id),refused(409));
  await tagCustomer({customerId:c2.id,name:'其他-'+suffix,color:'green'},sales);
  const added=(await db.customerTagLink.findMany({where:{customerId:{in:[c1.id,c2.id]},tag:{name:tagName}}}));
  assert.equal(added.length,2);
  const reverse=await undoPreview(sales,retry.id,{tool:'add_customer_tags'});
  assert.equal(reverse.rows.length,1);
  assert.match(String(reverse.rows[0].before.tagName),/运费-/);
  assert.match(String(reverse.rows[0].after.tagName),/其他-/);
  assert.doesNotMatch(String(reverse.rows[0].after.tagName),/运费-/);
  await confirm(reverse);
  assert.equal(await db.customerTagLink.count({where:{customerId:c1.id,tag:{name:tagName}}}),1);
  assert.equal(await db.customerTagLink.count({where:{customerId:c2.id,tag:{name:tagName}}}),0);
  assert.equal(await db.customerTagLink.count({where:{customerId:c2.id}}),2);
  assert.equal(await db.task.count({where:{customerId:{in:[c1.id,c2.id]},source:'MANUAL'}}),expected.newTasks.length);
});
test('B19 资料再改以及标签删除后重建，拒绝恢复旧版本',async()=>{
  const c=await make();
  const p=await confirm(await preview([c.id],change,tag));
  const link=await db.customerTagLink.findFirstOrThrow({where:{customerId:c.id}});
  await untagCustomer({customerId:c.id,tagId:link.tagId},sales);
  await tagCustomer({customerId:c.id,tagId:link.tagId},sales);
  await assert.rejects(undoPreview(sales,p.id,{tool:tag.tool}),refused(409));
  await db.customer.update({where:{id:c.id},data:{quantity:77}});
  await assert.rejects(undoPreview(sales,p.id,{tool:change.tool}),refused(409));
  assert.equal((await get(c.id)).quantity,77);
  assert.equal(await db.customerTagLink.count({where:{customerId:c.id}}),1);
});
test('B20 货代日志、已发生电话跟进和次日提醒相互独立',async t=>{
  t.mock.timers.enable({apis:['Date'],now});
  const c=await make();
  const saved=await confirm(await preview([c.id],{tool:'add_work_log',content:'问了货代'}));
  const logs=await listWorkLogs(sales,{date:'2026-12-25',q:'货代'});
  const log=logs.logs[0];
  await assert.rejects(getWorkLog(other,log.id),refused(404));
  assert.equal((await get(c.id)).firstContactAt,null);
  const edited=await confirm(await preview([c.id],{tool:'add_work_log',logId:log.id,content:'问了货代，价格待核实'}));
  await confirm(await undoPreview(sales,edited.id));
  assert.equal((await getWorkLog(sales,log.id)).content,'问了货代');
  await assert.rejects(undoPreview(sales,saved.id),refused(409));
  const done=await confirm(await preview([c.id],follow,task));
  assert.equal(done.status,'SUCCEEDED');
  const actual=await get(c.id);
  assert.deepEqual(actual.firstContactAt,new Date(follow.followUpAt));
  assert.deepEqual(actual.nextFollowUpAt,c.nextFollowUpAt);
  const reminders=await db.reminder.findMany({where:{task:{source:'MANUAL',customerId:c.id}}});
  assert.equal(reminders.length,2);
  assert.equal(reminders.find(r=>r.kind==='EARLY')?.remindAt.getTime(),Date.parse(expected.remindAt));
  assert.equal(reminders.find(r=>r.kind==='OVERDUE')?.remindAt.getTime(),Date.parse(expected.acceptedDueAt));
});
test('B21 手工批量改期、过期版本、撤销、系统首联任务保护',async()=>{
  const c=await make();
  const due=new Date(Date.now()+86400000*5).toISOString();
  const ids=[];
  for(let i=0;i<2;i++) ids.push((await confirm(await preview([c.id],{...task,dueDate:due}))).rows[0].taskId!);
  const changeDue={tool:'update_task',taskIds:ids,dueDate:new Date(Date.now()+86400000*7).toISOString()};
  const p=await preview([c.id],changeDue),stale=await preview([c.id],changeDue);
  await confirm(p);
  await assert.rejects(confirm(stale),refused(409));
  assert.equal(await db.reminder.count({where:{taskId:{in:ids},kind:'OVERDUE',remindAt:new Date(changeDue.dueDate)}}),2);
  await confirm(await undoPreview(sales,p.id));
  assert.equal(await db.reminder.count({where:{taskId:{in:ids},kind:'OVERDUE',remindAt:new Date(due)}}),2);
  const automatic=await db.task.create({data:{title:'首联',description:'',customerId:c.id,createdBy:sales.id,dueDate:new Date(due),source:'WORKFLOW',automationKey:'first-contact:'+c.id}});
  await assert.rejects(preview([c.id],{tool:'update_task',taskIds:[automatic.id],status:'DONE'}),refused(400));
});
test('B22 复盘只允许管理员本人今日草稿，禁止提交后或并发覆盖',async()=>{
  const action={tool:'save_review_draft',wins:'完成联络'};
  await assert.rejects(previewActions(sales,{threadId,actions:[action]}),refused(403));
  const draft=()=>previewActions(admin,{threadId:adminThread,actions:[action]});
  const p=await draft();
  await confirmPreview(admin,p.id,auth(p));
  const day=dayKey(new Date(),p.timezone);
  const row=await db.dailyReview.findUniqueOrThrow({where:{userId_date:{userId:admin.id,date:day}}});
  assert.equal(row.status,'DRAFT'); assert.equal(row.wins,action.wins);
  const stale=await draft();
  await db.dailyReview.update({where:{id:row.id},data:{status:'SUBMITTED',wins:'正式内容'}});
  await assert.rejects(confirmPreview(admin,stale.id,auth(stale)),refused(409));
  await assert.rejects(draft(),refused(409));
  assert.equal((await db.dailyReview.findUniqueOrThrow({where:{id:row.id}})).wins,'正式内容');
  const past='2025-01-01';
  const history=await db.dailyReview.create({data:{date:past,userId:admin.id,status:'SUBMITTED',wins:'历史复盘',
    planned:2,done:1,items:[{title:'历史记录'}],plan:[{title:'原计划'}],metrics:{leads:7}}});
  await assert.rejects(previewActions(admin,{threadId:adminThread,actions:[{...action,date:past}]}),refused(400));
  for(const status of ['REST','MISSED','SUBMITTED']){
    const locked=await db.dailyReview.update({where:{id:row.id},data:{status}});
    await assert.rejects(draft(),refused(409));
    assert.deepEqual(await db.dailyReview.findUnique({where:{id:row.id}}),locked);
  }
  for(const actor of [sales,admin]){
    const tid=actor===admin?adminThread:threadId;
    const report=await workReport({user:actor,now:new Date(),timezone:p.timezone,operationId:randomUUID(),refs:newRefs()},false);
    const doc=await createArtifact(actor,{threadId:tid,kind:'document',title:report.title,text:report.text});
    assert.match((await getArtifact(actor,doc.id)).title,/日报.*草稿/);
    await assert.rejects(getArtifact(other,doc.id),refused(404));
  }
  assert.deepEqual(await db.dailyReview.findUnique({where:{id:history.id}}),history);
  assert.equal(await db.dailyReview.count({where:{userId:sales.id}}),0);
});
test('B25 同一节点恢复后不重复建任务，选择集不扩大，空白节点可建个人任务',async()=>{
  const ids=[(await make()).id,(await make(1)).id];
  const snapshot=await createSnapshot(sales,threadId,{ids,filters:{}},new Date(now));
  const art=await createArtifact(sales,{threadId,kind:'mindmap',title:'选中客户',sourceId:snapshot.id});
  const v={threadId,actions:[task],artifactId:art.id,nodeId:'root',revision:1,selectionRef:snapshot.id};
  await assert.rejects(previewActions(sales,{...v,customerIds:[(await make(2)).id]}),refused(404));
  await assert.rejects(previewActions(sales,{...v,customerIds:[]}),refused(400));
  const p=await previewActions(sales,v);
  assert.equal(p.rows.length,2);
  await confirm(p);
  await restoreArtifact(sales,art.id,{baseRevision:1,revision:1});
  const retry=await previewActions(sales,{...v,revision:2});
  assert.ok(retry.rows.every(r=>r.status==='SKIPPED'));
  await confirm(retry);
  assert.equal((await getNodeTasks(sales,art.id)).length,2);
  assert.equal(await db.task.count({where:{customerId:{in:ids}}}),2);
  const flow=await createArtifact(sales,{threadId,kind:'flow',title:'跟进'});
  const personal=await confirm(await previewActions(sales,{threadId,actions:[task],artifactId:flow.id,nodeId:'process',revision:1}));
  assert.equal(personal.rows[0].customerId,null);
  assert.ok(personal.rows[0].taskId);
});
test('B29 原子失败整组回滚，联动失败只恢复同步、重投不重复创建跟进',async t=>{
  t.mock.timers.enable({apis:['Date'],now});
  const c=await make();
  const p=await preview([c.id],change,follow);
  const failed=await confirmPreview(sales,p.id,auth(p),{afterItem(){throw new Error('故障注入');}});
  assert.equal(failed.status,'FAILED'); assert.equal((await get(c.id)).quantity,20);
  assert.equal(await db.followUp.count({where:{customerId:c.id}}),0);
  const retry=await retryPreview(sales,p.id);
  const done=await confirmPreview(sales,retry.id,auth(retry),{beforeSync(){throw new Error('故障注入');}});
  assert.equal(done.status,'SUCCEEDED');
  assert.ok(done.rows.some(i=>i.syncPending));
  assert.equal((await get(c.id)).quantity,50);
  for(let i=0;i<2;i++) assert.ok((await resumeAction(sales,retry.id)).rows.every(r=>!r.syncPending));
  assert.equal(await db.followUp.count({where:{customerId:c.id}}),1);
});
test('B32 暂停写入和关闭助手，恢复时不能回放旧预览',async()=>{
  const c=await make(), p=await preview([c.id],change);
  process.env.AI_ASSISTANT_WRITES_ENABLED='false';
  await assert.rejects(confirm(p),refused(403));
  process.env.AI_ASSISTANT_ENABLED='false';
  await assert.rejects(listActions(sales),refused(404));
  process.env.AI_ASSISTANT_ENABLED='true'; process.env.AI_ASSISTANT_WRITES_ENABLED='true';
  await assert.rejects(confirm(p),refused(409));
  assert.equal((await get(c.id)).quantity,20);
});
