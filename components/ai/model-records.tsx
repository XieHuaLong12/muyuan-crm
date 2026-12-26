'use client';

import { useEffect,useState } from 'react';
import { api } from '@/lib/client';
import { explainAiError } from '@/lib/ai-errors';
import { modelIds,sceneName,sceneIds,testScene,type AiRoute } from '@/lib/ai-scenes';
import { dayKey,localDate } from '@/lib/time';
import { Badge,Button,Card,EmptyState,Input,Skeleton,Table,Typography } from '@/components/ui/bos';
import type { Management,calls,audits,usage } from '@/services/ai/admin-service';

type Calls=Awaited<ReturnType<typeof calls>>;
type Audits=Awaited<ReturnType<typeof audits>>;
type Summary=Awaited<ReturnType<typeof usage>>;
type Send=(path:string,method:string,input:unknown)=>Promise<void>;

function useData<T>(path:string){
  const [state,setState]=useState<{path:string;value?:T;error?:string}>();
  const [retry,refresh]=useState(0);
  useEffect(()=>{
    let active=true;
    api<T>('settings/ai/'+path).then(value=>{if(active)setState({path,value});})
      .catch(e=>{if(active)setState({path,error:e.message});});
    return ()=>{active=false;};
  },[path,retry]);
  return {data:state?.path===path?state.value:undefined,refresh:()=>refresh(retry+1),
    fallback:state?.error?<EmptyState title="记录读取失败" description={state.error} action={<Button onClick={()=>refresh(retry+1)}>重试</Button>}/>:<Skeleton/>};
}

export function Usage({timezone}:{timezone:string}){
  const [days,setDays]=useState(7);
  const [now]=useState(()=>Date.now());
  const start=new Date(dayKey(new Date(now),timezone)+'T00:00Z');
  start.setUTCDate(start.getUTCDate()-days+1);
  const from=localDate(start.toISOString().slice(0,10)+'T00:00',timezone);
  const {data, fallback}=useData<Summary>('usage?from='+encodeURIComponent(from.toISOString()));
  if(!data)return fallback;
  const today=data.rows.filter(r=>r.day===data.today&&r.scene!==testScene);
  const sum=(k:'calls'|'passed'|'duration')=>today.reduce((s,r)=>s+r[k],0);
  const n=sum('calls');
  return <Card>
    <div className="ai-model-line"><Typography variant="heading" as="h2">用量趋势</Typography>
      {[7,30].map(d=><Button key={d} variant={d===days?'primary':'secondary'} onClick={()=>setDays(d)}>近 {d} 天</Button>)}</div>
    <p>本期业务操作 {data.operations} 次 · 今日已结束业务请求 {n} 次 · 成功率 {n?(sum('passed')*100/n).toFixed(1)+'%':'—'} · 平均耗时 {n?Math.round(sum('duration')/n)+' ms':'—'}</p>
    {data.rows.length?<Table caption="分模型及日期统计" headings={['日期','服务商与模型','场景','成功 / 已结束','未结算','已结算预估']}>
      {data.rows.map((r,i)=><tr key={i}><td>{r.day}</td><td>{r.provider}<br/>{r.model}</td><td>{sceneName(r.scene)}</td><td>{r.passed} / {r.calls}</td><td>{r.pending}</td><td>{r.cost} {r.currency}</td></tr>)}
    </Table>:<EmptyState title="暂无调用" description="托管后的使用情况将按原币分列。"/>}
  </Card>;
}

