import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { db } from '../lib/db';
import { salesLocation } from '../lib/sales-navigation';
import { frozenAdOwner, resolveLeadOwner, resolveLeadOwners } from '../services/ad-owner-service';
import { adReconciliation } from '../services/ad-reconciliation-service';
import { approvedReturns } from '../services/crm-navigation-service';
import { readProfile } from '../services/crm-work-service';
import { adFactDetail, adsAnalytics } from '../services/identity-analytics-service';
import { adIdentityChain } from '../services/identity-chain-service';
import { freezeOrderAttribution } from '../services/order-attribution-service';
import { deleteTestCustomers } from './identity-test-cleanup';

const fallback = (adId:string, accountId:string) => ({
  adId, accountId, source:'CTWA', answers:{availability:'DATA_UNAVAILABLE',dimensionSyncedAt:null,
    referral:{sourceType:'ad',sourceId:adId,ctwaClid:'not-for-browser'}},
});

test('历史默认账户要有唯一可核实证据才能纠正，正式回执、来源冲突、帖子与订单锁定独立处理', () => {
  const lead=fallback('ad','act_123');
  const candidates=new Map([['ad',new Set(['456'])]]);
  const confirmed=new Set<string>();
  const apply=(row:Parameters<typeof resolveLeadOwner>[0])=>resolveLeadOwner(row,{candidates,confirmed});
  assert.deepEqual(apply(lead),{accountId:null,ownerStatus:'CONFLICT'});
  confirmed.add('ad');
  assert.deepEqual(apply(lead),{accountId:'456',ownerStatus:'CORRECTED'});
  assert.equal(apply({...lead,accountId:null}).ownerStatus,'INFERRED');
  assert.equal(apply({...lead,adId:null}).accountId,null);
  assert.equal(apply({...lead,answers:{...lead.answers,referral:{sourceType:'post'}}}).ownerStatus,'CONFLICT');
  assert.equal(apply({...lead,answers:{...lead.answers,ownerEvidence:'UNIQUE_AD_METRIC'}}).ownerStatus,'CONFLICT');
  assert.equal(apply({...lead,answers:{availability:'SNAPSHOT_FROM_SYNCED_META'}}).ownerStatus,'CONFLICT');
  assert.equal(apply({...lead,source:'WEBHOOK'}).ownerStatus,'CONFLICT');
  candidates.get('ad')!.add('123');
  assert.equal(apply(lead).accountId,null);
  assert.equal(apply({...lead,accountId:null}).ownerStatus,'CONFLICT');
  assert.deepEqual(apply({...lead,source:'CSV'}),{accountId:'123',ownerStatus:'EXPLICIT'});
  candidates.clear();
  assert.deepEqual(apply(lead),{accountId:null,ownerStatus:'MISSING'});
  assert.equal(frozenAdOwner({lastTouch:lead},'ad'),'123');
  assert.equal(frozenAdOwner({lastTouch:{adId:'ad',ownerStatus:'CONFLICT'}},'ad'),'');
});

