import { z } from 'zod';
import { purchases, sources, stages } from './constants';

export const kinds = {mindmap:'思维导图',flow:'流程图',chart:'数据图表',table:'分析表',document:'文稿',slides:'演示汇报',timeline:'14 天计划'};
export const chartStyles = {bar:'分组柱状图',line:'趋势折线',ring:'环形图',funnel:'销售漏斗',heat:'二维矩阵',scatter:'散点图',sankey:'来源流向',map:'国家分布'};
export const dimensions = {city:'城市',country:'国家',source:'来源',purchaseType:'采购身份',stage:'当前阶段',day:'询盘日期',objections:'异议'};
export const formats = {xlsx:'Excel',csv:'CSV',docx:'Word',pptx:'PowerPoint',pdf:'PDF',svg:'SVG',png:'PNG',md:'Markdown',html:'静态网页',json:'导图 JSON'};
export type Format = keyof typeof formats;
export type Kind = keyof typeof kinds;
export const exportOptions: Record<Kind, Format[]> = {
  mindmap:['svg','png','pdf','md','json','xlsx','csv'],flow:['svg','png','pdf','md'],
  chart:['svg','png','pdf','xlsx','csv','pptx'],table:['xlsx','csv','pdf','docx','html','md','pptx'],
  timeline:['xlsx','pdf','csv'],document:['docx','pdf','md','html','xlsx','csv','pptx'],slides:['pptx','pdf','docx','md','html']
};
export const key = z.string().trim().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/, '无效引用');
export const label = z.string().trim().min(1,'请填写标题').max(160,'标题最多 160 字');
export const kindSchema=z.enum(['mindmap','flow','chart','table','document','slides','timeline']);
const date=z.string().date('请填写正确日期');
const node=z.object({
  id:key, label, x:z.number().finite().min(-30000).max(30000), y:z.number().finite().min(-30000).max(30000),
  type:z.enum(['start','process','decision','end']).default('process'),
  collapsed:z.boolean().default(false),locked:z.boolean().default(false),tone:z.enum(['normal','green','warning']).default('normal'),
  customers:z.array(key).max(10000).default([]),productId:key.optional(),orderId:key.optional(),
  plan:z.object({start:date,end:date,assignee:label,status:z.enum(['待处理','进行中','已完成']),depends:z.array(key).max(64)}).strict().optional(),
}).strict();
const edge=z.object({from:key,to:key,label:z.string().trim().max(36).default('')}).strict();
const chart=z.object({
  style:z.enum(['bar','line','ring','funnel','heat','scatter','sankey','map']).default('bar'),
  dimension:z.enum(['city','country','source','purchaseType','stage','day','objections']).default('city'),
  metric:z.enum(['all','qualified','sentQuote']).default('all'),
  order:z.enum(['count','name','reverse']).default('count'),
  filter:z.string().trim().max(80).default(''),from:date.optional(),to:date.optional(),
  excludeRetail:z.boolean().default(false)
}).strict();
const unique=(values:string[])=>values.length===new Set(values).size;
export const contentSchema=z.object({
  comparisonId:key.optional(),
  nodes:z.array(node).max(240).default([]), edges:z.array(edge).max(480).default([]),
  sections:z.array(z.object({title:label,body:z.string().max(10000)}).strict()).max(100).default([]),
  chart:chart.default({}), direction:z.enum(['right','down']).default('right'),
  notes:z.array(z.object({id:key,note:z.string().max(300)}).strict()).max(500).default([])
}).strict();
export const documentSchema=z.object({kind:kindSchema,content:contentSchema}).strict().superRefine(({kind,content:c},ctx)=>{
  const fail=(message:string)=>ctx.addIssue({code:'custom',message});
  if (JSON.stringify(c).length>500000) return fail('内容过长，请拆成多个作品');
  if (c.chart.style==='ring' && c.chart.dimension==='objections') return fail('客户异议可重叠，不能用环图表示');
  if (c.chart.from && c.chart.to && c.chart.to<c.chart.from) return fail('结束日期早于开始日期');
  if (kind!=='mindmap' && kind!=='flow' && kind!=='timeline') {
    if(c.nodes.length||c.edges.length)fail('此类型不能包含节点与连线');
    return;
  }
  const ids=new Set(c.nodes.map(n=>n.id));
  if (!ids.size || ids.size!==c.nodes.length) return fail('需要至少一个节点，且节点编号不可重复');
  if (kind==='timeline' && c.edges.length) return fail('计划只能设置前置依赖');
  if (c.nodes.some(n=>kind==='timeline' ? !n.plan : n.plan))return fail('节点和计划类型不匹配');
  const links=kind==='timeline' ? c.nodes.flatMap(n=>n.plan!.depends.map(from=>({from,to:n.id}))) : c.edges;
  if (!unique(links.map(e=>e.from+'>'+e.to)) || links.some(e=>!ids.has(e.from)||!ids.has(e.to)||e.from===e.to))return fail('连线重复、自连或指向不存在的节点');
  const incoming=new Map<string,number>(), outgoing=new Map<string,string[]>();
  for (const {from,to} of links) {
    incoming.set(to,(incoming.get(to)||0)+1);
    outgoing.set(from,[...(outgoing.get(from)||[]),to]);
  }
  const roots=c.nodes.filter(n=>!incoming.has(n.id));
  if (kind==='mindmap' && (roots.length!==1 || links.length!==ids.size-1))return fail('导图必须有一个根节点，每个子节点只有一个上级');
  if (kind==='flow') {
    if (roots.length!==1 || roots[0].type!=='start' || c.nodes.filter(n=>n.type==='start').length!==1 || !c.nodes.some(n=>n.type==='end'))return fail('流程需要唯一起点及终点，其他节点必须接入流程');
    for(const n of c.nodes) {
      const out=c.edges.filter(e=>e.from===n.id);
      if (n.type==='end' ? out.length : !out.length) return fail('每个分支都需要出口，终点不能再连出');
      if(n.type==='decision' && (out.length<2 || out.some(e=>!e.label) || !unique(out.map(e=>e.label))))return fail('判断需要至少两个不同的条件出口');
    }
  }
  // Kahn 遍历，防止独立环与恶意深度输入。流程允许返回上一步，但必须能走到终点。
  const queue=roots.map(n=>n.id);
  for(const id of queue) for (const to of outgoing.get(id)??[]) {
    incoming.set(to,incoming.get(to)!-1);
    if(incoming.get(to)===0)queue.push(to);
  }
  if(kind==='flow') {
    const visit=(start:string[],reverse:boolean)=>{
      const seen=new Set(start);
      for(const id of seen) for (const e of c.edges) if((reverse?e.to:e.from)===id) seen.add(reverse?e.from:e.to);
      return seen.size;
    };
    if(visit([roots[0].id],false)!==ids.size||visit(c.nodes.filter(n=>n.type==='end').map(n=>n.id),true)!==ids.size)fail('流程包含孤立节点或无出口循环');
  } else if(queue.length!==ids.size) return fail('存在循环引用，请调整前置节点');
  if(kind==='timeline') {
    const plans=new Map(c.nodes.map(n=>[n.id,n.plan!]));
    for(const p of plans.values()) {
      if(p.start>p.end)return fail('结束日期不能早于起始日期');
      if(p.depends.some(id=>plans.get(id)!.end>p.start))return fail('请在前置计划结束后开始');
    }
  }
});
export type Content=z.infer<typeof contentSchema>;
export type Vertex=Content['nodes'][number];
export type CustomerFact={id:string;name:string;country:string;city:string;objections:string[];evidence?:string;day?:string;stage?:string;source?:string;purchaseType?:string;qualified?:boolean;sentQuote?:boolean;won?:boolean;replied?:boolean;countryCode?:string};
export type NodeTask={nodeId:string;taskId:string;customerId:string|null;status:string};
export type Artwork={id:string;threadId:string;kind:Kind;title:string;revision:number;sourceId:string|null;asOf:string;timezone:string;content:Content;rows:CustomerFact[];pinned:boolean;canPin:boolean;tasks:NodeTask[]};
export type PlanRequest={artifactId:string;nodeId:string;revision:number;customerIds:string[];title:string;kind:'task'|'tag'|'inspect';sourceId:string|null};
export type Summary=Pick<Artwork,'id'|'title'|'threadId'|'kind'|'revision'|'pinned'> & {updatedAt:string};
export function vertex(id:string,label:string,x=0,y=0,customers:string[]=[]):Vertex {
  return node.parse({id,label,x,y,customers});
}
export function descendants(c:Content,id:string,ignoreCollapsed=true) {
  const seen=new Set([id]);
  for(const v of seen) {
    if(!ignoreCollapsed&&c.nodes.find(n=>n.id===v)?.collapsed) continue;
    for(const edge of c.edges)if(edge.from===v)seen.add(edge.to);
  }
  return seen;
}
export function members(c:Content,id:string,kind:Kind) {
  const ids=kind==='mindmap'?descendants(c,id):new Set([id]);
  return [...new Set(c.nodes.filter(n=>ids.has(n.id)).flatMap(n=>n.customers))];
}
export function positions(c:Content):Content {
  const start=c.nodes.find(n=>!c.edges.some(e=>e.to===n.id));
  if(!start)return c;
  const depth=new Map([[start.id,0]]);
  for(const [id,level] of depth)for(const e of c.edges)if(e.from===id&&!depth.has(e.to))depth.set(e.to,level+1);
  const offsets=new Map<number,number>();
  return {...c,nodes:c.nodes.map(n=>{
    const d=depth.get(n.id)||0, i=offsets.get(d)||0;
    offsets.set(d,i+1);
    const count=c.nodes.filter(x=>depth.get(x.id)===d).length;
    const step=(i-(count-1)/2);
    if(n.locked)return n;
    return {...n,x:c.direction==='right'?d*288:step*242,y:c.direction==='right'?step*116:d*162};
  })};
}
export function defaultContent(kind:Kind,title:string,rows:CustomerFact[],day:string,actor:string,text='') {
  const c=contentSchema.parse({});
  if(kind==='mindmap') {
    c.nodes.push(vertex('root',title,0,0,rows.map(r=>r.id)));
    const groups=groupBy(rows,'objections');
    for(const [index,g] of groups.entries()) {
      const id='branch-'+index;
      c.nodes.push(vertex(id,g.label,0,0,g.ids));
      c.edges.push({from:'root',to:id,label:''});
    }
    return positions(c);
  }
  if(kind==='flow') {
    c.nodes=[{...vertex('start','开始'),type:'start'},vertex('process',title,288,0,rows.map(r=>r.id)),{...vertex('end','结束',576),type:'end'}];
    c.edges=[{from:'start',to:'process',label:''},{from:'process',to:'end',label:''}];
  } else if (kind==='timeline') {
    for(let i=0;i<14;i++) {
      const date=new Date(day+'T12:00Z');
      date.setUTCDate(date.getUTCDate()+i);
      const start=date.toISOString().slice(0,10), subset=rows.filter((_,index)=>Math.floor(index*14/rows.length)===i);
      const task=rows.length ? (subset.length ? '跟进客户' : '复核跟进进度') : '待安排';
      c.nodes.push({...vertex('plan-'+i,`第 ${i+1} 天 · ${task}`,0,i*54,subset.map(r=>r.id)),plan:{start,end:start,assignee:actor,status:'待处理',depends:i?['plan-'+(i-1)]:[]}});
    }
  } else if(kind==='slides'||kind==='document') {
    c.sections=text?[{title:'工作记录',body:text}]:[];
    c.sections.push({title:'待解决的问题',body:''},{title:'下一步计划',body:''});
  }
  return c;
}
export const display=(lookup:Record<string,string>,value?:string)=>value&&Object.hasOwn(lookup,value)?lookup[value]:value||'—';
export function groupBy(rows:CustomerFact[],dimension: keyof typeof dimensions) {
  const groups=new Map<string,string[]>();
  for(const r of rows) {
    const values=dimension==='objections'?r.objections.length?r.objections:['待核实']:[dimension==='stage'?display(stages,r.stage):dimension==='source'?display(sources,r.source):dimension==='purchaseType'?display(purchases,r.purchaseType):r[dimension]||'—'];
    for (const value of new Set(values)) {
      if(!groups.has(value))groups.set(value,[]);
      groups.get(value)!.push(r.id);
    }
  }
  return [...groups].map(([label,ids])=>({label,ids}));
}
export function filterRows(rows:CustomerFact[],c:Content['chart']) {
  return rows.filter(r=>(!c.excludeRetail || r.purchaseType!=='RETAILER') &&
    (c.metric==='all'||r[c.metric])&&(!c.filter||[r.city,r.country,r.name,r.stage,display(stages,r.stage),...r.objections].join(' ').toLowerCase().includes(c.filter.toLowerCase())) &&
    (!c.from || (r.day||'')>=c.from)&&(!c.to || (!!r.day&&r.day<=c.to)));
}
export function chartGroups(a:Artwork) {
  const c=a.content.chart, rows=filterRows(a.rows,c);
  if(c.style==='funnel') return [{label:'询盘',ids:rows.map(r=>r.id)},{label:'有效',ids:rows.filter(r=>r.qualified).map(r=>r.id)},{label:'已回复',ids:rows.filter(r=>r.replied).map(r=>r.id)},{label:'已发报价',ids:rows.filter(r=>r.sentQuote).map(r=>r.id)},{label:'已成交',ids:rows.filter(r=>r.won).map(r=>r.id)}];
  const grouped=rows.map(r=>{
    if(c.style==='map')return {...r,country:r.countryCode||'未匹配 · '+(r.country||'待核实')};
    if(c.style==='sankey')return {...r,country:display(sources,r.source)+' → '+display(stages,r.stage)};
    return r;
  });
  const groups=groupBy(grouped,c.style==='map'||c.style==='sankey'?'country':c.dimension);
  return groups.sort((a,b)=>c.order==='reverse'?a.ids.length-b.ids.length:c.order==='count'?b.ids.length-a.ids.length:a.label.localeCompare(b.label,'zh'));
}
export function asBranch(a:Artwork,id:string):Artwork {
  if(a.kind!=='mindmap'||!a.content.nodes.some(n=>n.id===id))throw Error('请选择导图分支');
  const ids=descendants(a.content,id);
  const customers=new Set(members(a.content,id,'mindmap'));
  return {...a,title:a.content.nodes.find(n=>n.id===id)!.label,rows:a.rows.filter(r=>customers.has(r.id)),content:{...a.content,nodes:a.content.nodes.filter(n=>ids.has(n.id)),edges:a.content.edges.filter(e=>ids.has(e.from)&&ids.has(e.to))}};
}
