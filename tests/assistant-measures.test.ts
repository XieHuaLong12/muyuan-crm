import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { db } from '../lib/db';
import { HttpError } from '../lib/auth';
import { dayKey } from '../lib/time';
import { businessTool,newRefs } from '../services/assistant/queries-service';
import { outreachDashboard,scopedTouchResults } from '../services/outreach-analytics-service';
import { adsAnalytics } from '../services/identity-analytics-service';
import fixture from './fixtures/assistant-uat.json';
import { deleteTestCustomers } from './identity-test-cleanup';

const now=new Date(fixture.clock.now);
async function setup(t:TestContext){
  const url=new URL(process.env.DATABASE_URL!);
  assert.ok(fixture.syntheticOnly && ['localhost','127.0.0.1','mysql'].includes(url.hostname) && url.pathname.endsWith('_test'));
  const user=await db.user.findUniqueOrThrow({where:{email:'admin@example.com'}});
  const sales=await db.user.findUniqueOrThrow({where:{email:'sales@example.com'}});
  const {timezone}=await db.setting.findUniqueOrThrow({where:{id:'system'}});
  const country='S'+randomUUID().slice(0,7),code='T0-'+country;
  t.after(async()=>{
    await db.adDailyMetric.deleteMany({where:{accountId:country}});
    await db.adDimension.deleteMany({where:{accountId:country}});
    await deleteTestCustomers({where:{country}});
    await db.outreachScript.deleteMany({where:{code}});
  });
  const ctx={user,now,timezone,operationId:randomUUID(),refs:newRefs()};
  return {ctx,user,sales,country,code};
}

test('B11 实际话术报表与助手同样本，2 / 4，3 条未满观察期另列；排除不可见、旧客和超窗触达',async t=>{
  const {ctx,user,sales,country,code}=await setup(t);
  const sample=fixture.isolatedCases.find(f=>f.case==='时间窗口')!;
  const script=await db.outreachScript.create({data:{code,position:'T0',grades:'A,B',language:'en',content:'SYN only',createdBy:user.id}});
  const q={position:'T0',grade:'B',language:'en',channel:'MANUAL',range:'30'};
  const touch=async(hours:number,replied24h:boolean|null,replyQuality='',ownerId=sales.id,legacy=false)=>{
    const at=new Date(+now-hours*3600_000);
    const c=await db.customer.create({data:{ownerId,country,name:'SYN',inquiryAt:legacy?new Date('2026-08-20'):at}});
    await db.outreachTouch.create({data:{customerId:c.id,scriptId:script.id,groupKey:randomUUID(),kind:'ICEBREAK',code:'T0',
      channel:'PHONE',sentAt:at,text:'SYN',contentHash:'a'.repeat(64),language:'en',grade:'B',matchType:'EXACT',
      judgeStatus:'DONE',judgedBy:'HUMAN',replied24h,replyQuality}});
    return c.id;
  };
  await touch(30*24+1,true,'HIGH');
  await touch(25,true,'HIGH',sales.id,true);
  for(let i=1;i<=sample.unansweredUnder24h!;i++)await touch(i,null);
  const pending=await businessTool(ctx,'analyze_outreach',{...q,country});
  assert.match(pending.text!,/0 \/ 0（—）/);
  assert.doesNotMatch(JSON.stringify(pending),/NaN|Infinity|0%/);
  // 原报表以 replied24h 非空为可观察；已在窗口内收到回复的样本无需再等满一天。
  await touch(30*24,true,'HIGH');await touch(1,true,'ENGAGED');await touch(26,true,'LOW');await touch(27,false);
  const report=await outreachDashboard(user,q,now);
  const byScript=report.ranking.find(row=>row.code===code)!;
  const {overall,since}=await scopedTouchResults(user,{...q,country},now);
  assert.equal(+since!,+now-30*86400000);
  assert.equal(overall.matured,sample.eligibleTouches);assert.equal(overall.effective,sample.effectiveReplies);
  assert.equal(overall.sent-overall.matured,sample.unansweredUnder24h);
  for(const key of ['sent','matured','effective','replied','late'] as const)assert.equal(overall[key],byScript[key]);
  assert.equal(byScript.effectiveRate+'%',sample.expectEffectiveRate);
  const hidden=await touch(2,true,'HIGH',user.id);
  const restricted={...ctx,user:sales,refs:newRefs()};
  const card=await businessTool(restricted,'analyze_outreach',{...q,country});
  assert.equal(restricted.refs.customers.length,7);assert.ok(!restricted.refs.customers.includes(hidden));
  assert.equal(card.items?.length,1);
  assert.match(card.items![0].detail!,/触达 7 · 可观察 4 · 回复 75% · 有效 50%/);
  assert.match(card.text!,/2 \/ 4（50%），未满观察期且未回复 3/);
  assert.ok(card.source?.includes(dayKey(now,ctx.timezone)));
});

