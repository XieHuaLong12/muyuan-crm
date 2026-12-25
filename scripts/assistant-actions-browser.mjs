/**
 * 本地真实登录回归。需先设置隔离测试环境，使用 node --import tsx --import ./scripts/test-database-guard.mjs
 * scripts/assistant-actions-browser.mjs http://127.0.0.1:<本机端口> <证据目录>。Playwright 可通过 NODE_PATH 提供。
 */
import assert from 'node:assert/strict';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID,scryptSync } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import './test-database-guard.mjs';
const base=new URL(process.argv[2]);
assert.ok(base.protocol==='http:'&&['localhost','127.0.0.1'].includes(base.hostname)&&base.port);
const out=resolve(process.argv[3]||'.cache/assistant-browser');
await mkdir(out,{recursive:true});
await mkdir('.cache',{recursive:true});
const fixture=JSON.parse(await readFile('tests/fixtures/assistant-uat.json','utf8'));
assert.equal(fixture.syntheticOnly,true);
const db=new PrismaClient(),history=[],errors=[];
const id=randomUUID().slice(0,8),tagName='待核运费 · '+id.slice(0,4);
const password=randomUUID(),salt=randomUUID();
const passwordHash=salt+':'+scryptSync(password,salt,64).toString('hex');
const users=[];
async function actor(role,name){
  const user=await db.user.create({data:{name,role,email:role.toLowerCase()+id+'@example.test',passwordHash}});
  users.push(user.id);
  return user;
}
const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),
  args:['--disable-background-networking','--disable-sync']});
