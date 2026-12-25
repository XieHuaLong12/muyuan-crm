/**
 * Playwright 使用本机已启动的隔离测试服务和相同 *_test 库。
 * node --import tsx scripts/assistant-canvas-browser.mjs http://127.0.0.1:端口 证据目录
 */
import './test-database-guard.mjs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const { chromium }=require('playwright');
const { db }=require('../lib/db.ts');
const { hashPassword }=require('../lib/auth.ts');
const { createSnapshot }=require('../services/assistant/snapshot-service.ts');
const { createArtifact }=require('../services/assistant/artifacts-service.ts');
const { deleteTestCustomers }=require('../tests/identity-test-cleanup.ts');
const url=new URL(process.argv[2]);
const dir=resolve(process.argv[3]||'.cache/canvas');
const fixture=JSON.parse(await readFile('tests/fixtures/assistant-uat.json','utf8'));
assert.ok(fixture.syntheticOnly&&['127.0.0.1','localhost'].includes(url.hostname)&&url.protocol==='http:'&&url.port);
assert.ok(process.env.AI_ASSISTANT_ENABLED==='true'&&process.env.AI_ASSISTANT_CANVAS_ENABLED==='true');
const reports=[],issues=[];
await mkdir(dir,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),
  args:['--disable-background-networking','--disable-sync']});
