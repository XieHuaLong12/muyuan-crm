'use client';

import { useCallback,useEffect,useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, CirclePause, Clock, Play, RefreshCw, Settings2, Wallet } from 'lucide-react';
import { api } from '@/lib/client';
import { explainAiError } from '@/lib/ai-errors';
import { dayKey,localDate } from '@/lib/time';
import { Button,Badge,Card,EmptyState,Header,Input,Skeleton,Typography } from '@/components/ui/bos';
import { models,modelIds,sceneInfo,sceneName,providers,type AiRoute,type Model,type Provider } from '@/lib/ai-scenes';
import type { Management } from '@/services/ai/admin-service';
import { requestId } from '../messages/types';
import { Records,Usage } from './model-records';

const tabs=['服务商','场景与模型','用量与预算','调用与变更记录'];
const names={openai:'OpenAI',deepseek:'DeepSeek'};
const strength={none:'关闭推理',low:'低',medium:'中',high:'高',xhigh:'更高',max:'最高'};
type Draft=Pick<Management,'providers'|'scenes'>;
type Connection=Management['connections'][number];
type Send=(path:string,method:string,input:unknown)=>Promise<void>;
const current=(m:Management):Draft=>({providers:m.providers,scenes:m.scenes});
const routes=(provider:Provider)=>modelIds.filter(id=>models[id].provider===provider);
function choose(model:Model):Pick<AiRoute,'model'|'provider'|'effort'>{return {model,provider:models[model].provider,effort:models[model].efforts[0]};}
function Selector({row,onChange}:{row:Pick<AiRoute,'model'|'provider'|'effort'>;onChange:(patch:Partial<AiRoute>)=>void}){
  return <div className="ai-model-pair">
    <select aria-label="模型" value={row.model} onChange={e=>onChange(choose(e.target.value as Model))}>{routes(row.provider).map(id=><option key={id}>{id}</option>)}</select>
    <select aria-label="推理强度" value={row.effort} onChange={e=>onChange({effort:e.target.value as AiRoute['effort']})}>
      {models[row.model].efforts.map(e=><option key={e} value={e}>{strength[e]} · {e}</option>)}
    </select>
  </div>;
}

function ProviderCard({connection:c,draft,translation,toggle,send,blocked}:{connection:Connection;draft:Draft;translation?:AiRoute;toggle:()=>void;send:Send;blocked:boolean}){
  const active=draft.scenes.filter(r=>r.provider===c.provider&&r.enabled);
  const [test,setTest]=useState(()=>choose(routes(c.provider)[0]));
  const [checked,setChecked]=useState(false);
  const last=c.last;
  const detail=last?.error==='PROVIDER'?'该记录未保存具体的上游错误，无法据此确认原因。':explainAiError(last?.error);
  const applicable=last&&last.model===test.model&&last.effort===test.effort&&last.current;
  const verified=applicable&&last.status==='OK';
  return <Card className="ai-model-provider">
    <div className="ai-model-line"><Typography as="h2" variant="heading">{names[c.provider]}</Typography>
      <Badge tone={verified&&c.configured&&c.validEndpoint?'green':'warning'}>{!c.validEndpoint?'非官方端点':!c.configured?'未配置密钥':verified?'所选组合测试通过':'已配置密钥'}</Badge></div>
    <label><input type="checkbox" checked={draft.providers[c.provider]} onChange={toggle}/> 允许此服务商处理已启用场景</label>
    <p>{!c.configured&&<>请在服务器配置 {c.provider.toUpperCase()}_API_KEY。 </>}关联 {active.length} 个场景{active.length?' · '+active.map(r=>sceneName(r.scene)).join('、'):''}</p>
    <div className="ai-model-rule"/>
    <Typography as="h3">连通性测试</Typography>
    <Selector row={test} onChange={v=>setTest({...test,...v})}/>
    {translation&&<p>已发布的入站翻译备用模型为 {translation.model} / {translation.effort}。
      {(translation.effort!==test.effort||translation.model!==test.model)&&'与上方测试组合不同。'}</p>}
    <p>仅发送合成样例，可能产生少量费用。测试结果不会改变业务路由。</p>
    <div className="ai-model-line"><Button onClick={()=>setChecked(true)}>检查配置</Button>
      <Button disabled={blocked||!c.configured||!c.validEndpoint||!c.active||c.budget?.paused||Number(c.budget?.available)<=0}
        onClick={()=>{if(window.confirm('发送一次测试请求，可能产生少量费用。确认继续？'))void send('/test','POST',{...test,operationId:requestId()});}}>发送测试请求</Button></div>
    {(checked||!c.active||c.budget?.paused)&&<p role="status">{!c.configured?'请配置密钥':!c.validEndpoint?'请检查官方端点':!c.active?'请先在用量与预算中设置有效账期':c.budget?.paused?'当前预算已暂停':Number(c.budget?.available)<=0?'当前预算不足':'已检查本地配置，未验证服务商认证或模型访问权限。'}</p>}
    <div className="ai-model-line"><Clock size={18} aria-hidden/><p>{last?
      (applicable?(last.status==='OK'?'测试通过':last.status==='RUNNING'?'测试中':'测试失败'):'历史测试 · 当前组合未验证')+' · '+last.model+' / '+last.effort+' · '+new Date(last.createdAt).toLocaleString()+' · '+(last.durationMs??'—')+' ms':'尚未实测'}</p></div>
    {last?.status==='FAILED'&&<div className="ai-test-failure" role="status">
      <strong>{applicable?'上次测试失败':'上次测试记录'}{detail&&last.error&&last.error!=='PROVIDER'?' · '+last.error:''}</strong>
      <p>{detail??'未记录具体原因，请查看调用记录。'}</p>
      {last.settlement==='REVIEW'&&<p>费用待核对，预占不代表已扣费。请先核对服务商用量，避免反复测试。</p>}
    </div>}
  </Card>;
}

