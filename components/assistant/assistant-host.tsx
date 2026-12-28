'use client';
import { useEffect,useRef,useState,type CSSProperties } from 'react';
import dynamic from 'next/dynamic';
import { useRouter,useSearchParams } from 'next/navigation';
import { ArrowUp,Archive,ChartColumn,ChevronDown,History,Maximize2,Minimize2,NotebookPen,PanelRightOpen,PenLine,Plus,ScanSearch,Sparkles,Square,Workflow,X } from 'lucide-react';
import { Button,Input,Badge,Skeleton } from '@/components/ui/bos';
import { api } from '@/lib/client';
import type { Bootstrap } from '@/lib/types';
import { READ_TOOLS,type AssistantTurnView,type ThreadSummary,type CanvasPlan } from '@/lib/assistant';
import { CHANGED_EVENT,useLiveContext } from './context';
import { QueryForm,ResultCard,type Target } from './results';
import type { ReportAssistantContext } from './report-context';
import { viewLabels } from '@/lib/report-contract';

const Canvas=dynamic(()=>import('./canvas/canvas-workspace').then(m=>m.CanvasWorkspace),{loading:()=> <Skeleton/>});
const Actions=dynamic(()=>import('./action-panel').then(m=>m.ActionPanel),{loading:()=> <Skeleton/>});
const Preview=dynamic(()=>import('./action-panel').then(m=>m.PreviewCard),{loading:()=> <Skeleton/>});
type State={mode:'hidden'|'quick'|'side'|'full';tab:'chat'|'canvas'|'actions';width:number;draft:string;thread?:string;
  target?:Target;receipt?:{id:string;fingerprint:string};artifact?:string;node?:CanvasPlan;tool?:string;scroll?:number;drill?:string};
const initial:State={mode:'hidden',tab:'chat',width:440,draft:''};
const base='assistant/threads';
type Details={turns:AssistantTurnView[];thread:ThreadSummary;nextCursor:string|null};
type Listing={rows:ThreadSummary[];nextCursor:string|null};
function remember(key:string,data:State){try{sessionStorage.setItem(key,JSON.stringify(data));}catch{/* 私密浏览器可继续使用当前页面 */}}
function restore(key:string):State{
  try{
    const account='bos-assistant-actor',old=sessionStorage.getItem(account);
    if(old&&old!==key)sessionStorage.removeItem(old);
    sessionStorage.setItem(account,key);
    return {...initial,...JSON.parse(sessionStorage.getItem(key)||'{}')};
  }catch{return initial;}
}
function ongoing(turn:AssistantTurnView){return ['QUEUED','RUNNING'].includes(turn.status);}
const errorText=(e:unknown)=>e instanceof Error?e.message:'连接中断，请重新加载';
const tabs={chat:'对话',canvas:'画布',actions:'操作'} as const;
type Scope='current'|'checked'|'page'|'result'|'none';
type Tool=keyof typeof READ_TOOLS;

