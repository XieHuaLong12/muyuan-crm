'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { formatInTimeZone } from 'date-fns-tz';
import { ArrowRight, Check, History, NotebookPen, Pencil, Plus, Undo2, X } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Input, Skeleton, Typography } from '@/components/ui/bos';
import { actionLabels, fieldLabels, priorityLabels, statusLabels, taskLabels,
  type ActionInput, type ActionRequest, type ActionView, type Values } from '@/lib/assistant-actions';
import { followTypes, purchases, stages } from '@/lib/constants';
import { dayKey,localDate } from '@/lib/time';
import './actions.css';

type Tool=ActionInput['tool'];
type Props={
  threadId:string; timezone:string; admin:boolean; onChanged?:()=>void;
  customerIds?:string[]; taskIds?:string[]; previewId?:string; selectionRef?:string;
  artifactId?:string; nodeId?:string; revision?:number; initialTool?:string; initialTitle?:string;
};
type Log={id:string;category:string;content:string;occurredAt:string;customerId:string|null};
type Summary={id:string;threadId:string;threadTitle?:string;tools:Tool[];createdAt:string;status:string;count:number;failed:number;syncPending:boolean;inverseOf?:string};
const stamp=(v:string,tz:string)=>formatInTimeZone(v,tz,'yyyy-MM-dd HH:mm');
const controlTime=(v:string,tz:string)=>formatInTimeZone(v,tz,"yyyy-MM-dd'T'HH:mm");
const errorText=(e:unknown)=>e instanceof Error?e.message:'操作未完成，请稍后重试';
class RequestError extends Error{
  constructor(message:string,readonly status:number){super(message);}
}
async function request<T>(path:string,body?:unknown,signal?:AbortSignal):Promise<T>{
  const response=await fetch('/api/'+path,{cache:'no-store',signal,...(body===undefined?{}:{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  })});
  const envelope=await response.json();
  if(!envelope.success) throw new RequestError(envelope.error||'加载失败，请稍后重试',response.status);
  return envelope.data;
}
const displayMap:Record<string,Record<string,string>>={type:followTypes,priority:priorityLabels,purchaseType:purchases,stage:stages,status:taskLabels};
const dates=['dueDate','remindAt','nextFollowUpAt','followUpAt','occurredAt'];
function show(key:string,value:Values[string]|undefined,tz:string){
  if(value===null||value===''||value===undefined) return '—';
  if(dates.includes(key)) return stamp(String(value),tz);
  if(typeof value==='boolean') return value?'是':'否';
  return displayMap[key]?.[String(value)]??String(value);
}

