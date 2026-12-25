import { type AiBudgetPeriod,type AiUsageLog,Prisma } from '@prisma/client';
import { z } from 'zod';
import { type Actor, HttpError,requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { dayKey,localDate } from '@/lib/time';
import { models,modelIds,providers,sceneIds,sceneInfo,routeSchema,testScene } from '@/lib/ai-scenes';
import { bindings,budgetReady,channels,endpoint,json,locked,managedEnabled,mutate,periodFor,providerKey,routesOf,
  scope,stopped,sceneStates,type Client } from './config';
import { closeHold,signature,thresholds } from './ledger';
import { testConnection } from './gateway';
import { money,nextMonth,priceSources,priceVersion,units } from './pricing';

const version=z.number().int().nonnegative();
const path=z.enum(['test','budget','usage','calls','audit','reconcile','pause']);
const publishInput=z.object({expectedVersion:version,providers:channels,scenes:bindings,paused:z.boolean(),publish:z.literal(true)}).strict();
const amount=z.string().trim().max(15).regex(/^(0|[1-9]\d{0,4})(\.\d{1,9})?$/,'请输入 0 到 99999.999999999 之间的原币金额');
const date=z.string().datetime({offset:true});
const id=z.string().trim().min(1).max(128);
const budgetInput=z.object({expectedVersion:version,provider:z.enum(providers),currency:z.enum(['USD','CNY']),startAt:date,endAt:date,
  monthlyDay:z.number().int().min(1).max(31).nullable().default(null),limit:amount,paused:z.boolean()}).strict();
const testInput=routeSchema.innerType().pick({provider:true,model:true,effort:true}).extend({operationId:id}).strict();
const reconInput=z.object({callId:id,expectedState:z.literal('REVIEW'),reference:z.string().trim().min(1).max(80),
  amount,reason:z.string().trim().min(1).max(200)}).strict();
const filters=z.object({provider:z.enum(providers).optional(),model:z.enum(modelIds).optional(),scene:z.enum([...sceneIds,testScene]).optional(),
  status:z.enum(['FAILED','OK','RUNNING','REVIEW']).optional(),from:date.optional(),to:date.optional(),cursor:id.optional(),
  limit:z.coerce.number().int().min(1).max(100).default(25)}).strict();

function guard(user:Actor){
  requireAdmin(user);
  if(!managedEnabled())throw new HttpError(404,'模型管理尚未启用');
}
function checkVersion(expected:number,current:number){
  if(expected!==current)throw new HttpError(409,'配置已变更，请先刷新并比对',{code:'STALE_VERSION'});
}
function budgetDto(b:AiBudgetPeriod){
  return {id:b.id,provider:b.provider,currency:b.currency,startAt:b.startAt.toISOString(),endAt:b.endAt.toISOString(),monthlyDay:b.monthlyDay,
    paused:b.paused,limit:money(b.limitUnits),spent:money(b.spentUnits),held:money(b.heldUnits),threshold:b.threshold,
    available:money(b.limitUnits.minus(b.heldUnits).minus(b.spentUnits))};
}
const zone=async(tx:Client)=>(await tx.setting.findUniqueOrThrow({where:{id:'system'},select:{timezone:true}})).timezone;
const stale=()=>new Date(Date.now()-120000);
function inReview(row:AiUsageLog){return row.settlement==='REVIEW'||(row.settlement==='HELD'&&row.createdAt<stale());}
function callDto(row:AiUsageLog){
  return {id:row.id,provider:row.provider,model:row.model,actualModel:row.actualModel,scene:row.scene,effort:row.effort,step:row.step,
    createdAt:row.createdAt.toISOString(),status:row.status,error:row.errorCode,settlement:inReview(row)?'REVIEW':row.settlement,
    durationMs:row.durationMs,usage:row.usage as Record<string,number|null>|null,currency:row.currency,cost:row.costUnits?money(row.costUnits):null,
    reserved:money(row.reservedUnits),request:row.requestRef?.slice(0,12),configVersion:row.configVersion};
}
export async function readConfig(user:Actor,input:unknown={}){
  guard(user);z.object({}).strict().parse(input);
  const config=await db.aiConfig.findUnique({where:{scope}}),r=routesOf(config);
  const state=await sceneStates();
  const connections=await Promise.all(providers.map(async provider=>{
    const last=await db.aiUsageLog.findFirst({where:{scope,provider,scene:testScene},orderBy:{createdAt:'desc'}});
    const b=await periodFor(db,provider);
    const recent=b??await db.aiBudgetPeriod.findFirst({where:{scope,provider},orderBy:{startAt:'desc'}});
    const review=b?.id?await db.aiUsageLog.aggregate({where:{scope,periodId:b.id,OR:[{settlement:'REVIEW'},{settlement:'HELD',createdAt:{lt:stale()}}]},_sum:{reservedUnits:true}}):null;
    return {provider,configured:!!providerKey(provider),validEndpoint:!!endpoint(provider),budget:recent?budgetDto(recent):null,active:!!b,
      review:review?money(review._sum.reservedUnits??new Prisma.Decimal(0)):'0',
      last:last?{...callDto(last),current:last.testSignature===signature(routeSchema.parse(last.routing))}:null};
  }));
  const unknownModel=!!process.env.DEEPSEEK_MODEL&&!Object.hasOwn(models,process.env.DEEPSEEK_MODEL);
  return {version:config?.version??0,managed:!!config?.managed,paused:!!config?.paused,stopped:stopped(),state,
    providers:r.providers,scenes:r.scenes,connections,timezone:await zone(db),unknownModel,priceSources,priceVersion};
}
export type Management=Awaited<ReturnType<typeof readConfig>>;
export async function publishConfig(user:Actor,input:unknown){
  guard(user);const v=publishInput.parse(input);
  await mutate(async tx=>{
    const prev=await locked(tx,user.id);checkVersion(v.expectedVersion,prev.version);
    const current=routesOf(prev),since={...current.since};
    const next=v.scenes.slice();
    // 旧 12 行客户端只能改原场景，不能重置助手配置。
    for(const s of current.scenes)if(!next.some(t=>t.scene===s.scene))next.push(s);
    const now=new Date();
    const budgets=await Promise.all(providers.map(p=>periodFor(tx,p,now)));
    const invalid:string[]=[];
    for(const s of next){
      const old=current.scenes.find(t=>t.scene===s.scene);
      if(!prev.managed||!old?.enabled||s.provider!==old.provider||!s.enabled)since[s.scene]=now.toISOString();
      if(!s.enabled)continue;
      const label=sceneInfo[s.scene][0];
      if(!v.providers[s.provider])invalid.push(label+'未启用服务商');
      else if(!providerKey(s.provider)||!endpoint(s.provider))invalid.push(label+'缺少密钥或端点不受支持');
      else if(!budgetReady(budgets[providers.indexOf(s.provider)]))invalid.push(label+'缺少可用预算');
    }
    if(invalid.length)throw new HttpError(409,invalid.join('，'),{code:'INVALID_SCENES'});
    const routing={providers:v.providers,scenes:next,since};
    await tx.aiConfig.update({where:{scope},data:{updatedBy:user.id,paused:v.paused,managed:true,version:{increment:1},routing:json(routing)}});
    await tx.aiConfigAudit.create({data:{actorId:user.id,action:'PUBLISH',version:prev.version+1,
      detail:json({before:{providers:current.providers,scenes:current.scenes,paused:prev.paused},after:{providers:v.providers,scenes:next,paused:v.paused}})}});
  });
  return readConfig(user);
}
export async function changeBudget(user:Actor,input:unknown){
  guard(user);const v=budgetInput.parse(input);
  if(v.provider==='openai'&&v.currency!=='USD')throw new HttpError(400,'OpenAI 仅支持美元预算');
  await mutate(async tx=>{
    const prev=await locked(tx,user.id);checkVersion(v.expectedVersion,prev.version);
    const timezone=await zone(tx);
    const {provider,currency,monthlyDay,paused}=v;
    const startAt=localDate(v.startAt,timezone),endAt=localDate(v.endAt,timezone);
    if(endAt<=startAt||startAt.getUTCFullYear()<2000||endAt.getUTCFullYear()>2100)throw new HttpError(400,'账期起止不正确');
    if(monthlyDay && nextMonth(startAt,monthlyDay,timezone).getTime()!==endAt.getTime())
      throw new HttpError(400,'请按公司时区设置下个续期日零点');
    const key={scope,provider,currency,startAt};
    const old=await tx.aiBudgetPeriod.findUnique({where:{scope_provider_currency_startAt:key}});
    const overlap=await tx.aiBudgetPeriod.findFirst({where:{scope,provider,id:{not:old?.id??''},
      startAt:monthlyDay?undefined:{lt:endAt},OR:[{endAt:{gt:startAt}},{monthlyDay:{not:null}}]},orderBy:{startAt:'desc'}});
    const recurring=overlap&&overlap.monthlyDay&&overlap.endAt<=startAt&&overlap.currency===currency;
    const equivalent=recurring&&await periodFor(tx,provider,startAt);
    if(overlap&&(!equivalent||equivalent.startAt.getTime()!==startAt.getTime()||startAt>new Date()))
      throw new HttpError(409,'该服务商已有重叠账期，不能换币或重新计费');
    if(old&&(old.endAt.getTime()!==endAt.getTime()||old.timezone!==timezone))throw new HttpError(409,'账期已建立，不能修改日期或时区');
    const data={limitUnits:units(v.limit),paused,monthlyDay};
    const saved=await tx.aiBudgetPeriod.upsert({where:{scope_provider_currency_startAt:key},
      create:{...key,...data,endAt,timezone},update:data});
    await thresholds(tx,saved);
    await tx.aiConfig.update({where:{scope},data:{updatedBy:user.id,version:{increment:1}}});
    await tx.aiConfigAudit.create({data:{actorId:user.id,version:prev.version+1,action:'BUDGET',detail:json({before:old&&budgetDto(old),after:budgetDto(saved)})}});
  });
  return readConfig(user);
}
export async function changePause(user:Actor,input:unknown){
  guard(user);const v=z.object({expectedVersion:version,paused:z.boolean()}).strict().parse(input);
  await mutate(async tx=>{
    const prev=await locked(tx,user.id);checkVersion(v.expectedVersion,prev.version);
    await tx.aiConfig.update({where:{scope},data:{paused:v.paused,version:{increment:1},updatedBy:user.id}});
    await tx.aiConfigAudit.create({data:{actorId:user.id,version:prev.version+1,action:'PAUSE',detail:{before:prev.paused,after:v.paused}}});
  });
  return readConfig(user);
}
export async function reconcile(user:Actor,input:unknown){
  guard(user);const v=reconInput.parse(input);
  return mutate(async tx=>{
    const cfg=await locked(tx);
    const row=await tx.aiUsageLog.findFirst({where:{scope,id:v.callId}});
    if(!row||!inReview(row))throw new HttpError(409,'这笔费用不在待核对列表');
    const value=units(v.amount);
    if(!await closeHold(tx,row,value,{settlement:'RECONCILED',costUnits:value,...(row.status==='RUNNING'?{status:'FAILED',endedAt:new Date(),errorCode:'INTERRUPTED'}:{})}))
      throw new HttpError(409,'此项已结算');
    await tx.aiConfigAudit.create({data:{actorId:user.id,version:cfg.version,action:'RECONCILE',detail:{...v,currency:row.currency}}});
    return {id:v.callId};
  });
}
export async function checkConnection(user:Actor,input:unknown){
  guard(user);const v=testInput.parse(input);
  const {operationId,...settings}=v;
  const route=routeSchema.parse({...settings,scene:'reply_draft',enabled:true,maxOutputTokens:256,timeoutMs:20000});
  const start=Date.now();
  const {meta}=await testConnection(user.id,operationId,route);
  return {meta,durationMs:Date.now()-start};
}
function bounds(input:unknown){
  const f=filters.parse(input);
  const {from,to,provider,model,scene,status,cursor,limit}=f;
  const createdAt={gte:from?new Date(from):undefined,lt:to?new Date(to):undefined};
  const where:Prisma.AiUsageLogWhereInput={scope,provider,model,scene,createdAt,...(status==='REVIEW'?{OR:[{settlement:'REVIEW'},{settlement:'HELD',createdAt:{lt:stale()}}]}:{status})};
  return {where,createdAt,cursor,limit};
}
export async function calls(user:Actor,input:unknown){
  guard(user);const {where,limit,cursor}=bounds(input);
  const rows=await db.aiUsageLog.findMany({where,orderBy:[{createdAt:'desc'},{id:'desc'}],take:limit+1,...(cursor?{cursor:{id:cursor},skip:1}:{})});
  return {rows:rows.slice(0,limit).map(callDto),nextCursor:rows.length>limit?rows[limit-1]?.id:null};
}
export async function audits(user:Actor,input:unknown){
  guard(user);const {createdAt,cursor,limit}=bounds(input);
  const rows=await db.aiConfigAudit.findMany({where:{scope,createdAt},orderBy:[{createdAt:'desc'},{id:'desc'}],take:limit+1,...(cursor?{cursor:{id:cursor},skip:1}:{})});
  return {rows:rows.slice(0,limit).map(r=>({...r,createdAt:r.createdAt.toISOString()})),nextCursor:rows.length>limit?rows[limit-1]?.id:null};
}
export async function usage(user:Actor,input:unknown){
  guard(user);const {where,createdAt}=bounds(input),timezone=await zone(db);
  const today=dayKey(new Date(),timezone),start=createdAt.gte??new Date(Date.now()-30*86400000);
  if((createdAt.lt??new Date()).getTime()-start.getTime()>93*86400000)throw new HttpError(400,'每次查询不超过 93 天');
  const groups=new Map<string,{day:string;model:string;scene:string;provider:string;currency:string;calls:number;passed:number;duration:number;cost:Prisma.Decimal;pending:number}>();
  let cursor:string|undefined;
  const operations=new Set<string>();
  for(;;){
    const rows=await db.aiUsageLog.findMany({where:{...where,createdAt:{...createdAt,gte:start},settlement:{not:'RELEASED'}},orderBy:{id:'asc'},take:500,
      ...(cursor?{cursor:{id:cursor},skip:1}:{}),select:{id:true,provider:true,model:true,scene:true,operationId:true,currency:true,createdAt:true,status:true,durationMs:true,costUnits:true}});
    for(const row of rows){
      const day=dayKey(row.createdAt,timezone),{provider,currency,scene,model}=row;
      const key=[day,provider,currency,scene,model].join(':');
      const g=groups.get(key)??{day,provider,currency,scene,model,calls:0,passed:0,duration:0,cost:new Prisma.Decimal(0),pending:0};
      if(scene!==testScene)operations.add(row.operationId);
      if(row.status!=='RUNNING'){g.calls++;g.duration+=row.durationMs??0;g.passed+=Number(row.status==='OK');}
      if(row.costUnits)g.cost=g.cost.plus(row.costUnits);else g.pending++;
      groups.set(key,g);
    }
    if(rows.length<500)break;
    cursor=rows[rows.length-1].id;
  }
  return {today,operations:operations.size,rows:Array.from(groups.values(),g=>({...g,cost:money(g.cost)})).sort((a,b)=>b.day.localeCompare(a.day))};
}
export async function action(user:Actor,method:string,segment:unknown,input:unknown){
  guard(user);
  const op=path.parse(segment);
  if(method==='GET'){
    if(op==='calls')return calls(user,input);
    if(op==='audit')return audits(user,input);
    if(op==='usage')return usage(user,input);
  }
  if(method==='PUT'&&op==='budget')return changeBudget(user,input);
  if(method==='PUT'&&op==='pause')return changePause(user,input);
  if(method==='POST'&&op==='reconcile')return reconcile(user,input);
  if(method==='POST'&&op==='test')return checkConnection(user,input);
  throw new HttpError(404,'操作不可用');
}
