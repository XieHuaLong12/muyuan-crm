'use client';
import { useEffect,useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight,Check,ChevronLeft,ChevronRight,RefreshCw } from 'lucide-react';
import { api,dateTimeText } from '@/lib/client';
import { Button,Input,EmptyState,Skeleton,Badge } from '@/components/ui/bos';
import { READ_TOOLS, type SnapshotPage,type AssistantCard } from '@/lib/assistant';
import { sources,purchases,stages } from '@/lib/constants';
import { DRAFT_EVENT,type DraftDetail } from './context';

type Submit=(title:string,tool?:keyof typeof READ_TOOLS,parameters?:Record<string,unknown>)=>void;
export function QueryForm({submit,admin,owners,close,initial}:{submit:Submit;admin:boolean;owners:{id:string;name:string}[];close:()=>void;initial:keyof typeof READ_TOOLS}){
  const [tool,choose]=useState(initial);
  const field=(name:string,label:string,values:Record<string,string>,empty=true)=><label>{label}<select name={name}>
    {empty&&<option value="">不限</option>}{Object.entries(values).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>;
  return <form className="ma-form" aria-label="业务工具" onSubmit={event=>{
    event.preventDefault();
    const args:Record<string,unknown>=Object.fromEntries([...new FormData(event.currentTarget)].filter(([,v])=>v!==''));
    if('sentQuote' in args)args.sentQuote=args.sentQuote==='true';
    if('compare' in args)args.compare=true;
    if('noFollowup' in args)args.noFollowup=true;
    if(tool==='analyze_ads'&&(args.from||args.to))args.preset='custom';
    const filters=Object.entries(args).filter(([k])=>k!=='owner').map(([,v])=>v).filter(v=>typeof v==='string').join(' ');
    submit(READ_TOOLS[tool]+(filters?' · '+filters:''),tool,args);close();
  }}>
    <label>业务工具<select aria-label="选择业务工具" value={tool} onChange={e=>choose(e.target.value as keyof typeof READ_TOOLS)}>
      {Object.entries(READ_TOOLS).filter(([k])=>admin||k!=='analyze_ads').map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
    <div key={tool} className="ma-fields">
    {tool==='search_customers'&&<>
      <label>姓名、公司或联系方式<Input name="q" type="search" maxLength={100}/></label>
      <label>国家或地区<Input name="country" placeholder="名称或国家代码"/></label>
      <label>城市<Input name="city"/></label>
      {field('channel','留资渠道',{facebook_form:'Facebook 表单'})}
      {field('purchaseType','采购身份',purchases)}
      {field('sentQuote','报价记录',{false:'未发过报价',true:'已发报价'})}
      {field('window','询盘时间',{last_7_calendar_days:'最近 7 天（含今天）',previous_7_complete_days:'过去 7 个完整日',today:'今天','30d':'最近 30 天'})}
      <details><summary>更多筛选</summary>
      {field('source','来源',sources)}{field('stage','客户阶段',stages)}
      {admin&&field('owner','负责人',Object.fromEntries(owners.map(u=>[u.id,u.name])))}
      {field('sort','询盘排序',{asc:'较早优先',desc:'较新优先'})}
      <label>产品<Input name="product"/></label><label>标签<Input name="tag"/></label>
      <label>开始日期<Input name="from" type="date"/></label><label>结束日期<Input name="to" type="date"/></label>
      <label><input type="checkbox" name="noFollowup"/>未跟进</label></details></>}
    {['search_products','get_order_status'].includes(tool)&&<label>关键字<Input name="q" maxLength={100}/></label>}
    {['get_customer_detail','get_followup_history','summarize_conversation','generate_reply','get_chat_history','find_duplicate_customers'].includes(tool)&&
      <label>客户姓名（已选客户可留空）<Input name="name"/></label>}
    {tool==='list_tasks'&&<>{field('view','时间',{today:'今天',tomorrow:'明天',overdue:'逾期',done:'已完成'})}{field('priority','优先级',{HIGH:'高',MEDIUM:'中',LOW:'低'})}<label>任务来源<Input name="source" maxLength={40}/></label></>}
    {['get_chat_history','get_followup_history','analyze_ads'].includes(tool)&&<><label>起始日期<Input name="from" type="date"/></label><label>截止日期<Input name="to" type="date"/></label></>}
    {['get_chat_history','get_followup_history','analyze_ads','list_tasks','search_products','get_order_status','find_overdue_customers'].includes(tool)&&<label>页码<Input type="number" min={1} max={400} name="page" placeholder="1"/></label>}
    {tool==='analyze_outreach'&&<>{field('position','触达批次',Object.fromEntries(['T0','T1','T2','T3','T4','R1','R2','R3'].map(v=>[v,(v.startsWith('T')?'破冰 ':'唤醒 ')+v])),false)}
      {field('range','日期',{30:'近 30 天',90:'近 90 天',180:'近 180 天',all:'全部'},false)}<label>国家<Input name="country"/></label></>}
    {tool==='analyze_ads'&&<>{field('group','汇总维度',{ad:'广告',campaign:'广告系列',adset:'广告组',creative:'素材'})}
      {field('preset','日期',{'7d':'最近 7 天','30d':'最近 30 天',today:'今天',this_month:'本月',custom:'自选区间'})}</>}
    {['analyze_leads','analyze_sales_funnel'].includes(tool)&&<>{field('dimension','分组',{city:'城市',country:'国家',product:'产品',source:'来源',owner:'负责人',stage:'阶段'})}
      <label><input type="checkbox" name="compare"/>对比上期</label></>}
    {tool==='create_canvas'&&<>{field('kind','作品类型',{mindmap:'思维导图',chart:'数据图表',flow:'流程图',timeline:'甘特图',document:'工作报告',slides:'演示文稿',table:'分析表'},false)}
      <label>作品标题<Input name="title" maxLength={100}/></label></>}
    </div>
    <div className="ma-inline"><Button type="submit" variant="primary">{READ_TOOLS[tool]}</Button><Button onClick={close}>取消</Button></div>
  </form>;
}

export type Target={selectionRef?:string;customerIds?:string[];taskIds?:string[];filter?:string};
type Actions={
 current:Target;choose:(selection:Target)=>void;work:(target:Target,tool?:string)=>void;
 compose:(id:string,kind:string)=>void;open:(id:string)=>void;canvas:boolean;changed:()=>void;
};

function CustomerResult({id,tools}:{id:string;tools:Actions}){
  const [page,change]=useState(1), [result,set]=useState<SnapshotPage>(),[error,fail]=useState('');
  const [key,update]=useState(id),[notice,tell]=useState('');
  useEffect(()=>{
    let late=false;set(undefined);fail('');
    api<SnapshotPage>('assistant/results/'+key+'?page='+page).then(data=>{if(!late)set(data);}).catch(e=>{if(!late)fail(e.message);});
    return ()=>{late=true;};
  },[key,page]);
  if(error)return <p role="alert">{error}</p>;
  if(!result)return <Skeleton/>;
  const selectionRef=result.id;
  const selected=tools.current.selectionRef===selectionRef?tools.current.customerIds||[]:[];
  const target={selectionRef,...(selected.length?{customerIds:selected}:{})};
  return <>
    <p className="ma-meta">{result.scope} · {result.range} · {result.timezone} · 截至 {dateTimeText(result.asOf,result.timezone)}</p>
    <p>{result.filters} · 去重 {result.total} 人</p>
    {notice&&<p role="status">{notice}</p>}
    {result.rows.length===0?<EmptyState title="没有符合条件的客户" description="可调整日期、国家或报价条件后再查。"/>:
      <div className="ma-rows">{result.rows.map(r=><div className="ma-item" key={r.id}>
        <input type="checkbox" aria-label={'选择 '+r.name+' '+r.city} checked={selected.includes(r.id)} disabled={selected.length>=100&&!selected.includes(r.id)}
          onChange={e=>{const ids=e.target.checked?[...selected,r.id]:selected.filter(v=>v!==r.id);tools.choose({selectionRef,customerIds:ids});}}/>
        <div><Link href={'/customers/'+r.id}>{r.name} <ArrowUpRight size={13}/></Link><small>{r.city||r.country||'—'} · {purchases[r.purchaseType as keyof typeof purchases]||'—'} · {r.sentQuote?'已发报价':'未发报价'}</small>
        <details><summary>{r.objections.join('、')}</summary><p>{r.evidence||'暂无异议证据'}</p><p>{sources[r.source as keyof typeof sources]||'—'} · 留资 {r.forms} 次 · {r.tags.join('、')||'未加标签'}</p></details></div>
        <Button variant="ghost" onClick={()=>tools.choose({selectionRef,customerIds:[r.id]})}>选此人</Button>
      </div>)}</div>}
    {result.pages>1&&<div className="ma-inline"><Button aria-label="上一页" disabled={page===1} onClick={()=>change(page-1)}><ChevronLeft size={16}/></Button>
      {page} / {result.pages}<Button aria-label="下一页" disabled={page>=result.pages} onClick={()=>change(page+1)}><ChevronRight size={16}/></Button></div>}
    <div className="ma-inline">
      {!!result.total&&<>
        <Button onClick={()=>tools.choose({selectionRef})}>整批 {result.total} 人</Button>
        <Button onClick={()=>tools.work(target)} disabled={!selected.length&&result.total>100} variant="primary">操作 {selected.length||result.total} 人</Button>
        {tools.canvas&&['导图','图表','导出清单'].map((v,i)=><Button key={v} onClick={()=>tools.compose(selectionRef,['mindmap','chart','table'][i])}>{v}</Button>)}
      </>}
      <Button variant="ghost" aria-label="刷新查询" onClick={async()=>{try{
        const r=await api<{id:string;added:number;removed:number}>('assistant/results/'+key+'/refresh','POST',{});
        tell('新快照增加 '+r.added+' 人，减少 '+r.removed+' 人。原记录已保留。');update(r.id);change(1);tools.choose({selectionRef:r.id});
      }catch(e){tell((e as Error).message);}}}><RefreshCw size={15}/></Button>
    </div>
    {result.total>100&&<small>请选择最多 100 人分批确认</small>}
  </>;
}
export function ResultCard({card,tools}:{card:AssistantCard;tools:Actions}){
  const [status,setStatus]=useState('');
  return <section className={'ma-card ma-'+card.type}>
    <strong>{card.title}</strong>
    {card.source&&<small className="ma-meta">{card.source}</small>}
    {card.text&&<p>{card.text}</p>}
    {card.type==='result'&&card.id&&<CustomerResult id={card.id} tools={tools}/>}
    {card.metrics?.map((m,i)=><div className="ma-measure" key={i}>
      <span>{m.label}</span><Button variant="ghost" disabled={!m.filter} onClick={()=>tools.choose({selectionRef:card.id,filter:m.filter})}>{m.value}</Button></div>)}
    {card.items?.map((v,i)=><div className="ma-item" key={i}><div>
      {v.href?<Link href={v.href}>{v.label} <ArrowUpRight size={13}/></Link>:<strong>{v.label}</strong>}{v.detail&&<small>{v.detail}</small>}</div>
      {v.taskId&&<Button onClick={()=>tools.work({taskIds:[v.taskId!]},'update_task')}>调整</Button>}
      {v.customerId&&<Button onClick={()=>tools.choose({customerIds:[v.customerId!]})}>选此人</Button>}
    </div>)}
    {card.type==='draft'&&<Button variant="primary" onClick={()=>{
      const detail:DraftDetail={customerId:card.customerId,messageId:card.basedOnMessageId,text:card.text||'',accepted:false};
      window.dispatchEvent(new CustomEvent(DRAFT_EVENT,{detail}));
      setStatus(detail.accepted?'已填入消息草稿，尚未发送':'请在原会话核对最新消息、发送窗口和空白输入框。未覆盖内容。');
    }}>填入原会话</Button>}
    {card.type==='artifact'&&card.id&&tools.canvas&&<Button variant="primary" onClick={()=>tools.open(card.id!)}>打开作品与导出</Button>}
    {status&&<p role="status"><Check size={14}/>{status}</p>}
    {card.type==='preview'&&<Badge tone="warning">需手动确认</Badge>}
  </section>;
}
