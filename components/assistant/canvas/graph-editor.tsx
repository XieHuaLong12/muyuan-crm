'use client';
import { useRef, useState, type PointerEvent } from 'react';
import Link from 'next/link';
import { ChevronDown, Copy, Expand, GitBranch, ListTree, Minus, Plus, Sparkles, Trash2 } from 'lucide-react';
import { Badge, Button, Input, Typography } from '@/components/ui/bos';
import { api } from '@/lib/client';
import { descendants, documentSchema, members, positions, vertex, type Artwork, type Content, type PlanRequest, type Vertex } from '@/lib/assistant-canvas';
import { drawGraph, nodeHeight } from '@/lib/canvas-drawing';
import { applyBranchPatch, editModes, type EditMode, type BranchSuggestion } from '@/lib/assistant-canvas-patch';
import { taskLabels } from '@/lib/assistant-actions';
import { Evidence, Marks } from './content-editor';
import { PlanPreviews } from './plan-previews';

type Props={artwork:Artwork;selected:string[];select:(ids:string[])=>void;onChange:(c:Content)=>void;save:()=>Promise<number>;onPlan:(p:PlanRequest)=>void;onError:(message:string)=>void;onChanged:()=>void;onDerive:()=>void};
type Position={x:number;y:number};
type Drag={mode:'pan'|'marquee'|'node'|'link';id:string;at:Position;offset:Position;origin:Position;nodes:string[]};
const message=(e:unknown)=>e instanceof Error?e.message:'操作失败';
const id=()=>crypto.randomUUID();
const clamp=(n:number)=>Math.min(6,Math.max(.12,n));

function Schedule({artwork:a,selected,select}:Pick<Props,'artwork'|'selected'|'select'>) {
  const nodes=a.content.nodes;
  const begin=useRef<number|null>(null);
  const choose=(from:number,to:number)=>select(nodes.slice(Math.min(from,to),Math.max(from,to)+1).map(n=>n.id));
  const first=Math.min(...nodes.map(n=>Date.parse(n.plan!.start)));
  const last=Math.max(...nodes.map(n=>Date.parse(n.plan!.end)));
  const days=Math.max(1,1+(last-first)/86400000);
  return <div className="aw-scroll">
    <div className="aw-schedule" style={{minWidth:Math.min(2600,Math.max(700,days*38+240))}}>
      <div><strong>计划节点</strong><div className="aw-range">
        {Array.from({length:Math.min(14,days)},(_,i)=><small key={i}>{new Date(first+Math.floor(i*days/Math.min(14,days))*86400000).toISOString().slice(5,10)}</small>)}
      </div></div>
      {nodes.map((n,i)=>{
        const plan=n.plan!,before=(Date.parse(plan.start)-first)/86400000;
        const span=1+(Date.parse(plan.end)-Date.parse(plan.start))/86400000;
        return <div key={n.id}>
          <div className="aw-plan-pick">
            <input type="checkbox" checked={selected.includes(n.id)} aria-label={'选取 '+n.label} onChange={e=>select(e.target.checked?[...selected,n.id]:selected.filter(id=>id!==n.id))}/>
            <Button variant={selected.includes(n.id)?'primary':'ghost'} onClick={e=>e.shiftKey&&selected.length?choose(nodes.findIndex(v=>v.id===selected[0]),i):select([n.id])}>{n.label}</Button>
          </div>
          <div className="aw-track">
            <Button aria-label={n.label+' '+plan.start+' 至 '+plan.end} className={'aw-bar'+(selected.includes(n.id)?' active':'')}
              style={{marginLeft:(100*before/days)+'%',width:(100*span/days)+'%'}}
              onPointerDown={e=>{begin.current=i;e.currentTarget.setPointerCapture(e.pointerId);}}
              onPointerMove={e=>{
                if(begin.current==null)return;
                const row=document.elementFromPoint(e.clientX,e.clientY)?.closest('.aw-schedule>div');
                if(row?.parentElement){
                  const index=Array.from(row.parentElement.children).indexOf(row)-1;
                  if(index>=0)choose(begin.current,index);
                }
              }}
              onPointerUp={()=>{begin.current=null;}} onPointerCancel={()=>{begin.current=null;}}
              onClick={e=>{if(!e.detail||selected.length<2||!selected.includes(n.id))select([n.id]);}}/>
          </div>
        </div>;
      })}
    </div>
  </div>;
}

