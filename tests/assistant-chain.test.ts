import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { db } from '../lib/db';
import { type ActionView } from '../lib/assistant-actions';
import { type AssistantCard } from '../lib/assistant';
import { type Actor,HttpError } from '../lib/auth';
import { makeAssistantSample } from './assistant-factory';
import fixture from './fixtures/assistant-uat.json';
import { acceptTurn,createThread,getTurn,processTurn,threadView,threadList } from '../services/assistant/conversation-service';
import { createSnapshot,readSnapshot,drillSnapshot,resultPage } from '../services/assistant/snapshot-service';
import { getArtifact,resolveNode } from '../services/assistant/artifacts-service';
import { getPreview,previewActions,confirmPreview,revisePreview } from '../services/assistant/actions-service';
import { downloadFile,renderExport,requestExport } from '../services/assistant/exports-service';

const now=new Date(fixture.clock.now),want=fixture.expected.S1;
let data:Awaited<ReturnType<typeof makeAssistantSample>>,s:Actor,other:Actor,threadId:string,ids:Record<string,string>;
const sorted=(arr:string[])=>[...arr].sort();
const expected=(keys:string[])=>sorted(keys.map(k=>ids[k]));
const source={country:'AU',channel:'facebook_form',window:'last_7_calendar_days'};
const denied=(e:unknown)=>e instanceof HttpError&&[400,403,404,409].includes(e.status);
const token=(a:ActionView)=>({version:a.version,token:a.token!,idempotencyKey:randomUUID()});
const confirm=(a:ActionView)=>confirmPreview(s,a.id,token(a));
const getId=(cards:AssistantCard[],type:string)=>{
  const id=cards.find(c=>c.type===type)?.id;
  assert.ok(id,JSON.stringify(cards));return id;
};
async function ask(text:string,scope:Record<string,unknown>={},thread=threadId){
  const input={clientTurnId:randomUUID(),text,...scope};
  const first=await acceptTurn(s,thread,input);
  await processTurn(s,first.turn.id,input,now);
  const done=await getTurn(s,first.turn.id);
  assert.equal(done.status,'DONE',JSON.stringify(done.cards));
  return done.cards;
}
before(async()=>{
  Object.assign(process.env,{AI_ASSISTANT_ENABLED:'true',AI_ASSISTANT_WRITES_ENABLED:'true',AI_ASSISTANT_CANVAS_ENABLED:'true',
    AI_MODEL_MANAGEMENT_ENABLED:'false',AI_MANAGED_CALLS_PAUSED:'true'});
  data=await makeAssistantSample();s=data.users.S1;other=data.users.S2;ids=data.ids;
  threadId=(await createThread(s,{})).id;
});
after(async()=>{await data?.clean();});
test('B10 三种账号、日期上下界、询盘为空、表单去重、草稿与已发送报价、回收站、点击广告',async()=>{
  for(const key of ['S1','S2','A1'] as const){
    const actor=data.users[key],thread=await createThread(actor,{});
    const raw=await createSnapshot(actor,thread.id,{filters:source},now);
    const own=raw.rows.filter(r=>Object.values(ids).includes(r.id));
    if(key==='S1'){
      assert.deepEqual(sorted(own.map(r=>r.id)),expected(want.visibleAUFormIds));
      assert.equal(own.filter(r=>r.purchaseType==='WHOLESALE').length,want.wholesaleCount);
      assert.equal(own.find(r=>r.id===ids.C01)?.forms,2);
    }
    assert.deepEqual(sorted(own.filter(r=>r.purchaseType==='WHOLESALE'&&!r.sentQuote).map(r=>r.id)),expected(fixture.expected[key].unsentWholesale));
  }
});
test('B30 主链 · 查询、两份作品、节点客户、改标题、重复提交、工作日志、日报双导出、仅撤销标签',async t=>{
  t.mock.timers.enable({apis:['Date'],now:+now});
  const result=await ask('查最近 7 天澳大利亚的 Facebook 表单客户，找出批发商里还没发过报价的');
  const selectionRef=getId(result,'result'),scope={scope:'result',selectionRef};
  const {rows}=await readSnapshot(s,selectionRef);
  assert.deepEqual(sorted(rows.map(r=>r.id)),expected(want.unsentWholesale));
  const cities:Record<string,number>={};
  for(const c of rows)cities[c.city]=(cities[c.city]||0)+1;
  assert.deepEqual(cities,want.cities);
  assert.deepEqual(rows.filter(r=>r.objections.includes('待核实')).map(r=>r.id),expected(want.unknown));
  const arts=await ask('这批人按城市画柱状图，再把主要异议整理成思维导图',scope);
  assert.equal(arts.length,2);
  const chart=await getArtifact(s,arts[0].id!),map=await getArtifact(s,arts[1].id!);
  assert.equal(chart.sourceId,selectionRef);assert.equal(map.sourceId,selectionRef);
  assert.equal(chart.content.chart.dimension,'city');assert.equal(chart.content.chart.style,'bar');
  const freight=map.content.nodes.find(v=>v.label.includes('运费'))!;
  assert.deepEqual(sorted((await resolveNode(s,map.id,freight.id,map.revision)).customerIds),expected(want.shipping));
  const proposal=await ask('展开运费分支，只给这个分支的客户加“待核运费”标签，明天上午 10 点提醒我逐一跟进',scope);
  const p=await getPreview(s,getId(proposal,'preview'));
  const tasks=()=>db.task.findMany({where:{createdBy:s.id,customerId:{in:expected(want.shipping)}},include:{reminders:true}});
  const tagged=async()=>sorted((await db.customerTagLink.findMany({where:{customerId:{in:Object.values(ids)},tag:{name:'待核运费'}}})).map(r=>r.customerId));
  assert.deepEqual(await tagged(),[ids.C01]);assert.equal((await tasks()).length,0);
  const updated=await revisePreview(s,p.id,{...p.input,actions:p.input!.actions.map(a=>a.tool==='create_task'?{...a,title:'与客户复核运费'}:a)});
  await assert.rejects(confirm(p),denied);
  const payload=token(updated);
  const save=()=>confirmPreview(s,updated.id,payload);
  assert.equal((await save()).status,'SUCCEEDED');assert.equal((await save()).status,'SUCCEEDED');
  const created=await tasks();
  assert.deepEqual(sorted(created.map(v=>v.customerId!)),expected(want.newTasks));
  for(const task of created){
    assert.equal(task.title,'与客户复核运费');
    assert.equal(+task.dueDate,Date.parse(want.acceptedDueAt));
    assert.equal(+task.reminders.find(v=>v.kind==='EARLY')!.remindAt,Date.parse(want.remindAt));
  }
  assert.deepEqual(await tagged(),expected(want.shipping));
  const report=await ask('把今天的分析记到我的工作日志，生成日报草稿，导出 Excel 和 PDF',scope);
  const log=await getPreview(s,getId(report,'preview'));
  assert.equal((await confirm(log)).status,'SUCCEEDED');
  assert.match((await db.personalWorkLog.findFirstOrThrow({where:{ownerId:s.id}})).content,/4 位客户/);
  const doc=await getArtifact(s,getId(report,'artifact'));
  assert.match(JSON.stringify(doc.content),/待处理 · 2/);
  for(const format of ['xlsx','pdf']){
    const job=await requestExport(s,doc.id,{baseRevision:doc.revision,format});
    await renderExport(s,job.id);
    const file=await downloadFile(s,job.id);
    assert.ok(file.bytes.length>1000);
    assert.equal(Buffer.from(file.bytes).subarray(0,2).toString(),format==='pdf'?'%P':'PK');
    if(process.env.ASSISTANT_CANVAS_SAMPLES==='true')await writeFile('../outputs/ai-v13-evidence/办公样本/主链_客户分析日报.'+format,file.bytes);
    await assert.rejects(downloadFile(other,job.id),denied);
  }
  const reverse=await ask('撤销刚才新增的标签，任务保留',scope);
  assert.deepEqual(await tagged(),expected(want.shipping));
  assert.equal((await confirm(await getPreview(s,getId(reverse,'preview')))).status,'SUCCEEDED');
  assert.deepEqual(await tagged(),[ids.C01]);assert.equal((await tasks()).length,2);
  assert.equal(await db.personalWorkLog.count({where:{ownerId:s.id}}),1);
});
test('B30 空白流程图 → 节点转个人任务 → 返回作品可查',async()=>{
  const thread=(await createThread(s,{})).id;
  const flow=await getArtifact(s,getId(await ask('创建流程图',{},thread),'artifact'));
  const node=flow.content.nodes[0];
  const p=await previewActions(s,{threadId:thread,artifactId:flow.id,nodeId:node.id,revision:flow.revision,actions:[
    {tool:'create_task',title:node.label,dueDate:want.acceptedDueAt,personal:true}]});
  const done=await confirm(p);assert.equal(done.status,'SUCCEEDED');
  assert.equal((await db.task.findUniqueOrThrow({where:{id:done.rows[0].taskId!}})).customerId,null);
});
test('B05 B07 B08 B09 按用户和请求去重、同名消歧、空选、伪造、停止、转交与不可信消息',async()=>{
  const text='把 Alex 的采购数量改为 60';
  assert.ok((await ask(text)).some(c=>c.title.includes('点选')));
  const body={clientTurnId:randomUUID(),text:'查看聊天记录',scope:'current',context:{customerId:ids.C04}};
  const a=await acceptTurn(s,threadId,body);
  assert.equal((await acceptTurn(s,threadId,body)).accepted,false);
  await assert.rejects(acceptTurn(s,threadId,{...body,text}),denied);
  await processTurn(s,a.turn.id,body,now);await processTurn(s,a.turn.id,body,now);
  const turn=await getTurn(s,a.turn.id);assert.match(JSON.stringify(turn.cards),/Ignore the operator/);
  assert.equal(turn.cards.length,1);assert.equal(turn.cards[0].type,'list');
  assert.equal(await db.whatsAppMessage.count({where:{customerId:ids.C04,direction:'OUTBOUND'}}),0);
  const attempt=(scope:string,context:object)=>acceptTurn(s,threadId,{...body,clientTurnId:randomUUID(),scope,context});
  await assert.rejects(attempt('checked',{ids:[]}),denied);
  await assert.rejects(attempt('current',{customerId:ids.C07}),denied);
  await assert.rejects(attempt('current',{customerId:ids.C08}),denied);
  await assert.rejects(threadView(other,threadId,{}),denied);
  await assert.rejects(getTurn(other,a.turn.id),denied);
  assert.ok(!(await threadList(other,{})).rows.some(t=>t.id===threadId));
  const stop=await attempt('current',{customerId:ids.C02});
  assert.equal((await getTurn(s,stop.turn.id,true)).status,'CANCELLED');
  await db.customer.update({where:{id:ids.C04},data:{ownerId:other.id}});
  assert.doesNotMatch(JSON.stringify(await getTurn(s,a.turn.id)),/Ignore the operator/);
});
test('B07 B11 精确下钻、跨页批量预览与过期结果',async()=>{
  const tag=randomUUID();
  // 无询盘时间时按建档时间筛选。固定 32 位在快照内，另 1 位晚于截止时间。
  await db.customer.createMany({data:Array.from({length:33},(_,i)=>({
    ownerId:s.id,name:tag,city:i<3?'广州':'深圳',source:'FACEBOOK',
    createdAt:new Date(now.getTime()+(i-31)*1000),
  }))});
  const snap=await createSnapshot(s,threadId,{filters:{q:tag}},now);
  assert.equal(snap.rows.length,32);
  assert.equal(snap.rows.at(-1)?.inquiryAt,now.toISOString());
  assert.equal((await resultPage(s,snap.id,{page:'2'})).rows.length,7);
  const branch=await drillSnapshot(s,snap.id,{filter:'city=广州'});
  assert.equal((await resultPage(s,branch.id,{})).total,3);
  const p=await previewActions(s,{threadId,selectionRef:snap.id,actions:[{tool:'add_customer_tags',tagName:'跨页复核'}]});
  assert.equal(p.rows.length,32);
  assert.equal((await confirm(p)).rows.filter(r=>r.status==='SUCCEEDED').length,32);
  await db.assistantSnapshot.update({where:{id:snap.id},data:{expiresAt:new Date(0)}});
  await assert.rejects(readSnapshot(s,snap.id),denied);
  await assert.rejects(readSnapshot(other,branch.id),denied);
});
test('B02 B08 B11 受限快捷工具逐项接通原 CRM、禁用推理时可手工检索和生成作品',async()=>{
  const thread=(await createThread(s,{})).id;
  const userScope={scope:'current',context:{customerId:ids.C01}};
  for(const shortcut of ['客户详情','查找重复客户','聊天记录','会话摘要','跟进记录']){
    const cards=await ask(shortcut,{shortcut,...userScope},thread);
    assert.ok(cards[0].source);
    if(shortcut==='客户详情')assert.match(JSON.stringify(cards),/采购数量 20/);
    if(shortcut==='聊天记录')assert.match(JSON.stringify(cards),/shipping cost/);
  }
  for(const shortcut of ['逾期客户','查看任务','查产品','订单进度','话术效果','生成周报']){
    const cards=await ask(shortcut,{shortcut},thread);
    assert.ok(cards[0].source);assert.doesNotMatch(JSON.stringify(cards),/costRMB|purchasePrice|NaN|Infinity/);
  }
  const one=await db.product.findFirst({where:{deletedAt:null,status:'ACTIVE'},select:{id:true}});
  if(one){
    const [detail]=await ask('查产品',{shortcut:'查产品',context:{productId:one.id}},thread);
    assert.match(detail.source!,/起订量/);
    assert.doesNotMatch(JSON.stringify(detail),/costRMB|factoryCost|materialCost/);
  }
  const scope={selectionRef:getId(await ask('查询',{shortcut:'找客户',parameters:source},thread),'result'),scope:'result'};
  for(const shortcut of ['分析客资','销售漏斗','客户异议']){
    const cards=await ask(shortcut,{shortcut,...scope,parameters:{compare:true}},thread);
    const result=cards.find(c=>c.type==='metrics');
    assert.ok(result?.metrics?.length);
    assert.ok(result.metrics.some(m=>m.filter));
    assert.doesNotMatch(JSON.stringify(result),/NaN|Infinity/);
  }
  const order=await db.order.findFirst({where:{customer:{ownerId:{not:s.id}}}});
  if(order)await assert.rejects(acceptTurn(s,thread,{text:'查订单',clientTurnId:randomUUID(),context:{orderId:order.id}}),denied);
  const bad={text:'广告效果',shortcut:'广告效果',clientTurnId:randomUUID()};
  const turn=await acceptTurn(s,thread,bad);
  await processTurn(s,turn.turn.id,bad,now);
  assert.equal((await getTurn(s,turn.turn.id)).status,'FAILED');
  await assert.rejects(createSnapshot(s,thread,{filters:{owner:other.id}}),denied);
  const none=await createSnapshot(s,thread,{filters:{q:randomUUID()}});
  await assert.rejects(previewActions(s,{threadId:thread,selectionRef:none.id,actions:[{tool:'add_customer_tags',tagName:'空集'}]}),denied);
});
test('B07 B20 多意图按本地时区拆分，点选子集不可扩张，需先澄清的姓名不会被当前客户替换',async t=>{
  t.mock.timers.enable({apis:['Date'],now:+now});
  const thread=(await createThread(s,{})).id;
  const snap=await createSnapshot(s,thread,{filters:{q:'Alex'}},now);
  const selection={selectionRef:snap.id,scope:'result',memberIds:[ids.C01]};
  const match=await ask('查所有客户',selection,thread);
  assert.deepEqual((await readSnapshot(s,getId(match,'result'))).rows.map(v=>v.id),[ids.C01]);
  const selected=await ask('今天下午问了货代，海运价格还没确认。上午 10 点已电话联系 Alex，他想重新报价。明天上午 10 点提醒我回报价',selection,thread);
  const p=await getPreview(s,getId(selected,'preview'));
  assert.deepEqual(sorted(p.rows.map(r=>r.tool)),['add_followup','add_work_log','create_task']);
  assert.equal(p.rows.find(r=>r.tool==='add_followup')?.after.followUpAt,'2026-12-25T02:00:00.000Z');
  assert.match(String(p.rows.find(r=>r.tool==='add_work_log')?.after.content),/海运价格还没确认/);
  assert.ok(p.rows.every(r=>!r.customerId||r.customerId===ids.C01));
  const unknown=await ask('上午 10 点已电话联系 Alain，他想重新报价',selection,thread);
  assert.ok(unknown.every(r=>r.type!=='preview'));
  const collision=await ask('同意',selection,thread);
  assert.doesNotMatch(JSON.stringify(collision),/token/);
  assert.equal((await getPreview(s,p.id)).status,'PREVIEW');
});