const check=(name)=>{console.log(name);history.push(name);};
async function run(role,width){
  const mobile=width===390;
  const name=(mobile?'移动端':'桌面端')+'-'+(role==='ADMIN'?'管理员':'销售');
  const context=await browser.newContext({locale:'zh-CN',timezoneId:fixture.clock.timezone,
    viewport:{width,height:mobile?844:1000},hasTouch:mobile,isMobile:mobile,deviceScaleFactor:1,serviceWorkers:'block'});
  await context.route('**/*',r=>new URL(r.request().url()).origin===base.origin?r.continue():r.abort());
  // 本地隔离测试不下载 Inter。保留系统字体，不拦截或替换任何同源数据请求。
  await context.route('https://rsms.me/inter/inter.css',r=>r.fulfill({status:204,contentType:'text/css',body:''}));
  const p=await context.newPage();
  p.setDefaultTimeout(20000);
  p.on('requestfailed',r=>{if(r.failure()?.errorText!=='net::ERR_ABORTED') console.error('请求失败',r.url().split('?')[0],r.failure()?.errorText);});
  p.on('pageerror',e=>errors.push(name+' '+e.message.slice(0,200)));
  const expectedConflicts=new Set();
  p.on('console',m=>{
    if(m.type()!=='error')return;
    const url=(m.location().url??'').split('?')[0];
    if(expectedConflicts.has(url)&&m.text().startsWith('Failed to load resource:')&&m.text().includes('409'))return;
    errors.push(name+' '+m.text().slice(0,200)+' '+url);
  });
  const user=await actor(role,role==='ADMIN'?'林悦':'苏晴');
  const customers=await Promise.all(fixture.customers.slice(0,2).map(c=>db.customer.create({data:{ownerId:user.id,
    stageSource:'SYSTEM',name:c.displayName,city:c.city,country:c.country,source:'FACEBOOK',purchaseType:c.purchaseType,
    inquiryAt:new Date(Date.now()-86400000),quantity:20,quotedAmount:'39.25',currency:'USD',notes:'保留原始记录'}})));
  const customerIds=customers.map(c=>c.id);
  const tag=await db.customerTag.upsert({where:{name:tagName},create:{name:tagName,color:'green',createdBy:user.id},update:{}});
  await db.customerTagLink.create({data:{customerId:customerIds[0],tagId:tag.id,createdBy:user.id}});
  const button=(region,label)=>region.getByRole('button',{name:label,exact:true});
  const panel=p.locator('.aa-panel:visible');
  const preview=panel.locator('.aa-proposal');
  const click=locator=>mobile?locator.tap():locator.click();
  const press=(region,label)=>click(button(region,label));
  async function post(path,data,expected=200){
    const res=await context.request.post(base.origin+'/api/assistant/'+path,{data,headers:{origin:base.origin}});
    const result=await res.json();
    assert.equal(res.status(),expected,result.error||path);
    return result.data;
  }
  async function image(label) {
    await p.evaluate(()=>document.fonts.ready);
    const metrics=await p.evaluate(()=>[window.innerWidth,document.documentElement.scrollWidth]);
    assert.equal(metrics[0],metrics[1],'页面宽度不应溢出');
    await p.screenshot({path:resolve(out,'操作-'+name+'-'+label+'.png'),animations:'disabled'});
  }
  try{
    await p.goto(base.origin+'/login');
    await p.locator('[name=email]').fill(user.email);
    await p.locator('[name=password]').fill(password);
    await press(p,'进入工作台');
    await p.waitForURL('**/'+(role==='ADMIN'?'workbench':'sales'));
    check(name+' · 登录成功');
    const thread=await post('threads',{title:'澳大利亚 · 运费跟进'});
    const threadId=thread.id;
    const make=(ids,actions,status)=>post('previews',{threadId,customerIds:ids,actions},status);
    const one=[customerIds[1]];
    await make(one,[{tool:'update_customer_stage',stage:'WON'}],400);
    await make(one,[{tool:'update_customer_stage',stage:'INVALID'}],400);
    await make(one,[{tool:'update_customer',fields:{ownerId:user.id}}],400);
    if(role==='SALES')await make(undefined,[{tool:'save_review_draft',wins:'私人记录'}],403);
    check(name+' · B14、B22 权限及阶段拦截');
    const tomorrow=new Date(Date.now()+86400000+28800000).toISOString().slice(0,10);
    const task={tool:'create_task',title:'跟进运费',dueDate:tomorrow+'T10:30:00+08:00',reminderMinutes:30};
    const accept=(v,key='operate-'+v.id)=>({version:v.version,token:v.token,idempotencyKey:key});
    const canceled=await make(one,[task]);
    await post('previews/'+canceled.id+'/confirm','同意',400);
    await post('previews/'+canceled.id+'/cancel',{});
    await post('previews/'+canceled.id+'/confirm',accept(canceled),409);
    const expired=await make(one,[task]);
    await db.assistantAction.update({where:{id:expired.id},data:{expiresAt:new Date(0)}});
    await post('previews/'+expired.id+'/confirm',accept(expired),409);
    check(name+' · B15 取消、超期、文字确认均不能写入');
    const old=await make(customerIds,[{tool:'add_customer_tags',tagName},task]);
    await p.goto(base.origin+'/assistant?thread='+threadId);
    const open=async()=>{
      if(!await panel.isVisible())await press(p,'操作');
      await press(panel,'操作历史');
      await pressFirst();
    };
    const pressFirst=async()=>{await click(button(panel,'查看明细').first());await preview.waitFor();};
    await open();
    await press(preview,'修改预览');
    await preview.locator('[name=title]').fill('逐一核对运费报价');
    await press(preview,'重新预览');
    await preview.getByText('逐一核对运费报价',{exact:true}).first().waitFor();
    assert.equal((await db.assistantAction.findUniqueOrThrow({where:{id:old.id}})).status,'CANCELLED');
    assert.equal(await db.task.count({where:{createdBy:user.id,source:'MANUAL'}}),0);
    await button(preview,'确认执行').scrollIntoViewIfNeeded();
    const revised=await db.assistantAction.findFirstOrThrow({where:{sourceId:old.id}});
    const consent=(await (await context.request.get(base.origin+'/api/assistant/previews/'+revised.id)).json()).data;
    await image('变更预览');
    await press(preview,'确认执行');
    await button(preview,'仅撤销标签').waitFor();
    const replay=await post('previews/'+revised.id+'/confirm',accept(consent));
    assert.equal(replay.status,'SUCCEEDED');
    const tasks=await db.task.findMany({where:{createdBy:user.id,source:'MANUAL'},include:{reminders:true}});
    assert.equal(tasks.length,2);
    for(const t of tasks){
      assert.equal(t.title,'逐一核对运费报价');assert.equal(t.priority,'MEDIUM');
      assert.equal(t.reminders.length,2);
      assert.equal(+t.reminders.find(r=>r.kind==='EARLY').remindAt,Date.parse(tomorrow+'T10:00:00+08:00'));
    }
    assert.equal(await db.customerTagLink.count({where:{customerId:{in:customerIds},tagId:tag.id}}),2);
    check(name+' · B15、B17、B18、B20 修订、预览与实际提交');
    await press(panel,'操作历史');
    await pressFirst();
    await press(preview,'仅撤销标签');
    await preview.getByText('撤销操作',{exact:true}).waitFor();
    await image('安全撤销');
    await press(preview,'确认执行');
    await preview.getByText('执行记录',{exact:true}).waitFor();
    const kept=await db.customerTagLink.findMany({where:{customerId:{in:customerIds},tagId:tag.id}});
    assert.deepEqual(kept.map(v=>v.customerId),[customerIds[0]]);
    assert.equal(await db.task.count({where:{createdBy:user.id,source:'MANUAL'}}),2);
    check(name+' · B18 历史中选择性撤销，保留原有标签及两项手工任务');
    await press(panel,'新操作');
    await panel.getByLabel('选择操作').selectOption('add_work_log');
    await panel.locator('textarea[name=content]').fill('已问货代，等待海运报价。');
    await press(panel,'生成预览');
    await press(preview,'确认执行');
    await preview.getByText('执行记录',{exact:true}).waitFor();
    await press(panel,'工作日志');
    await panel.getByText('已问货代，等待海运报价。',{exact:true}).waitFor();
    assert.equal((await db.customer.findUniqueOrThrow({where:{id:one[0]}})).firstContactAt,null);
    await image('工作日志');
    const stale=await make(one,[{tool:'update_customer',fields:{quantity:45}}]);
    const conflict=async(label,path)=>{
      const url=base.origin+'/api/assistant/'+path;
      expectedConflicts.add(url);
      const response=p.waitForResponse(r=>r.url()===url&&r.request().method()==='POST');
      await press(preview,label);
      assert.equal((await response).status(),409);
      await preview.getByRole('alert').waitFor();
      await preview.getByRole('link',{name:/Alex/}).first().waitFor();
      assert.equal((await db.customer.findUniqueOrThrow({where:{id:one[0]}})).quantity,30);
    };
    await open();
    await db.customer.update({where:{id:one[0]},data:{quantity:30}});
    await conflict('确认执行','previews/'+stale.id+'/confirm');
    await image('冲突保护');
    await press(preview,'取消预览');
    await preview.getByText('已取消',{exact:true}).first().waitFor();
    check(name+' · B16 变更冲突返回 409、显示提示并保留他人修改');
    const patch=await make(one,[{tool:'update_customer',fields:{quantity:50,appendNotes:'采购需求已复核'}},
      {tool:'add_followup',type:'PHONE',content:'已电话联系',followUpAt:new Date(Date.now()-60000).toISOString()}]);
    await open();
    await press(preview,'确认执行');
    await preview.getByText('执行记录',{exact:true}).waitFor();
    const updated=await db.customer.findUniqueOrThrow({where:{id:one[0]}});
    assert.equal(updated.quantity,50);assert.equal(updated.stageSource,'SYSTEM');assert.equal(updated.quotedAmount.toFixed(2),'39.25');
    assert.equal(updated.notes,'保留原始记录\n采购需求已复核');assert.ok(updated.firstContactAt);
    check(name+' · B13、B20 内部日志与真实跟进分流、修改采购数量保留报价');
    await db.customer.update({where:{id:one[0]},data:{quantity:30}});
    await conflict('撤销修改客户资料','actions/'+patch.id+'/undo-preview');
    check(name+' · B19 变更后其他人修改，旧方案拒绝撤销并提供原客户入口');
    if(role==='ADMIN'){
      await press(panel,'新操作');
      await panel.getByLabel('选择操作').selectOption('save_review_draft');
      await panel.locator('[name=wins]').fill('核对澳大利亚客户的运费异议');
      await press(panel,'生成预览');
      await press(preview,'确认执行');
      await preview.getByText('执行记录',{exact:true}).waitFor();
      assert.equal((await db.dailyReview.findFirstOrThrow({where:{userId:user.id}})).status,'DRAFT');
      check(name+' · B22 确认仅保存本人今日复盘草稿');
    }
    await make(undefined,[{tool:'update_task',taskIds:[tasks[0].id],priority:'HIGH'}]);
    await open();
    await press(preview,'确认执行');
    await preview.getByText('执行记录',{exact:true}).waitFor();
    assert.equal((await db.task.findUniqueOrThrow({where:{id:tasks[0].id}})).priority,'HIGH');
    await press(panel,'操作历史');
    await button(panel,'查看明细').first().waitFor();
    await image('操作历史');
    await pressFirst();
    await click(preview.getByRole('link',{name:'打开任务 ↗'}));
    await p.getByRole('dialog',{name:/任务详情：逐一核对运费报价/}).waitFor({timeout:30000});
    assert.equal(await p.locator('.aa-panel:visible').count(),0);
    check(name+' · B21 手工任务变更，原任务抽屉可打开，历史可读，页面未横溢');
  }catch(e){
    console.error('故障定位',name,p.url().split('?')[0],(await p.locator('body').innerText()).slice(-900));
    await p.screenshot({path:resolve('.cache','action-browser-failure.png')});
    console.error(errors);throw e;
  }finally{await context.close();}
}
try {
  await run('SALES',1600);
  await run('ADMIN',390);
  assert.deepEqual(errors,[]);
  await writeFile(resolve(out,'操作-浏览器验证.txt'),[...history,'外部字体 CSS 禁用，使用本机字体。预期 409 冲突已断言，无其他浏览器控制台报错。','仅限本机隔离 MySQL，客户及登录账号均为合成数据。'].join('\n'));
}finally{
  await browser.close();
  if(users.length) await db.$transaction(async tx=>{
    const ownerId={in:users};
    await tx.followUp.deleteMany({where:{customer:{ownerId}}});
    await tx.stageHistory.deleteMany({where:{customer:{ownerId}}});
    await tx.customer.deleteMany({where:{ownerId}});
    await tx.workItem.deleteMany({where:{userId:ownerId}});
    await tx.timeBlock.deleteMany({where:{userId:ownerId}});
    await tx.customerTag.deleteMany({where:{createdBy:ownerId}});
    await tx.dailyReview.deleteMany({where:{userId:ownerId}});
    await tx.personalWorkLog.deleteMany({where:{ownerId}});
    await tx.assistantActionItem.deleteMany({where:{ownerId}});
    await tx.assistantAction.deleteMany({where:{ownerId}});
    await tx.assistantSnapshot.deleteMany({where:{ownerId}});
    await tx.assistantTurn.deleteMany({where:{ownerId}});
    await tx.assistantThread.deleteMany({where:{ownerId}});
    await tx.user.deleteMany({where:{id:ownerId}});
  });
  await db.$disconnect();
}