function BudgetCard({c,m,send,blocked}:{c:Connection;m:Management;send:Send;blocked:boolean}){
  const old=c.budget&&Date.parse(c.budget.endAt)>Date.now()?c.budget:null;
  const [currency,setCurrency]=useState(old?.currency??(c.provider==='openai'?'USD':'CNY'));
  const [value,setValue]=useState(old?.limit??'');
  const [start,setStart]=useState(dayKey(old?.startAt??new Date(),m.timezone));
  const [end,setEnd]=useState(dayKey(old?.endAt??new Date(Date.now()+30*86400000),m.timezone));
  const [monthly,setMonthly]=useState(!!old?.monthlyDay);
  const [paused,setPaused]=useState(old?.paused??false);
  const [y,month,d]=start.split('-').map(Number);
  const anchor=old?.monthlyDay??d;
  const next=monthly&&start?new Date(Date.UTC(y,month,Math.min(anchor,new Date(Date.UTC(y,month+1,0)).getUTCDate()))).toISOString().slice(0,10):end;
  const data={provider:c.provider,currency,limit:value,paused,monthlyDay:monthly?anchor:null};
  return <Card className="ai-model-provider">
    <div className="ai-model-line"><Wallet size={18}/><Typography variant="heading" as="h2">{names[c.provider]}</Typography>
      <Badge tone={!c.active||old?.paused?'warning':'green'}>{!c.active?'无有效账期':old?.paused?'暂停中':'当前账期'}</Badge></div>
    <div className="ai-model-line">{[['已结算',old?.spent],['预占',old?.held],['其中待核对',old?c.review:null],['可用',old?.available]].map(([name,val])=>
      <div key={name}><p>{name}</p><strong>{val??'—'}</strong></div>)}</div>
    {old&&old.threshold>0&&<p role="status">本期已达到 {old.threshold}% 警戒线。</p>}
    <label>预算上限（原币）<Input type="text" inputMode="decimal" value={value} onChange={e=>setValue(e.target.value)} placeholder="未设置"/></label>
    <label>计费币种<select disabled={!!old||c.provider==='openai'} value={currency} onChange={e=>setCurrency(e.target.value)}><option>USD</option><option>CNY</option></select></label>
    <div className="ai-model-pair">
      <label>开始（含）<Input disabled={!!old} type="date" value={start} onChange={e=>setStart(e.target.value)}/></label>
      <label>结束（不含）<Input disabled={!!old||monthly} type="date" value={next} onChange={e=>setEnd(e.target.value)}/></label>
    </div>
    <label><input type="checkbox" disabled={!!old&&!old.monthlyDay} checked={monthly} onChange={e=>setMonthly(e.target.checked)}/> 每月 {anchor||'—'} 日续期，短月按月末</label>
    <label><input type="checkbox" checked={paused} onChange={e=>setPaused(e.target.checked)}/> 暂停此预算</label>
    <Button variant="primary" disabled={blocked||!value||!start||!next} onClick={()=>void send('/budget','PUT',{...data,expectedVersion:m.version,
      startAt:old?.startAt??localDate(start+'T00:00',m.timezone).toISOString(),endAt:old?.endAt??localDate(next+'T00:00',m.timezone).toISOString()})}>保存 {names[c.provider]} 预算</Button>
  </Card>;
}