function Links({n,patch,onError}:{n:Vertex;patch:(value:Partial<Vertex>)=>void;onError:Props['onError']}) {
  const [q,setQ]=useState('');
  const [options,setOptions]=useState<{id:string;text:string;field:'productId'|'orderId'}[]>([]);
  async function find(products:boolean){
    try {
      const query='?q='+encodeURIComponent(q);
      if(products){
        const v=await api<{products:{id:string;model:string;name:string}[]}>('products'+query);
        setOptions(v.products.map(p=>({id:p.id,text:p.model+' '+p.name,field:'productId'})));
      }else{
        const v=await api<{orders:{id:string;orderNo:string}[]}>('orders'+query);
        setOptions(v.orders.map(o=>({id:o.id,text:o.orderNo,field:'orderId'})));
      }
    }catch(e){onError(message(e));}
  }
  return <details><summary>关联产品与订单</summary>
    {n.productId&&<p><Link href={'/products/'+n.productId}>查看产品 ↗</Link> <Button onClick={()=>patch({productId:undefined})}>解除</Button></p>}
    {n.orderId&&<p><Link href={'/orders/detail/'+n.orderId}>查看订单 ↗</Link> <Button onClick={()=>patch({orderId:undefined})}>解除</Button></p>}
    <Input placeholder="型号或订单号" aria-label="查询要关联的记录" value={q} onChange={e=>setQ(e.target.value)} maxLength={80}/>
    <div className="aw-tools"><Button onClick={()=>void find(true)}>查产品</Button><Button onClick={()=>void find(false)}>查订单</Button></div>
    <div className="aw-list">{options.map(o=><Button key={o.id} onClick={()=>{patch({[o.field]:o.id});setOptions([]);}}>{o.text}</Button>)}</div>
  </details>;
}
export function GraphEditor({artwork:a,selected,select,onChange,save,onPlan,onError,onChanged,onDerive}:Props) {
  const c=a.content,flow=a.kind==='flow',timeline=a.kind==='timeline';
  const [offset,setOffset]=useState({x:0,y:0}),[zoom,setZoom]=useState(1),[outline,setOutline]=useState(false);
  const [pointer,setPointer]=useState<Position>(),[delta,setDelta]=useState<Position>();
  const [patchAI,setPatchAI]=useState<BranchSuggestion>(),[busy,setBusy]=useState(false);
  const [editMode,setEditMode]=useState<EditMode>('expand'),[goal,setGoal]=useState('');
  const [mode,setMode]=useState<'pan'|'marquee'>('pan');
  const original=useRef(c),drag=useRef<Drag|null>(null),pinch=useRef(0);
  const pointers=useRef(new Map<number,Position>());
  const n=c.nodes.find(v=>v.id===selected[0])??c.nodes[0];
  const root=c.nodes.find(v=>!c.edges.some(e=>e.to===v.id))??c.nodes[0];
  const childSet=descendants(c,n.id);
  const rows=members(c,n.id,a.kind);
  const active=a.rows.filter(r=>rows.includes(r.id));
  const tasks=a.tasks.filter(t=>t.nodeId===n.id);
  const scene=drawGraph(a,selected);
  const visual=delta?drawGraph({...a,content:{...c,nodes:c.nodes.map(v=>selected.includes(v.id)?{...v,x:v.x+delta.x,y:v.y+delta.y}:v)}},selected):scene;
  const box={x:scene.x+scene.w/2-scene.w/zoom/2-offset.x,y:scene.y+scene.h/2-scene.h/zoom/2-offset.y,w:scene.w/zoom,h:scene.h/zoom};
  const fit=()=>{setOffset({x:0,y:0});setZoom(1);};
  const change=(value:Content)=>{
    const result=documentSchema.safeParse({kind:a.kind,content:value});
    if(result.success){onChange(value);return true;}
    onError(result.error.issues[0].message);return false;
  };
  function patch(values:Partial<Vertex>){onChange({...c,nodes:c.nodes.map(m=>m.id===n.id?{...n,...values}:m)});}
  function reposition(from:string,to:string) {
    if(flow) {
      const previous=c.edges.filter(e=>e.from===from);
      const connect={from,to,label:'条件 '+(previous.length+1)};
      change({...c,edges:[...c.edges,connect]});
    }else if(from!==root.id){
      change(positions({...c,edges:c.edges.map(e=>e.to===from?{...e,from:to}:e)}));fit();
    }
  }
  function add(labels:string[],sibling=false,duplicate=false) {
    const parent=sibling?c.edges.find(e=>e.to===n.id)?.from:n.id;
    if(!parent)return;
    const next=structuredClone(c);
    const chosen:string[]=[];
    for(const name of labels){
      const nodeId=id(),v=duplicate?{...structuredClone(n),id:nodeId,locked:false}:vertex(nodeId,name);
      chosen.push(nodeId);
      if(timeline) {
        v.plan={...n.plan!,depends:[]};
        next.nodes.push(v);
      }else if(flow){
        const outgoing=next.edges.find(e=>e.from===parent)??next.edges.find(e=>e.to===parent);
        if(!outgoing)return;
        next.nodes.push({...v,type:'process'});
        next.edges.push({from:nodeId,to:outgoing.to,label:''});
        outgoing.to=nodeId;
      }else{
        next.nodes.push(v);
        next.edges.push({from:parent,to:nodeId,label:''});
        next.nodes.find(x=>x.id===parent)!.collapsed=false;
      }
    }
    if(change(timeline?next:positions(next))){select(chosen);fit();}
  }
  function decision(){
    const next=structuredClone(c),v=next.nodes.find(x=>x.id===n.id)!;
    const end={...vertex(id(),'结束'),type:'end' as const};
    v.type='decision';
    next.edges.filter(e=>e.from===n.id).forEach((e,i)=>e.label=i?'条件 '+(i+1):'是');
    next.edges.push({from:n.id,to:end.id,label:'否'});
    next.nodes.push(end);
    change(positions(next));fit();
  }
  function remove() {
    if(!timeline&&n.id===root.id)return;
    const ids=flow||timeline?new Set([n.id]):childSet;
    const edges=c.edges.filter(e=>!ids.has(e.from)&&!ids.has(e.to));
    if(flow) {
      const out=c.edges.filter(e=>e.from===n.id);
      if(out.length===1)for(const e of c.edges.filter(e=>e.to===n.id))edges.push({...e,to:out[0].to});
    }
    const nodes=c.nodes.filter(v=>!ids.has(v.id)).map(v=>v.plan?{...v,plan:{...v.plan,depends:v.plan.depends.filter(id=>!ids.has(id))}}:v);
    if(change({...c,nodes,edges})){select([nodes[0].id]);fit();}
  }
  async function plan(kind:PlanRequest['kind']){
    try{
      const revision=await save();
      onPlan({artifactId:a.id,nodeId:n.id,revision,customerIds:rows,title:n.label,sourceId:rows.length?a.sourceId:null,kind});
    }catch(e){onError(message(e));}
  }
  async function expand(){
    setBusy(true);setPatchAI(undefined);onError('');
    try {
      const baseRevision=await save();original.current=c;
      const result=await api<BranchSuggestion>('assistant/artifacts/'+a.id+'/suggest','POST',{baseRevision,nodeId:n.id,clientId:id(),mode:editMode,goal});
      setPatchAI(result);
    }catch(e){onError(message(e));}finally{setBusy(false);}
  }
  const stale=patchAI&&(a.revision!==patchAI.baseRevision||original.current!==c||patchAI.nodeId!==n.id);
  async function acceptSuggestion(){
    if(!patchAI||stale||busy)return;
    setBusy(true);
    try{
      const {content,diff}=applyBranchPatch(a,n.id,patchAI.patch);
      if(JSON.stringify(diff)!==JSON.stringify(patchAI.diff))throw Error('预览与当前内容不同，请重新生成');
      onChange(content);setPatchAI(undefined);setGoal('');fit();
      await save();
    }catch(e){onError(message(e));}finally{setBusy(false);}
  }
  function point(e:PointerEvent<SVGSVGElement>){
    const matrix=e.currentTarget.getScreenCTM()!;
    return new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
  }
  function down(e:PointerEvent<SVGSVGElement>){
    if(e.button!==0)return;
    const target=(e.target as SVGElement).dataset.target??'';
    const key=target.replace(/^port:/,'');
    const isPort=target.startsWith('port:');
    const current=point(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pointers.current.size>1){drag.current=null;setDelta(undefined);return;}
    const nodes=selected.includes(key)?selected:[key];
    if(key)select(nodes);
    drag.current={mode:key?isPort?'link':'node':e.shiftKey?'marquee':mode,id:key,at:current,offset,origin:{x:e.clientX,y:e.clientY},nodes};
  }
  function move(e:PointerEvent<SVGSVGElement>){
    if(!pointers.current.has(e.pointerId))return;
    pointers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pointers.current.size===2) {
      const [p,q]=[...pointers.current.values()];
      const distance=Math.hypot(p.x-q.x,p.y-q.y);
      if(pinch.current>0)setZoom(clamp(zoom*distance/pinch.current));
      pinch.current=distance;return;
    }
    const d=drag.current;if(!d)return;
    const pos=point(e);
    if(d.mode==='pan'){
      const scale=e.currentTarget.getScreenCTM()!.a;
      setOffset({x:d.offset.x+(e.clientX-d.origin.x)/scale,y:d.offset.y+(e.clientY-d.origin.y)/scale});
    }else if(d.mode==='node')setDelta({x:pos.x-d.at.x,y:pos.y-d.at.y});
    else setPointer(pos);
  }
  function up(e:PointerEvent<SVGSVGElement>){
    const d=drag.current;
    pointers.current.delete(e.pointerId);pinch.current=0;drag.current=null;setPointer(undefined);setDelta(undefined);
    if(!d||e.type==='pointercancel')return;
    const {x,y}=point(e);
    if(d.mode==='marquee'){
      const choices=c.nodes.filter(n=>n.x>=Math.min(x,d.at.x)&&n.x<=Math.max(x,d.at.x)&&n.y>=Math.min(y,d.at.y)&&n.y<=Math.max(y,d.at.y));
      if(choices.length)select(choices.map(v=>v.id));
      return;
    }
    if(d.mode==='pan')return;
    const target=c.nodes.find(v=>v.id!==d.id&&Math.abs(x-v.x)<108&&Math.abs(y-v.y)<nodeHeight(v)/2);
    if(target&&(d.mode==='link'||(!flow&&d.nodes.length===1&&d.id!==root.id)))return reposition(d.id,target.id);
    if(d.mode==='node'&&Math.hypot(x-d.at.x,y-d.at.y)>3)
      change({...c,nodes:c.nodes.map(v=>d.nodes.includes(v.id)?{...v,x:Math.round(v.x+x-d.at.x),y:Math.round(v.y+y-d.at.y),locked:true}:v)});
  }
  const at=drag.current?.at;
  return <div className="aw-stack">
    <div className="aw-tools aw-graph-tools">
      {!timeline&&<>
        <Button onClick={()=>add([flow?'新步骤':'新分支'])}><Plus size={16}/>{flow?'添加步骤':'子节点'}</Button>
        {flow?<Button onClick={decision} disabled={n.type!=='process'}><GitBranch size={16}/>判断分支</Button>
          :<Button disabled={n.id===root.id} onClick={()=>add(['同级分支'],true)}>同级节点</Button>}
        <Button aria-label="缩小" onClick={()=>setZoom(clamp(zoom/1.25))}><Minus size={16}/></Button>
        <Button aria-label="放大" onClick={()=>setZoom(clamp(zoom*1.25))}><Plus size={16}/></Button>
        <Button aria-label="适应画布" onClick={fit}><Expand size={16}/></Button>
        <Button variant={mode==='marquee'?'primary':'secondary'} onClick={()=>setMode(mode==='pan'?'marquee':'pan')}>框选</Button>
        <Button onClick={()=>{onChange(positions({...c,direction:c.direction==='right'?'down':'right'}));fit();}}>切换方向</Button>
        <Button onClick={()=>setOutline(!outline)}><ListTree size={16}/>{outline?'画布':'大纲'}</Button>
      </>}
      {timeline&&<><Badge>计划不会自动建任务</Badge><Button onClick={()=>add(['新计划'])}>添加计划</Button></>}
      <Button onClick={()=>add([n.label],!timeline&&!flow,true)} disabled={!timeline&&!flow&&n.id===root.id}><Copy size={16}/>复制节点</Button>
      <Button onClick={remove} disabled={n.id===root.id&&!timeline||c.nodes.length<=1}><Trash2 size={16}/>删除</Button>
    </div>
    {timeline&&<small>拖动条形或勾选多行，可按计划逐项预览任务。已选 {selected.length} 项。</small>}
    {timeline&&selected.length>1&&<PlanPreviews artwork={a} selected={selected} save={save} onChanged={onChanged}/>}
    <div className={'aw-graph'+(timeline?' aw-timeline':'')}>
      <div className="aw-stack">
        {timeline?<Schedule artwork={a} selected={selected} select={select}/>:outline?
          <div className="aw-list">{c.nodes.map(v=><Button key={v.id} variant={n.id===v.id?'primary':'secondary'} onClick={()=>select([v.id])}>{v.label}</Button>)}</div>:
          <svg className="aw-board" tabIndex={0} role="application" aria-label="画布，方向键移动节点，Tab 新增子节点请使用上方工具栏，回车新增节点"
            viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
            onKeyDown={e=>{
              if(e.key.startsWith('Arrow')){
                e.preventDefault();
                patch({locked:true,x:n.x+(e.key==='ArrowRight'?12:e.key==='ArrowLeft'?-12:0),y:n.y+(e.key==='ArrowDown'?12:e.key==='ArrowUp'?-12:0)});
              }else if(e.key==='Delete')remove();
              else if(e.key==='Enter'){e.preventDefault();add(['新节点']);}
            }}>
            <Marks scene={visual}/>
            {at&&pointer&&(drag.current?.mode==='marquee'?<rect x={Math.min(at.x,pointer.x)} y={Math.min(at.y,pointer.y)} width={Math.abs(at.x-pointer.x)} height={Math.abs(at.y-pointer.y)} fill="var(--bos-green)" opacity={.2}/>:<line x1={at.x} y1={at.y} x2={pointer.x} y2={pointer.y} stroke="var(--bos-green)" strokeWidth={2}/>)}
          </svg>}
        {!timeline&&<small>{flow?'拖动选中节点右侧的圆点连线，点击判断分支新增两个条件。':'拖动节点调整位置，拖到其他节点上可更改上级。异议可能重叠，按客户去重。'}</small>}
      </div>
      <div className="aw-stack aw-inspector">
        <Typography as="h3">{timeline?'计划详情':'节点属性'}{selected.length>1?' · 已框选 '+selected.length+' 项':''}</Typography>
        <select className="bos-input" aria-label="选择节点" value={n.id} onChange={e=>select([e.target.value])}>
          {c.nodes.map(v=><option key={v.id} value={v.id}>{v.label}</option>)}
        </select>
        <Input aria-label="节点文字" value={n.label} maxLength={160} onChange={e=>patch({label:e.target.value})}/>
        {!timeline&&<div className="aw-tools">
          <select aria-label="节点颜色" className="bos-input" value={n.tone} onChange={e=>patch({tone:e.target.value as Vertex['tone']})}>
            <option value="normal">默认</option><option value="green">深绿</option><option value="warning">提醒</option>
          </select>
          <label><input type="checkbox" checked={n.locked} onChange={e=>patch({locked:e.target.checked})}/>锁定布局</label>
        </div>}
        {flow&&c.edges.filter(e=>e.from===n.id).map(edge=><div className="aw-tools" key={edge.to}>
          <label>至 {c.nodes.find(v=>v.id===edge.to)?.label}<Input aria-label="连线条件" placeholder="条件" value={edge.label} maxLength={36}
            onChange={e=>onChange({...c,edges:c.edges.map(link=>link===edge?{...link,label:e.target.value}:link)})}/></label>
          <Button aria-label="删除连线" onClick={()=>change({...c,edges:c.edges.filter(e=>e!==edge)})}><Trash2 size={16}/></Button>
        </div>)}
        {n.plan&&<>
          <label>开始<Input aria-label="计划开始日" type="date" value={n.plan.start} onChange={e=>{if(e.target.value)patch({plan:{...n.plan!,start:e.target.value}});}}/></label>
          <label>结束<Input aria-label="计划结束日" type="date" value={n.plan.end} onChange={e=>{if(e.target.value)patch({plan:{...n.plan!,end:e.target.value}});}}/></label>
          <label>计划负责人<Input value={n.plan.assignee} onChange={e=>patch({plan:{...n.plan!,assignee:e.target.value}})}/></label>
          <select aria-label="计划状态" className="bos-input" value={n.plan.status} onChange={e=>patch({plan:{...n.plan!,status:e.target.value as '待处理'|'进行中'|'已完成'}})}>
            <option>待处理</option><option>进行中</option><option>已完成</option>
          </select>
          <details><summary>前置依赖 · {n.plan.depends.length}</summary>{c.nodes.filter(v=>v.id!==n.id).map(v=>
            <label key={v.id}><input type="checkbox" checked={n.plan!.depends.includes(v.id)} onChange={e=>{
              const depends=e.target.checked?[...n.plan!.depends,v.id]:n.plan!.depends.filter(id=>id!==v.id);
              patch({plan:{...n.plan!,depends}});
            }}/>{v.label}</label>)}</details>
          <small>负责人仅用于排计划，真实任务执行人以操作预览为准。</small>
        </>}
        {a.kind==='mindmap'&&<>
          {n.id!==root.id&&<label>上级<select aria-label="上级节点" className="bos-input" value={c.edges.find(e=>e.to===n.id)?.from} onChange={e=>reposition(n.id,e.target.value)}>
            {c.nodes.filter(v=>!childSet.has(v.id)).map(v=><option key={v.id} value={v.id}>{v.label}</option>)}
          </select></label>}
          <div className="aw-tools">
            {childSet.size>1&&<Button onClick={()=>patch({collapsed:!n.collapsed})}><ChevronDown size={14}/>{n.collapsed?'展开':'折叠'}</Button>}
            <select aria-label="AI 局部编辑方式" className="bos-input" value={editMode} disabled={busy}
              onChange={e=>{setEditMode(e.target.value as EditMode);setPatchAI(undefined);}}>
              {Object.entries(editModes).map(([k,v])=><option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <Input aria-label="局部编辑目标" placeholder="可选，描述希望如何调整" value={goal} maxLength={200} disabled={busy}
            onChange={e=>{setGoal(e.target.value);setPatchAI(undefined);}}/>
          {editMode==='link'&&<small>仅可将本节点已有的客户、产品或订单关联到直接子节点。最多检查前 40 位客户及 40 个直接子节点。</small>}
          {(editMode==='reorder'||editMode==='remove')&&<small>只检查前 40 个直接子节点，保留已锁定位置。删除仅限没有下级的节点。</small>}
          <Button onClick={()=>void expand()} disabled={busy}><Sparkles size={14}/>{busy?'处理中':'AI '+editModes[editMode]}</Button>
          {patchAI&&<section className="aw-stack" aria-label="AI 局部修改预览" aria-live="polite">
            <Badge>修改预览 · v{patchAI.baseRevision} · {patchAI.model}</Badge>
            {patchAI.diff.map((s,i)=><p key={i}>{s}</p>)}
            {stale?<small>节点或版本已变化，请保留手工修改并重新生成。</small>:
              <Button disabled={busy} variant="primary" onClick={()=>void acceptSuggestion()}>{patchAI.patch.mode==='expand'?'应用新增节点':'应用'+editModes[patchAI.patch.mode]+'建议'}</Button>}
            <Button onClick={()=>setPatchAI(undefined)}>放弃建议</Button>
          </section>}
        </>}
        {a.rows.length>0&&<details>
          <summary>直接关联客户 · {n.customers.length}</summary>
          <div className="aw-evidence">{a.rows.map(r=><label key={r.id}><input type="checkbox" checked={n.customers.includes(r.id)} onChange={e=>patch({customers:e.target.checked?[...n.customers,r.id]:n.customers.filter(v=>v!==r.id)})}/>{r.name} · {r.city}</label>)}</div>
        </details>}
        <Links key={n.id} n={n} patch={patch} onError={onError}/>
        {active.length>0&&<>
          <Typography as="h3">查看依据 · {active.length} 人</Typography><Evidence rows={active}/>
          <div className="aw-tools">
            <Button onClick={()=>void plan('inspect')}>选取这些客户</Button><Button onClick={()=>void plan('tag')}>添加标签</Button>
            {a.kind==='mindmap'&&<Button onClick={onDerive}>生成 14 天计划</Button>}
          </div>
        </>}
        {(!timeline||selected.length===1)&&<Button variant="primary" onClick={()=>void plan('task')}>{active.length?'创建跟进任务':'创建个人任务'}</Button>}
        {tasks.map((t,i)=><Link key={t.taskId} href={'/tasks?view=ALL&taskId='+encodeURIComponent(t.taskId)}>任务 {i+1} · {taskLabels[t.status as keyof typeof taskLabels]||t.status} ↗</Link>)}
      </div>
    </div>
  </div>;
}