export function AssistantHost({boot,onDismiss,report}:{boot:Bootstrap;onDismiss?:()=>void;report?:ReportAssistantContext}){
  const router=useRouter(),url=useSearchParams(),{context,path,name}=useLiveContext();
  const key='bos-assistant:'+boot.user.id,direct=path==='/assistant';
  const [ui,set]=useState<State>(()=>{
    if(report)return {...initial,mode:'side'};
    const cached=restore(key),thread=url.get('thread')||undefined,artifact=url.get('artifact')||undefined;
    if(direct&&thread)return {...initial,thread,artifact,mode:'full',tab:artifact?'canvas':'chat'};
    return direct?{...cached,mode:'full'}:onDismiss?{...cached,mode:'side',tab:'chat'}:cached;
  });
  const {mode,tab,thread,artifact,target,node}=ui;
  const admin=boot.user.role==='ADMIN',canvas=!!boot.assistant?.canvas;
  const patch=(change:Partial<State>)=>set(prev=>({...prev,...change}));
  const [listing,list]=useState<Listing>(),[details,show]=useState<Details>(),[error,fail]=useState('');
  const [version,bump]=useState(0),[busy,wait]=useState(false),[menu,toggle]=useState(false),[form,query]=useState<Tool>();
  const [scope,setScope]=useState<Scope>(),[ignore,clear]=useState(false),[selected,select]=useState('');
  const pageSelection=context.ids?.join(',');
  const bottom=useRef(ui.receipt?.id),shell=useRef<HTMLElement>(null),feed=useRef<HTMLDivElement>(null),input=useRef<HTMLTextAreaElement>(null);
  const trigger=useRef<HTMLButtonElement>(null),active=mode!=='hidden';
  // The report is an ephemeral, read-only scope. Never restore a regular thread or
  // store a question, answer or draft from this scope in the normal assistant.
  const [reportRows,setReportRows]=useState<AssistantTurnView[]>([]);
  const rows=report?reportRows:details?.thread.id===thread?details?.turns:undefined;
  const pending=rows?.find(ongoing);
  const refresh=()=>bump(i=>i+1);
  const close=()=>{
    if(report){onDismiss?.();return;}
    if(direct){remember(key,{...ui,mode:'hidden'});router.push('/customers');return;}
    if(onDismiss){remember(key,{...ui,mode:'hidden'});onDismiss();return;}
    patch({mode:'hidden'});toggle(false);query(undefined);
    requestAnimationFrame(()=>trigger.current?.focus());
  };
  const display=(to:State['mode'])=>{
    window.dispatchEvent(new Event('bos:assistant-open'));
    patch({mode:to});toggle(false);
  };
  useEffect(()=>{if(!report)remember(key,ui);},[ui,key,report]);
  useEffect(()=>{
    setScope(undefined);clear(false);select('');
  },[path,context.customerId,context.messageId,pageSelection]);
  useEffect(()=>{
    const note=()=>{if(!direct)patch({mode:'hidden'});};
    window.addEventListener('bos:note-open',note);
    return ()=>window.removeEventListener('bos:note-open',note);
  },[direct]);
  useEffect(()=>{
    if(!active)return;
    const element=shell.current;
    const resize=()=>{
      const v=window.visualViewport;
      if(!element||!v)return;
      element.style.setProperty('--ma-height',v.height+'px');
      element.style.setProperty('--ma-top',v.offsetTop+'px');
    };
    const parent=element?.closest<HTMLElement>('.bos');
    parent?.style.setProperty('--ma-width',ui.width+'px');
    resize();window.visualViewport?.addEventListener('resize',resize);
    if(!element?.contains(document.activeElement))element?.focus({preventScroll:true});
    return ()=>{window.visualViewport?.removeEventListener('resize',resize);parent?.style.removeProperty('--ma-width');};
  },[active,mode,ui.width]);
  useEffect(()=>{
    if(!active||report)return;
    let obsolete=false;
    api<Listing>(base).then(result=>{
      if(obsolete)return;
      list(result);
      if(!thread&&result.rows.length)patch({thread:result.rows[0].id});
    }).catch(e=>{if(!obsolete)fail(errorText(e));});
    return ()=>{obsolete=true;};
  },[active,version,thread,report]);
  useEffect(()=>{
    if(!active||!thread){show(undefined);return;}
    let obsolete=false,timeout=0;
    const load=async()=>{
      if(document.hidden){timeout=window.setTimeout(load,1600);return;}
      try{
        const data=await api<Details>(base+'/'+thread);
        if(obsolete)return;
        show(data);
        const turn=data.turns.at(-1);
        if(turn&&turn.clientTurnId===bottom.current){
          set(prev=>prev.receipt?.id===turn.clientTurnId?{...prev,receipt:undefined,draft:prev.draft===turn.question?'':prev.draft}:prev);
        }
        if(turn&&ongoing(turn))timeout=window.setTimeout(load,1250);
        else if(turn&&bottom.current&&turn.clientTurnId===bottom.current){
          const found=turn.cards.filter(c=>c.type==='result').at(-1);
          if(found?.id){patch({target:{selectionRef:found.id},node:undefined,drill:undefined});setScope('result');}
          bottom.current=undefined;
        }
      }catch(e){if(!obsolete){show(undefined);fail(errorText(e));}}
    };
    void load();
    const retry=()=>{window.clearTimeout(timeout);void load();};
    const visible=()=>{if(!document.hidden)retry();};
    document.addEventListener('visibilitychange',visible);
    window.addEventListener('online',retry);
    return ()=>{obsolete=true;window.clearTimeout(timeout);window.removeEventListener('online',retry);document.removeEventListener('visibilitychange',visible);};
  },[thread,active,version]);
  const scrollPosition=useRef(ui.scroll);
  useEffect(()=>{
    const box=feed.current;
    if(!box||!rows)return;
    const stored=scrollPosition.current;
    scrollPosition.current=undefined;
    if(stored!==undefined)box.scrollTop=stored;
    else box.scrollTop=box.scrollHeight;
  },[rows,form]);
  const changeThread=(id?:string,work?:string)=>{
    bottom.current=undefined;
    patch({thread:id,receipt:undefined,artifact:work,tab:work?'canvas':'chat',draft:'',target:undefined,tool:undefined,node:undefined,drill:undefined,scroll:undefined});
    toggle(false);setScope(undefined);show(undefined);fail('');query(undefined);refresh();
  };
  const run=async(fn:()=>Promise<void>)=>{
    if(busy)return;
    try{wait(true);fail('');await fn();}catch(e){fail(errorText(e));}finally{wait(false);}
  };
  async function ensure(){
    if(thread)return thread;
    const item=await api<ThreadSummary>(base,'POST',{});
    patch({thread:item.id});return item.id;
  }
  const start=()=>run(async()=>{
    const created=await api<ThreadSummary>(base,'POST',{});
    changeThread(created.id);
  });
  const live=ignore?{}:context;
  const hasResult=!!(target?.selectionRef||target?.customerIds?.length||node);
  const ambiguous=scope===undefined&&hasResult&&!!(live.ids?.length||live.customerId);
  const current:Scope=scope??(ambiguous?'none':undefined)??(live.ids?.length?'checked':live.customerId?'current':hasResult?'result':'none');
  const chosen:Target=current==='result'?target||{}:current==='checked'?{customerIds:live.ids}:current==='current'&&live.customerId?{customerIds:[live.customerId]}:{};
  const currentNode=current==='result'?node:undefined;
  const submit=(text:string,tool?:Tool,parameters?:Record<string,unknown>)=>run(async()=>{
    if(!text.trim()||pending)return;
    if(report){
      try{
        const result=await api<{reportId:string;turn:AssistantTurnView}>('assistant/turns','POST',{
          mode:'report',reportId:report.reportId,asOf:report.asOf,query:report.query,text:text.trim(),
          focus:reportRows.at(-1)?.cards.flatMap(c=>c.id?[c.id]:[]),
        });
        if(result.reportId!==report.reportId)throw Error('报告已更新，请重新打开追问');
        setReportRows(prev=>[...prev,result.turn]);
        patch({draft:''});
      }catch(e){
        setReportRows([]);
        throw e;
      }finally{
        requestAnimationFrame(()=>input.current?.focus({preventScroll:true}));
      }
      return;
    }
    if(ambiguous)throw Error('请选择继续上批结果，或使用当前页面的客户。');
    const id=await ensure();
    const checked=chosen.customerIds&&!chosen.selectionRef&&!currentNode&&current==='result';
    const body={
      text:text.trim(),scope:checked?'checked':currentNode?'none':current,
      context:{...live,...(checked?{ids:chosen.customerIds}:{}),selectedText:selected||undefined},
      selectionRef:currentNode?undefined:chosen.selectionRef,memberIds:!currentNode&&chosen.selectionRef?chosen.customerIds:undefined,
      node:currentNode?{artifactId:currentNode.artifactId,nodeId:currentNode.nodeId,revision:currentNode.revision}:undefined,
      shortcut:tool?READ_TOOLS[tool]:undefined,parameters,
    };
    // 断线后只查询已受理状态。用户主动重试相同请求时沿用原编号。
    const bytes=new TextEncoder().encode(JSON.stringify([id,body]));
    const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).join('.');
    const clientTurnId=ui.receipt?.fingerprint===fingerprint?ui.receipt.id:crypto.randomUUID();
    bottom.current=clientTurnId;
    const receipt={id:clientTurnId,fingerprint};
    patch({receipt});remember(key,{...ui,thread:id,receipt});
    try{
      await api(base+'/'+id+'/turns','POST',{...body,clientTurnId});
      patch({receipt:undefined});
      if(!tool)set(prev=>prev.draft===text?{...prev,draft:''}:prev);
      select('');
    }finally{refresh();}
  });
  const choose=(next:Target)=>{
    if(next.filter&&next.selectionRef){
      void run(async()=>{
        const result=await api<{id:string}>('assistant/results/'+next.selectionRef+'/drill','POST',{filter:next.filter});
        patch({target:{selectionRef:result.id},drill:result.id,node:undefined,tab:'chat'});setScope('result');
      });
      return;
    }
    const empty=next.customerIds?.length===0;
    patch({target:empty?undefined:next,node:undefined});setScope(empty?'none':'result');
  };
  const open=(id:string,other?:string)=>{
    if(other&&other!==thread)changeThread(other,id);
    patch({artifact:id,tab:'canvas',mode:'full'});toggle(false);query(undefined);
  };
  const go=(next:State['tab'])=>run(async()=>{
    if(next!=='chat')await ensure();
    patch({tab:next,mode:next==='canvas'?'full':next==='actions'&&mode==='quick'?'side':mode,tool:undefined});toggle(false);query(undefined);
  });
  const work=(next:Target,tool?:string)=>run(async()=>{
    await ensure();
    choose(next);patch({tab:'actions',tool,mode:mode==='quick'?'side':mode});
    toggle(false);query(undefined);
  });
  const compose=(id:string,kind:string)=>run(async()=>{
    const result=await api<{id:string}>('assistant/artifacts','POST',{kind,threadId:thread,sourceId:id,title:({mindmap:'客户异议',chart:'城市分布',table:'客户明细'} as Record<string,string>)[kind]});
    open(result.id);
  });
  const plan=(p:CanvasPlan)=>{
    patch({tab:p.kind==='inspect'?'chat':'actions',node:p,tool:p.kind==='task'?'create_task':'add_customer_tags',
      target:{customerIds:p.customerIds.length?p.customerIds:undefined,selectionRef:p.customerIds.length?p.sourceId||undefined:undefined}});
    setScope('result');
    if(p.kind==='inspect')input.current?.focus();
  };
  const changed=()=>{window.dispatchEvent(new Event(CHANGED_EVENT));router.refresh();};
  const tools={current:chosen,choose,work,compose,open,canvas,changed};
  if(!active)return <button ref={trigger} type="button" className="ma-launch" aria-label="打开木远智能助手" title="木远智能助手"
    onClick={()=>{select(window.getSelection()?.toString().trim().slice(0,500)||'');patch({tab:'chat'});display('quick');}}><Sparkles size={23}/></button>;
  const embedded=direct&&mode==='full';
  const focusTrap=!embedded&&(mode==='full'||window.matchMedia('(max-width:760px)').matches);
  return <section ref={shell} role={embedded?'region':'dialog'} aria-modal={focusTrap||undefined} tabIndex={-1} aria-label="木远智能助手"
    onClickCapture={e=>{
      const link=(e.target as Element).closest<HTMLAnchorElement>('a[href^="/"]');
      if(link&&link.target!=='_blank'&&!e.metaKey&&!e.ctrlKey){
        const next={...ui,mode:'hidden' as const};
        if(!report)remember(key,next);set(next);
      }
    }}
    className={'ma-host ma-'+mode+' ma-show-'+tab+(embedded?' ma-embedded mu-full':'')} style={{'--ma-width':ui.width+'px'} as CSSProperties} onKeyDown={e=>{
      if(e.defaultPrevented||e.nativeEvent.isComposing)return;
      if(e.key==='Escape'){
        if(menu)toggle(false);else if(form)query(undefined);else if(tab!=='chat')patch({tab:'chat'});else close();
      }
      if(e.key==='Tab'&&focusTrap){
        const stops=Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea,select,a[href],summary,[tabindex="0"]')).filter(x=>x.offsetWidth);
        const last=stops.at(-1),first=stops[0];
        if(e.shiftKey&&(e.target===first||e.target===e.currentTarget)){e.preventDefault();last?.focus();}
        else if(!e.shiftKey&&e.target===last){e.preventDefault();first?.focus();}
      }
    }}>
    {mode==='side'&&<div className="ma-drag" role="slider" aria-label="调整侧栏宽度" aria-valuemin={380} aria-valuemax={650} aria-valuenow={ui.width} tabIndex={0}
      onKeyDown={e=>{if(['ArrowLeft','ArrowRight'].includes(e.key))patch({width:Math.min(650,Math.max(380,ui.width+(e.key==='ArrowLeft'?20:-20)))});}}
      onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))patch({width:Math.max(380,Math.min(650,window.innerWidth-e.clientX))});}}/>}
    <header className="ma-top">
      {report?<div className="ma-title"><Sparkles size={16}/><span>追问经营报告</span></div>:<>
      <Button variant="ghost" aria-label="会话历史" aria-expanded={menu} disabled={busy} onClick={()=>toggle(!menu)}><History size={18}/></Button>
      <button type="button" className="ma-title" disabled={busy} onClick={()=>toggle(!menu)}><span>{details?.thread.title==='新对话'?'木远智能助手':details?.thread.title||'木远智能助手'}</span><ChevronDown size={14}/></button>
      <Button variant="ghost" aria-label="新建对话" disabled={busy} onClick={start}><Plus size={18}/></Button></>}
      {!embedded&&<Button variant="ghost" className="ma-desktop" aria-label={mode==='side'?'收为小窗':'侧边协作'} onClick={()=>{display(mode==='side'?'quick':'side');patch({tab:'chat'});}}>{mode==='side'?<Minimize2 size={17}/>:<PanelRightOpen size={17}/>}</Button>}
      {mode!=='full'&&<Button variant="ghost" className="ma-desktop" aria-label="全屏工作台" onClick={()=>display('full')}><Maximize2 size={17}/></Button>}
      <Button variant="ghost" aria-label="关闭智能助手" onClick={close}><X size={19}/></Button>
    </header>
    {menu&&<div className="ma-history">
      <div className="ma-inline"><strong>我的会话</strong><Button variant="ghost" onClick={()=>toggle(false)}>收起</Button></div>
      {thread&&<form className="ma-inline" onSubmit={e=>{
        e.preventDefault();const title=new FormData(e.currentTarget).get('title');
        void run(async()=>{await api(base+'/'+thread,'PATCH',{title});refresh();toggle(false);});
      }}><Input name="title" required maxLength={120} aria-label="会话名称" defaultValue={details?.thread.title}/><Button type="submit" aria-label="改名"><PenLine size={15}/></Button>
        <Button aria-label="归档" onClick={()=>{if(window.confirm('归档后将从会话列表隐藏。继续归档？'))void run(async()=>{await api(base+'/'+thread,'PATCH',{archived:true});changeThread();});}}><Archive size={15}/></Button></form>}
      {listing?.rows.map(v=><Button key={v.id} variant={thread===v.id?'primary':'ghost'} onClick={()=>changeThread(v.id)}>{v.title}</Button>)}
      {listing?.nextCursor&&<Button onClick={()=>run(async()=>{const next=await api<Listing>(base+'?cursor='+listing.nextCursor);list({...next,rows:listing.rows.concat(next.rows)});})}>更多会话</Button>}
      {!listing?.rows.length&&<p>输入第一条问题后会自动保存。</p>}
    </div>}
    {report?<div className="ma-tabs"><span className="ma-meta" style={{padding:'6px 10px'}}>{report.label} · {viewLabels[report.query.view]} · {report.query.currency}</span></div>:
    <nav className="ma-tabs" aria-label="工作模式">{(Object.keys(tabs) as State['tab'][]).map(t=>t==='canvas'&&!canvas?null:
      <Button key={t} variant="ghost" aria-pressed={tab===t} onClick={()=>go(t)}>{tabs[t]}</Button>)}</nav>}
    {error&&<div className="ma-alert" role="alert">{error}{report?<Button onClick={close}>返回报告</Button>:<Button onClick={()=>{fail('');refresh();}}>重新加载</Button>}</div>}
    <div className="ma-split">
    <div className="ma-chat">
      <div ref={feed} className="ma-feed" onScroll={e=>{const scroll=e.currentTarget.scrollTop;set(prev=>prev.scroll===scroll?prev:{...prev,scroll});}}>
        {thread&&!rows&&!error&&<Skeleton/>}
        {details?.nextCursor&&<Button onClick={()=>run(async()=>{
          const before=await api<Details>(base+'/'+thread+'?cursor='+details.nextCursor);
          show({...before,turns:before.turns.concat(details.turns)});
        })}>更早的消息</Button>}
        {report&&!reportRows.length&&!error&&<div className="ma-intro">
          <ChartColumn size={24}/><h2>想进一步核对什么？</h2>
          <small>仅使用本期报告证据。关闭后清除本次问答。</small>
          <div className="ma-start">
            {Array.from(new Set([...(report.questions ?? []),'成交来自哪些客户？','有效获客成本怎么算？','哪些市场值得关注？','有哪些变化要核实？'])).slice(0,4).map(q=>
              <Button key={q} disabled={busy} style={{whiteSpace:'normal'}} onClick={()=>submit(q)}>{q}</Button>)}
          </div>
        </div>}
        {!report&&!rows?.length&&!form&&(!thread||rows)&&<div className="ma-intro">
          <Sparkles size={24}/><h2>今天想处理什么？</h2>
          <small>{boot.aiScenes?.assistant_plan?'AI 协作 · 业务修改需确认':'本地规则与业务工具 · 智能理解未启用'}</small>
          <div className="ma-start">
            <Button onClick={()=>query('search_customers')}><ScanSearch size={16}/>找客户</Button>
            <Button onClick={()=>query('analyze_leads')}><ChartColumn size={16}/>分析客资</Button>
            <Button onClick={()=>work({},'add_work_log')}><NotebookPen size={16}/>记录工作</Button>
            {canvas&&<Button onClick={()=>go('canvas')}><Workflow size={16}/>打开画布</Button>}
          </div>
        </div>}
        {rows?.map(turn=><article key={turn.id}>
          {!!turn.question&&<p className="ma-ask">{turn.question}</p>}
          {turn.cards.map((card,i)=>card.type==='preview'&&card.id?<Preview key={card.id} previewId={card.id} onChanged={changed}/>:
            <ResultCard key={i} card={card} tools={tools}/>)}
          {(ongoing(turn)||['CANCELLED','INTERRUPTED'].includes(turn.status))&&<p role="status" className="ma-meta">{turn.progress}</p>}
          {turn.status==='FAILED'&&<Button onClick={()=>patch({draft:turn.question})}>取回问题</Button>}
        </article>)}
        {ui.drill&&<ResultCard key={ui.drill} card={{type:'result',id:ui.drill,title:'指标明细'}} tools={tools}/>}
        {currentNode&&<div className="ma-card"><strong>{currentNode.title}</strong><p>已选择节点 · {currentNode.customerIds.length} 人</p>
          <Button onClick={()=>go('actions')}>操作所选</Button></div>}
      </div>
      {form&&<QueryForm initial={form} submit={submit} admin={admin} owners={boot.users} close={()=>query(undefined)}/>}
      {!form&&<div className="ma-editor">
        {report?<small className="ma-meta" style={{marginBottom:6}}>只读追问 · 不修改业务数据，不额外调用模型</small>:<>
        <div className="ma-tools">
          <Button onClick={()=>query('search_customers')}>业务工具</Button>
          <select aria-label="本次范围" value={ambiguous?'choose':current} onChange={e=>setScope(e.target.value as Scope)}>
            {ambiguous&&<option disabled value="choose">请选择本次范围</option>}
            <option value="none">不限定客户</option>
            {!!live.customerId&&<option value="current">当前 · {name||'一位客户'}</option>}
            {!!live.ids?.length&&<option value="checked">已勾选 {live.ids.length} 人</option>}
            {live.page==='customers'&&!live.customerId&&<option value="page">全部筛选结果</option>}
            {hasResult&&<option value="result">{node?.title|| (target?.customerIds?.length?'已点选 '+target.customerIds.length+' 人':'上批结果')}</option>}
          </select>
          <Button variant="ghost" onClick={()=>{clear(!ignore);select('');setScope('none');}}>{ignore?'恢复来源':'清除来源'}</Button>
        </div>
        {!!selected&&<small>选中内容 · {selected.slice(0,45)}</small>}
        {!ignore&&Object.keys(context.filters||{}).some(k=>k!=='group')&&<details><summary>页面条件</summary>{Object.values(context.filters||{}).join(' · ')}</details>}</>}
        <div className="ma-entry">
          <textarea aria-label="向木远助手提问" placeholder={report?"询问本期指标、依据或核实建议…":"输入问题或工作指令…"} ref={input} disabled={busy} rows={2} maxLength={3000} value={ui.draft} onChange={e=>patch({draft:e.target.value})}
            onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void submit(ui.draft);}}}/>
          {busy&&!pending&&<small role="status">处理中</small>}
          {pending?<Button aria-label="停止生成" onClick={()=>run(async()=>{await api('assistant/turns/'+pending.id+'/cancel','POST',{});refresh();})}><Square size={16}/></Button>:
            <Button variant="primary" aria-label="发送问题" disabled={busy||!ui.draft.trim()} onClick={()=>submit(ui.draft)}><ArrowUp size={17}/></Button>}
        </div>
      </div>}
    </div>
    {tab!=='chat'&&thread&&<div className="ma-pane" key={tab}>
      {tab==='canvas'&&canvas?<Canvas threadId={thread} artifactId={artifact} sourceId={target?.selectionRef} onOpen={open} onPlan={plan}/>:
        <>{!boot.assistant?.writes&&<Badge tone="warning">业务修改已暂停</Badge>}
          <Actions threadId={thread} timezone={boot.settings.timezone} admin={admin} {...chosen}
            artifactId={currentNode?.artifactId} nodeId={currentNode?.nodeId} revision={currentNode?.revision}
            initialTitle={currentNode?.title} initialTool={ui.tool} onChanged={changed}/></>}
    </div>}
    </div>
  </section>;
}
