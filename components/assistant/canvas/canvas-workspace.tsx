'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { Archive, ChevronDown, Copy, Download, History, Library, Pin, Plus, Redo2, RefreshCw, Save, Undo2 } from 'lucide-react';
import { Button, Card, Input, Badge, EmptyState, Search, Skeleton, Typography } from '@/components/ui/bos';
import { api } from '@/lib/client';
import { dateTimeText } from '@/lib/client';
import { downloadBlob } from '@/lib/quote-export';
import { contentSchema, documentSchema, exportOptions, formats, kinds, label, type Artwork, type Content, type Format, type Kind, type PlanRequest, type Summary } from '@/lib/assistant-canvas';
import { GraphEditor } from './graph-editor';
import { ChartEditor, DocumentEditor } from './content-editor';
import './canvas.css';

const base='assistant/artifacts';
const failed=(e:unknown)=>e instanceof Error?e.message:'操作失败，请重试';
const imported=z.object({schemaVersion:z.literal(1),kind:z.literal('mindmap'),title:label,content:contentSchema}).strict();
type Props={
  threadId:string; artifactId?:string|null; sourceId?:string|null;
  onOpen:(id:string,threadId?:string)=>void; onPlan:(p:PlanRequest)=>void;
};
type Listing={items:Summary[];more:boolean};
type Created={id:string;revision:number};

export function CanvasWorkspace(props:Props) {
  const {threadId,artifactId,sourceId,onOpen}=props;
  const [list,setList]=useState<Listing>(), [library,setLibrary]=useState(!artifactId);
  const [q,setQ]=useState(''),[page,setPage]=useState(1),[reload,setReload]=useState(0);
  const [error,setError]=useState(''),[loading,setLoading]=useState(false);
  const [kind,setKind]=useState<Kind>('mindmap'),[linked,setLinked]=useState(true);
  const [a,setArt]=useState<Artwork>();
  const refresh=()=>setReload(r=>r+1);
  useEffect(()=>{
    let current=true;
    api<Listing>(base+'?'+new URLSearchParams({q,page:String(page),...(!library?{threadId}:{})}))
      .then(v=>{if(current)setList(v);}).catch(e=>{if(current)setError(failed(e));});
    return ()=>{current=false;};
  },[threadId,library,page,q,reload,artifactId]);
  useEffect(()=>{
    let current=true;
    setError('');setArt(undefined);
    if(artifactId) {
      setLibrary(false);
      api<Artwork>(base+'/'+artifactId).then(v=>{if(current)setArt(v);}).catch(e=>{if(current)setError(failed(e));});
    }else setLibrary(true);
    return ()=>{current=false;};
  },[artifactId,reload]);
  async function create(file?:File){
    setError('');setLoading(true);
    try {
      let input:unknown={kind,threadId,title:kinds[kind],sourceId:linked?sourceId:null};
      if(file){
        if(file.size>1_000_000)throw Error('导图文件过大');
        let value;
        try {value=imported.parse(JSON.parse(await file.text()));}catch{throw Error('请选择导出的版本 1 导图 JSON 文件');}
        const check=documentSchema.safeParse({kind:value.kind,content:value.content});
        if(!check.success)throw Error(check.error.issues[0].message);
        if(value.content.comparisonId||value.content.notes.length||value.content.nodes.some(n=>n.customers.length||n.productId||n.orderId))throw Error('本地文件不能绑定业务记录，请在画布中重新选择');
        input={threadId,kind:value.kind,title:value.title,content:value.content};
      }
      const result=await api<Created>(base,'POST',input);
      setPage(1);setQ('');setLibrary(false);onOpen(result.id,threadId);
    }catch(e){setError(failed(e));}finally{setLoading(false);}
  }
  const choose=(s:Summary)=>{setLibrary(false);setQ('');setPage(1);onOpen(s.id,s.threadId);};
  return <section className="aw-canvas" aria-label="创作画布">
    <div className="aw-tabs">
      <Button variant="ghost" onClick={()=>{setQ('');setPage(1);setLibrary(v=>!v);}} aria-expanded={library}><Library size={17}/>我的作品<ChevronDown size={14}/></Button>
      {!library&&list?.items.map(s=><Button key={s.id} aria-current={s.id===artifactId?'page':undefined} onClick={()=>choose(s)}>{s.id===a?.id?a.title:s.title}</Button>)}
    </div>
    {error&&<p role="alert" className="bos-sales-error">{error}</p>}
    {(library||!artifactId)&&<Card className="aw-stack">
      <div className="aw-tools">
        <select className="bos-input" aria-label="作品类型" value={kind} onChange={e=>setKind(e.target.value as Kind)}>
          {Object.entries(kinds).map(([id,name])=><option key={id} value={id}>{name}</option>)}
        </select>
        {sourceId&&<label><input type="checkbox" checked={linked} onChange={e=>setLinked(e.target.checked)}/>沿用查询结果</label>}
        <Button variant="primary" disabled={loading||!threadId} onClick={()=>void create()}><Plus size={16}/>新建作品</Button>
        <label className="bos-button bos-button-secondary aw-import">导入导图
          <input type="file" aria-label="导入导图 JSON" accept=".json" disabled={loading||!threadId} onChange={e=>{const file=e.target.files?.[0];if(file)void create(file);e.target.value='';}}/>
        </label>
      </div>
      <Search label="搜索私人作品" placeholder="搜索所有会话的作品" value={q} onChange={e=>{setQ(e.target.value);setPage(1);}}/>
      {!list?<Skeleton/>:list.items.length?<div className="aw-list">{list.items.map(s=><Button key={s.id} onClick={()=>choose(s)}>
        <Badge tone={s.pinned?'green':'neutral'}>{kinds[s.kind]}</Badge><strong>{s.title}</strong><small>版本 {s.revision}</small>
      </Button>)}</div>:<EmptyState title="暂无作品" description="选择一种画布开始，也可以在查询客户后创建图表和导图。"/>}
      {(page>1||list?.more)&&<div className="aw-tools"><Button disabled={page===1} onClick={()=>setPage(page-1)}>上一页</Button>
        <Button disabled={!list?.more} onClick={()=>setPage(page+1)}>下一页</Button></div>}
    </Card>}
    {artifactId&&!a&&!error&&<Skeleton/>}
    {a&&artifactId===a.id&&<Editor key={a.id} initial={a} {...props} refresh={refresh} onArchive={()=>{setLibrary(true);onOpen('');refresh();}}/>}
  </section>;
}

