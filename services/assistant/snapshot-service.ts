import { restrictedWaHistory } from '@/services/wa-metric-visibility';
import { visibleLegacyFollowUps } from '@/services/wa-legacy-visibility';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { type Actor, HttpError, scope } from '@/lib/auth';
import { db } from '@/lib/db';
import { canonicalEmail, canonicalPhone } from '@/lib/contact-identity';
import { countryCodeOf, countryName } from '@/lib/phone-country';
import { dayKey, localDate } from '@/lib/time';
import { inquiryIn, isQualified, type Period } from '@/lib/metrics';
import { OBJECTIONS, type SnapshotRow, type SnapshotPage } from '@/lib/assistant';
import { purchases, sources, stages } from '@/lib/constants';
import { customerFilterForSnapshot, customerListQuery } from '@/services/customer-list-service';
import { finalIntelligence } from '@/services/customer-intelligence-service';
import { objectId, ownedThread, requireAssistant } from './guard-service';

const term = z.string().trim().min(1).max(100);
const date = z.string().trim().max(10).date('请选择有效日期');
export const filtersSchema = z.object({
  q:term.optional(), country:term.optional(),city:term.optional(), product:term.optional(),
  owner:objectId.optional(), tag:term.optional(), stage:z.enum(Object.keys(stages) as [string,...string[]]).optional(),
  source:z.enum(Object.keys(sources) as [string,...string[]]).optional(),channel:z.literal('facebook_form').optional(),
  purchaseType:z.enum(Object.keys(purchases) as [string,...string[]]).optional(), excludeRetail:z.boolean().optional(),
  sentQuote:z.boolean().optional(), noFollowup:z.boolean().optional(), qualified:z.boolean().optional(),
  from:date.optional(),to:date.optional(),window:z.enum(['today','last_7_calendar_days','previous_7_complete_days','30d','all']).optional(),
  sort:z.enum(['asc','desc']).optional(),
}).strict();
export type Filters=z.infer<typeof filtersSchema>;
const definition=z.object({
  filters:filtersSchema,ids:z.array(objectId).min(1).max(10000).optional(),
  pageFilters:customerListQuery.strict().optional(), previous:z.boolean().optional(),
}).strict();
type Definition = z.infer<typeof definition>;
export function shiftDay(key:string,offset:number){
  const d=new Date(key+'T12:00:00Z');
  d.setUTCDate(d.getUTCDate()+offset);
  return d.toISOString().slice(0,10);
}
export function datesFor(f:Filters,tz:string,now:Date,previous=false):Period|null{
  const today=dayKey(now,tz);
  const days=f.window==='today'?1:f.window==='30d'?30:f.window==='last_7_calendar_days'?7:f.window==='previous_7_complete_days'?7:0;
  if (!f.from && !f.to && !days) return null;
  const last=f.to || (f.window==='previous_7_complete_days'?shiftDay(today,-1):today);
  const first=f.from || shiftDay(last,1-(days || 1));
  if (last<first || first>today) throw new HttpError(400,'日期范围不正确');
  const start=localDate(first+'T00:00',tz);
  const end=new Date(Math.min(localDate(shiftDay(last,1)+'T00:00',tz).getTime(),now.getTime()+1));
  if (!previous) return {start,end};
  const count=Math.round((Date.parse(dayKey(new Date(+end-1),tz))-Date.parse(first))/86400000)+1;
  const prevStart=localDate(shiftDay(first,-count)+'T00:00',tz);
  return {start:prevStart,end:new Date(+prevStart+(+end-+start))};
}

function filterLabel(f:Filters){
  return [f.q && '关键字 '+f.q,f.country,f.city,f.product,f.owner && '按负责人',f.tag,f.stage && stages[f.stage as keyof typeof stages],
    f.source && sources[f.source as keyof typeof sources],f.channel && 'Facebook 表单',f.purchaseType && purchases[f.purchaseType as keyof typeof purchases],
    f.excludeRetail && '排除零售', f.sentQuote===false?'未发报价':f.sentQuote?'已发报价':'',f.noFollowup && '未跟进',f.qualified===undefined?'':f.qualified?'有效':'未判有效'
  ].filter(Boolean).join(' · ') || '全部授权客户';
}

