import { randomUUID } from 'node:crypto';
import { HttpError } from '@/lib/auth';
import { type AiRoute,type SceneId,type Provider } from '@/lib/ai-scenes';
import { hash,published,providerKey,routesOf,stopped } from './config';
import { reserve,settle,verifyBeforeSend } from './ledger';
import { aiError,errors,prepareContext,responseText,transmit,type ErrorCode } from './transport';

export {sceneStates,activeSince} from './config';
export type {SceneId} from '@/lib/ai-scenes';
type Job<T>={
  scene:SceneId; actorId:string; operationId?:string; step?:string; systemPrompt:string; context:unknown;
  parse:(v:unknown)=>T; timeoutMs?:number; temperature?:number; queuedAt?:Date; before?:()=>Promise<void>;
  /** Only for idempotent server-owned jobs, e.g. two users translating the same message. */
  shared?:boolean; managedOnly?:boolean;
};
export type AiMeta={model:string;provider:Provider;configVersion:number;effort:string;callId:string};
export type AiResult<T>={data:T;meta:AiMeta};
export function runAi<T>(job:Job<T>){return run(job);}
export async function testConnection(actorId:string,operationId:string,r:AiRoute){
  return run({actorId,operationId,scene:r.scene,systemPrompt:'Return JSON {"ok":true}',context:{sample:'2+2=4'},
    parse:v=>{if(!(v as {ok?:boolean})?.ok)throw aiError('FORMAT');return true;}},r);
}
async function run<T>(job:Job<T>,testRoute?:AiRoute):Promise<AiResult<T>>{
  const {scene,actorId,parse,systemPrompt,context,temperature,step='main'}=job;
  if(process.env.CRM_BLOCK_EXTERNAL==='1')throw new HttpError(409,'隔离体验环境不调用外部模型');
  if(stopped())throw aiError('STOPPED');
  const cfg=await published();
  if(cfg?.paused)throw aiError('STOPPED');
  if(!cfg?.managed&&!testRoute){
    if(scene.startsWith('assistant_')||job.managedOnly)throw new HttpError(503,'请先由管理员发布助手模型配置',{code:'UNMANAGED'});
    await job.before?.();
    const { callDeepSeek }=await import('../deepseek-customer-service');
    const data=await callDeepSeek(systemPrompt,context,parse,false,job.timeoutMs,temperature);
    return {data,meta:{model:process.env.DEEPSEEK_MODEL||'deepseek-flash',provider:'deepseek',configVersion:0,effort:'legacy',callId:''}};
  }
  const route=testRoute||routesOf(cfg).scenes.find(r=>r.scene===scene);
  if(!cfg||!route||!actorId||!step||step.length>80||!route.enabled)throw aiError('STOPPED');
  const {text,restore}=prepareContext(scene,context);
  const operationId=hash([job.shared?'shared':actorId,testRoute?'test':'business',job.operationId??randomUUID()]);
  const digest=hash([scene,systemPrompt,context,temperature,testRoute]);
  const hold=await reserve({route,test:!!testRoute,actorId,operationId,step,digest,input:text,prompt:systemPrompt,temperature,queuedAt:job.queuedAt});
  const {row,body}=hold;
  const {provider,model,effort,timeoutMs}=hold.route;
  const start=Date.now();
  let result:Awaited<ReturnType<typeof transmit>>|undefined;
  let code:ErrorCode|undefined;
  let data:T|undefined;
  let sent=false;
  try {
    await job.before?.();
    await verifyBeforeSend(row);
    if(stopped()||!providerKey(provider))throw aiError('STOPPED');
    sent=true;
    result=await transmit(provider,body,Math.min(timeoutMs,job.timeoutMs??timeoutMs));
    if(result.status<200||result.status>=300)
      throw aiError([401,403].includes(result.status)?'AUTH':result.status===429?'BUSY':'PROVIDER');
    const value=JSON.parse(responseText(provider,result.data),(_k,v)=>typeof v==='string'?restore(v):v);
    data=parse(value);
  }catch(e){
    const failure=e instanceof HttpError?(e.details as {code?:ErrorCode})?.code:null;
    code=failure&&Object.hasOwn(errors,failure)?failure:result?'FORMAT':!sent?'STOPPED':
      e instanceof Error&&['TimeoutError','AbortError'].includes(e.name)?'TIMEOUT':'NETWORK';
  }
  const raw=result?.data.model;
  const actualModel=typeof raw==='string' && /^[a-z0-9.-]{1,96}$/i.test(raw) && (raw===model||raw.startsWith(model+'-'))?raw:undefined;
  await settle(row,{durationMs:Date.now()-start,actualModel,usage:result?.data.usage,ref:result?.ref,code,unsent:!sent});
  if(code)throw aiError(code);
  return {data:data as T,meta:{provider,model:actualModel||model,effort,configVersion:row.configVersion,callId:row.id}};
}
