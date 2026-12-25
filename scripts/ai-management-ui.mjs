// A15, only against the isolated local application. No provider tests, no enabled scenarios.
import './test-database-guard.mjs';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir} from 'node:fs/promises';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const baseURL='http://127.0.0.1:'+Number(process.env.TEST_UI_PORT||38420);
const target=process.env.TEST_SCREENSHOTS;
const password=process.env.SEED_ADMIN_PASSWORD;
assert.ok(password&&target&&process.env.CONFIRM_LOCAL_UI_TEST==='true');
assert.ok(!process.env.OPENAI_API_KEY&&!process.env.DEEPSEEK_API_KEY);
await mkdir(target,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.TEST_CHROME||undefined,headless:true});
async function check(width,role){
  const ctx=await browser.newContext({baseURL,viewport:{width,height:width===390?844:1000},locale:'zh-CN'});
  const login=await ctx.request.post('/api/auth/login',{data:{email:role+'@example.com',password}});
  assert.equal(login.status(),200,'请检查隔离库用户登录');
  const errors=[];
  const page=await ctx.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>errors.push(e.name));
  page.on('console',e=>{if(e.type()==='error')errors.push(e.text().slice(0,145));});
  await page.route('**/api/settings/ai/test',r=>{errors.push('unexpected connection test');return r.abort();});
  await page.goto('/settings/ai',{waitUntil:'domcontentloaded',timeout:90000});
  if(role==='sales'){
    await page.waitForURL('**/sales');
    for(const method of ['GET','PUT']){
      const res=await ctx.request.fetch('/api/settings/ai',{method,...(method==='PUT'?{data:{role:'ADMIN'}}:{})});
      assert.equal(res.status(),403);
    }
    assert.equal(await page.locator('.ai-model').count(),0);
    assert.equal(await page.locator('a[href="/settings/ai"]').count(),0);
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForTimeout(400);
    await page.screenshot({path:target+'/模型管理-销售直访跳转-'+width+'.png'});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth),0);
    assert.deepEqual(errors,[]);
    console.log(width,role,'转至 /sales，管理 API GET/PUT 均为 403，管理入口不可见，控制台 0 错误');
    await ctx.close();return;
  }
  const api=async()=>{
    const r=await ctx.request.get('/api/settings/ai');assert.equal(r.status(),200);
    const {data}=await r.json();
    assert.ok(data.connections.every(c=>!c.configured));assert.ok(data.scenes.every(s=>!s.enabled));
    return data;
  };
  const previous=await api();
  const ui=page.locator('.ai-model');
  const btn=(name)=>ui.getByRole('button',{name,exact:true});
  const snap=async(label)=>{
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForTimeout(280);
    const size=await ui.evaluate(el=>[document.documentElement.scrollWidth-window.innerWidth,el.scrollWidth-el.clientWidth]);
    await page.screenshot({path:target+'/模型管理-'+label+'-'+width+'.png'});
    assert.deepEqual(size,[0,0],label);
  };
  const save=async name=>{
    await btn(name).click();
    await ui.getByText('变更已保存',{exact:true}).waitFor();
  };
  await btn('检查配置').first().click();
  assert.ok(await btn('发送测试请求').first().isDisabled());
  await snap('服务商');
  await btn('用量与预算').click();
  const budget=ui.locator('.ai-model-provider').first();
  const limit=width===390?'2.35':'1.23';
  await budget.getByPlaceholder('未设置').fill(limit);
  await save('保存 OpenAI 预算');
  const changed=await api();
  assert.equal(changed.connections[0].budget.limit,limit);
  assert.deepEqual(changed.scenes,previous.scenes);
  await snap('预算');
  await btn('场景与模型').click();
  const scenes=ui.locator('section.ai-model-scene');
  assert.equal(await scenes.count(),16);
  const first=scenes.first();
  const max=width===390?2100:2050;
  const effort=width===390?'high':'medium';
  await first.getByLabel('服务商',{exact:true}).selectOption('openai');
  await first.getByLabel('模型',{exact:true}).selectOption('gpt-6-luna');
  await first.getByLabel('推理强度',{exact:true}).selectOption(effort);
  await first.locator('summary').click();
  await first.getByLabel('输出上限').fill(String(max));
  await save('保存并生效');
  await page.reload();
  await btn('场景与模型').click();
  await first.getByLabel('模型',{exact:true}).waitFor();
  assert.equal(await first.getByLabel('推理强度',{exact:true}).inputValue(),effort);
  const after=await api();
  assert.equal(after.scenes[0].maxOutputTokens,max);
  assert.equal(after.scenes[0].model,'gpt-6-luna');
  assert.deepEqual(after.scenes.slice(1),previous.scenes.slice(1));
  assert.deepEqual(after.connections[0].budget,changed.connections[0].budget);
  await snap('场景');
  await btn('调用与变更记录').click();
  await snap('记录');
  await ui.getByRole('button',{name:'变更记录',exact:true}).click();
  await ui.getByText('发布场景',{exact:true}).first().waitFor();
  await snap('变更');
  assert.deepEqual(errors,[]);
  console.log(width,role,'服务商检查、预算、场景设置、保存刷新、记录；密钥缺失，16 场景停用，未触发模型。其他场景与预算无串改，4 页签无横向溢出，控制台 0 错误');
  await ctx.close();
}
try{
  for(const width of [1600,390])for(const role of ['admin','sales'])await check(width,role);
}finally{await browser.close();}
