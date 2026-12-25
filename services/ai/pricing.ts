import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { Model, Provider } from '@/lib/ai-scenes';
import { dayKey, localDate } from '@/lib/time';

// 符合 PROJECT_RULES 的 Decimal(14,2)，一原币 = 10^7 记账单位。禁止浮点金额。
const D=Prisma.Decimal;
export const units=(value:string)=>new D(value).times(10_000_000);
export const money=(value:Prisma.Decimal)=>value.div(10_000_000).toFixed();
export const priceVersion='2026-12-25.standard';
export const priceSources={
  openai:'https://developers.openai.com/api/docs/pricing',
  deepseek:'https://api-docs.deepseek.com/quick_start/pricing/',
  deepseekCny:'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'
};
type Rates={regular:string;read:string;write30m:string;write12h:string;output:string};
export type Price={version:string;band:string;short:Rates;long:Rates};
type Usage={input:number;regular:number;read:number;write30m:number;write12h:number;output:number;reasoning:number|null;conservative:boolean};
const rate=(regular:string,read:string,output:string,write30m=regular,write12h=regular)=>({regular,read,write30m,write12h,output});
const openai={
  'gpt-6-luna':rate('0.1','0.01','0.5','0.125','0.25'),
  'gpt-6.2-sol':rate('2','0.1','10','2.5','5'),
  'gpt-6.3-astra':rate('8','0.4','40','10','20')
};
const deepseek={
  'deepseek-flash':{USD:rate('0.30','0.006','1.2'),CNY:rate('2','0.04','8')},
  'deepseek-v4-pro':{USD:rate('1.32','0.044','3.96'),CNY:rate('9','0.30','27')}
};
function scale(r:Rates,factor:string,output=factor) {
  const input=(v:string)=>new D(v).times(factor).toFixed();
  return rate(input(r.regular),input(r.read),new D(r.output).times(output).toFixed(),input(r.write30m),input(r.write12h));
}
// 北京时间周一至周五 09–12 / 14–18。调休含义不明的工作日按高峰保守估算。
const holidays:Record<number,number[]>={2026:[101,216,217,218,219,405,501,502,619,925,1001,1002,1003],2027:[101,205,206,207,208,405,501,502,609,915,1001,1002,1003]};
export function isPeak(at:Date){
  const cn=new Date(at.getTime()+8*3600000),h=cn.getUTCHours();
  return cn.getUTCDay()>0 && cn.getUTCDay()<6 && ((h>=9&&h<12)||(h>=14&&h<18))
    && !holidays[cn.getUTCFullYear()]?.includes((cn.getUTCMonth()+1)*100+cn.getUTCDate());
}
export function pricing(model:Model,currency:string,at:Date,upper=false):Price{
  if(model in openai && currency==='USD'){
    const short=openai[model as keyof typeof openai];
    return {version:priceVersion,band:'STANDARD',short,long:scale(short,'2','1.5')};
  }
  if(model in deepseek && (currency==='USD'||currency==='CNY')){
    const peak=upper||isPeak(at);
    const base=deepseek[model as keyof typeof deepseek][currency],short=peak?base:scale(base,'0.5');
    return {version:priceVersion,band:peak?'PEAK':'OFF_PEAK',short,long:short};
  }
  throw new Error('模型缺少对应币种的计费依据');
}

const count=z.number().int().nonnegative().max(2_000_000);
const openUsage=z.object({
  input_tokens:count,output_tokens:count,
  input_tokens_details:z.object({cached_tokens:count.optional(),cache_write_tokens:count.optional(),
    cache_write_tokens_details:z.object({ttl_30m_tokens:count,ttl_12h_tokens:count}).optional()}).optional(),
  output_tokens_details:z.object({reasoning_tokens:count.optional()}).optional(),
});
const deepUsage=z.object({
  prompt_tokens:count,completion_tokens:count,prompt_cache_hit_tokens:count.optional(),prompt_cache_miss_tokens:count.optional(),
  completion_tokens_details:z.object({reasoning_tokens:count.optional()}).optional()
});
// 核心用量缺失或互相矛盾时保留预占。缺少缓存细节按最贵档。
export function usageOf(provider:Provider,raw:unknown):Usage|null{
  if(provider==='deepseek'){
    const u=deepUsage.safeParse(raw); if(!u.success)return null;
    const {prompt_tokens:input,completion_tokens:output,prompt_cache_hit_tokens:read=0,prompt_cache_miss_tokens:regular=input-read}=u.data;
    const reasoning=u.data.completion_tokens_details?.reasoning_tokens??null;
    if(regular<0||read+regular!==input||(reasoning??0)>output)return null;
    return {input,regular,read,write30m:0,write12h:0,output,reasoning,conservative:u.data.prompt_cache_hit_tokens==null};
  }
  const u=openUsage.safeParse(raw);if(!u.success)return null;
  const {input_tokens:input,output_tokens:output,input_tokens_details:d}=u.data;
  const reasoning=u.data.output_tokens_details?.reasoning_tokens??null;
  const read=d?.cached_tokens??0,detail=d?.cache_write_tokens_details;
  const write30m=detail?.ttl_30m_tokens??0,write12h=detail?.ttl_12h_tokens??d?.cache_write_tokens??input-read;
  const regular=input-read-write30m-write12h;
  if(regular<0||write12h<0||(reasoning??0)>output||(d?.cache_write_tokens!=null&&write30m+write12h!==d.cache_write_tokens))return null;
  return {input,regular,read,write30m,write12h,output,reasoning,conservative:d?.cached_tokens==null||(!detail&&d?.cache_write_tokens!==0)};
}
export function cost(usage:Usage,price:Price){
  const r=usage.input>272000?price.long:price.short;
  return (Object.keys(r) as (keyof Rates)[]).reduce((sum,k)=>sum.plus(new D(r[k]).times(usage[k])),new D(0)).times(10);
}
export function upperCost(price:Price,input:number,output:number){
  const r=input>272000?price.long:price.short;
  return new D(r.write12h).times(input).plus(new D(r.output).times(output)).times(10);
}
export function nextMonth(start:Date,anchor:number,timezone:string){
  const [y,m]=dayKey(start,timezone).split('-').map(Number);
  const d=new Date(Date.UTC(y,m,Math.min(anchor,new Date(Date.UTC(y,m+1,0)).getUTCDate())));
  return localDate(d.toISOString().slice(0,10)+'T00:00',timezone);
}