function starting(tool:Tool,tz:string,title?:string,taskIds?:string[]):ActionInput{
  const tomorrow=new Date(dayKey(new Date(),tz)+'T12:00Z');
  tomorrow.setUTCDate(tomorrow.getUTCDate()+1);
  const dueDate=localDate(tomorrow.toISOString().slice(0,10)+'T10:30',tz).toISOString();
  switch(tool){
    case 'update_customer': return {tool,fields:{}};
    case 'update_customer_stage': return {tool,stage:'CONTACTED'};
    case 'add_customer_tags': return {tool,tagName:''};
    case 'create_task': return {tool,title:title??'',dueDate,reminderMinutes:30,priority:'MEDIUM'};
    case 'update_task': return {tool,taskIds:taskIds??[]};
    case 'add_work_log': return {tool,content:'',occurredAt:new Date().toISOString()};
    case 'add_followup': return {tool,type:'PHONE',followUpAt:new Date().toISOString(),content:''};
    case 'save_review_draft': return {tool};
  }
}
function TaskSelector({initial}:{initial:string[]}) {
  const [state,setState]=useState<{tasks:{id:string;title:string;source:string;automationKey:string|null}[];nextCursor:string|null}>();
  const [error,setError]=useState('');
  useEffect(()=>{
    const ctrl=new AbortController();
    request<NonNullable<typeof state>>('tasks?status=OPEN',undefined,ctrl.signal).then(setState).catch(e=>{if(!ctrl.signal.aborted)setError(errorText(e));});
    return ()=>ctrl.abort();
  },[]);
  if(error) return <p className="bos-cost-error" role="alert">{error}</p>;
  if(!state) return <Skeleton/>;
  const tasks=state.tasks.filter(t=>t.source==='MANUAL'&&!t.automationKey);
  const missing=initial.filter(id=>!tasks.find(t=>t.id===id));
  async function more(){
    try {
      const next=await request<NonNullable<typeof state>>('tasks?status=OPEN&cursor='+encodeURIComponent(state!.nextCursor!));
      setState({tasks:[...state!.tasks,...next.tasks],nextCursor:next.nextCursor});
    }catch(e){setError(errorText(e));}
  }
  return <div className="aa-choices">{!tasks.length&&!missing.length&&<p>本页没有未完成的手工任务</p>}
    {tasks.map(t=><label key={t.id}><input type="checkbox" name="taskIds" value={t.id} defaultChecked={initial.includes(t.id)}/>{t.title}</label>)}
    {missing.map(id=><label key={id}><input type="checkbox" name="taskIds" value={id} defaultChecked/><Link href={'/tasks?view=ALL&taskId='+encodeURIComponent(id)}>查看已选任务</Link></label>)}
    {state.nextCursor&&<Button onClick={more}>更多任务</Button>}
  </div>;
}
function Editor({action:a,tz}:{action:ActionInput;tz:string}){
  const fields:Values=a.tool==='update_customer'?{...a.fields}:Object.fromEntries(Object.entries(a).filter(([,v])=>['number','string'].includes(typeof v)));
  function field(key:string,kind:'input'|'text'|'select'|'time'|'number'='input',required=false,options?:Record<string,string>,placeholder?:string) {
    const value=fields[key]??(a.tool==='create_task'&&key==='priority'?'MEDIUM':a.tool==='create_task'&&key==='reminderMinutes'?30:'');
    return <label key={key}>{fieldLabels[key]}
      {kind==='select'?<select className="bos-input" name={key} defaultValue={String(value)} required={required}>
        {!required&&<option value="">不变</option>}
        {Object.entries(options??{}).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select>:kind==='text'?<textarea className="bos-input" rows={3} name={key} defaultValue={String(value)} required={required} placeholder={placeholder}/>:
      <Input name={key} type={kind==='number'?'number':kind==='time'?'datetime-local':'text'} min={kind==='number'?0:undefined}
        defaultValue={kind==='time'&&value?controlTime(String(value),tz):String(value)} required={required} placeholder={placeholder}/>}
    </label>;
  }
  switch(a.tool){
    case 'update_customer':return <>
      {field('quantity','number')}{field('purchaseType','select',false,purchases)}
      {['purchaseTimeline','productInterest','productModel','language','country','city'].map(k=>field(k))}
      {field('appendNotes','text',false,undefined,'保留原备注，并在末尾追加')}
    </>;
    case 'update_customer_stage':return <>{field('stage','select',true,Object.fromEntries(Object.entries(stages).filter(([k])=>k!=='WON')))}{field('reason')}</>;
    case 'add_customer_tags':return field('tagName','input',true);
    case 'add_followup':return <>
      {field('type','select',true,followTypes)}{field('followUpAt','time',true)}{field('content','text',true)}{field('nextFollowUpAt','time')}
    </>;
    case 'create_task':case 'update_task':return <>
      {a.tool==='update_task'&&<><TaskSelector initial={a.taskIds}/>{field('status','select',false,taskLabels)}</>}
      {field('title','input',a.tool==='create_task')}{field('priority','select',a.tool==='create_task',priorityLabels)}
      {field('dueDate','time',a.tool==='create_task')}{field('reminderMinutes','number',a.tool==='create_task')}
      {a.tool==='create_task'&&<label className="aa-check"><input type="checkbox" name="personal" defaultChecked={a.personal}/>合并为一条本人独立任务</label>}
    </>;
    case 'add_work_log':return <>
      {field('category','input',false,undefined,'工作记录')}{field('occurredAt','time',true)}{field('content','text',true)}
    </>;
    case 'save_review_draft':return <>{field('wins','text')}{field('problems','text')}{field('improvement','text')}</>;
  }
}

function extract(form:HTMLFieldSetElement,a:ActionInput,tz:string){
  const values:Record<string,unknown>={};
  for(const el of Array.from(form.elements)){
    if(!(el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement||el instanceof HTMLSelectElement)||!el.name||!el.value.trim()) continue;
    if(el instanceof HTMLInputElement&&el.type==='checkbox'){
      if(!el.checked) continue;
      if(el.name==='taskIds') values.taskIds=[...((values.taskIds??[]) as string[]),el.value];
      else values[el.name]=true;
    }else if(el.type==='datetime-local'){
      const defaultStamp=(a as unknown as Record<string,string>)[el.name];
      const iso=localDate(el.value,tz).toISOString();
      if(controlTime(iso,tz)!==el.value) throw new Error('该时间在公司时区无效');
      values[el.name]=defaultStamp&&controlTime(defaultStamp,tz)===el.value?defaultStamp:iso;
    }else values[el.name]=el.type==='number'?Number(el.value):el.value.trim();
  }
  if(a.tool==='update_customer') return {tool:a.tool,fields:values};
  if(a.tool==='add_work_log'&&a.logId) values.logId=a.logId;
  return {tool:a.tool,...values};
}
function ProposalForm({draft,tz,onPreview,previous,onCancel}:{draft:ActionRequest;tz:string;onPreview:(data:ActionView)=>void;previous?:ActionView;onCancel?:()=>void}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault(); if(busy)return;
    setBusy(true);setError('');
    try {
      const form=event.currentTarget;
      const actions=draft.actions.flatMap((action,index)=>{
        const fieldset=form.querySelector<HTMLFieldSetElement>(`fieldset[data-entry="${index}"]`)!;
        return fieldset.querySelector<HTMLInputElement>('[data-enable]')?.checked===false?[]:[extract(fieldset,action,tz)];
      });
      const ids=previous&&draft.customerIds?.length?new FormData(form).getAll('customer').map(String):draft.customerIds;
      const data=await request<ActionView>(previous?'assistant/previews/'+previous.id+'/revise':'assistant/previews',{...draft,customerIds:ids,actions});
      onPreview(data);
    }catch(e){setError(errorText(e));}finally{setBusy(false);}
  }
  return <form onSubmit={create} className="aa-stack">
    <Typography variant="caption">{tz} · 空白字段保留原值，所有变更都需要预览确认。</Typography>
    {previous&&!!draft.customerIds?.length&&<div className="aa-choices">
      {draft.customerIds.map((id,i)=><label key={id}><input type="checkbox" defaultChecked name="customer" value={id}/>
        {previous.rows.find(r=>r.customerId===id)?.label??'已选客户 '+(i+1)}</label>)}
    </div>}
    {draft.actions.map((a,index)=><fieldset key={a.tool} data-entry={index}>
      <legend>{draft.actions.length>1?<label className="aa-check"><input type="checkbox" data-enable defaultChecked
        onChange={e=>{const container=e.currentTarget.closest('fieldset');if(container)container.disabled=!e.currentTarget.checked;}}/>{actionLabels[a.tool]}</label>:actionLabels[a.tool]}</legend>
      <Editor action={a} tz={tz}/>
    </fieldset>)}
    {error&&<p role="alert" className="bos-cost-error">{error}</p>}
    <div className="aa-row"><Button variant="primary" type="submit" disabled={busy}>{busy?'核对中…':previous?'重新预览':'生成预览'}</Button>
      {onCancel&&<Button onClick={onCancel} disabled={busy}>放弃编辑</Button>}</div>
  </form>;
}

