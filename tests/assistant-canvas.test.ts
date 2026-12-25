import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, before, after } from 'node:test';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import Excel from 'exceljs';
import { type Actor, HttpError } from '../lib/auth';
import { db } from '../lib/db';
import { chartGroups, chartStyles, defaultContent, documentSchema, vertex, type Kind, type Format, type Artwork } from '../lib/assistant-canvas';
import { drawChart, svgImage } from '../lib/canvas-drawing';
import { applyBranchPatch, type EditMode } from '../lib/assistant-canvas-patch';
import { artifactRead, artifactWrite, createArtifact, getArtifact, listArtifacts, resolveNode, restoreArtifact, saveArtifact, setPinned, suggestBranch } from '../services/assistant/artifacts-service';
import { downloadFile, exportStatus, renderExport, requestExport } from '../services/assistant/exports-service';
import { renderFile } from '../services/assistant/office-service';
import { createSnapshot } from '../services/assistant/snapshot-service';
import { confirmPreview, previewActions } from '../services/assistant/actions-service';
import { newRefs, workReport } from '../services/assistant/queries-service';
import fixture from './fixtures/assistant-uat.json';
import { deleteTestCustomers } from './identity-test-cleanup';

let sales:Actor,other:Actor,admin:Actor,threadId:string,sourceId:string;
const now=new Date(fixture.clock.now),ids:string[]=[];
const suffix=randomUUID().slice(0,8),units=fixture.expected.S1;
const evidence=join(process.cwd(),'..','outputs','ai-v13-evidence','办公样本');
const sample=async(name:string,data:Uint8Array)=>{
  if(process.env.ASSISTANT_CANVAS_SAMPLES!=='true')return;
  await mkdir(evidence,{recursive:true});
  await writeFile(join(evidence,name),data);
};
const refused=(status:number)=>(e:unknown)=>e instanceof HttpError&&e.status===status;
before(async()=>{
  const u=new URL(process.env.DATABASE_URL!);
  assert.ok(u.protocol==='mysql:'&&['127.0.0.1','localhost','mysql'].includes(u.hostname)&&u.pathname.endsWith('_test')&&fixture.syntheticOnly);
  Object.assign(process.env,{AI_ASSISTANT_ENABLED:'true',AI_ASSISTANT_WRITES_ENABLED:'true',AI_ASSISTANT_CANVAS_ENABLED:'true',AI_MANAGED_CALLS_PAUSED:'true'});
  const actor=(name:string,role='SALES')=>db.user.create({data:{name,role,email:'canvas-'+suffix+name+'@example.test',passwordHash:'test'}});
  sales=await actor('S1');other=await actor('S2');admin=await actor('A1','ADMIN');
  threadId=(await db.assistantThread.create({data:{ownerId:sales.id,title:'合成销售记录'}})).id;
  for(const item of fixture.customers.filter(c=>units.unsentWholesale.includes(c.id))){
    const c=await db.customer.create({data:{ownerId:sales.id,name:item.displayName,purchaseType:item.purchaseType,
      city:item.city,country:item.country,source:'FACEBOOK',createdAt:new Date(item.createdAt),inquiryAt:item.inquiryAt?new Date(item.inquiryAt):null}});
    ids.push(c.id);
    for(let i=1;i<=item.formCount;i++)await db.leadSubmission.create({data:{customerId:c.id,eventKey:'meta:'+randomUUID(),leadId:randomUUID(),ordinal:i,occurredAt:c.createdAt,values:'{}',raw:'{}',filename:'synthetic',fileHash:'',translationPending:''}});
    if(item.evidence)await db.customerIntelligence.create({data:{customerId:c.id,productsJson:'[]',
      aiAnalysis:{score:0,confidence:0,intent:'UNKNOWN',customerType:'WHOLESALE',lossReasons:item.finalObjections,concerns:[item.evidence]}}});
  }
  sourceId=(await createSnapshot(sales,threadId,{filters:{country:'AU',channel:'facebook_form',window:'last_7_calendar_days',purchaseType:'WHOLESALE',sentQuote:false}},now)).id;
});
after(async()=>{
  if(!admin||!other||!sales)return;
  const ownerId={in:[admin.id,sales.id,other.id]};
  await db.assistantExport.deleteMany({where:{ownerId}});
  await db.assistantRevision.deleteMany({where:{createdBy:ownerId}});
  await db.assistantArtifact.deleteMany({where:{ownerId}});
  await db.assistantSnapshot.deleteMany({where:{ownerId}});
  await db.assistantActionItem.deleteMany({where:{ownerId}});
  await db.assistantAction.deleteMany({where:{ownerId}});
  await db.personalWorkLog.deleteMany({where:{ownerId}});
  await db.assistantThread.deleteMany({where:{ownerId}});
  await deleteTestCustomers({where:{id:{in:ids}}});
  await db.user.deleteMany({where:{id:ownerId}});
});
async function make(kind:Kind,title:string,text?:string){
  const art=await createArtifact(sales,{threadId,kind,title,sourceId,text});
  return getArtifact(sales,art.id);
}
test('B23 / B25 分支客户、折叠、手动布局、扩写差异、并发版本和恢复',async()=>{
  const a=await make('mindmap','客户异议');
  assert.equal(a.rows.length,4);
  const n=a.content.nodes.find(n=>n.label==='运费过高')!;
  assert.deepEqual((await resolveNode(sales,a.id,n.id,1)).customerIds,ids.slice(0,2));
  n.x=92;n.collapsed=true;n.label='运费待查';n.tone='warning';
  a.content.nodes.push(vertex('child','核对海运',490,0));
  a.content.edges.push({from:n.id,to:'child',label:''});
  const body={baseRevision:1,title:a.title,content:a.content};
  const attempts=await Promise.allSettled([saveArtifact(sales,a.id,body),saveArtifact(sales,a.id,body)]);
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
  const newer=await getArtifact(sales,a.id);
  assert.deepEqual(newer.content.nodes.find(x=>x.id===n.id),n);
  assert.equal(newer.sourceId,sourceId);
  await assert.rejects(saveArtifact(sales,a.id,body),refused(409));
  await restoreArtifact(sales,a.id,{baseRevision:2,revision:1});
  assert.equal((await getArtifact(sales,a.id)).revision,3);
  assert.equal((await getArtifact(sales,a.id,2)).content.nodes.length,newer.content.nodes.length);
  assert.deepEqual((await resolveNode(sales,a.id,n.id,3)).customerIds,ids.slice(0,2));
  const plan=await artifactWrite(sales,{path:[a.id,'derive']},{baseRevision:3,nodeId:n.id},'POST');
  assert.ok('id' in plan);
  const schedule=await getArtifact(sales,plan.id);
  assert.equal(schedule.content.nodes.length,14);
  assert.deepEqual(schedule.rows.map(r=>r.id),ids.slice(0,2));
  await assert.rejects(getArtifact(admin,a.id),refused(404));
});
test('B23 模拟模型建议校验、手工并发改动、拒绝迟到回复',async()=>{
  const a=await make('mindmap','客户异议');
  const request={baseRevision:1,nodeId:'root',clientId:randomUUID()};
  const meta={model:'synthetic',provider:'deepseek' as const,effort:'none',configVersion:1,callId:randomUUID()};
  const payload={children:['配送方案','数量确认']};
  const result=await suggestBranch(sales,a.id,request,async job=>{
    assert.equal(job.scene,'assistant_canvas');
    assert.deepEqual(job.context,{topic:'客户异议'});
    return {data:job.parse(payload),meta};
  });
  assert.deepEqual(result.children,payload.children);
  assert.equal((await getArtifact(sales,a.id)).revision,1);
  await assert.rejects(suggestBranch(sales,a.id,request,async job=>({data:job.parse({children:['javascript:alert()']}),meta})));
  await assert.rejects(suggestBranch(sales,a.id,request,async job=>{
    a.content.nodes[0].x=105;
    await saveArtifact(sales,a.id,{baseRevision:1,title:'人工修改',content:a.content});
    return {data:job.parse(payload),meta};
  }),refused(409));
  const fresh=await getArtifact(sales,a.id);
  assert.equal(fresh.content.nodes[0].x,105);
  assert.equal(fresh.title,'人工修改');
});
test('B23 五种局部建议均只返回差异，手动应用才写版本并保留范围、锁定位置和历史',async()=>{
  const a=await make('mindmap','异议概览');
  const branch=a.content.nodes.find(n=>n.label==='运费过高')!;
  const previous=structuredClone(a.content.nodes);
  const meta={model:'synthetic',provider:'deepseek' as const,effort:'none',configVersion:1,callId:randomUUID()};
  const load=()=>getArtifact(sales,a.id);
  const suggest=async(mode:EditMode,output:unknown)=>{
    const fresh=await load();
    const options={mode,baseRevision:fresh.revision,nodeId:branch.id,clientId:randomUUID()};
    return suggestBranch(sales,a.id,options,async job=>{
      assert.equal(job.step,mode);
      const text=JSON.stringify(job.context);
      for(const row of a.rows)assert.ok(!text.includes(row.name)&&!text.includes(row.id));
      return {data:job.parse(output),meta};
    });
  };
  const accept=async(mode:EditMode,output:unknown)=>{
    const before=await load();
    const preview=await suggest(mode,output);
    assert.equal(preview.patch.mode,mode);assert.ok(preview.diff.length);
    assert.deepEqual((await load()).content,before.content);
    const applied=applyBranchPatch(before,branch.id,preview.patch);
    assert.deepEqual(applied.diff,preview.diff);
    await saveArtifact(sales,a.id,{baseRevision:preview.baseRevision,title:before.title,content:applied.content});
    return load();
  };
  const expanded=await accept('expand',{children:['确认运费','核对数量','联系物流']});
  assert.deepEqual(expanded.content.nodes.slice(0,previous.length),previous);
  const target=expanded.content.nodes.at(-1)!;
  target.locked=true;target.tone='warning';
  await saveArtifact(sales,a.id,{baseRevision:2,title:a.title,content:expanded.content});
  const renamed=await accept('rename',{title:'海运价格反馈'});
  assert.equal(renamed.content.nodes.find(n=>n.id===branch.id)?.label,'海运价格反馈');
  await assert.rejects(suggest('rename',{title:'https://example.test'}));
  await assert.rejects(suggest('rename',{mode:'remove',remove:[1]}));
  await assert.rejects(suggest('reorder',{order:[3,2,1]}));
  await assert.rejects(suggest('reorder',{order:[2,2]}));
  const ordered=await accept('reorder',{order:[2,1]});
  assert.equal(ordered.content.nodes.at(-3)?.label,'核对数量');
  assert.deepEqual(ordered.content.nodes.at(-1),target);
  await assert.rejects(suggest('link',{links:[{source:'customer',to:2,index:3}]}));
  await assert.rejects(suggest('link',{links:[{source:'customer',to:5,index:1}]}));
  await assert.rejects(suggest('link',{links:[{source:'customer',to:1,index:1,customerId:ids[3]}]}));
  await assert.rejects(suggest('link',{links:[{source:'order',to:1,index:1}]}));
  const linked=await accept('link',{links:[{source:'customer',to:2,index:1}]});
  assert.deepEqual(linked.content.nodes.at(-2)?.customers,[branch.customers[0]]);
  await assert.rejects(suggest('remove',{remove:[3]}));
  await assert.rejects(suggest('remove',{remove:[4]}));
  await assert.rejects(suggest('remove',{remove:[1],path:'../'}));
  assert.throws(()=>applyBranchPatch(linked,'root',{mode:'remove',remove:[1]}));
  const removed=await accept('remove',{remove:[1]});
  assert.equal(removed.revision,7);
  assert.equal(removed.content.nodes.length,previous.length+2);
  assert.deepEqual(removed.content.nodes.at(-1),target);
  for(const prior of previous.filter(n=>n.id!==branch.id))assert.deepEqual(removed.content.nodes.find(n=>n.id===prior.id),prior);
  assert.deepEqual((await getArtifact(sales,a.id,6)).content,linked.content);
});
test('B24 流程判断分支、悬空边、循环导图与 JSON 额外指令',async()=>{
  const c=defaultContent('flow','客户跟进',[],'2026-12-25','S1');
  c.nodes[1].type='decision';
  c.edges[1].label='是';
  c.nodes.push({...vertex('review','待核实',576,172),type:'end'});
  c.edges.push({from:'process',to:'review',label:'否'});
  await createArtifact(sales,{threadId,title:'流程',kind:'flow',content:c});
  c.edges[2].to='missing';
  assert.throws(()=>documentSchema.parse({kind:'flow',content:c}));
  const m=await make('mindmap','导图');
  m.content.edges.push({from:m.content.nodes[1].id,to:'root',label:''});
  assert.throws(()=>documentSchema.parse({kind:'mindmap',content:m.content}));
  await assert.rejects(createArtifact(sales,{threadId,title:'非法',kind:'flow',content:{...c,send:true}}));
});
test('B26 14 天计划、筛选图表、私有驾驶舱',async()=>{
  const a=await make('timeline','计划');
  assert.equal(a.content.nodes.length,14);
  const plans=a.content.nodes.map(n=>n.plan!);
  assert.equal(+new Date(plans[13].end)- +new Date(plans[0].start),13*86400000);
  plans[0].depends=[a.content.nodes[2].id];
  assert.throws(()=>documentSchema.parse({kind:a.kind,content:a.content}));
  const c=await make('chart','城市');
  assert.deepEqual(Object.fromEntries(chartGroups(c).map(g=>[g.label,g.ids.length])),units.cities);
  c.content.chart.filter='Sydney';
  assert.equal(chartGroups(c).length,1);
  await saveArtifact(sales,c.id,{baseRevision:1,title:c.title,content:c.content});
  const derived=await artifactWrite(sales,{path:[c.id,'derive']},{baseRevision:2,compare:true},'POST');
  assert.ok('id' in derived);
  const report=await getArtifact(sales,derived.id);
  assert.equal(report.rows.length,2);
  assert.match(report.content.sections[0].body,/上期同条件/);
  assert.ok(report.content.comparisonId);
  for (const style of Object.keys(chartStyles) as (keyof typeof chartStyles)[]) {
    c.content.chart.style=style;
    assert.doesNotMatch(svgImage(drawChart(c)),/NaN|Infinity|undefined|<script/);
  }
  await assert.rejects(setPinned(sales,c.id,{baseRevision:1,pinned:true}),refused(403));
  const thread=(await db.assistantThread.create({data:{ownerId:admin.id,title:'驾驶舱测试'}}));
  const snap=await createSnapshot(admin,thread.id,{ids,filters:{}},now);
  const adminChart=await createArtifact(admin,{threadId:thread.id,kind:'chart',title:'固定图表',sourceId:snap.id});
  await setPinned(admin,adminChart.id,{baseRevision:1,pinned:true});
  assert.equal((await listArtifacts(admin,{pinned:'1'})).items[0].id,adminChart.id);
  await setPinned(admin,adminChart.id,{baseRevision:1,pinned:false});
  assert.equal((await listArtifacts(admin,{pinned:'1'})).items.length,0);
});
async function exportJob(a:Artwork,format:Format) {
  const job=await requestExport(sales,a.id,{baseRevision:a.revision,format});
  await renderExport(sales,job.id);
  assert.equal((await exportStatus(sales,job.id)).status,'READY');
  const file=await downloadFile(sales,job.id);
  assert.match(file.headers['Cache-Control'],/no-store/);
  return {bytes:Buffer.from(file.bytes),job};
}
test('B27 全图、中文报告、客户表、14 天计划、演示文稿及各导出格式',async t=>{
  t.mock.timers.enable({apis:['Date'],now:+now});
  const graph=await make('mindmap','澳大利亚批发客户异议');
  const chart=await make('chart','澳大利亚批发客户城市分布');
  const timeline=await make('timeline','14 天客户跟进计划');
  const flow=await make('flow','核实运费');
  const branch=graph.content.nodes.find(n=>n.label==='运费过高')!;
  const plan=await previewActions(sales,{threadId,artifactId:graph.id,nodeId:branch.id,revision:graph.revision,selectionRef:sourceId,
    actions:[{tool:'create_task',title:'核实海运价格',dueDate:units.acceptedDueAt,reminderMinutes:30}]});
  assert.equal(plan.rows.length,2);
  await confirmPreview(sales,plan.id,{version:plan.version,token:plan.token,idempotencyKey:randomUUID()});
  const log=await previewActions(sales,{threadId,actions:[{tool:'add_work_log',content:'已整理澳大利亚表单客户，区分运费与起订量异议。',occurredAt:'2026-12-25T08:00:00+08:00'}]});
  await confirmPreview(sales,log.id,{version:log.version,token:log.token,idempotencyKey:randomUUID()});
  const report=await workReport({user:sales,now,timezone:fixture.clock.timezone,refs:newRefs(),operationId:randomUUID()},false);
  assert.equal(report.counts.pending,2);
  const draft=await make('document',report.title,report.text);
  draft.content.sections[1].body=graph.content.nodes.slice(1).map(n=>n.label+' · '+n.customers.length+' 人').join('\n');
  draft.content.sections[2].body='核实海运价格，分别跟进涉及运费的 '+report.counts.pending+' 位客户。';
  await saveArtifact(sales,draft.id,{baseRevision:draft.revision,title:draft.title,content:draft.content});
  const doc=await getArtifact(sales,draft.id);
  for(const [a,formats] of [[graph,['svg','png','pdf','md','json']],[chart,['svg','png','pdf']],[flow,['svg','png','pdf']],[timeline,['xlsx','pdf']],[doc,['docx','xlsx','pdf','html','md','csv','pptx']]] as [Artwork,Format[]][]) {
    for(const format of formats) {
      const {bytes}=await exportJob(a,format);
      if(format==='xlsx') {
        const book=new Excel.Workbook();await book.xlsx.load(new Uint8Array(bytes).buffer);
        assert.equal(book.worksheets[0].rowCount,a.kind==='timeline'?15:5);
        assert.ok(book.worksheets[0].getCell('D2').value instanceof Date);
        assert.equal(book.worksheets[0].views[0].state,'frozen');
        assert.ok(book.worksheets[0].autoFilter);
      }else if(format==='docx'||format==='pptx'){
        const archive=await JSZip.loadAsync(bytes);
        const file=await archive.file(format==='docx'?'word/document.xml':'ppt/slides/slide1.xml')!.async('string');
        assert.ok(file.includes(a.title));
        if(format==='docx')assert.ok(file.includes('<w:tbl>')&&file.includes('Sydney'));
        else assert.ok(archive.file(/^ppt\/slides\/slide\d+.xml$/).length>=5);
      }else if(format==='pdf') {
        const pdf=await PDFDocument.load(new Uint8Array(bytes).buffer);
        assert.equal(pdf.getTitle(),a.title);assert.ok(pdf.getPageCount()>0);
      }else if(format==='json') {
        const restored=JSON.parse(bytes.toString());
        assert.equal(restored.schemaVersion,1);
        documentSchema.parse({kind:restored.kind,content:restored.content});
        assert.ok(!bytes.toString().includes(ids[0]));
      }else if(format==='png')assert.equal(bytes.subarray(1,4).toString(),'PNG');
      else if(format==='svg')assert.match(bytes.toString(),/<svg/);
      else assert.ok(bytes.toString().includes(format==='csv'?'Sydney':a.title));
      if(a.kind==='document'&&format==='md'){
        assert.match(bytes.toString(),/2026-12-25 至 2026-12-25 15:00/);
        assert.match(bytes.toString(),/截止 2026-12-26 10:30/);
      }
      await sample(a.title+'.'+format,bytes);
    }
  }
  const deep=structuredClone(graph);
  for(let i=1;i<=60;i++) {
    deep.content.nodes.push(vertex('n'+i,'超长中文标题'.repeat(15),i*250,i*200));
    deep.content.edges.push({from:i===1?'root':'n'+(i-1),to:'n'+i,label:''});
  }
  const pdf=await PDFDocument.load(await renderFile(deep,'pdf'));
  assert.ok(pdf.getPageCount()>=3);
});
test('B28 公式、脚本、越权下载、转交后历史与下载失效',async()=>{
  const a=await make('mindmap','安全样本');
  const unsafe='=1+1<script>alert(1)</script>';
  a.content.nodes[0].label=unsafe;a.rows[0].name=unsafe;
  assert.ok((await renderFile(a,'csv')).toString().includes("'=1+1"));
  const book=new Excel.Workbook();await book.xlsx.load(new Uint8Array(await renderFile(a,'xlsx')).buffer);
  assert.equal(book.worksheets[0].getCell('A2').type,Excel.ValueType.String);
  assert.doesNotMatch((await renderFile(a,'svg')).toString(),/<script/i);
  assert.doesNotMatch((await renderFile(a,'html')).toString(),/<script/i);
  a.content.sections.push({title:'联系方式',body:'请核对 2026-12-25 15:00 的 +86 133 0000 1234 及 example@example.test。'});
  assert.doesNotMatch((await renderFile(a,'html')).toString(),/133 0000|example@example/);
  const {job}=await exportJob(a,'svg');
  await assert.rejects(downloadFile(other,job.id),refused(404));
  await db.customer.update({where:{id:ids[0]},data:{ownerId:other.id}});
  await assert.rejects(downloadFile(sales,job.id),refused(404));
  await assert.rejects(artifactRead(sales,{path:[a.id]},{revision:'1'}),refused(404));
  assert.equal((await listArtifacts(sales,{})).items.filter(v=>v.id===a.id).length,0);
});
