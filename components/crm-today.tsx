'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { CalendarCheck2, ChevronLeft, ChevronRight, CircleCheck, Clock3, Inbox, MessageSquareText, RefreshCw, UserPlus, Users } from 'lucide-react';
import { dateTimeText } from '@/lib/client';
import { sources, stages } from '@/lib/constants';
import type { TodayDesk } from '@/services/crm-today-service';
import { CrmPanel } from './crm-panel';
import { initials, waiting, WorkTags } from './customer-table';

type Query = TodayDesk['query'];
const cards = [
  ['reply','待回复',MessageSquareText,'从最早未回的来信开始'],
  ['follow','待跟进',CalendarCheck2,'含今天到期和此前逾期'],
  ['contact','待联系',Users,'等待首次联系的新客'],
  ['today','今日新增',UserPlus,'今天首次建档的客户'],
  ['uncontacted','未联系',Clock3,'含已来信但未首联的客户'],
] as const;
const titles = {todo:'综合待办', reply:'待回复', follow:'待跟进', contact:'待联系', today:'今日新增', uncontacted:'未联系'};
const defaultOrder = {todo:'回复优先',reply:'等候最久',contact:'等候最久',follow:'最早到期',today:'最新建档',uncontacted:'等候最久'};

export function DailyWorkspace({admin}:{admin:boolean}) {
  const params = useSearchParams();
  const key = params.get('queue') || 'todo';
  const queue:Query['queue'] = Object.hasOwn(titles,key) ? key as Query['queue'] : 'todo';
  const group = params.get('group') === 'current' ? 'current' : params.get('group') === 'legacy' ? 'legacy' : 'all';
  const sort = params.get('sort') === 'oldest' ? 'oldest' : params.get('sort') === 'newest' ? 'newest' : 'priority';
  const mine = admin && params.get('mine')==='1' ? '1' : '0';
  const page = Math.min(1000000,Math.max(1,parseInt(params.get('page') || '1',10)||1));
  const query = new URLSearchParams({queue,group,sort,mine,page:String(page)}).toString();
  const [state, setState] = useState<{key:string;data:TodayDesk}>();
  const [error, setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [tick, refresh] = useState(0);
  const [opened, open] = useState('');
  const [initialTab, setInitialTab] = useState<'聊天' | '跟进' | '资料'>('聊天');
  function preview(target:HTMLButtonElement, id:string, tab:typeof initialTab) {
    focus.current=target; setInitialTab(tab); open(id);
  }
  const [revision,update] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const focus = useRef<HTMLButtonElement|null>(null);
  const data = state?.key===query ? state.data : undefined;
  const totals = data?.counts;
  function show(patch:Partial<Query>) {
    const p = new URLSearchParams(query);
    p.set('page','1');
    for(const [k,v] of Object.entries(patch)) p.set(k,String(v));
    open(''); setError(''); list.current?.scrollTo({top:0});
    if (patch.page && window.matchMedia('(max-width: 760px)').matches) {
      list.current?.closest('.my-day-list')?.scrollIntoView({block:'start'});
    }
    window.history.replaceState(null,'','/workbench?'+p.toString());
  }
  useEffect(()=>{
    let stopped = false;
    let request:AbortController|undefined;
    async function load(){
      if (request) return;
      request = new AbortController();
      const timeout = setTimeout(()=>request?.abort(),25000);
      setBusy(true);
      try {
        const response = await fetch('/api/crm/today?'+query,{cache:'no-store',signal:request.signal});
        if(response.status===401){window.location.assign('/login');return;}
        if(!response.ok)throw new Error();
        const result = await response.json();
        if(!result.success)throw new Error();
        if(!stopped){setState({key:query,data:result.data});setError('');}
      } catch {
        if(!stopped)setError('暂时无法获取最新待办，请重试。');
      } finally {clearTimeout(timeout); request=undefined; if(!stopped)setBusy(false);}
    }
    function wake(){ if(!document.hidden) void load(); }
    void load();
    const timer = setInterval(wake,60000);
    document.addEventListener('visibilitychange',wake);
    window.addEventListener('pageshow',wake);
    return ()=>{stopped=true;request?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',wake);window.removeEventListener('pageshow',wake);};
  },[query,tick]);

  return <section className={'my-day'+(opened?' has-profile':'')} aria-label="今日工作">
    <header className="my-day-heading">
      <div><h1>今日工作台</h1>
        <small>{data ? data.date+' · '+data.zone+' · '+dateTimeText(data.at,data.zone).split(' ').at(-1)+' 更新' : busy ? '正在同步任务…' : '客户与待办'}</small>
      </div>
      <div className="my-day-tools">
        {admin&&<select aria-label="负责人范围" value={mine} onChange={e=>show({mine:e.target.value==='1'?'1':'0'})}>
          <option value="0">整个团队</option><option value="1">只看我的</option>
        </select>}
        <select aria-label="客户范围" value={group} onChange={e=>show({group:e.target.value as Query['group']})}>
          <option value="all">新旧客户</option><option value="current">新客户</option><option value="legacy">旧客户</option>
        </select>
        <button type="button" title="刷新工作台" aria-label="刷新工作台" disabled={busy} onClick={()=>refresh(n=>n+1)}><RefreshCw size={15}/></button>
      </div>
    </header>
    {error&&<div role="alert" className="my-day-error">{error}{data&&' 当前显示上次同步结果。'} <button onClick={()=>refresh(n=>n+1)}>重试</button></div>}
    <div className="my-day-cards">
      {cards.map(([id,label,Icon,note])=><button type="button" key={id} aria-pressed={queue===id} data-kind={id} onClick={()=>show({queue:queue===id?'todo':id,sort:'priority'})}>
        <span><Icon size={16}/>{label}</span><strong>{totals?.[id]??'—'}</strong>
        <small>{note}</small>
      </button>)}
    </div>
    <div className="my-day-list">
      <div className="my-day-head">
        <button type="button" aria-pressed={queue==='todo'} onClick={()=>show({queue:'todo',sort:'priority'})}><Inbox size={16}/>综合待办</button>
        <span role="status">{totals && (queue==='todo'?totals.todo+' 位客户 · '+totals.tasks+' 项任务':titles[queue]+' · '+totals[queue]+' 位客户')}</span>
        <select aria-label="队列排序" value={sort} onChange={e=>show({sort:e.target.value as Query['sort']})}>
          <option value="priority">{defaultOrder[queue]}</option>
          <option value="newest">建档从新到旧</option><option value="oldest">建档从旧到新</option>
        </select>
      </div>
      <div className="my-day-scroll" ref={list} aria-busy={busy}>
        {!data ? <div className="my-day-empty">{error?'暂时无法显示任务':'正在核对待办…'}</div> :
        !data.rows.length ? <div className="my-day-empty"><CircleCheck size={28}/><strong>此范围内暂无{titles[queue]}</strong><Link href="/customers">查看客户管理</Link></div> :
        <table aria-label={titles[queue]}>
          <thead><tr><th>客户 / 负责人</th><th>当前任务</th><th>等待与计划</th><th>需求与来源</th><th>操作</th></tr></thead>
          <tbody>{data.rows.map(r=>{
            const w=r.work;
            const chat='/messages?customer='+encodeURIComponent(r.id)+(w.conversationId?'&conversation='+encodeURIComponent(w.conversationId):'');
            const name=r.name||'未命名客户';
            const plan=r.plan;
            const source=w.ad || w.latest || sources[r.source as keyof typeof sources] || '来源待核实';
            return <tr key={r.id} data-open={r.id===opened}>
              <td><button className="my-day-person" onClick={e=>preview(e.currentTarget,r.id,'资料')} aria-label={'查看档案 '+name}>
                <i aria-hidden>{initials(name)}</i><span><strong>{name}</strong><small>{[r.country,r.owner,r.legacy?'旧客户':''].filter(Boolean).join(' · ')}</small></span>
              </button></td>
              <td><WorkTags work={w}/><small>{w.fresh&&<em>NEW</em>}{stages[r.stage as keyof typeof stages]||'阶段待确认'}</small></td>
              <td>
                {w.timing && <div>{w.reply?'待回 ':'未联系 '}{waiting(w)}</div>}
                {w.reply>0&&<small>{w.incoming} 条来信{w.historicalIncoming>0?' · 含历史':''}</small>}
                {plan&&<div title={plan.title} className={plan.overdue?'my-day-late':''}>{plan.overdue?'逾期 ':''}{dateTimeText(plan.due,data.zone)}<small>{plan.title}</small></div>}
                {!plan&&!w.timing&&<small>{dateTimeText(r.created,data.zone)} 建档</small>}
              </td>
              <td><span title={r.product||r.company}>{r.product||r.company||'需求待确认'}</span><small title={source}>{source}</small></td>
              <td>{w.reply && !w.conversationId
                  ? <button type="button" className="my-day-chat" onClick={e=>preview(e.currentTarget,r.id,'聊天')}>核对会话<ChevronRight size={14}/></button>
                  : <Link href={chat} className="my-day-chat">{w.reply?'去回复':'聊天'}<ChevronRight size={14}/></Link>}
                <button type="button" className="my-day-action" onClick={e=>preview(e.currentTarget,r.id,w.follow?'跟进':'资料')}>{w.follow?'处理跟进':'查看档案'}</button></td>
            </tr>;
          })}</tbody>
        </table>}
      </div>
      {data&&<footer><span>同一客户合并展示，跟进计划独立保留</span>
        <button disabled={data.query.page===1} aria-label="上一页" onClick={()=>show({page:data.query.page-1})}><ChevronLeft size={15}/></button>
        {data.query.page} / {data.pages}
        <button disabled={data.query.page>=data.pages} aria-label="下一页" onClick={()=>show({page:data.query.page+1})}><ChevronRight size={15}/></button>
      </footer>}
    </div>
    <nav className="my-day-shortcuts" aria-label="工作台快捷入口">
      <Link href="/customers">客户管理</Link><Link href="/messages?filter=awaiting">待回复会话</Link><Link href="/tasks">任务中心</Link>
      {admin&&<Link href="/analytics/ads">广告分析</Link>}<Link href="/ideas">想法墙</Link>
    </nav>
    {opened&&<aside className="v-drawer" aria-label="客户档案预览">
      <CrmPanel key={opened+':'+initialTab} id={opened} initialTab={initialTab} tz={data?.zone||'Asia/Shanghai'} admin={admin} revision={revision}
        next={dir=>{
          const rows=data?.rows??[];
          if (rows.length) open(rows[(Math.max(0,rows.findIndex(r=>r.id===opened))+dir+rows.length)%rows.length].id);
        }}
        onClose={()=>{open('');focus.current?.focus();}} onChanged={()=>{update(n=>n+1);refresh(n=>n+1);}}/>
    </aside>}
  </section>;
}