type PreviewProps={previewId:string;historical?:boolean;onChanged?:()=>void;initial?:ActionView};
export function PreviewCard(props:PreviewProps){
  return <LivePreview key={props.previewId} {...props}/>;
}
function LivePreview({previewId,initial,onChanged,historical}:PreviewProps){
  const router=useRouter();
  const [current,setCurrent]=useState(initial?.id===previewId?initial:undefined);
  const [busy,setBusy]=useState(false),[edit,setEdit]=useState(false),[error,setError]=useState('');
  const [reload,setReload]=useState(0),[conflictId,setConflictId]=useState('');
  const [selected,setSelected]=useState<string[]>([]);
  const generation=useRef(0),submitting=useRef(false);
  const id=current?.id??previewId;
  const running=current?.status==='RUNNING';
  useEffect(()=>{
    let mounted=true;
    const ctrl=new AbortController();
    function load(){
      if(document.hidden||submitting.current) return;
      const seq=++generation.current;
      request<ActionView>((historical?'assistant/actions/':'assistant/previews/')+encodeURIComponent(id),undefined,ctrl.signal).then(v=>{
        if(!mounted||seq!==generation.current) return;
        setCurrent(v);setError('');
      }).catch(e=>{if(mounted&&seq===generation.current){setCurrent(undefined);setError(errorText(e));}});
    }
    load();
    const timer=running?window.setInterval(load,2500):undefined;
    document.addEventListener('visibilitychange',load);
    return ()=>{mounted=false;ctrl.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',load);};
  },[id,running,reload,historical]);
  const pending=current?.status==='PREVIEW';
  const [clock,setClock]=useState(0);
  useEffect(()=>{
    if(!pending) return;
    setClock(Date.now());
    const timer=window.setInterval(()=>setClock(Date.now()),10000);
    return ()=>window.clearInterval(timer);
  },[pending]);
  async function submit(op:string,body:unknown={}){
    if(submitting.current||!current) return;
    submitting.current=true;generation.current++;
    setBusy(true);setError('');
    try{
      const result=await request<ActionView>(`assistant/${['cancel','confirm'].includes(op)?'previews':'actions'}/${id}/${op}`,body);
      setCurrent(result);setSelected([]);
      if(['confirm','resume'].includes(op)){onChanged?.();router.refresh();}
    }catch(e){
      if(op==='confirm'&&e instanceof RequestError&&e.status===409)setConflictId(id);
      if(e instanceof RequestError&&[403,404].includes(e.status)) setCurrent(undefined);
      setError(errorText(e));
    }finally{submitting.current=false;setBusy(false);}
  }
  if(!current)return error?<div className="aa-stack"><p role="alert">{error}</p><Button onClick={()=>setReload(n=>n+1)}>重新加载</Button></div>:<Skeleton/>;
  const expired=current.status==='EXPIRED'||(pending&&clock>Date.parse(current.expiresAt));
  const effective=current.rows.filter(r=>r.status!=='SKIPPED');
  const skipped=current.rows.length-effective.length;
  const revocable=current.rows.filter(r=>r.reversible&&r.status==='SUCCEEDED');
  const canRetry=current.rows.some(r=>r.status==='FAILED'||r.status==='CONFLICT');
  const targets=selected.length?revocable.filter(r=>selected.includes(r.id)):revocable;
  const tools=[...new Set(targets.map(r=>r.tool))];
  const failed=current.rows.filter(r=>r.status==='FAILED'||r.status==='CONFLICT').length;
  const tags=current.rows.filter(r=>r.tool==='add_customer_tags');
  const conflict=pending&&conflictId===current.id;
  const ready=pending&&!expired&&!conflict;
  return <Card className="aa-stack aa-proposal" aria-label={current.inverseOf?'撤销预览':'变更预览'}>
    <div className="aa-row"><Typography as="h3">{pending?(current.inverseOf?'撤销操作':'核对变更'):'执行记录'}</Typography>
      <Badge tone={ready||current.status==='SUCCEEDED'?'green':'warning'}>{expired?'已过期':conflict?'记录已变动':statusLabels[current.status]}</Badge></div>
    <Typography variant="caption">{current.actor} · {ready?'截至 '+stamp(current.expiresAt,current.timezone)+' 可确认':stamp(current.createdAt,current.timezone)} · {current.timezone}</Typography>
    {edit&&current.input?<ProposalForm tz={current.timezone} draft={current.input} previous={current} onPreview={v=>{setCurrent(v);setEdit(false);}} onCancel={()=>setEdit(false)}/>:<>
      <div className="aa-row">
        {!current.inverseOf&&tags.length>0&&<Badge>命中 {tags.length} · 已有 {tags.filter(t=>t.status==='SKIPPED').length}</Badge>}
        {[...new Set(current.rows.map(r=>r.tool))].map(tool=><Badge key={tool}>{current.inverseOf?'撤销'+actionLabels[tool]:actionLabels[tool]} {effective.filter(r=>r.tool===tool&&['READY','SUCCEEDED'].includes(r.status)).length}</Badge>)}
        {skipped>0&&<Badge>保留 {skipped}</Badge>}
        {failed>0&&<Badge tone="warning">未完成 {failed}</Badge>}
      </div>
      {!current.inverseOf&&pending&&current.rows.length>1&&<Typography variant="caption">同一客户的操作一起提交，不同客户分别执行。</Typography>}
      {!running&&revocable.length>1&&<Typography variant="caption">{selected.length?'已选 '+targets.length+' 项，将单独生成撤销预览。':'可勾选部分明细撤销。未勾选时按操作类型撤销全部可逆项。'}</Typography>}
      <div className="aa-details" tabIndex={0} role="region" aria-label="逐项变更明细">
        {current.rows.map(r=><div key={r.id} className="aa-item">
          <div className="aa-row">
            {r.customerId?<Link href={'/customers/'+encodeURIComponent(r.customerId)}>{r.label}</Link>:<strong>{r.label}</strong>}
            <span>{current.inverseOf?'撤销'+actionLabels[r.tool]:actionLabels[r.tool]}</span><Badge>{statusLabels[r.status]}</Badge>
            {pending&&r.status==='READY'&&!current.inverseOf&&<Badge>{r.reversible?'可安全核对后撤销':'须在原记录修正'}</Badge>}
            {!running&&revocable.length>1&&r.status==='SUCCEEDED'&&r.reversible&&<label className="aa-check">
              <input type="checkbox" checked={selected.includes(r.id)} disabled={busy}
                onChange={e=>setSelected(e.currentTarget.checked?[...selected,r.id]:selected.filter(v=>v!==r.id))}/>选择撤销
            </label>}
          </div>
          {r.status!=='SKIPPED'&&Object.entries(r.after).map(([key,value])=><div key={key} className="aa-value">
            <span>{fieldLabels[key]??key}</span><div>{Object.hasOwn(r.before,key)&&<><span>{show(key,r.before[key],current.timezone)}</span> <ArrowRight size={13} aria-hidden/> </>}
              <strong>{show(key,value,current.timezone)}</strong></div>
          </div>)}
          {r.taskId&&<Link href={'/tasks?view=ALL&taskId='+encodeURIComponent(r.taskId)}>打开任务 ↗</Link>}
          <Typography variant="caption">{r.error??r.note}</Typography>
          {r.syncPending&&<p role="status">业务已落库，联动待恢复</p>}
        </div>)}
      </div>
      {conflict&&!error&&<p role="status">原方案不能执行，请修改预览核对最新值。</p>}
      {error&&<div role="alert" className="bos-cost-error">{error}<Button variant="ghost" onClick={()=>setReload(n=>n+1)}>查询状态</Button></div>}
      <div className="aa-row aa-footer">
        {ready&&<Button variant="primary" disabled={busy||!effective.length} onClick={()=>submit('confirm',{version:current.version,token:current.token,idempotencyKey:'operate-'+current.id})}>
          <Check size={16} aria-hidden/>{busy?'处理中…':'确认执行'}</Button>}
        {current.input&&(pending||expired)&&<Button disabled={busy} onClick={()=>setEdit(true)}><Pencil size={15} aria-hidden/>修改预览</Button>}
        {(pending||running)&&<Button disabled={busy} variant="ghost" onClick={()=>submit('cancel')}>{running?'停止未执行项':'取消预览'}</Button>}
        {(running||current.rows.some(r=>r.syncPending))&&<Button disabled={busy} onClick={()=>submit('resume')}>{running?'继续已确认操作':'仅恢复联动'}</Button>}
        {canRetry&&!current.inverseOf&&<Button disabled={busy} onClick={()=>submit('retry-preview')}>重新预览未完成项</Button>}
        {!running&&tools.map(tool=><Button key={tool} disabled={busy} onClick={()=>submit('undo-preview',{tool,itemIds:selected.length?targets.filter(r=>r.tool===tool).map(r=>r.id):undefined})}>
          <Undo2 size={16} aria-hidden/>{tool==='add_customer_tags'?'仅撤销标签':'撤销'+actionLabels[tool]}</Button>)}
      </div>
    </>}
  </Card>;
}

type Mode='create'|'history'|'logs';
const tabs=[['create','新操作',Plus],['history','操作历史',History],['logs','工作日志',NotebookPen]] as const;
export function ActionPanel(props:Props){
  const key=[props.threadId,props.previewId,props.selectionRef,props.artifactId,props.nodeId,props.revision,props.customerIds?.join(','),props.taskIds?.join(','),props.initialTool].join(':');
  return <Operations {...props} key={key}/>;
}
function Operations(props:Props) {
  const {threadId,admin,timezone:tz,initialTitle,initialTool,taskIds,selectionRef,customerIds,artifactId,nodeId,revision}=props;
  const [mode,setMode]=useState<Mode>('create');
  const [previewId,setPreviewId]=useState(props.previewId);
  const [tool,setTool]=useState<Tool>(initialTool&&Object.hasOwn(actionLabels,initialTool)?initialTool as Tool:taskIds?.length?'update_task':customerIds?.length||selectionRef?'add_customer_tags':'add_work_log');
  const [paired,setPaired]=useState(false);
  const [initial,setInitial]=useState<ActionView>();
  const [edit,setEdit]=useState<Log>();
  const [q,setQ]=useState(''),[date,setDate]=useState('');
  const [logs,setLogs]=useState<Log[]>([]),[history,setHistory]=useState<Summary[]>([]);
  const [next,setNext]=useState<string|null>(null),[cursor,setCursor]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[tick,setTick]=useState(0);
  const draft=useMemo<ActionRequest>(()=>{
    if(edit)return {threadId,actions:[{tool:'add_work_log',logId:edit.id,content:edit.content,occurredAt:edit.occurredAt,category:edit.category}]};
    const actions=[starting(tool,tz,initialTitle,taskIds)];
    if(paired&&tool==='add_customer_tags')actions.push(starting('create_task',tz,initialTitle,taskIds));
    if(paired&&tool==='update_customer')actions.push(starting('add_followup',tz));
    const selected=tool==='update_task'||tool==='save_review_draft'?{}:{customerIds,selectionRef,artifactId,nodeId,revision};
    return {threadId,...selected,actions};
  },[tool,tz,threadId,customerIds,taskIds,selectionRef,artifactId,nodeId,revision,paired,initialTitle,edit]);

  useEffect(()=>{
    if(mode==='create'||previewId) return;
    const ctrl=new AbortController();
    const search=new URLSearchParams();
    if(cursor) search.set('cursor',cursor);
    if(mode==='logs'&&date)search.set('date',date);
    if(mode==='logs'&&q.trim())search.set('q',q.trim());
    setError('');setBusy(true);
    const handle=window.setTimeout(()=>{
      request<{actions?:Summary[];logs?:Log[];nextCursor:string|null}>('assistant/'+(mode==='logs'?'work-logs':'actions')+'?'+search,undefined,ctrl.signal)
        .then(v=>{
          if(ctrl.signal.aborted)return;
          setLogs(prev=>cursor?[...prev,...v.logs??[]]:v.logs??[]);
          setHistory(prev=>cursor?[...prev,...v.actions??[]]:v.actions??[]);
          setNext(v.nextCursor);
        }).catch(e=>{if(!ctrl.signal.aborted)setError(errorText(e));}).finally(()=>{if(!ctrl.signal.aborted)setBusy(false);});
    },mode==='logs'?220:0);
    return ()=>{ctrl.abort();window.clearTimeout(handle);};
  },[mode,date,q,cursor,previewId,tick]);

  function changeTab(tab:Mode){
    setMode(tab);setHistory([]);setLogs([]);setNext(null);setPreviewId(undefined);setInitial(undefined);setError('');setEdit(undefined);setCursor('');setTick(n=>n+1);
  }
  return <section className="aa-stack aa-panel" aria-label="数据操作中心">
    <div className="aa-row">{tabs.map(([name,label,Icon])=><Button key={name} aria-pressed={mode===name}
      variant={mode===name?'primary':'secondary'} onClick={()=>changeTab(name)}><Icon size={16} aria-hidden/>{label}</Button>)}</div>
    {previewId?<><Button variant="ghost" onClick={()=>changeTab(mode)}><X size={15} aria-hidden/>收起记录</Button>
      <PreviewCard previewId={previewId} historical={mode==='history'} initial={initial} onChanged={props.onChanged}/></>:mode==='create'?<>
      {edit?<div className="aa-row"><Badge>编辑本人日志</Badge><Button onClick={()=>setEdit(undefined)}>取消编辑</Button></div>:
        <label>选择操作<select className="bos-input" value={tool} onChange={e=>{setTool(e.target.value as Tool);setPaired(false);}}>
          {Object.entries(actionLabels).filter(([k])=>admin||k!=='save_review_draft').map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select></label>}
      {!edit&&<Typography variant="caption">{initialTitle&&initialTitle+' · '}{customerIds?.length?'已选 '+customerIds.length+' 位客户':selectionRef?'使用当前筛选结果':'未关联客户，客户操作请先从结果选择'}</Typography>}
      {!edit&&['add_customer_tags','update_customer'].includes(tool)&&<label className="aa-check">
        <input type="checkbox" checked={paired} onChange={e=>setPaired(e.target.checked)}/>
        {tool==='add_customer_tags'?'同时创建跟进任务':'同时登记已发生的跟进'}
      </label>}
      <ProposalForm key={edit?.id??tool} tz={tz} draft={draft} onPreview={v=>{setPreviewId(v.id);setInitial(v);}}/>
    </>:<>
      {mode==='logs'&&<><div className="aa-row">
        <Input aria-label="按日期查日志" type="date" value={date} onChange={e=>{setCursor('');setDate(e.target.value);}}/>
        <Input aria-label="搜索工作日志" placeholder="搜索工作日志" value={q} onChange={e=>{setCursor('');setQ(e.target.value);}}/>
        <Button onClick={()=>{changeTab('create');setTool('add_work_log');}}>写日志</Button>
      </div>
      {logs.map(log=><Card className="aa-stack" key={log.id}>
        <div className="aa-row"><Badge>{log.category}</Badge><time>{stamp(log.occurredAt,tz)}</time></div>
        <p>{log.content}</p>
        <Button onClick={()=>{changeTab('create');setEdit(log);}}>编辑日志</Button>
      </Card>)}</>}
      {mode==='history'&&history.map(h=><Card className="aa-stack" key={h.id}>
        <div className="aa-row"><Badge tone={h.status==='SUCCEEDED'?'green':'neutral'}>{statusLabels[h.status]}</Badge><time>{stamp(h.createdAt,tz)}</time></div>
        <Typography variant="caption">来源会话 · {h.threadTitle||'已归档'}</Typography>
        <Typography>{h.inverseOf?'撤销 · ':''}{h.tools.map(t=>actionLabels[t]).join('、')} · {h.count} 项{h.failed>0&&' · 未完成 '+h.failed+' 项'}</Typography>
        {h.syncPending&&<p>业务已落库，联动待恢复</p>}
        <Button onClick={()=>setPreviewId(h.id)}>查看明细</Button>
      </Card>)}
      {busy?<Skeleton/>:error?<p role="alert" className="bos-cost-error">{error}</p>:!(mode==='logs'?logs.length:history.length)&&<EmptyState title={mode==='logs'?'没有匹配的工作记录':'暂无操作'} description="可在新操作中创建预览。"/>}
      {!!next&&!busy&&<Button onClick={()=>setCursor(next)}>加载更多</Button>}
    </>}
  </section>;
}
