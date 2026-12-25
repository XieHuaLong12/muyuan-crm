'use client';
import { useEffect,useSyncExternalStore } from 'react';
import { usePathname,useSearchParams } from 'next/navigation';
import type { AssistantContext } from '@/lib/assistant';

type Live=AssistantContext & {name?:string};
const live=new Map<symbol,Live>();
let value:Live={};
const serverValue:Live={};
const listeners=new Set<()=>void>();
function update(){
  value=Object.assign({},...live.values());
  listeners.forEach(fn=>fn());
}
function watch(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn);};}
/** 页面只登记当前实体和明确勾选项，不检查 DOM 或读取输入框。 */
export function useAssistantContext(input:Live){
  const encoded=JSON.stringify(input);
  useEffect(()=>{
    const key=Symbol();live.set(key,JSON.parse(encoded));update();
    return ()=>{live.delete(key);update();};
  },[encoded]);
}
export function useLiveContext(){
  const path=usePathname(),params=useSearchParams();
  const state=useSyncExternalStore(watch,()=>value,()=>serverValue);
  const [,section,sub,detail]=path.split('/');
  const keys=section==='customers'?['q','stage','country','source','owner','product','grade','entry','from','to','wonFrom','wonTo','qualified','behavior','period','date','assign','sort','dir']:
    ['range','startDate','endDate','from','to','date','currency','platform','preset','country','group','position','view','grade','language','channel','product','customerType','model','ownerId','campaignId','adsetId','adId','creativeId'];
  const filters=Object.fromEntries(keys.flatMap(k=>params.get(k)?[[k,params.get(k)!]]:[]));
  if(section==='customers')filters.group=sub==='legacy'?'legacy':'current';
  const {name,...refs}=state;
  const context:AssistantContext={page:section||'home',...refs,filters};
  if(section==='products'&&sub&&!['quotes','new','freight','margin','materials'].includes(sub))context.productId=sub;
  if(section==='orders'&&sub==='detail'&&detail)context.orderId=detail;
  if(section==='tasks'&&params.get('taskId'))context.taskId=params.get('taskId')!;
  return {context,name,path};
}
export type DraftDetail={customerId?:string;messageId?:string|null;text:string;accepted:boolean};
export const DRAFT_EVENT='bos:assistant-draft';
export const CHANGED_EVENT='bos:assistant-changed';
