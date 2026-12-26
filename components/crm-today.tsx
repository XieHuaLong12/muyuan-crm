'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { CalendarCheck2, ChevronLeft, ChevronRight, CircleCheck, Clock3, Inbox, MessageSquareText, RefreshCw, UserPlus, Users, ListChecks } from 'lucide-react';
import { Dialog } from './ui/dialog';
import type { DayReview } from '@/services/crm-day-review-service';
import { api, dateTimeText } from '@/lib/client';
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
const titles = {window:'适合现在联系',todo:'综合待办', reply:'待回复', follow:'待跟进', contact:'待联系', today:'今日新增', uncontacted:'未联系'};
const defaultOrder = {window:'回复优先',todo:'回复优先',reply:'等候最久',contact:'等候最久',follow:'最早到期',today:'最新建档',uncontacted:'等候最久'};

export function DailyWorkspace({admin}:{admin:boolean}) {
  const params = useSearchParams();
  const key = params.get('queue') || 'todo';
  const queue:Query['queue'] = Object.hasOwn(titles,key) ? key as Query['queue'] : 'todo';
  const group = params.get('group') === 'current' ? 'current' : params.get('group') === 'legacy' ? 'legacy' : 'all';
  const sort = params.get('sort') === 'oldest' ? 'oldest' : params.get('sort') === 'newest' ? 'newest' : 'priority';
  const mine = admin && params.get('mine')==='1' ? '1' : '0';
  const page = Math.min(1000000,Math.max(1,parseInt(params.get('page') || '1',10)||1));
  const kind:Query['kind']=queue==='reply'&&['dm','comment','visitor'].includes(params.get('kind')||'')?params.get('kind') as Query['kind']:'all';
  const query = new URLSearchParams({queue,group,sort,mine,kind,page:String(page)}).toString();
  const [state, setState] = useState<{key:string;data:TodayDesk}>();
  const [error, setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [tick, refresh] = useState(0);
  const [opened, open] = useState('');
  const [reviewOpen,review]=useState(false);
  const [reviewData,setReviewData]=useState<DayReview>();
  const [reviewError,setReviewError]=useState('');
  const [feedback,tell]=useState('');
  useEffect(()=>{
    let active=true;
    setReviewData(undefined);setReviewError('');
    api<DayReview>('crm/day-review?'+new URLSearchParams({mine,group})).then(d=>{if(active)setReviewData(d);})
      .catch(e=>{if(active)setReviewError(e.message);});
    return ()=>{active=false;};
  },[group,mine,tick,reviewOpen]);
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
    if(patch.queue) p.delete('kind');
    for(const [k,v] of Object.entries(patch)) p.set(k,String(v));
    open(''); setError(''); tell(''); list.current?.scrollTo({top:0});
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
        if(response.status===403){if(!stopped){setState(undefined);open('');setError('权限已变化，请刷新重新进入。');}return;}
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

  const countText=totals ? queue==='todo'?
    totals.todo+' 位客户 · '+totals.visitors+' 位访客 · '+totals.tasks+' 项任务':queue==='reply'?
    totals.activeCustomers+' 位客户 · '+totals.activeVisitors+' 位访客 · '+totals.activeTasks+' 项待回':queue==='window'?
    totals.suitable+' 位适合联系 · 待回复优先':titles[queue]+' · '+totals[queue]+' 位客户':'';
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
        <button type="button" onClick={()=>review(true)}><ListChecks size={15}/>收工核对{reviewData?.issues.length?<em>{reviewData.issues.length}</em>:null}</button>
        <button type="button" title="刷新工作台" aria-label="刷新工作台" disabled={busy} onClick={()=>refresh(n=>n+1)}><RefreshCw size={15}/></button>
      </div>
    </header>
    {error&&<div role="alert" className="my-day-error">{error}{data&&' 当前显示上次同步结果。'} <button onClick={()=>refresh(n=>n+1)}>重试</button></div>}
    <div className="my-day-cards">
      {cards.slice(0,3).map(([id,label,Icon,note])=><button type="button" key={id} aria-pressed={queue===id} data-kind={id} onClick={()=>show({queue:queue===id?'todo':id,sort:'priority'})}>
        <span><Icon size={16}/>{label}</span><strong>{id==='reply'?totals?.replyTasks??'—':totals?.[id]??'—'}</strong>
        <small>{id==='reply'&&totals?'私信 '+totals.dm+' · 评论 '+totals.comments:note}</small>
      </button>)}
    </div>
    <div className="day-facts">
      {cards.slice(3).map(([id,label,Icon,note])=><button type="button" key={id} title={note} aria-pressed={queue===id} onClick={()=>show({queue:queue===id?'todo':id,sort:'priority'})}>
        <Icon size={14}/>{label} <b>{totals?.[id]??'—'}</b>
      </button>)}
      <button type="button" aria-pressed={queue==='window'} onClick={()=>show({queue:queue==='window'?'todo':'window',sort:'priority'})}><Clock3 size={14}/>适合现在联系</button>
      {reviewData?.issues.length?<button type="button" className="day-impact" onClick={()=>review(true)}>待核对 {reviewData.issues.length}</button>:null}
      {reviewError&&<button type="button" onClick={()=>review(true)}>异常检查未完成</button>}
    </div>
    {queue==='window'&&<div className="day-help">保留全部待回复，再列当地工作日 09:00–17:00 有到期计划的高意向客户。按档案时区或城市估算，时区不明者不作建议。样本为本次筛选的 {totals?.suitable??'—'} 位，未预测回复率。</div>}
    {feedback&&<div className="day-help" role="status">{feedback} · {countText}</div>}
    <div className="my-day-list">
      <div className="my-day-head">
        <button type="button" aria-pressed={queue==='todo'} onClick={()=>show({queue:'todo',sort:'priority'})}><Inbox size={16}/>综合待办</button>
        <span role="status">{countText}</span>
        {queue!=='window'&&<select aria-label="队列排序" value={sort} onChange={e=>show({sort:e.target.value as Query['sort']})}>
          <option value="priority">{defaultOrder[queue]}</option>
          <option value="newest">建档从新到旧</option><option value="oldest">建档从旧到新</option>
        </select>}
      </div>
      {queue==='reply'&&<div className="day-facts day-kinds">
        {([['all','全部'],['dm','私信'],['comment','评论'],['visitor','访客待确认']] as const).map(([value,label])=>
          <button type="button" key={value} aria-pressed={kind===value} onClick={()=>show({kind:value})}>{label}</button>)}
        {(group!=='all'||mine==='1')&&<small>访客未分配到客户，切回全部范围可看</small>}
      </div>}
      <div className="my-day-scroll" ref={list} aria-busy={busy}>
        {!data ? <div className="my-day-empty">{error?'暂时无法显示任务':'正在核对待办…'}</div> :
        !data.rows.length ? <div className="my-day-empty"><CircleCheck size={28}/><strong>此范围内暂无{titles[queue]}</strong><Link href="/customers">查看客户管理</Link></div> :
        <table aria-label={titles[queue]}>
          <thead><tr><th>客户 / 负责人</th><th>当前任务</th><th>等待与计划</th><th>需求与来源</th><th>操作</th></tr></thead>
          <tbody>{data.rows.map(r=>{
            const w=r.work;
            const target=r.targets[0];
            const chat=target?.href||'/messages?customer='+encodeURIComponent(r.id);
            const name=r.name||'未命名客户';
            const plan=r.plan;
            const source=w.ad || w.latest || sources[r.source as keyof typeof sources] || '来源待核实';
            return <tr key={r.id} data-open={r.id===opened}>
              <td>{r.visitor?<Link href={chat} className="my-day-person"><i aria-hidden>{initials(name)}</i><span><strong>{name}</strong><small>访客 · 身份待确认</small></span></Link>:<button className="my-day-person" onClick={e=>preview(e.currentTarget,r.id,'资料')} aria-label={'查看档案 '+name}>
                <i aria-hidden>{initials(name)}</i><span><strong>{name}</strong><small>{[r.country,r.owner,r.legacy?'旧客户':''].filter(Boolean).join(' · ')}</small></span>
              </button>}
              {r.window&&<small title={r.window.zone+' · 北京 '+r.window.beijing}>当地 {r.window.now}{r.window.basis==='CITY'?' 估算':''}</small>}</td>
              <td><WorkTags work={w}/><small>{w.fresh&&<em>NEW</em>}{r.visitor?'尚未建档':stages[r.stage as keyof typeof stages]||'阶段待确认'}</small>
              {target&&<small title={target.asset}>{target.kind==='COMMENT'?'评论':'私信'} · {target.asset}</small>}
              {target?.gapSince&&<small className="my-day-late">{dateTimeText(target.gapSince,data.zone)} 起同步缺口</small>}
              </td>
              <td>
                {w.timing && <div>{w.reply?'待回 ':'未联系 '}{waiting(w)}</div>}
                {w.timing&&<small>计工作 {w.timing.working} 分钟{w.timing.level>0?' · '+w.timing.level+' 级预警':''}</small>}
                {w.historicalIncoming>0&&<small>含 {w.historicalIncoming} 条历史来信</small>}
                {plan&&<div title={plan.title} className={plan.overdue?'my-day-late':''}>{plan.overdue?'逾期 ':''}{dateTimeText(plan.due,data.zone)}<small>{plan.promise?'承诺 · ':''}{plan.title}</small></div>}
                {!plan&&!w.timing&&<small>{dateTimeText(r.created,data.zone)} 建档</small>}
              </td>
              <td><span title={r.product||r.company}>{r.product||r.company||'需求待确认'}</span><small title={source}>{source}</small>
                {plan&&r.window?.reason&&<div className="day-window">{r.window.reason} · {r.window.open?'当前可联系':'下个窗口'}<small>当地 {r.window.nextLocal} · 北京 {r.window.nextBeijing}</small></div>}
              </td>
              <td>{target?.needsReview
                  ? <button type="button" className="my-day-chat" onClick={e=>preview(e.currentTarget,r.id,'聊天')}>核对会话<ChevronRight size={14}/></button>
                  : <Link href={chat} className="my-day-chat">{w.reply?target?.kind==='COMMENT'?'回评论':'去回复':'会话'}<ChevronRight size={14}/></Link>}
                {r.targets.length>1&&<details className="day-rooms"><summary>共 {r.targets.length} 项</summary>{r.targets.map((t,i)=><Link key={i} href={t.href}>{t.asset} · {t.kind==='COMMENT'?'评论':'私信'} · {dateTimeText(t.since,data.zone)}</Link>)}</details>}
                {!r.visitor&&<button type="button" className="my-day-action" onClick={e=>preview(e.currentTarget,r.id,w.follow?'跟进':'资料')}>{w.follow?'处理跟进':'查看档案'}</button>}</td>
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
    {reviewOpen&&<Dialog open title="收工核对" onClose={()=>review(false)}>
      <div className="day-check">
        <button type="button" onClick={()=>{review(false);show({queue:'reply',kind:'all'});}}>查看未回私信 {totals?.dm??'—'} · 待处理评论 {totals?.comments??'—'}</button>
        {reviewError?<p role="alert">{reviewError} <button onClick={()=>refresh(n=>n+1)}>重新检查</button></p>:!reviewData?<p role="status">正在核对提醒和处理结果…</p>:<>
          <h3>收件与同步异常</h3>
          {reviewData.issues.length?reviewData.issues.map((a,i)=><Link key={i} href={a.href}>{a.label} · {a.info}</Link>):<small>当前未发现上述接入和发送异常。</small>}
          {([['promises','逾期承诺'],['missing','已完成计划，尚未查到后续记录']] as const).map(([key,label])=><div key={key}>
            <h3>{label}</h3>
            {reviewData[key].length?reviewData[key].map(t=><button type="button" key={t.task} onClick={()=>{review(false);setInitialTab('跟进');open(t.id);}}>{t.name} · {t.title} · {dateTimeText(t.at,reviewData.timezone)}</button>):<small>暂无待核对项</small>}
          </div>)}
          {reviewData.limited&&<small>每类显示前 {reviewData.limit} 条，请在对应业务页核对完整记录。</small>}
        </>}
      </div>
    </Dialog>}
    {opened&&<aside className="v-drawer" aria-label="客户档案预览">
      <CrmPanel key={opened+':'+initialTab} id={opened} initialTab={initialTab} tz={data?.zone||'Asia/Shanghai'} admin={admin} revision={revision}
        next={dir=>{
          const rows=data?.rows.filter(r=>!r.visitor)??[];
          if (rows.length) open(rows[(Math.max(0,rows.findIndex(r=>r.id===opened))+dir+rows.length)%rows.length].id);
        }}
        onClose={()=>{open('');focus.current?.focus();}} onChanged={message=>{tell(message);update(n=>n+1);refresh(n=>n+1);}}/>
    </aside>}
  </section>;
}
