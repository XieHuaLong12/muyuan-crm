// 启动同一隔离库的 Next 服务后运行 node --import tsx scripts/assistant-shell-browser.mjs
import './test-database-guard.mjs';
import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {chromium}=require('playwright');
const {db}=require('../lib/db.ts');
const {makeAssistantSample}=require('../tests/assistant-factory.ts');
const fixture=require('../tests/fixtures/assistant-uat.json');
const baseURL='http://127.0.0.1:'+Number(process.env.TEST_UI_PORT||38420);
const target=process.env.TEST_SCREENSHOTS;
assert.ok(target&&process.env.CONFIRM_LOCAL_UI_TEST==='true');
assert.equal(new URL(process.env.DATABASE_URL).pathname,'/muyuan_ui_test');
assert.ok(!process.env.OPENAI_API_KEY&&!process.env.DEEPSEEK_API_KEY);
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--disable-background-networking','--disable-sync']});
const sample=await makeAssistantSample(),log=[];
async function run(width){
  const mobile=width===390,device=mobile?'移动端':'桌面端';
  const ctx=await browser.newContext({baseURL,viewport:{width,height:mobile?844:1000},hasTouch:mobile,isMobile:mobile,
    locale:'zh-CN',timezoneId:fixture.clock.timezone,serviceWorkers:'block'});
  const errors=[],posts=[];
  await ctx.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==baseURL)return url.href==='https://rsms.me/inter/inter.css'?route.fulfill({status:204}):route.abort();
    if(url.pathname.match(/whatsapp\/(send|templates)$/)&&route.request().method()==='POST'){errors.push('不应请求发送');return route.abort();}
    if(url.pathname.endsWith('/turns')&&route.request().method()==='POST')posts.push(route.request().postDataJSON().clientTurnId);
    return route.continue();
  });
  const p=await ctx.newPage();
  p.setDefaultTimeout(60000);
  const capture=async name=>{
    const overflow=await p.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth);
    assert.ok(overflow<=1,name+' 溢出 '+overflow);
    await p.screenshot({path:target+'/助手-'+device+'-'+name+'.png'});
    log.push(device+' '+name+' 横向溢出 '+overflow+' px');
  };
  const click=async name=>p.getByRole('button',{name,exact:true}).click();
  const box=p.getByLabel('向木远助手提问');
  const launch=()=>click('打开木远智能助手');
  const login=async actor=>{
    const response=await ctx.request.post('/api/auth/login',{data:{email:sample.users[actor].email,password:sample.password}});
    assert.equal(response.status(),200);
  };
  const input=async value=>{await box.fill(value);await box.press('Enter');};
  const host=p.locator('.ma-host');
  p.on('pageerror',e=>errors.push(e.message.slice(0,200)));
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,220));});
  try{
    await p.goto('/login');
    assert.equal(await p.locator('.ma-launch').count(),0);
    await login('S1');
    await p.goto('/customers');
    await launch();
    if(mobile){
      await host.locator('.ma-ask').first().waitFor();
      await click('新建对话');
      await host.locator('.ma-intro').waitFor();
    }
    await box.fill('保留的中文草稿');await box.press('n');await box.press('Shift+Enter');
    assert.equal(await p.locator('.qc-note').count(),0);
    await box.press('Escape');
    await p.locator('.ma-launch').waitFor();
    await p.waitForFunction(()=>document.activeElement===document.querySelector('.ma-launch'),undefined,{timeout:3000});
    await p.keyboard.press('n');
    await p.locator('.qc-note textarea').fill('想法草稿');
    await p.keyboard.press('Escape');await launch();
    assert.match(await box.inputValue(),/中文草稿/);
    await box.clear();
    await capture('快捷对话');
    const first='查最近 7 天澳大利亚的 Facebook 表单客户，找出批发商里还没发过报价的';
    await input(first);
    await host.getByText('找到 4 位客户',{exact:true}).waitFor();
    await host.getByText('整批 4 人').waitFor();
    await p.getByLabel('本次范围').selectOption('result');
    await box.fill('保留我的分析草稿');
    if(!mobile)await click('侧边协作');
    await capture('查询结果');
    if(!mobile)await click('全屏工作台');
    await p.reload();
    await host.getByText('整批 4 人').waitFor();
    assert.equal(await box.inputValue(),'保留我的分析草稿');
    assert.equal(posts.length,1);
    await ctx.setOffline(true);
    await box.fill('离线草稿');await ctx.setOffline(false);
    await p.reload();
    await host.getByText('整批 4 人').waitFor();
    assert.equal(await box.inputValue(),'离线草稿');
    assert.equal(posts.length,1);
    await input('这批人按城市画柱状图，再把主要异议整理成思维导图');
    const links=host.getByRole('button',{name:'打开作品与导出'});
    await links.nth(1).waitFor();await links.nth(1).click();
    await p.locator('.aw-canvas').getByText('运费过高',{exact:true}).first().waitFor({state:'attached'});
    await p.reload();
    await p.locator('.aw-canvas').getByText('运费过高',{exact:true}).first().waitFor({state:'attached'});
    assert.equal(posts.length,2);
    await capture('查询转思维导图');
    await click('对话');
    await input('展开运费分支，只给这个分支的客户加“待核运费”标签，明天上午 10 点提醒我逐一跟进');
    await host.getByRole('button',{name:'确认执行'}).first().waitFor();
    assert.equal(posts.length,3);
    assert.equal(await db.task.count({where:{createdBy:sample.users.S1.id,source:'MANUAL'}}),0);
    await capture('分支预览');
    await p.emulateMedia({media:'print'});
    assert.equal(await host.isVisible(),false);
    await p.emulateMedia({media:'screen'});
    await click('关闭智能助手');
    await p.goto('/orders');
    await p.locator('.ma-launch').waitFor();assert.equal(await p.locator('.ma-launch').count(),1);
    await p.goto('/messages?customer='+sample.ids.C01);
    await p.locator('.bos-chat-conversation').first().waitFor({state:mobile?'attached':'visible'});
    await launch();await p.getByLabel('本次范围').locator('option[value=current]').waitFor({state:'attached'});
    await click('关闭智能助手');
    const b=p.locator('.bos-chat-conversation').filter({hasText:'Sample 3'}).first();
    if(mobile)await p.goto('/messages?customer='+sample.ids.C03);
    else await b.click();
    await launch();
    await p.getByLabel('本次范围').locator('option[value=current]').filter({hasText:'Sample 3'}).waitFor({state:'attached'});
    const message=await db.whatsAppMessage.findFirstOrThrow({where:{customerId:sample.ids.C01}});
    const late=await p.evaluate(({customerId,id})=>{
      const detail={customerId,messageId:id,text:'旧客户的迟到草稿',accepted:false};
      window.dispatchEvent(new CustomEvent('bos:assistant-draft',{detail}));
      return {accepted:detail.accepted,leaked:[...document.querySelectorAll('.bos-chat textarea')].some(el=>el.value===detail.text)};
    },message);
    assert.deepEqual(late,{accepted:false,leaked:false});
    await box.fill('前一账号私有草稿');
    await login('A1');await p.goto('/settings');
    await launch();assert.equal(await box.inputValue(),'');
    if(mobile){await host.locator('.ma-result').first().waitFor();await click('新建对话');await host.locator('.ma-intro').waitFor();}
    assert.equal(await host.getByText(first).count(),0);
    assert.equal(await p.evaluate(()=>Object.keys(sessionStorage).some(k=>sessionStorage.getItem(k)?.includes('前一账号私有草稿'))),false);
    assert.deepEqual(errors,[]);
    // 服务器确实受理此轮，仅在回包时断线。恢复后查状态，不能再次 POST。
    let received=0;
    await p.route('**/api/assistant/threads/*/turns',async route=>{
      received++;
      const response=await route.fetch();
      assert.equal(response.status(),200);
      await route.abort('internetdisconnected');
    });
    await input('查所有客户');
    await host.locator('.ma-result').first().waitFor();
    await p.reload();
    await host.locator('.ma-result').first().waitFor();
    assert.equal(received,1);
    assert.equal(await db.assistantTurn.count({where:{ownerId:sample.users.A1.id,question:'查所有客户'}}),mobile?2:1);
    assert.deepEqual(errors.filter(v=>!v.includes('ERR_INTERNET_DISCONNECTED')),[]);
    log.push(device+' 打印媒体隐藏入口。另在管理员查询受理后主动丢弃响应，按历史恢复，仅 1 次 POST，排除主动注入的断网网络错误。');
    log.push(device+' 登录页无入口，中文输入/N/Esc、会话恢复、离线草稿、刷新、客户/订单/消息/设置切换、迟到草稿和账号隔离通过。3 轮共 3 次请求，未确认写入。');
  }catch(e){
    console.log('浏览器断点',device,p.url().split('?')[0],await host.innerText({timeout:1000}).catch(()=>''),errors);
    throw e;
  }finally{await ctx.close();}
}
try{
  await mkdir(target,{recursive:true});
  await run(1600);await run(390);
  await writeFile(target+'/助手-浏览器验证.txt',log.join('\n')+'\n');
  console.log(log.join('\n'));
}finally{await browser.close();await sample.clean();await db.$disconnect();}
