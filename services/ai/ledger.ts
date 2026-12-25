import { type AiBudgetPeriod,type AiUsageLog,Prisma } from '@prisma/client';
import { HttpError } from '@/lib/auth';
import { type AiRoute,routeSchema,testScene } from '@/lib/ai-scenes';
import { budgetReady,endpoint,hash,json,locked,mutate,periodFor,providerKey,routesOf,scope,stopped,type Client } from './config';
import { cost,pricing,upperCost,usageOf,type Price } from './pricing';
import { aiError, type ErrorCode,requestBody } from './transport';

export type Call={
  actorId:string; operationId:string; step:string; route:AiRoute; test:boolean; digest:string; temperature?:number;
  prompt:string; input:string; timeoutMs?:number; queuedAt?:Date; before?:()=>Promise<void>;
};
export function signature(route:AiRoute){
  return hash([route.model,route.effort,endpoint(route.provider),providerKey(route.provider)]);
}
function duplicate(row:AiUsageLog,call:Call):never{
  if(row.inputDigest!==call.digest)throw new HttpError(409,'同一操作编号不能使用不同内容',{code:'DIFFERENT_INPUT'});
  throw new HttpError(409,row.settlement==='REVIEW'?'本次调用待核对':row.status==='RUNNING'?'请求正在处理':'请求已结束，请查看原有结果',{code:'DUPLICATE_CALL'});
}
export async function reserve(call:Call){
  return mutate(async tx=>{
    const config=await locked(tx),cfg=routesOf(config);
    const {actorId,operationId,step,digest:inputDigest,input,prompt}=call;
    const scene=call.test?testScene:call.route.scene;
    const existing=await tx.aiUsageLog.findUnique({where:{scope_operationId_step:{scope,operationId,step}}});
    if(existing)duplicate(existing,call);
    if(config.paused||stopped()||(!config.managed&&!call.test))throw aiError('STOPPED');
    const current=cfg.scenes.find(s=>s.scene===scene);
    if(!call.test&&(!current?.enabled||!cfg.providers[current.provider]))throw aiError('STOPPED');
    const original=call.test?null:await tx.aiUsageLog.findFirst({where:{scope,operationId,scene},orderBy:{createdAt:'asc'}});
    const route=original?routeSchema.parse(original.routing):current??call.route;
    const {provider,model,effort}=route;
    // 已经开始的修正稿保持原绑定。供应商切换后不把积压客户资料投给新供应商。
    if(!call.test&&(!cfg.providers[provider]||current?.provider!==provider))throw aiError('STOPPED');
    if(call.queuedAt && cfg.since[scene] && call.queuedAt<new Date(cfg.since[scene]))
      throw new HttpError(409,'此记录早于当前路由，请人工复核',{code:'OLD_QUEUE'});
    if(!providerKey(provider)||!endpoint(provider))throw new HttpError(503,'模型服务尚未正确配置',{code:'PROVIDER_DISABLED'});
    const now=new Date();
    if(call.test&&await tx.aiUsageLog.count({where:{scope,actorId,provider,scene,createdAt:{gt:new Date(now.getTime()-60000)}}})>=3)
      throw new HttpError(429,'每分钟最多测试同一服务商三次');
    const period=await periodFor(tx,provider,now,true);
    if(!period||!budgetReady(period))throw new HttpError(409,'预算未配置、已暂停或已用尽',{code:'BUDGET'});
    const {currency}=period;
    const body=JSON.stringify(requestBody(route,prompt,input,call.temperature));
    // 文本每 UTF-8 字节按一个 token，额外给协议模板保留 4096 token。
    const n=Buffer.byteLength(body)+4096;
    if(n>600000)throw new HttpError(400,'内容超限，请缩小范围');
    const rate=pricing(model,currency,now),hold=upperCost(pricing(model,currency,now,true),n,route.maxOutputTokens);
    const r=await tx.aiBudgetPeriod.updateMany({where:{id:period.id,paused:false,spentUnits:period.spentUnits,heldUnits:period.heldUnits,
      limitUnits:{gte:period.spentUnits.plus(period.heldUnits).plus(hold)}},data:{heldUnits:{increment:hold}}});
    if(r.count!==1)throw new HttpError(409,'剩余预算不足以覆盖本次请求',{code:'BUDGET'});
    const row=await tx.aiUsageLog.create({data:{scope,operationId,step,actorId,inputDigest,scene,configVersion:original?.configVersion??config.version,
      provider,model,effort,routing:json(route),rate:json(rate),currency,periodId:period.id,reservedUnits:hold,status:'RUNNING',settlement:'HELD',
      testSignature:call.test?signature(route):undefined}});
    return {row,body,route};
  });
}