async function run(width,role) {
  const mobile=width===390;
  const ctx=await browser.newContext({viewport:{width,height:mobile?844:1000},deviceScaleFactor:1,hasTouch:mobile,isMobile:mobile,
    locale:'zh-CN',timezoneId:fixture.clock.timezone,serviceWorkers:'block',acceptDownloads:true});
  await ctx.route('**/*',r=>{
    const address=new URL(r.request().url());
    if(address.origin===url.origin)return r.continue();
    if(address.href==='https://rsms.me/inter/inter.css')return r.fulfill({status:204,contentType:'text/css',body:''});
    console.log('已阻止外部请求',address.origin,address.pathname.slice(0,45));return r.abort();
  });
  const p=await ctx.newPage();
  const name=(mobile?'移动端':'桌面端')+'-'+(role==='ADMIN'?'管理员':'销售');
  p.setDefaultTimeout(24_000);
  p.on('pageerror',e=>issues.push(e.message.slice(0,250)));
  p.on('console',m=>{if(m.type()==='error'){console.log('控制台',m.text().slice(0,120),m.location().url.split('?')[0].slice(-80));issues.push(m.text().slice(0,250));}});
  p.on('response',r=>{if(r.status()>=400)console.error(r.status(),new URL(r.url()).pathname);});
  const password=randomUUID();
  const actor=await db.user.create({data:{name:mobile?'夏琳':'孟欣',email:'canvas-'+randomUUID()+'@example.test',role,passwordHash:hashPassword(password)}});
  const ownerId=actor.id;
  const check=msg=>{reports.push(name+' · '+msg);console.log(reports.at(-1));};
  const button=label=>p.locator('.aw-canvas').getByRole('button',{name:label,exact:true});
  const click=async locator=>mobile?locator.tap():locator.click();
  const press=async label=>click(button(label));
  const capture=async label=>{
    await p.evaluate(()=>document.fonts.ready);
    if (label==='异议导图') {
      assert.deepEqual(await p.evaluate(()=>['.aw-canvas','.aw-tabs','.aw-tools'].map(s=>getComputedStyle(document.querySelector(s)).display)),['grid','flex',mobile?'grid':'flex']);
    }
    const sizes=await p.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]);
    assert.equal(sizes[0],sizes[1],'页面水平溢出');
    await p.screenshot({path:resolve(dir,'画布-'+name+'-'+label+'.png'),animations:'disabled'});
  };
  try {
    const thread=await db.assistantThread.create({data:{ownerId,title:'澳大利亚 · 客资分析'}});
    const ids=[];
    for(const f of fixture.customers.filter(f=>fixture.expected.S1.unsentWholesale.includes(f.id))){
      const r=await db.customer.create({data:{ownerId,name:f.displayName,city:f.city,country:f.country,purchaseType:f.purchaseType,
        source:'FACEBOOK',inquiryAt:f.inquiryAt?new Date(f.inquiryAt):null,createdAt:new Date(f.createdAt)}});
      ids.push(r.id);
      for(let i=1;i<=f.formCount;i++)await db.leadSubmission.create({data:{customerId:r.id,eventKey:'meta:'+randomUUID(),leadId:randomUUID(),ordinal:i,occurredAt:r.createdAt,values:'{}',raw:'{}',filename:'synthetic',fileHash:'',translationPending:''}});
      if(f.evidence)await db.customerIntelligence.create({data:{customerId:r.id,productsJson:'[]',
        aiAnalysis:{score:0,confidence:0,intent:'UNKNOWN',customerType:'WHOLESALE',lossReasons:f.finalObjections,concerns:[f.evidence]}}});
    }
    const snap=await createSnapshot(actor,thread.id,{ids,filters:{country:'AU',channel:'facebook_form',window:'last_7_calendar_days',sentQuote:false,purchaseType:'WHOLESALE'}},new Date(fixture.clock.now));
    assert.equal(snap.rows.length,4);
    const make=(kind,title)=>createArtifact(actor,{threadId:thread.id,kind,title,sourceId:snap.id});
    const flow=await make('flow','询价流程');
    const gantt=await make('timeline','14 天跟进');
    const chart=await make('chart','城市分布');
    const graph=await make('mindmap','主要异议');
    const page=async artifact=>{
      await p.goto(url.origin+'/assistant?thread='+thread.id+'&artifact='+artifact.id);
      await p.locator('.aw-editor').waitFor();
      await p.getByLabel('作品标题',{exact:true}).waitFor();
    };
    await p.goto(url.origin+'/login');
    await p.locator('[name=email]').fill(actor.email);
    await p.locator('[name=password]').fill(password);
    await click(p.getByRole('button',{name:'进入工作台'}));
    await p.waitForURL('**/'+(role==='ADMIN'?'workbench':'sales'));
    await page(graph);
    const board=p.locator('.aw-board');
    await board.waitFor();
    await click(board.locator('text').filter({hasText:'运费过高'}));
    await p.getByText('查看依据 · 2 人').waitFor();
    const aiMode=p.getByLabel('AI 局部编辑方式');
    assert.deepEqual(await aiMode.locator('option').allTextContents(),['扩写','改字','重排','关联','局部删除']);
    await aiMode.selectOption('rename');await button('AI 改字').waitFor();
    await aiMode.selectOption('expand');await button('AI 扩写').waitFor();
    await board.scrollIntoViewIfNeeded();
    await capture('异议导图');
    if(!mobile){
      const start=await board.locator('text').filter({hasText:'运费过高'}).boundingBox();
      await p.mouse.move(start.x+12,start.y+6);await p.mouse.down();
      await p.mouse.move(start.x+38,start.y+18,{steps:6});await p.mouse.up();
      await button('撤销编辑').waitFor();
    }
    await p.getByLabel('节点文字').fill('核实海运价格');
    await press('撤销编辑');await press('重做编辑');
    await press('保存作品');
    await p.locator('.aw-editor').getByText(/已保存 · v[2-9]/).first().waitFor();
    await page(graph);
    await p.getByLabel('选择节点').selectOption({label:'核实海运价格'});
    assert.equal(await p.getByLabel('节点文字').inputValue(),'核实海运价格');
    await p.getByLabel('选择节点').selectOption({label:'主要异议'});
    await press('折叠');await press('展开');
    check('B23 '+(mobile?'触屏点选':'鼠标拖动')+'、折叠与展开、撤销重做、持久化与查询依据');
    if(!mobile){
      await p.getByLabel('导出格式').selectOption('png');
      const downloading=p.waitForEvent('download',{timeout:60_000});
      await press('导出');
      const file=await downloading;
      assert.ok(file.suggestedFilename().endsWith('.png'));assert.equal(await file.failure(),null);
      check('B27 私有异步导出、下载 PNG');
    }
    await page(chart);
    await p.getByLabel('图表类型').selectOption('ring');
    await p.getByLabel('图表类型').selectOption('bar');
    await p.locator('.aw-scroll .recharts-surface').first().scrollIntoViewIfNeeded();
    await capture('城市图表');
    await p.getByLabel('筛选这批客户').fill('Sydney');
    assert.equal(await p.locator('.aw-canvas tbody tr').count(),1);
    if(role==='ADMIN'){
      await press('固定到驾驶舱');await button('取消固定').waitFor();
      await click(p.getByRole('button',{name:'关闭智能助手',exact:true}));
      await p.waitForURL('**/customers',{timeout:60_000});
      await p.goto(url.origin+'/command-center');
      await p.locator('.aw-pinned svg').waitFor({timeout:60_000});
      await p.locator('.aw-pinned').scrollIntoViewIfNeeded();
      await capture('驾驶舱固定图表');
    }
    check('B26 图表切换和筛选'+(role==='ADMIN'?'、驾驶舱固定':''));
    await page(gantt);
    await p.locator('.aw-schedule').waitFor();
    assert.equal(await p.locator('.aw-bar').count(),14);
    await click(p.locator('.aw-bar').nth(2));await capture('甘特计划');
    if(!mobile){
      await click(p.locator('.aw-bar').nth(3));
      await click(p.locator('.aw-plan-pick input').nth(7));
      await press('预览所选 2 个节点的任务');
      const confirm=button('确认执行');
      await confirm.nth(1).waitFor();
      const count=()=>db.task.count({where:{createdBy:ownerId,source:'MANUAL'}});
      assert.equal(await count(),0);
      await capture('计划任务预览');
      for(let i=1;i<=2;i++) {
        await click(confirm.first());
        await p.waitForFunction(expected=>Array.from(document.querySelectorAll('.aw-canvas button')).filter(b=>b.textContent.includes('确认执行')||b.textContent.includes('处理中')).length===expected,2-i);
        assert.equal(await count(),i);
      }
      check('B26 勾选两计划节点，预览不写任务，逐个确认成功后共两条实际任务');
    }
    await page(flow);await p.getByLabel('选择节点').selectOption({label:'询价流程'});
    await press('判断分支');await p.getByLabel('连线条件').first().fill('信息完整');
    await board.scrollIntoViewIfNeeded();await capture('流程判断');
    check('B24、B26 流程判断与可编辑条件、14 天计划节点选择');
  }catch(e){
    console.error(issues,await p.locator('body').innerText().then(s=>s.slice(-650)));
    await p.screenshot({path:resolve(dir,'画布排查.png')});throw e;
  }finally{
    await ctx.close();
    await db.assistantExport.deleteMany({where:{ownerId}});
    await db.assistantRevision.deleteMany({where:{createdBy:ownerId}});
    await db.assistantArtifact.deleteMany({where:{ownerId}});
    await db.assistantSnapshot.deleteMany({where:{ownerId}});
    await db.assistantActionItem.deleteMany({where:{ownerId}});
    await db.assistantAction.deleteMany({where:{ownerId}});
    await db.assistantThread.deleteMany({where:{ownerId}});
    await deleteTestCustomers({where:{ownerId}});
    await db.user.delete({where:{id:ownerId}});
  }
}
try{
  await run(1600,'SALES');await run(390,'ADMIN');
  assert.deepEqual(issues,[]);
  await writeFile(resolve(dir,'画布-浏览器验证.txt'),[...reports,'页面无横向溢出，画布布局样式生效，控制台无错误。仅外部 Inter 字体 CSS 返回 204，走系统字体。浏览器 390 像素采用触控模拟。'].join('\n'));
}finally{await browser.close();await db.$disconnect();}