export function ModelManager(){
  const [m,setM]=useState<Management>();
  const [draft,setDraft]=useState<Draft>();
  const [tab,setTab]=useState(0),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[note,setNote]=useState('');
  const reload=useCallback(async(reset=true)=>{
    setError('');
    try{
      const data=await api<Management>('settings/ai');
      setM(data);if(reset)setDraft(current(data));
    }catch(e){setError((e as Error).message);}
  },[]);
  useEffect(()=>{void reload();},[reload]);
  const send:Send=async(path,method,input)=>{
    if(busy)return;
    setBusy(true);setError('');setNote('');
    try{
      await api('settings/ai'+path,method,input);
      await reload(path==='');
      setNote(path==='/test'?'测试已完成':'变更已保存');
    }catch(e){
      if(path==='/test')await reload(false);
      setError((e as Error).message);
    }finally{setBusy(false);}
  };
  if(!m||!draft)return error?<EmptyState title="无法读取配置" description={error} action={<Button onClick={()=>void reload()}>重试</Button>}/>:<Skeleton/>;
  const dirty=JSON.stringify(draft)!==JSON.stringify(current(m));
  const patch=(index:number,item:Partial<AiRoute>)=>setDraft({...draft,scenes:draft.scenes.map((r,i)=>i===index?{...r,...item}:r)});
  const affected=draft.scenes.filter(r=>r.enabled&&(!m.managed||!m.scenes.some(s=>s.scene===r.scene&&s.enabled&&s.provider===r.provider)));
  const changed=dirty||!m.managed;
  return <div className="ai-model">
    <Header title="AI 模型管理" eyebrow="公司设置" description={'配置模型与原币预算，查看每次调用和变更。公司时区 '+m.timezone}
      actions={<><Button aria-label="刷新并比对" disabled={busy} onClick={()=>void reload(!dirty)}><RefreshCw size={18}/>刷新</Button>
        <Button disabled={busy||m.stopped} onClick={()=>void send('/pause','PUT',{paused:!m.paused,expectedVersion:m.version})}>
          {m.paused?<Play size={18}/>:<CirclePause size={18}/>}{m.paused?'恢复推理':'暂停全部推理'}</Button></>}/>
    <div className="ai-model-line"><Badge tone={m.stopped||m.paused?'warning':'green'}>{m.stopped?'服务器紧急暂停':m.paused?'已暂停':m.managed?'托管中':'兼容模式'}</Badge>
      <p>版本 {m.version} · {m.managed?'已发布配置对下一次新请求生效。':'原 DeepSeek 流量仍按旧配置运行，暂不纳入此预算。'}</p>
      {m.unknownModel&&<p>旧模型待核验，首次发布前请重新指定。</p>}</div>
    <nav aria-label="AI 设置页签" className="ai-model-tabs">{tabs.map((t,i)=><Button key={t} variant={i===tab?'primary':'ghost'} aria-current={i===tab?'page':undefined} onClick={()=>{setTab(i);setNote('');setError('');}}>{t}</Button>)}</nav>
    {error&&<div className="bos-sales-error" role="alert">{error}</div>}{note&&<p role="status">{note}</p>}
    {tab<2&&<Card className="ai-model-summary">
      <div className="ai-model-line"><Settings2 size={18}/><strong>{draft.scenes.filter(s=>s.enabled).length} / {draft.scenes.length} 个场景启用</strong>
        <Button disabled={!dirty||busy} onClick={()=>setDraft(current(m))}>撤销未保存修改</Button>
        <Button variant="primary" disabled={!changed||busy} onClick={()=>void send('','PUT',{...draft,expectedVersion:m.version,paused:m.paused,publish:true})}>
          <Check size={18}/>保存并生效</Button></div>
      {!!affected.length&&<details><summary>发布后将按以下范围传递业务数据并产生费用</summary>{affected.map(r=><p key={r.scene}>{sceneName(r.scene)} · {sceneInfo[r.scene][1]} → {names[r.provider]}</p>)}</details>}
      {dirty&&<details><summary>与已发布配置比对</summary>{draft.scenes.map(r=>{
        const prev=m.scenes.find(a=>a.scene===r.scene)!;
        return JSON.stringify(prev)!==JSON.stringify(r)&&<p key={r.scene}>{sceneName(r.scene)} · {prev.enabled?prev.model+' / '+prev.effort:'关闭'} → {r.enabled?r.model+' / '+r.effort:'关闭'}</p>;
      })}</details>}
    </Card>}
    {tab===0&&<div className="ai-model-grid">{m.connections.map(c=><ProviderCard key={c.provider} connection={c} draft={draft}
      translation={m.managed&&m.providers[c.provider]?m.scenes.find(r=>r.scene==='translate_in'&&r.provider===c.provider&&r.enabled):undefined}
      toggle={()=>setDraft({...draft,providers:{...draft.providers,[c.provider]:!draft.providers[c.provider]}})} send={send} blocked={busy||m.stopped||m.paused}/>)}</div>}
    {tab===1&&<Card className="ai-model-scenes">
      <div className="ai-model-scene ai-model-columns" aria-hidden="true">
        <span>场景与触发位置</span><span>服务商</span><span className="ai-model-pair"><span>模型</span><span>推理强度</span></span>
        <span>状态</span><span>参数</span>
      </div>
      {draft.scenes.map((r,i)=>{
        const c=m.connections.find(c=>c.provider===r.provider)!;
        const state=!r.enabled?'停用':!draft.providers[r.provider]?'服务商已关闭':!c.configured?'缺少密钥':!c.validEndpoint?'端点无效':!c.active||c.budget?.paused||Number(c.budget?.available)<=0?'缺少可用预算':m.stopped||m.paused?'暂停':m.managed&&m.state[r.scene]?'可用':'待发布';
        return <section key={r.scene} className="ai-model-scene" aria-label={sceneName(r.scene)}>
          <div><label><input type="checkbox" checked={r.enabled} onChange={e=>patch(i,{enabled:e.target.checked})}/>{sceneName(r.scene)}</label>
            <p>{sceneInfo[r.scene][1]}</p></div>
          <select aria-label="服务商" value={r.provider} onChange={e=>patch(i,choose(routes(e.target.value as Provider)[0]))}>{providers.map(p=><option key={p} value={p}>{names[p]}</option>)}</select>
          <Selector row={r} onChange={v=>patch(i,v)}/>
          <div><Badge tone={state==='可用'?'green':state==='停用'?'neutral':'warning'}>{state}</Badge></div>
          <details><summary>高级 <ChevronDown size={14}/></summary>
            <label>输出上限<Input type="number" min={64} max={8192} value={r.maxOutputTokens} onChange={e=>patch(i,{maxOutputTokens:Number(e.target.value)})}/></label>
            <label>超时毫秒<Input type="number" min={1000} max={sceneInfo[r.scene][2]} value={r.timeoutMs} onChange={e=>patch(i,{timeoutMs:Number(e.target.value)})}/></label>
          </details>
        </section>;
      })}
    </Card>}
    {tab===2&&<>
      <p>上限按服务商和账期分别计算，禁止跨币种抵扣。此处为 CRM 预估，厂商余额、自动充值和其他应用产生的费用请到厂商核对。</p>
      <div className="ai-model-grid">{m.connections.map(c=><BudgetCard key={c.provider+m.version} c={c} m={m} send={send} blocked={busy}/>)}</div>
      <div className="ai-model-line"><p>费率版本 {m.priceVersion}</p>{Object.entries(m.priceSources).map(([k,v])=><a key={k} href={v} target="_blank" rel="noreferrer">{k==='openai'?'OpenAI':k==='deepseek'?'DeepSeek 美元':'DeepSeek 人民币'} <ArrowUpRight size={14}/></a>)}</div>
      <Usage timezone={m.timezone} key={m.version}/>
    </>}
    {tab===3&&<Records m={m} send={send} restore={v=>{setDraft(v);setTab(1);setNote('已加载历史场景供比对，尚未生效。预算与暂停状态保持当前值。');}}/>}
  </div>;
}
