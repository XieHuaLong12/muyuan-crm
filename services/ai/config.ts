import { createHmac } from 'node:crypto';
import { type AiBudgetPeriod, type AiConfig, Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { HttpError } from '@/lib/auth';
import { retryTransaction } from '@/lib/transaction-retry';
import { models,routeSchema,sceneIds,sceneInfo,type Provider,type SceneId,type SceneStates } from '@/lib/ai-scenes';
import { nextMonth } from './pricing';

export const managedEnabled=()=>process.env.AI_MODEL_MANAGEMENT_ENABLED==='true';
export const stopped=()=>process.env.AI_MANAGED_CALLS_PAUSED==='true';
export const providerKey=(p:Provider)=>(p==='openai'?process.env.OPENAI_API_KEY:process.env.DEEPSEEK_API_KEY)?.trim()||'';
const official={openai:'https://api.openai.com/v1',deepseek:'https://api.deepseek.com'};
export function endpoint(p:Provider){
  const url=(p==='openai'?process.env.OPENAI_BASE_URL:process.env.DEEPSEEK_BASE_URL)?.trim().replace(/\/$/,'');
  if(url && url!==official[p])return null;
  return official[p]+(p==='openai'?'/responses':'/chat/completions');
}
export function hash(data:unknown){
  if(!process.env.AUTH_SECRET)throw new HttpError(503,'服务端签名未配置');
  return createHmac('sha256',process.env.AUTH_SECRET).update(JSON.stringify(data)).digest('hex');
}
export const json=(v:unknown)=>JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
export const scope='system';
export const channels=z.object({openai:z.boolean(),deepseek:z.boolean()}).strict();
export const bindings=z.array(routeSchema).min(12).max(16).refine(routes=>new Set(routes.map(r=>r.scene)).size===routes.length&&sceneIds.slice(0,12).every(s=>routes.some(r=>r.scene===s)),'请配置全部场景，每项只能出现一次');
export const routing=z.object({providers:channels,scenes:bindings,since:z.record(z.string().datetime()).default({})}).strict();
export type Routing=z.infer<typeof routing>;
export function initialRouting():Routing{
  const old=(process.env.DEEPSEEK_MODEL||'deepseek-flash') as keyof typeof models;
  const openOnly=!providerKey('deepseek') && !!providerKey('openai');
  return {
    providers:{openai:false,deepseek:!!providerKey('deepseek')},since:{},
    scenes:sceneIds.map(scene=>({scene,enabled:!scene.startsWith('assistant_')&&!!providerKey('deepseek')&&models[old]?.provider==='deepseek',
      provider:openOnly?'openai':'deepseek',model:openOnly?'gpt-6-luna':models[old]?.provider==='deepseek'?old:'deepseek-flash',
      effort:'none',maxOutputTokens:1800,timeoutMs:sceneInfo[scene][2]}))
  };
}
export function routesOf(row:AiConfig|null){
  if(!row)return initialRouting();
  const saved=routing.parse(row.routing);
  // 已发布的 12 场景策略可按原版本继续运行。新增项默认关闭。
  if(saved.scenes.length<sceneIds.length)for(const r of initialRouting().scenes)
    if(!saved.scenes.some(s=>s.scene===r.scene))saved.scenes.push({...r,enabled:false});
  return saved;
}
export type Client=Prisma.TransactionClient;
export const mutate=<T>(f:(tx:Client)=>Promise<T>)=>retryTransaction(()=>db.$transaction(f,{isolationLevel:'ReadCommitted'}));
// 公司行仅串行化短暂的预占、配置发布或对账，绝不跨网络。
export async function locked(tx:Client,actorId?:string){
  if(actorId)await tx.aiConfig.upsert({where:{scope},create:{scope,routing:json(initialRouting()),updatedBy:actorId},update:{}});
  await tx.$queryRaw`SELECT scope FROM AiConfig WHERE scope=${scope} FOR UPDATE`;
  return tx.aiConfig.findUniqueOrThrow({where:{scope}});
}
export function activePeriod(row:AiBudgetPeriod|null,at:Date){
  if(!row||row.startAt>at)return null;
  if(row.endAt>at)return row;
  if(!row.monthlyDay)return null;
  let startAt=row.endAt,endAt=nextMonth(startAt,row.monthlyDay,row.timezone);
  while(endAt<=at){startAt=endAt;endAt=nextMonth(startAt,row.monthlyDay,row.timezone);}
  return {...row,id:'',startAt,endAt,spentUnits:new Prisma.Decimal(0),heldUnits:new Prisma.Decimal(0),threshold:0};
}
export async function periodFor(tx:Client,p:Provider,at=new Date(),issue=false){
  const latest=await tx.aiBudgetPeriod.findFirst({where:{scope,provider:p,startAt:{lte:at}},orderBy:{startAt:'desc'}});
  const period=activePeriod(latest,at);
  if(!issue||!period||period.id)return period;
  const {provider,currency,startAt,endAt,timezone,monthlyDay,limitUnits,paused}=period;
  return tx.aiBudgetPeriod.create({data:{scope,provider,currency,startAt,endAt,timezone,monthlyDay,limitUnits,paused}});
}
export const budgetReady=(b:AiBudgetPeriod|null)=>!!b&&!b.paused&&b.limitUnits.gt(b.spentUnits.plus(b.heldUnits));
export async function published(){
  if(!managedEnabled())return null;
  return db.aiConfig.findUnique({where:{scope}});
}
export function stateMap(predicate:(scene:SceneId)=>boolean):SceneStates{
  return Object.fromEntries(sceneIds.map(s=>[s,predicate(s)])) as SceneStates;
}
export async function sceneStates():Promise<SceneStates>{
  if(stopped())return stateMap(()=>false);
  try{
    const row=await published();
    if(!row?.managed)return stateMap(s=>!row?.paused&&!!providerKey('deepseek')&&!s.startsWith('assistant_'));
    if(row.paused)return stateMap(()=>false);
    const cfg=routesOf(row);
    const [openai,deepseek]=await Promise.all([periodFor(db,'openai'),periodFor(db,'deepseek')]);
    return stateMap(s=>{
      const r=cfg.scenes.find(t=>t.scene===s);
      return !!r?.enabled&&cfg.providers[r.provider]&&!!endpoint(r.provider)&&!!providerKey(r.provider)&&budgetReady({openai,deepseek}[r.provider]);
    });
  }catch{return stateMap(()=>false);}
}
export async function activeSince(scene:SceneId){
  const row=await published();
  if(!row?.managed)return;
  const stamp=routesOf(row).since[scene];
  return stamp?new Date(stamp):undefined;
}