test('B12 原广告报表与助手逐行比对，分原币保留未知、真实零回报、未归因与零分母',async t=>{
  const {ctx,user,sales,country}=await setup(t);
  const sample=fixture.isolatedCases.find(f=>f.case==='币种')!;
  const date=dayKey(now,ctx.timezone),campaignId='campaign-'+country;
  const args={preset:'custom',from:date,to:date,country,group:'ad'};
  const ad='ad-'+country;
  const spend=async(adId:string,amount:number)=>{
    await db.adDimension.create({data:{accountId:country,adId,adName:adId,campaignId,campaignName:campaignId,adsetId:country,adsetName:country}});
    await db.adDailyMetric.create({data:{accountId:country,adId,metricDate:new Date(date),grain:'COUNTRY',country,currency:sample.spendCurrency!,spend:amount}});
  };
  const order=async(adId:string|null,currency:string)=>{
    const {id:customerId}=await db.customer.create({data:{ownerId:sales.id,name:'SYN',country,inquiryAt:now,isQualified:true}});
    const attr={adId,campaignId:adId?campaignId:null};
    await db.customerLeadAttribution.create({data:{customerId,...attr,occurredAt:now,leadKey:randomUUID(),source:'META_LEAD_ADS',status:'MATCHED'}});
    const deal=await db.deal.create({data:{customerId,dealDate:now,dealAmount:500,currency,productCost:300,grossProfit:200,grossMargin:0.4}});
    await db.order.create({data:{orderNo:randomUUID(),customerId,dealId:deal.id,currency,amountRMB:0,notes:'',createdBy:user.id,orderDate:now,
      attribution:{create:{...attr,status:adId?'ATTRIBUTED':'UNATTRIBUTED',snapshot:{}}}}});
  };
  const compare=async()=>{
    const {current}=await adsAnalytics(args,user);
    const card=await businessTool(ctx,'analyze_ads',args);
    assert.equal(ctx.refs.admin,true);assert.ok(card.source?.includes(date));
    assert.doesNotMatch(JSON.stringify(card),/NaN|Infinity/);
    assert.equal(card.items?.length,current.rows.length);
    current.rows.forEach((r,i)=>{
      const item=card.items![i];
      assert.ok(item.label.includes(r.currency||'币种未知'));
      assert.ok(item.detail?.includes('花费 '+(r.spend??'—')+' · CPL '+(r.cpl??'—')+' · 归因成交 '+r.attributedOrders+' · 未归因 '+r.unattributedOrders+' · ROAS '+(r.roas??'—')));
      if(r.currencyMismatch)assert.ok(item.detail?.includes('币种不符'));
      else if(r.missingSpend)assert.ok(item.detail?.includes('缺少花费'));
    });
    return current;
  };
  await assert.rejects(businessTool({...ctx,user:sales,refs:newRefs()},'analyze_ads',args),e=>e instanceof HttpError&&e.status===403);
  await order(ad,'USD');await order(null,'USD');
  const missing=await compare();
  assert.equal(missing.spendStatus,'NO_SYNCED_DATA');
  assert.ok(missing.rows.every(r=>r.spend===null&&r.roas===null));
  await spend(ad,100);
  const {summaries:[usd],rows}=await compare();
  assert.deepEqual([usd.orders,usd.attributedOrders,usd.unattributedRevenue,usd.roas],[2,1,'500.00',5]);
  assert.ok(rows.some(r=>r.unattributedOrders===1&&r.roas===null));
  await order(ad,sample.saleCurrency!);
  const mixed=await compare();
  assert.ok(mixed.rows.filter(r=>r.id===ad).length===2);
  for(const r of mixed.rows.filter(r=>r.id===ad)){
    assert.equal(r.currencyMismatch,true);assert.equal(r.roas,sample.expectROAS);
  }
  await spend(ad+'-positive',100);await spend(ad+'-zero',0);
  const full=await compare();
  const positive=full.rows.find(r=>r.id===ad+'-positive')!,zero=full.rows.find(r=>r.id===ad+'-zero')!;
  assert.equal(positive.roas,0);assert.equal(positive.cpl,null);
  assert.equal(zero.roas,null);assert.equal(zero.cpl,null);
});