export async function customerRows(user:Actor,input:unknown,timezone:string,now:Date){
  const {filters:f,ids,pageFilters,previous}=definition.parse(input);
  if (f.owner && user.role!=='ADMIN' && f.owner!==user.id) throw new HttpError(404,'范围不可用');
  const period=datesFor(f,timezone,now,previous);
  const and:Prisma.CustomerWhereInput[]=[scope(user),period?inquiryIn(period):inquiryIn({start:new Date('1000-01-01T00:00:00Z'),end:new Date(+now+1)})];
  if (ids) and.push({id:{in:ids}});
  if (pageFilters) and.push(await customerFilterForSnapshot(user,pageFilters));
  if (f.q){
    const phone=canonicalPhone(f.q,undefined,true),email=canonicalEmail(f.q);
    and.push({OR:[...['name','companyName','email','whatsapp','phone'].map(key=>({[key]:{contains:f.q}})),
      ...(email?[{emailNormalized:email},{contactIdentities:{some:{kind:'EMAIL',normalized:email}}}]:[]),
      ...(phone?[{phoneE164:phone},{contactIdentities:{some:{kind:'PHONE',normalized:phone}}}]:[])]});
  }
  if(f.country){
    const code=countryCodeOf({country:f.country});
    const names=[f.country];
    if(code)names.push(code,countryName(code),...['en','fr'].map(lang=>new Intl.DisplayNames([lang],{type:'region'}).of(code)||code));
    and.push({OR:[{country:{in:names}},...(code?[{country:'',countryCode:code}]:[])]});
  }
  if(f.product)and.push({OR:[{productInterest:{contains:f.product}},{productModel:{contains:f.product}}]});
  if(f.city)and.push({city:f.city});
  if(f.purchaseType)and.push({purchaseType:f.purchaseType});
  if(f.excludeRetail)and.push({purchaseType:{not:'RETAILER'}});
  if(f.source)and.push({source:f.source});
  if(f.stage)and.push({stage:f.stage});
  if(f.owner)and.push({ownerId:f.owner});
  if(f.tag)and.push({tagLinks:{some:{tag:{name:f.tag}}}});
  if(f.noFollowup)and.push({followUps:{none:await visibleLegacyFollowUps(user)}});
  const forms:Prisma.LeadSubmissionWhereInput={occurredAt:{lte:now},OR:[{leadId:{not:''}},{eventKey:{startsWith:'meta:'}}]};
  if(f.channel)and.push({source:'FACEBOOK',OR:[{submissions:{some:forms}},{leadAttributions:{some:{status:'MATCHED',formId:{not:''},source:{notIn:['CTWA','SOCIAL']},occurredAt:{lte:now}}}}]});
  const sent={status:'SENT',sentAt:{lte:now}};
  if(f.sentQuote!==undefined)and.push({quotations:f.sentQuote?{some:sent}:{none:sent}});
  const data=await db.customer.findMany({where:{AND:and},take:10001,orderBy:{id:'asc'},select:{
    id:true,name:true,companyName:true,city:true,country:true,stage:true,purchaseType:true,source:true,productInterest:true,productModel:true,
    createdAt:true,inquiryAt:true,isQualified:true,aiIntent:true,bestReplyQuality:true,firstReplyAt:true,owner:{select:{name:true}},
    intelligence:{select:{aiAnalysis:true,humanOverrides:true}},tagLinks:{select:{tag:{select:{name:true}}}},
    _count:{select:{quotations:{where:sent},deals:{where:{dealDate:{lte:now}}},submissions:{where:forms}}},
  }});
  if(data.length>10000)throw new HttpError(400,'超过 10000 位客户，请先缩小查询范围');
  const restricted=await restrictedWaHistory(data.map(c=>c.id));
  const rows:SnapshotRow[]=data.map(c=>{
    const visible=!restricted.has(c.id);
    let objections:string[]=[],evidence='';
    if(visible&&c.intelligence?.aiAnalysis) {
      try{
        const final=finalIntelligence(c.intelligence.aiAnalysis,c.intelligence.humanOverrides);
        evidence=(final.concerns.join('；')||final.mainObjection).slice(0,500);
        if(evidence)objections=[...new Set(final.lossReasons.map(r=>OBJECTIONS[r]))];
      }catch{ /* 旧记录不满足当前证据格式时不猜测原因 */ }
    }
    return {id:c.id,name:c.name||c.companyName||'未命名客户',country:c.country,city:c.city,purchaseType:c.purchaseType,source:c.source,stage:c.stage,
      owner:c.owner.name,product:c.productModel||c.productInterest,inquiryAt:(c.inquiryAt||c.createdAt).toISOString(),
      qualified:isQualified(c),sentQuote:c._count.quotations>0,won:c._count.deals>0,replied:visible&&!!c.firstReplyAt&&c.firstReplyAt<=now,
      highIntent:visible&&(c.aiIntent==='HIGH'||c.bestReplyQuality==='HIGH'),forms:c._count.submissions,tags:c.tagLinks.map(t=>t.tag.name),
      evidence,objections:objections.length?objections:[OBJECTIONS.UNKNOWN]};
  }).filter(c=>f.qualified===undefined||c.qualified===f.qualified);
  return rows.sort((a,b)=>(f.sort==='desc'?-1:1)*a.inquiryAt.localeCompare(b.inquiryAt)||a.id.localeCompare(b.id));
}

export async function assertCustomers(user:Actor, ids:string[]){
  const keys=[...new Set(ids)];
  if(keys.length>10000 || (keys.length && await db.customer.count({where:{...scope(user),id:{in:keys}}})!==keys.length))
    throw new HttpError(404,'记录已不可用，请重新查询');
}