test('统一对账、获客分母、账户日期、客户来源、下钻与新订单；冲突时不串用同号同币广告',async t=>{
  const admin=await db.user.findFirstOrThrow({where:{role:'ADMIN',isActive:true}});
  const first=String(Date.now()),second=String(+first+1),adId=randomUUID(),other=randomUUID(),campaignId=randomUUID();
  const ids=[first,second,'act_'+first,'act_'+second];
  const day='2022-07-11',metricDate=new Date(day),at=new Date(day+'T12:00:00Z');
  const {id:customerId}=await db.customer.create({data:{name:'Scope regression',ownerId:admin.id,isQualified:true,stage:'WON'}});
  t.after(async()=>{
    await deleteTestCustomers({where:{id:customerId}});
    await db.adDimension.deleteMany({where:{accountId:{in:ids}}});
    await db.adDailyMetric.deleteMany({where:{accountId:{in:ids}}});
    await db.metaAdCoverage.deleteMany({where:{accountId:{in:ids}}});
    await db.metaAdAccount.deleteMany({where:{externalId:{in:ids}}});
  });
  await db.metaAdAccount.createMany({data:[
    {externalId:first,name:'One',currency:'CNY',timezone:'Etc/GMT+8'},
    {externalId:second,name:'Two',currency:'USD',timezone:'America/Los_Angeles'},
  ]});
  const lead=await db.customerLeadAttribution.create({data:{...fallback(adId,first),customerId,leadKey:randomUUID(),occurredAt:at,status:'MATCHED'}});
  const ownership=async()=>(await resolveLeadOwners(db,[lead]))[0];
  const metric={metricDate,accountId:second,adId,currency:'USD',grain:'AD',spend:12};
  await db.adDailyMetric.createMany({data:[metric,{...metric,adId:other,spend:4},
    {...metric,accountId:first,grain:'COUNTRY',country:'AU',currency:'CNY',spend:700}]});
  assert.equal((await ownership()).ownerStatus,'CONFLICT','未核实日不能覆盖历史所属');
  const check=await db.metaAdCoverage.create({data:{accountId:second,metricDate,grain:'AD',status:'OK',rowCount:1,runId:randomUUID()}});
  assert.equal((await ownership()).ownerStatus,'CONFLICT','不完整的账户日不能作为证据');
  await db.metaAdCoverage.update({where:{id:check.id},data:{rowCount:2}});
  assert.equal((await ownership()).ownerStatus,'CORRECTED');
  const q={adId,from:day,to:day,preset:'custom',accountId:second};
  const rpt=(await adsAnalytics(q,admin)).breakdown;
  assert.deepEqual([rpt.coverage.correctedLeads,rpt.cohortCustomers,rpt.rows[0].cpql,rpt.rows[0].currency],[1,1,12,'USD']);
  assert.equal((await adsAnalytics({...q,accountId:first},admin)).breakdown.cohortCustomers,0);
  assert.doesNotMatch(JSON.stringify(rpt),/not-for-browser/);
  const atEnd=new Date('2022-07-12T06:59:59Z');
  await db.customerLeadAttribution.create({data:{...fallback(adId,first),customerId,leadKey:randomUUID(),occurredAt:atEnd,status:'MATCHED'}});
  const recon=await adReconciliation({from:day,to:day,adId},admin,second);
  assert.deepEqual([recon.correctedLeads,recon.rows[0].crmLeads,recon.rows[0].qualifiedCustomers],[2,2,1]);
  const trace=await adIdentityChain({...q,calendar:'account'},admin);
  assert.equal(trace.total,2);
  assert.equal((await adIdentityChain(q,admin)).total,1);
  assert.doesNotMatch(JSON.stringify(trace),/not-for-browser/);
  const location=salesLocation(new URL('https://crm.invalid/analytics/ads/'+adId+'?accountId='+second+'&calendar=account'))!;
  assert.equal((await approvedReturns(admin,{customerId,items:[location]})).length,1);
  assert.equal((await readProfile(admin,{customerId})).leads[0].accountId,second);
  const order=await db.order.create({data:{customerId,orderNo:randomUUID(),orderDate:at,currency:'USD',amountRMB:1,notes:'',createdBy:admin.id}});
  const lock=await freezeOrderAttribution(db,order.id,customerId,at);
  assert.equal(frozenAdOwner(lock.snapshot,adId),second);
  assert.equal((await db.customerLeadAttribution.findUniqueOrThrow({where:{id:lead.id}})).accountId,first);
  const dimension={adId,adName:adId,adsetId:campaignId,adsetName:'Set',campaignId,campaignName:'Campaign',syncedAt:at};
  await db.adDimension.create({data:{...dimension,accountId:second}});
  assert.equal((await adsAnalytics({...q,campaignId},admin)).breakdown.cohortCustomers,1);
  await db.adDimension.create({data:{...dimension,accountId:first}});
  assert.equal((await ownership()).ownerStatus,'CONFLICT');
  assert.equal((await adIdentityChain(q,admin)).total,0);
  assert.deepEqual(await freezeOrderAttribution(db,order.id,customerId,at),lock);
  await db.metaAdAccount.update({where:{externalId:first},data:{currency:'USD'}});
  await db.adDailyMetric.create({data:{...metric,accountId:first,spend:25}});
  await db.metaAdCoverage.create({data:{accountId:first,metricDate,grain:'AD',status:'OK',rowCount:1,runId:randomUUID()}});
  const filters={...q,accountId:''};
  const all=(await adsAnalytics(filters,admin)).breakdown;
  assert.equal(all.coverage.conflictingLeads,1);
  assert.deepEqual(all.rows.filter(r=>r.verifiedSpend!==null).map(r=>r.verifiedSpend).sort(),['12.00','25.00']);
  const detail=await adFactDetail({filters,rowAccountId:first,groupId:adId,currency:'USD'},admin);
  assert.deepEqual(detail.verified,[{currency:'USD',amount:'25.00'}]);
});
