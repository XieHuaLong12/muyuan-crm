'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, EmptyState, Input, Table, Typography } from '@/components/ui/bos';
import { chartGroups, chartStyles, dimensions, display, filterRows, type Artwork, type Content, type CustomerFact } from '@/lib/assistant-canvas';
import { drawChart, type Scene } from '@/lib/canvas-drawing';
import { purchases, stages } from '@/lib/constants';

const TrendChart=dynamic(()=>import('./trend-chart'),{ssr:false});

export function Marks({scene}:{scene:Scene}) {
  return <>{scene.marks.map(({tag:Tag,props,text,target},i)=><Tag key={i} {...props} data-target={target}>{text}</Tag>)}</>;
}

export function Evidence({rows}:{rows:CustomerFact[]}){
  const [limit,setLimit]=useState(20);
  return <div className="aw-evidence">
    {rows.slice(0,limit).map(r=><div key={r.id}>
      <Link href={'/customers/'+encodeURIComponent(r.id)}>{r.name} ↗</Link>
      <small>{[r.country,r.city].filter(Boolean).join(' · ')} · {r.objections.join('、')||'待核实'}</small>
      {r.evidence&&<p>{r.evidence}</p>}
    </div>)}
    {rows.length>limit&&<Button onClick={()=>setLimit(limit+20)}>再显示 20 人</Button>}
  </div>;
}
type Props={artwork:Artwork;onChange:(c:Content)=>void};
export function ChartEditor({artwork:a,onChange}:Props){
  const c=a.content.chart;
  const [index,setIndex]=useState(-1);
  const groups=chartGroups(a),scene=drawChart(a),rows=filterRows(a.rows,c);
  const update=(patch:Partial<typeof c>)=>{
    setIndex(-1);
    const chart={...c,...patch};
    if(chart.dimension==='objections'&&chart.style==='ring')chart.style='bar';
    if(chart.style==='line'&&patch.style){chart.dimension='day';chart.order='name';}
    if(chart.style==='map')chart.dimension='country';
    onChange({...a.content,chart});
  };
  const ids=new Set(groups[index]?.ids||[]);
  return <div className="aw-stack">
    <div className="aw-tools">
      <select className="bos-input" value={c.style} onChange={e=>update({style:e.target.value as typeof c.style})} aria-label="图表类型">
        {Object.entries(chartStyles).map(([k,v])=><option key={k} value={k} disabled={k==='ring'&&c.dimension==='objections'}>{v}</option>)}
      </select>
      <select className="bos-input" value={c.dimension} disabled={['funnel','sankey','map'].includes(c.style)} onChange={e=>update({dimension:e.target.value as typeof c.dimension})} aria-label="分组维度">
        {Object.entries(dimensions).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select>
      <select className="bos-input" value={c.metric} onChange={e=>update({metric:e.target.value as typeof c.metric})} aria-label="图表指标">
        <option value="all">客户人数</option><option value="qualified">有效客户</option><option value="sentQuote">已发报价</option>
      </select>
      <select className="bos-input" value={c.order} onChange={e=>update({order:e.target.value as typeof c.order})} aria-label="排序">
        <option value="count">人数降序</option><option value="reverse">人数升序</option><option value="name">名称或日期升序</option>
      </select>
      <Input aria-label="筛选这批客户" placeholder="姓名、城市、阶段、异议" value={c.filter} maxLength={80} onChange={e=>update({filter:e.target.value})}/>
      <label><input type="checkbox" checked={c.excludeRetail} onChange={e=>update({excludeRetail:e.target.checked})}/>排除零售客户</label>
      <label>询盘起日<Input type="date" value={c.from||''} onChange={e=>update({from:e.target.value||undefined})}/></label>
      <label>止日<Input type="date" value={c.to||''} onChange={e=>update({to:e.target.value||undefined})}/></label>
    </div>
    {rows.length?<div className="aw-scroll">
      {c.style==='line'||c.style==='bar'?<TrendChart artwork={a} select={setIndex}/>:
      <svg aria-label={chartStyles[c.style]} role="img" viewBox={`0 0 ${scene.w} ${scene.h}`} style={{display:'block',width:'100%',minWidth:Math.max(480,scene.w*.8)}} onClick={e=>{
        const value=(e.target as SVGElement).dataset.target;
        if(value!=null)setIndex(Number(value));
      }}><Marks scene={scene}/></svg>}
    </div>:<EmptyState title="暂无匹配数据" description="请调整日期或从客户查询结果新建图表。"/>}
    {groups[index]&&<div className="aw-stack">
      <Typography as="h3">{groups[index].label} · {ids.size} 人</Typography>
      <Evidence rows={rows.filter(r=>ids.has(r.id))}/>
    </div>}
    <Table caption="图表数据与依据" headings={['分组','人数','分母','占比','明细']}>
      {groups.map((g,i)=><tr key={g.label}><td>{g.label}</td><td>{g.ids.length}</td><td>{rows.length||'—'}</td>
        <td>{rows.length?(100*g.ids.length/rows.length).toFixed(1)+'%':'—'}</td><td><Button onClick={()=>setIndex(index===i?-1:i)}>{index===i?'收起':'查看依据'}</Button></td></tr>)}
    </Table>
  </div>;
}

export function DocumentEditor({artwork:a,onChange}:Props) {
  const c=a.content;
  const [page,setPage]=useState(0);
  const update=(i:number,patch:Partial<Content['sections'][number]>)=>onChange({...c,sections:c.sections.map((s,index)=>index===i?{...s,...patch}:s)});
  const move=(i:number,offset:number)=>{
    const sections=[...c.sections];sections.splice(i+offset,0,...sections.splice(i,1));onChange({...c,sections});
  };
  const label=a.kind==='slides'?'演示页':'章节';
  return <div className="aw-stack">
    {c.sections.map((s,i)=><section key={i} className={'aw-section'+(a.kind==='slides'?' aw-slide':'')}>
      <div className="aw-tools">
        <Badge>{label} {i+1}</Badge>
        <Input className="aw-title" aria-label={label+'标题'} value={s.title} maxLength={160} onChange={e=>update(i,{title:e.target.value})}/>
        <Button aria-label={'上移'+label} disabled={!i} onClick={()=>move(i,-1)}><ArrowUp size={16}/></Button>
        <Button aria-label={'下移'+label} disabled={i===c.sections.length-1} onClick={()=>move(i,1)}><ArrowDown size={16}/></Button>
        <Button aria-label={'移除'+label} onClick={()=>onChange({...c,sections:c.sections.filter((_,j)=>i!==j)})}><Trash2 size={16}/></Button>
      </div>
      <textarea className="bos-input" aria-label={label+'正文'} value={s.body} rows={Math.min(14,Math.max(3,s.body.split('\n').length+1))} maxLength={10000}
        onChange={e=>update(i,{body:e.target.value})} placeholder="补充正文、图注或建议"/>
    </section>)}
    <Button onClick={()=>onChange({...c,sections:[...c.sections,{title:'新'+label,body:''}]})}><Plus size={16}/>添加{label}</Button>
    {a.rows.length>0&&<>
      <Typography as="h3">查询明细 · {a.rows.length} 位客户</Typography>
      <small>事实来自保存的查询快照。人工假设仅保存在这份作品中。</small>
      <Table caption="查询依据" headings={['客户','城市','询盘日','采购身份','当前阶段','已发报价','异议','人工假设']}>
        {a.rows.slice(page*25,(page+1)*25).map(r=><tr key={r.id}>
          <td><Link href={'/customers/'+encodeURIComponent(r.id)}>{r.name} ↗</Link></td><td>{r.city||'—'}</td><td>{r.day||'—'}</td>
          <td>{display(purchases,r.purchaseType)}</td><td>{display(stages,r.stage)}</td><td>{r.sentQuote?'是':'否'}</td>
          <td>{r.objections.join('、')}</td>
          <td><Input aria-label={r.name+' 人工假设'} value={c.notes.find(n=>n.id===r.id)?.note||''} maxLength={300} onChange={e=>{
            const notes=c.notes.filter(n=>n.id!==r.id);
            if(e.target.value)notes.push({id:r.id,note:e.target.value});
            onChange({...c,notes});
          }}/></td>
        </tr>)}
      </Table>
      {a.rows.length>25&&<div className="aw-tools"><Button disabled={!page} onClick={()=>setPage(page-1)}>上一页</Button>
        <Button disabled={(page+1)*25>=a.rows.length} onClick={()=>setPage(page+1)}>下一页</Button></div>}
    </>}
  </div>;
}