const statusLabels:Record<string,string>={OK:'成功',FAILED:'失败',REVIEW:'待核对',RUNNING:'在途',SETTLED:'已结算',RELEASED:'已释放',RECONCILED:'人工核对',HELD:'预占中'};
const actionLabels:Record<string,string>={PUBLISH:'发布场景',BUDGET:'调整预算',RECONCILE:'人工核对',PAUSE:'暂停状态',THRESHOLD:'达到阈值'};
export function Records({m,send,restore}:{m:Management;send:Send;restore:(d:{scenes:AiRoute[];providers:Management['providers']})=>void}){
  const [mode,setMode]=useState<'calls'|'audit'>('calls'),[filters,setFilters]=useState<Record<string,string>>({});
  const [cursor,setCursor]=useState('');
  const query=new URLSearchParams();
  for(const [k,v] of Object.entries(filters))if(v)query.set(k,['to','from'].includes(k)?localDate(v+'T00:00',m.timezone).toISOString():v);
  if(cursor)query.set('cursor',cursor);
  const {data,refresh,fallback}=useData<Calls|Audits>(mode+'?'+query.toString());
  const set=(k:string,v:string)=>{setCursor('');setFilters({...filters,[k]:v});};
  return <Card>
    <div className="ai-model-line">
      <Button variant={mode==='calls'?'primary':'ghost'} onClick={()=>{setCursor('');setMode('calls');}}>调用记录</Button>
      <Button variant={mode==='audit'?'primary':'ghost'} onClick={()=>{setCursor('');setMode('audit');}}>变更记录</Button>
      <Button onClick={refresh}>刷新记录</Button>
    </div>
    <div className="ai-model-line">
      <label>开始<Input type="date" onChange={e=>set('from',e.target.value)}/></label>
      <label>结束（不含）<Input type="date" onChange={e=>set('to',e.target.value)}/></label>
      {mode==='calls'&&<>
        <select aria-label="按服务商筛选" value={filters.provider||''} onChange={e=>set('provider',e.target.value)}><option value="">全部服务商</option><option value="openai">OpenAI</option><option value="deepseek">DeepSeek</option></select>
        <select aria-label="按场景筛选" value={filters.scene||''} onChange={e=>set('scene',e.target.value)}><option value="">全部场景</option>{[...sceneIds,testScene].map(id=><option key={id} value={id}>{sceneName(id)}</option>)}</select>
        <select aria-label="按模型筛选" value={filters.model||''} onChange={e=>set('model',e.target.value)}><option value="">全部模型</option>{modelIds.map(id=><option key={id}>{id}</option>)}</select>
        <select aria-label="按状态筛选" value={filters.status||''} onChange={e=>set('status',e.target.value)}><option value="">全部状态</option>{['OK','FAILED','RUNNING','REVIEW'].map(k=><option key={k} value={k}>{statusLabels[k]}</option>)}</select>
      </>}
    </div>
    {!data?fallback:!data.rows.length?<EmptyState title="暂无匹配记录" description="换个时间范围或筛选条件查看。"/>:
      mode==='calls'?(data as Calls).rows.map(row=><article className="ai-model-record" key={row.id}>
        <div className="ai-model-line"><strong>{sceneName(row.scene)}</strong>
          <Badge tone={row.status==='OK'?'green':'warning'}>{statusLabels[row.status]} · {statusLabels[row.settlement]}</Badge>
          <span>{row.provider} · {row.actualModel??row.model} · {row.effort}</span><span>{row.cost??'—'} {row.currency}</span></div>
        <p>{new Date(row.createdAt).toLocaleString('zh-CN',{timeZone:m.timezone})} · {row.request??row.id.slice(-10)} · {row.durationMs??'—'} ms · {row.step} · 版本 {row.configVersion} · {row.error?(explainAiError(row.error) ? row.error+' · '+explainAiError(row.error) : '请核对该次调用记录'):'无异常'}</p>
        <p>输入 {row.usage?.input??'—'} · 输出 {row.usage?.output??'—'} · 缓存读 {row.usage?.read??'—'} · 写 30 分钟 {row.usage?.write30m??'—'} · 写 12 小时 {row.usage?.write12h??'—'} · 推理 {row.usage?.reasoning??'—'}{row.usage?.conservative?' · 保守估算':''}</p>
        {row.settlement==='REVIEW'&&<details><summary>核对预占 {row.reserved} {row.currency}</summary>
          <form className="ai-model-line" onSubmit={async e=>{
            e.preventDefault();
            if(!window.confirm('请确认已与厂商账单核对。提交后不能再次结算。'))return;
            await send('/reconcile','POST',{callId:row.id,expectedState:'REVIEW',...Object.fromEntries(new FormData(e.currentTarget))});refresh();
          }}>
            <Input aria-label="原币实付金额" name="amount" required placeholder="原币实付金额"/>
            <Input aria-label="依据编号" name="reference" required maxLength={80} placeholder="依据编号"/>
            <Input aria-label="原因" name="reason" required maxLength={200} placeholder="原因，不填密钥或客户信息"/>
            <Button type="submit">确认核对</Button>
          </form></details>}
      </article>):(data as Audits).rows.map(row=>{
        const before=(row.detail as {before?:{scenes:AiRoute[];providers:Management['providers']}}).before;
        return <article className="ai-model-record" key={row.id}><div className="ai-model-line">
          <strong>{actionLabels[row.action]}</strong><span>版本 {row.version} · {row.actorId} · {new Date(row.createdAt).toLocaleString('zh-CN',{timeZone:m.timezone})}</span>
          {row.action==='PUBLISH'&&before?.scenes&&<Button onClick={()=>restore({scenes:before.scenes,providers:before.providers})}>载入变更前场景</Button>}</div>
          <details><summary>查看变更依据</summary><pre>{JSON.stringify(row.detail,null,2)}</pre></details></article>;
      })}
    <div className="ai-model-line">{cursor&&<Button onClick={()=>setCursor('')}>返回第一页</Button>}
      {data?.nextCursor&&<Button onClick={()=>setCursor(data.nextCursor!)}>下一页</Button>}</div>
  </Card>;
}
