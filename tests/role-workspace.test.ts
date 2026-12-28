import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import nextConfig from '../next.config';
import { workspaceHome,workspaceNavigation,activeWorkspace,activeWorkspaceLink,phoneNavigation,workspaceCommands } from '../lib/role-workspace';
import { createSession,parseSession } from '../lib/session';

/** Every page route under app/, as a matcher (route groups removed, dynamic segments as wildcards). */
function pageRoutes(dir=fileURLToPath(new URL('../app', import.meta.url)),prefix=''):RegExp[]{
  const routes:RegExp[]=[];
  for(const entry of readdirSync(dir,{withFileTypes:true})){
    if(entry.isFile()&&entry.name==='page.tsx'){
      const pattern=(prefix||'/').replace(/\/\[\[\.\.\.[^\]]+\]\]/g,'(?:/.*)?').replace(/\[\.\.\.[^\]]+\]/g,'.+').replace(/\[[^\]]+\]/g,'[^/]+');
      routes.push(new RegExp(`^${pattern}$`));
    }
    if(entry.isDirectory()&&entry.name!=='api')routes.push(...pageRoutes(join(dir,entry.name),/^\(.+\)$/.test(entry.name)?prefix:`${prefix}/${entry.name}`));
  }
  return routes;
}
const isPage=(path:string)=>pageRoutes().some(route=>route.test(path));

test('the sidebar is short: related pages are tabs of one section',()=>{
  assert.equal(workspaceHome('SALES'),'/workbench');assert.equal(workspaceHome('ADMIN'),'/command-center');
  assert.deepEqual(workspaceNavigation('SALES').map(item=>item.label),['今日','收件箱','客户','资料库','分析']);
  assert.deepEqual(workspaceNavigation('ADMIN').map(item=>item.label),['今日','收件箱','客户','资料库','获客','分析','记账']);
  const salesPaths=workspaceNavigation('SALES').flatMap(item=>[item.href,...(item.tabs??[]).map(tab=>tab.href)]);
  for(const path of ['/command-center','/command-center/customers','/command-center/messages','/growth','/analytics/ads','/finance','/settings','/team','/communication','/targets'])assert.equal(salesPaths.includes(path),false,path);
  for(const role of ['SALES','ADMIN']){
    const sections=workspaceNavigation(role);
    assert.equal(new Set(sections.map(item=>item.icon)).size,sections.length,`${role} icons are distinct`);
    for(const section of sections){
      assert.ok(isPage(section.href),`${section.href} is a page`);
      for(const tab of section.tabs??[]){
        assert.ok(isPage(tab.href),`${tab.href} is a page`);
        // Opening a tab highlights that tab and its section.
        const active=activeWorkspace(tab.href,role);
        assert.equal(active?.section.href,section.href,tab.href);assert.equal(active?.tab?.href,tab.href,tab.href);
      }
    }
  }
});

test('the library groups materials, products and quotes without exposing admin tools',()=>{
  for(const role of ['SALES','ADMIN']){
    const library=workspaceNavigation(role).find(item=>item.label==='资料库');
    assert.equal(library?.href,'/products/materials');
    assert.deepEqual(library?.tabs?.filter(tab=>!tab.hidden).map(tab=>[tab.label,tab.href]),[
      ['资料文件','/products/materials'],['产品库','/products'],['报价列表','/products/quotes']
    ]);
    for(const path of ['/products/materials','/products/42','/products/quotes/42','/products/quotes/new','/products/freight']){
      assert.equal(activeWorkspaceLink(path,role),library?.href);
    }
    for(const path of ['/products/quotes/new','/products/freight',...(role==='ADMIN'?['/products/quotes/settings']:[])]){
      assert.equal(activeWorkspace(path,role)?.tab?.parentHref,'/products/quotes');
    }
    for(const query of ['资料库','产品资料','图片','文件']){
      assert.equal(workspaceCommands(role,false,query).filter(c=>c.href===library?.href).length,1);
    }
    assert.ok(workspaceCommands(role,false,'报价单').some(c=>c.href==='/products/quotes'));
    assert.equal(workspaceCommands(role,false,'报价设置').some(c=>c.href==='/products/quotes/settings'),role==='ADMIN');
  }
  assert.equal(activeWorkspace('/outreach/review','SALES')?.tab?.parentHref,'/outreach');
  assert.equal(activeWorkspace('/analytics/ads/reconcile','ADMIN')?.tab?.parentHref,'/analytics/ads');
});

test('the phone bar shows four sections and keeps every other one behind 更多',()=>{
  assert.deepEqual(phoneNavigation('ADMIN').bar.map(item=>[item.label,item.section.href]),[['今日','/workbench'],['收件箱','/messages'],['客户','/customers'],['分析','/command-center']]);
  assert.deepEqual(phoneNavigation('SALES').bar.map(item=>[item.label,item.section.href]),[['今日','/workbench'],['收件箱','/messages'],['客户','/customers'],['分析','/outreach']]);
  assert.deepEqual(phoneNavigation('ADMIN').more.map(section=>section.label),['资料库','获客','记账']);
  assert.deepEqual(phoneNavigation('SALES').more.map(section=>section.label),['资料库']);
  for(const role of ['SALES','ADMIN']){
    const {bar,more}=phoneNavigation(role);
    // Nothing is lost or shown twice: bar and 更多 together are exactly the sidebar.
    assert.deepEqual([...bar.map(item=>item.section.href),...more.map(section=>section.href)].sort(),workspaceNavigation(role).map(section=>section.href).sort());
    assert.equal(bar[0].section.href,'/workbench');
    assert.equal(bar[role==='ADMIN'?3:0].section.href,workspaceHome(role));
    // The live counts (today's work, the assignment pool, unread messages) stay one tap away.
    for(const section of more)assert.equal(section.badge,undefined,section.label);
  }
});