// 业务权限复查可能等待数据库。发送前再次核验暂停、服务商和原预占，禁止改投。
export async function verifyBeforeSend(row:AiUsageLog){
  await mutate(async tx=>{
    const config=await locked(tx);
    if(config.paused||stopped())throw aiError('STOPPED');
    if(row.scene!==testScene){
      const cfg=routesOf(config),current=cfg.scenes.find(s=>s.scene===row.scene);
      if(!config.managed||!current?.enabled||current.provider!==row.provider||!cfg.providers[current.provider])
        throw aiError('STOPPED');
    }
    const period=await tx.aiBudgetPeriod.findUniqueOrThrow({where:{id:row.periodId}});
    const hold=await tx.aiUsageLog.findUniqueOrThrow({where:{id:row.id},select:{settlement:true}});
    if(hold.settlement!=='HELD'||period.paused||period.endAt<=new Date()||period.spentUnits.plus(period.heldUnits).gt(period.limitUnits))
      throw aiError('STOPPED');
  });
}

export async function closeHold(tx:Client,row:AiUsageLog,amount:Prisma.Decimal|null,data:Prisma.AiUsageLogUpdateManyMutationInput){
  const result=await tx.aiUsageLog.updateMany({where:{id:row.id,settlement:{in:['HELD','REVIEW']}},data});
  if(!result.count)return false;
  if(amount!==null){
    const budget=await tx.aiBudgetPeriod.update({where:{id:row.periodId},data:{spentUnits:{increment:amount},heldUnits:{decrement:row.reservedUnits},
      ...(amount.gt(row.reservedUnits)?{paused:true}:{})}});
    await thresholds(tx,budget);
  }
  return true;
}
export async function thresholds(tx:Client,budget:AiBudgetPeriod){
  if(budget.limitUnits.lte(0))return;
  const level=budget.spentUnits.times(100).div(budget.limitUnits);
  for(const threshold of [80,90,95,100]){
    if(threshold<=budget.threshold||level.lt(threshold))continue;
    await tx.aiBudgetPeriod.update({where:{id:budget.id},data:{threshold}});
    await tx.aiConfigAudit.create({data:{actorId:'system',action:'THRESHOLD',version:0,detail:{
      periodId:budget.id,provider:budget.provider,currency:budget.currency,threshold}}});
  }
}
export type Outcome={durationMs:number;code?:ErrorCode;actualModel?:string;usage?:unknown;ref?:string|null;unsent?:boolean};
export async function settle(row:AiUsageLog,out:Outcome){
  const usage=usageOf(row.provider==='openai'?'openai':'deepseek',out.usage);
  const amount=out.unsent?new Prisma.Decimal(0):usage?cost(usage,row.rate as unknown as Price):null;
  return mutate(async tx=>{
    await locked(tx);
    return closeHold(tx,row,amount,{status:out.code?'FAILED':'OK',errorCode:out.code??null,durationMs:out.durationMs,
      actualModel:out.actualModel,usage:usage?json(usage):undefined,costUnits:amount,settlement:amount===null?'REVIEW':out.unsent?'RELEASED':'SETTLED',
      endedAt:new Date(),requestRef:out.ref?hash(out.ref):undefined});
  });
}