const dto = (value:unknown)=>JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
export async function createSnapshot(user:Actor,threadId:string,input:unknown,now=new Date()){
  await ownedThread(user,threadId);
  const query=definition.parse(input);
  if (query.ids) await assertCustomers(user,query.ids);
  const {timezone}=await db.setting.findUniqueOrThrow({where:{id:'system'},select:{timezone:true}});
  const rows=await customerRows(user,query,timezone,now);
  const ids=rows.map(r=>r.id);
  if(Buffer.byteLength(JSON.stringify(rows))>12_000_000)throw new HttpError(413,'结果较大，请按日期或地区分批查阅');
  const record=await db.$transaction(tx=>tx.assistantSnapshot.create({data:{ownerId:user.id,threadId,timezone,query:dto(query),
    rows:dto(rows),ids,asOf:now,expiresAt:new Date(Date.now()+30*86400000)},select:{id:true}}));
  return {id:record.id,threadId,rows,asOf:now.toISOString(),timezone,query};
}

// A saved canvas or export can embed text from its original source. Do not serve cached
// output from a source that would need redacting. The result list itself can be redacted.
export async function readSnapshot(user:Actor,input:unknown,requireExact=false){
  requireAssistant();
  const row=await db.assistantSnapshot.findFirst({where:{id:objectId.parse(input),ownerId:user.id}});
  if (!row)throw new HttpError(404,'查询结果不可用');
  if (row.expiresAt<=new Date())throw new HttpError(409,'查询已过期，请重新筛选');
  await assertCustomers(user,row.ids as string[]);
  const restricted=await restrictedWaHistory(row.ids as string[]);
  const rows=(row.rows as unknown as SnapshotRow[]).map(r=>{
    if(!restricted.has(r.id))return r;
    if(requireExact&&(r.evidence||r.highIntent||r.replied||r.objections.some(v=>v!==OBJECTIONS.UNKNOWN)))
      throw new HttpError(404,'原查询包含已停用业务号的历史，请重新查询');
    return {...r,evidence:'',objections:[OBJECTIONS.UNKNOWN],highIntent:false,replied:false};
  });
  return {id:row.id,threadId:row.threadId,rows,asOf:row.asOf.toISOString(),timezone:row.timezone,query:definition.parse(row.query)};
}

/** 指标下钻由服务器用原行计算，保留查询当时的名单、次序、证据和统计口径。 */
export async function drillSnapshot(user:Actor,id:unknown,raw:unknown){
  const {filter}=z.object({filter:z.string().min(1).max(500)}).strict().parse(raw);
  const snap=await readSnapshot(user,id);
  await ownedThread(user,snap.threadId);
  const assigned=filter.indexOf('=');
  const dimension=filter.slice(0,assigned),match=filter.slice(assigned+1);
  const rows=snap.rows.filter(row=>{
    switch(filter){
      case 'all':return true;
      case 'wholesale':return row.purchaseType==='WHOLESALE';
      case 'unsent':return !row.sentQuote;
      case 'sentQuote':case 'won':case 'qualified':case 'replied':case 'highIntent':return row[filter];
    }
    switch(dimension){
      case 'city':case 'country':case 'source':case 'purchaseType':case 'stage':case 'product':case 'owner':
        return (row[dimension]||'待核实')===match;
      case 'objections':return row.objections.includes(match);
      default:throw new HttpError(400,'不支持此分组');
    }
  });
  if(!rows.length)throw new HttpError(400,'所选分组没有客户');
  const ids=rows.map(r=>r.id);
  return db.$transaction(tx=>tx.assistantSnapshot.create({data:{ownerId:user.id,threadId:snap.threadId,timezone:snap.timezone,
    query:dto({...snap.query,ids}),ids,rows:dto(rows),asOf:new Date(snap.asOf),expiresAt:new Date(Date.now()+30*86400000)},select:{id:true}}));
}

export async function refreshSnapshot(user:Actor,id:unknown){
  const snap=await readSnapshot(user,id);
  const next=await createSnapshot(user,snap.threadId,snap.query);
  const oldIds=new Set(snap.rows.map(r=>r.id)), newIds=new Set(next.rows.map(r=>r.id));
  return {id:next.id,added:next.rows.filter(r=>!oldIds.has(r.id)).length,removed:snap.rows.filter(r=>!newIds.has(r.id)).length};
}

export async function resultPage(user:Actor,id:unknown,input:unknown):Promise<SnapshotPage>{
  const {page}=z.object({page:z.coerce.number().int().min(1).max(400).default(1)}).strict().parse(input);
  const snap=await readSnapshot(user,id);
  const {filters,previous,pageFilters}=snap.query as Definition;
  const period=datesFor(filters,snap.timezone,new Date(snap.asOf),previous);
  return {id:snap.id,timezone:snap.timezone,asOf:snap.asOf,page,pages:Math.ceil(snap.rows.length/25),
    total:snap.rows.length,rows:snap.rows.slice((page-1)*25,page*25),scope:user.role==='ADMIN'?'团队可见':'仅本人',
    filters:(pageFilters?'沿用客户列表 · ':'')+(snap.query.ids?'限定名单 · ':'')+filterLabel(filters),
    range:period?dayKey(period.start,snap.timezone)+' 至 '+dayKey(new Date(+period.end-1),snap.timezone)+(+period.end===Date.parse(snap.asOf)+1?'（截至查询时）':''):'全部日期'};
}