type Draft=Pick<Artwork,'title'|'content'>;
type HistoryItem={revision:number;createdAt:string};
type ExportJob={id:string;status:string;filename:string};
function Editor({initial,onOpen,onPlan,refresh,onArchive}:Props&{initial:Artwork;refresh:()=>void;onArchive:()=>void}) {
  const [draft,setDraft]=useState<Draft>({title:initial.title,content:initial.content});
  const latest=useRef(draft),saved=useRef(draft),revision=useRef(initial.revision),pending=useRef<Promise<void>|null>(null);
  const back=useRef<Draft[]>([]),forward=useRef<Draft[]>([]);
  const [selected,setSelected]=useState<string[]>(initial.content.nodes.length?[initial.content.nodes[0].id]:[]);
  const [saving,setSaving]=useState(false),[loading,setLoading]=useState('');
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[history,setHistory]=useState<HistoryItem[]>();
  const [conflict,setConflict]=useState<Artwork>();
  const [format,setFormat]=useState<Format>(exportOptions[initial.kind][0]);
  const [branch,setBranch]=useState(false),[pinned,setPinned]=useState(initial.pinned);
  const [rev,setRev]=useState(initial.revision);
  const [tasks,setTasks]=useState(initial.tasks);
  const a:Artwork={...initial,...draft,revision:rev,tasks};
  const path=base+'/'+initial.id;
  const save=useCallback(async(force=false):Promise<number>=>{
    if(pending.current)await pending.current;
    if(latest.current===saved.current&&!force)return revision.current;
    const task=async()=>{
      setSaving(true);
      try {
        while(saved.current!==latest.current||force) {
          force=false;
          const next=latest.current;
          const check=documentSchema.safeParse({kind:initial.kind,content:next.content});
          if(!check.success)throw Error(check.error.issues[0].message);
          if(!next.title.trim())throw Error('请填写作品标题');
          const result=await api<Created>(path,'PATCH',{...next,baseRevision:revision.current});
          saved.current=next;revision.current=result.revision;setRev(result.revision);setError('');
        }
      }catch(e){
        if(failed(e).includes('已被编辑'))setConflict(await api<Artwork>(path));
        setError(failed(e));throw e;
      }finally{setSaving(false);}
    };
    pending.current=task();
    try{await pending.current;return revision.current;}finally{pending.current=null;}
  },[initial.kind,path]);
  useEffect(()=>{
    if(saved.current===latest.current||conflict)return;
    const time=setTimeout(()=>void save().catch(()=>{}),950);
    const warn=(e:BeforeUnloadEvent)=>{if(saved.current!==latest.current){e.preventDefault();e.returnValue='';}};
    window.addEventListener('beforeunload',warn);
    return ()=>{clearTimeout(time);window.removeEventListener('beforeunload',warn);};
  },[save,draft,conflict]);
  useEffect(()=>()=>{if(!pending.current&&saved.current!==latest.current)void save().catch(()=>{});},[save]);
  function display(v:Draft) {latest.current=v;setDraft(v);setError('');setNotice('');}
  function edit(v:Draft){back.current=[...back.current.slice(-49),latest.current];forward.current=[];display(v);}
  function undo(reverse=false){
    const from=reverse?forward:back,to=reverse?back:forward;
    const v=from.current.pop();
    if(v){to.current.push(latest.current);display(v);}
  }
  async function act(state:string,fn:(baseRevision:number)=>Promise<void>,commit=true) {
    if(loading)return;
    setLoading(state);setError('');setNotice('');
    try{await fn(commit?await save():revision.current);}catch(e){setError(failed(e));}finally{setLoading('');}
  }
  async function exportFile(baseRevision:number) {
    const sub=branch&&initial.kind==='mindmap'&&selected[0]?{nodeId:selected[0]}:{};
    let job=await api<ExportJob>(path+'/exports','POST',{baseRevision,format,...sub});
    const route='assistant/exports/'+job.id;
    const end=Date.now()+185_000;
    while(['QUEUED','RUNNING'].includes(job.status)&&Date.now()<end) {
      await new Promise(resolve=>setTimeout(resolve,600));
      if(!document.hidden)job=await api<ExportJob>(route);
    }
    if(job.status!=='READY')throw Error(job.status==='TOO_LARGE'?'文件过大，请分批导出':'生成中断，请重试导出');
    const response=await fetch('/api/'+route+'/download',{cache:'no-store'});
    if(!response.ok)throw Error('下载权限已变化或文件已过期');
    downloadBlob(await response.blob(),job.filename);
    setNotice(job.filename+' 已生成');
  }
  const copy=async()=>{
    const r=await api<Created>(base,'POST',{threadId:initial.threadId,kind:initial.kind,sourceId:initial.sourceId,title:draft.title.slice(0,155)+' 副本',content:draft.content});
    onOpen(r.id,initial.threadId);
  };
  const onChange=(content:Content)=>edit({...draft,content});
  const derive=(compare=false)=>void act('正在生成作品',async baseRevision=>{
    const nodeId=a.kind==='mindmap'?selected[0]:undefined;
    const r=await api<Created>(path+'/derive','POST',{baseRevision,nodeId,compare});
    onOpen(r.id,a.threadId);
  });
  return <Card className="aw-stack aw-editor" onBlur={e=>{
    if(e.target.matches('input,textarea')&&!conflict&&latest.current!==saved.current)void save().catch(()=>{});
  }} onKeyDown={e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();void save(true).catch(()=>{});}
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'&&!(e.target instanceof HTMLInputElement||e.target instanceof HTMLTextAreaElement)){e.preventDefault();undo(e.shiftKey);}
  }}>
    <div className="aw-tools">
      <Badge tone="green">{kinds[a.kind]}</Badge>
      <Input className="aw-title" aria-label="作品标题" value={draft.title} onChange={e=>edit({...draft,title:e.target.value})} maxLength={160}/>
      <small role="status">{saving?'保存中':latest.current!==saved.current?'未保存':'已保存 · v'+rev}</small>
      <Button variant="ghost" aria-label="撤销编辑" disabled={!back.current.length} onClick={()=>undo()}><Undo2 size={18}/></Button>
      <Button variant="ghost" aria-label="重做编辑" disabled={!forward.current.length} onClick={()=>undo(true)}><Redo2 size={18}/></Button>
      <Button aria-label="保存作品" onClick={()=>void save(true).catch(()=>{})} disabled={saving||!!conflict}><Save size={17}/>保存</Button>
    </div>
    <div className="aw-tools">
      <Button onClick={()=>void act('读取版本',async()=>setHistory(history?undefined:await api<HistoryItem[]>(path+'/revisions')))}><History size={16}/>历史</Button>
      <Button onClick={()=>void act('复制中',copy,false)}><Copy size={16}/>复制</Button>
      {a.sourceId&&['chart','table'].includes(a.kind)&&<Button onClick={()=>void act('刷新数据',async baseRevision=>{
        const next=await api<{added:number;removed:number}>(path+'/refresh','POST',{baseRevision});
        window.alert(`已建立新版本，新增 ${next.added} 人，移出 ${next.removed} 人。`);refresh();
      })}><RefreshCw size={16}/>刷新数据</Button>}
      {a.sourceId&&a.kind==='chart'&&a.canPin&&<Button onClick={()=>void act('更新固定图表',async baseRevision=>{
        await api('assistant/views/'+a.id,'PATCH',{baseRevision,pinned:!pinned});setPinned(!pinned);
      })}><Pin size={16}/>{pinned?'取消固定':'固定到驾驶舱'}</Button>}
      <Button onClick={()=>{if(window.confirm('归档后将在作品库中隐藏，历史版本保留。'))void act('归档',async baseRevision=>{await api(path+'/archive','POST',{baseRevision});onArchive();});}}><Archive size={16}/>归档</Button>
      <select className="bos-input" aria-label="导出格式" value={format} onChange={e=>setFormat(e.target.value as Format)}>
        {exportOptions[a.kind].map(k=><option key={k} value={k}>{formats[k]}</option>)}
      </select>
      {a.kind==='mindmap'&&!!selected[0]&&<label><input type="checkbox" checked={branch} onChange={e=>setBranch(e.target.checked)}/>仅选中分支</label>}
      <Button variant="primary" disabled={!!loading} onClick={()=>void act('正在生成文件',exportFile)}><Download size={16}/>导出</Button>
    </div>
    {history&&<div className="aw-list">{history.map(h=><Button disabled={rev===h.revision} key={h.revision} onClick={()=>void act('恢复版本',async baseRevision=>{
      await api(path+'/restore','POST',{baseRevision,revision:h.revision});refresh();
    })}>恢复 v{h.revision} · {dateTimeText(h.createdAt,a.timezone)}</Button>)}</div>}
    {conflict&&<div className="aw-tools" role="alert"><Typography>现有版本 v{conflict.revision}「{conflict.title}」· 此处修改未覆盖服务器版本。</Typography>
      <Button onClick={()=>void act('另存副本',copy,false)}>另存副本</Button><Button onClick={()=>{saved.current=latest.current;refresh();}}>加载最新版本</Button></div>}
    {!!error&&<p role="alert" className="bos-sales-error">{error}</p>}
    {(loading||notice)&&<p role="status">{loading||notice}</p>}
    {a.sourceId&&<small>查询快照 · {dateTimeText(a.asOf,a.timezone)} · {a.timezone} · {a.rows.length} 位客户</small>}
    {a.sourceId&&a.kind==='chart'&&<div className="aw-tools">
      <Button disabled={!!loading} onClick={()=>derive()}>生成筛选报告</Button>
      <Button disabled={!!loading} onClick={()=>derive(true)}>生成上期对比报告</Button>
    </div>}
    {a.kind==='mindmap'||a.kind==='flow'||a.kind==='timeline'
      ?<GraphEditor artwork={a} selected={selected} select={setSelected} onChange={onChange} save={save} onPlan={onPlan} onError={setError}
        onChanged={()=>void api<Artwork>(path).then(r=>setTasks(r.tasks)).catch(e=>setError(failed(e)))} onDerive={()=>derive()}/>
      :a.kind==='chart'?<ChartEditor artwork={a} onChange={onChange}/>:<DocumentEditor artwork={a} onChange={onChange}/>}
  </Card>;
}