test('analysis sections keep the shared period when switching tabs',()=>{
  const keep=workspaceNavigation('ADMIN').filter(section=>section.keepPeriod).map(section=>section.label);
  assert.deepEqual(keep,['分析']);
});

test('detail pages and tools highlight the section they belong to',()=>{
  const at=(path:string,role:string)=>{const active=activeWorkspace(path,role);return [active?.section.label,active?.tab?.label];};
  assert.deepEqual(at('/tasks','SALES'),['今日','全部待办']);
  assert.deepEqual(at('/customers/customer-id','SALES'),['客户','新客户']);
  assert.deepEqual(at('/customers/legacy','SALES'),['客户','旧客户']);
  assert.deepEqual(at('/customers/legacy','ADMIN'),['客户','旧客户']);
  assert.deepEqual(at('/crm','SALES'),['客户','销售看板']);
  assert.deepEqual(at('/sales/performance','SALES'),['工具','我的业绩']);
  assert.deepEqual(at('/products/product-id','SALES'),['资料库','产品库']);
  assert.deepEqual(at('/products/quotes/quote-id','SALES'),['资料库','报价列表']);
  assert.deepEqual(at('/products/quotes/new','ADMIN'),['资料库','新建报价']);
  assert.deepEqual(at('/products/quotes/settings','ADMIN'),['资料库','报价设置']);
  assert.deepEqual(at('/products/freight','SALES'),['资料库','运费库']);
  assert.deepEqual(at('/orders/detail/order-id','ADMIN'),['客户','订单']);
  assert.deepEqual(at('/products/margin','ADMIN'),['工具','利润']);
  assert.deepEqual(at('/products/product-id','ADMIN'),['资料库','产品库']);
  assert.deepEqual(at('/analytics/loss-reasons','ADMIN'),['分析','流失']);
  assert.deepEqual(at('/analytics/ads/ad-id','ADMIN'),['分析','广告']);
  assert.deepEqual(at('/growth/intake','ADMIN'),['获客','进线核对']);
  assert.deepEqual(at('/communication/whatsapp-sync','ADMIN'),['获客','历史同步']);
  assert.deepEqual(at('/settings/integrations/whatsapp','ADMIN'),['设置','WhatsApp 业务号']);
  assert.deepEqual(at('/admin/integration-debug','ADMIN'),['设置','接入诊断']);
  assert.deepEqual(at('/command-center/analysis','ADMIN'),['分析','经营总览']);
  assert.deepEqual(at('/command-center/customers','ADMIN'),['分析','客户']);
  assert.deepEqual(at('/command-center/messages','ADMIN'),['分析','消息与时段']);
  assert.equal(activeWorkspaceLink('/growth/intake','ADMIN'),'/growth/intake');
  assert.equal(activeWorkspace('/login','ADMIN'),null);
});

test('old addresses redirect to the merged pages instead of 404',async()=>{
  const rules=await nextConfig('phase-production-build').redirects!();
  const sources=rules.map(rule=>rule.source);
  for(const old of ['/command-center/legacy','/analytics','/funnel','/orders/list','/customer-directory','/whatsapp','/whatsapp/inbox','/today','/growth'])assert.ok(sources.includes(old),old);
  for(const rule of rules){
    assert.equal(isPage(rule.source),false,`${rule.source} no longer has its own page`);
    assert.ok(isPage(rule.destination),`${rule.destination} exists`);
    assert.equal(rule.permanent,false);
  }
});

test('versioned sessions reject tampering and invalid expiry; legacy version zero remains compatible',()=>{
  const secret='test-secret',now=Date.now(),raw=createSession('sales-user',3,secret,now);
  assert.deepEqual(parseSession(raw,secret,now),{id:'sales-user',version:3});
  assert.equal(parseSession(raw.replace('.3.','.4.'),secret,now),null);
  assert.equal(parseSession(raw,secret,now+8*86400000),null);
  for(const expiry of ['NaN','Infinity','bad']){
    const value=`sales-user.${expiry}.0`,signature=createHmac('sha256',secret).update(value).digest('hex');
    assert.equal(parseSession(`${value}.${signature}`,secret,now),null);
  }
  const value=`sales-user.${now+10000}`;
  assert.deepEqual(parseSession(`${value}.${createHmac('sha256',secret).update(value).digest('hex')}`,secret,now),{id:'sales-user',version:0});
});

test('V4.1 X01/X02 all tools are scoped and their deep links retain a single parent',()=>{
  const sales=workspaceCommands('SALES',false),admin=workspaceCommands('ADMIN',true);
  for(const cmd of [...sales,...admin]){
    assert.ok(!/^\/(team|targets|ideas|sales\/performance)/.test(cmd.href));
    assert.ok(isPage(cmd.href.split('?')[0]),cmd.href);
  }
  assert.deepEqual(admin.filter(c=>c.href==='/command-center'),[{href:'/command-center',label:'经营总览'}]);
  assert.ok(!sales.some(item=>/^\/(expenses|analytics|growth|settings|command-center)/.test(item.href)));
  for(const href of ['/expenses','/growth/intake','/settings/ai','/settings/channels','/analytics/ads'])assert.ok(admin.some(c=>c.href===href));
  for(const href of ['/expenses','/team','/admin/integration-debug','/products/quotes/settings','/analytics/ads/test','/settings/channels'])assert.equal(activeWorkspace(href,'SALES'),null);
  assert.equal(activeWorkspace('/messages/replies?new=1','SALES')?.section.label,'收件箱');
  assert.equal(activeWorkspace('/customers-other','ADMIN'),null);
  assert.equal(activeWorkspace('/outreach/library','ADMIN')?.section.label,'收件箱');
});
