'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { ChevronLeft, ChevronRight, Columns3, Search, SlidersHorizontal, X } from 'lucide-react';
import { api } from '@/lib/client';
import { revisitGroups,REPEAT_DAYS } from '@/lib/sales-revisit';
import { sources, stages, purchases } from '@/lib/constants';
import type { Bootstrap, Customer, CustomerPage } from '@/lib/types';
import { DEFAULT_CUSTOMER_COLUMNS, defaultCustomerSortDirection, type CustomerColumnKey } from '@/lib/customer-columns';
import type { CustomerGroup } from '@/lib/customer-group';
import { Options } from './forms';
import { BatchCustomerTable } from './customer-batch';
import { ColumnPicker } from './customer-columns';
import {CrmPanel} from './crm-panel';
import {WorkBoard} from './crm-list-tools';
import { workHoursOf, workHoursText } from '@/lib/entry-time';

/** Remembered so "back to list" from a customer returns to the same filters and page. */
export const LIST_URL_KEY = 'crm:customer-list-url';
export function rememberedListUrl(actor:string) {
  try {
    const url=sessionStorage.getItem(LIST_URL_KEY+':'+actor)||'';
    return /^\/customers(?:\/legacy)?(?:\?|$)/.test(url)?url:'/customers';
  } catch { return '/customers'; }
}

/** Automatic form grades with their own tab (D stays in the grade filter). */
const GRADE_TABS = ['A', 'B', 'C'] as const;
/** Sort choices offered on a phone, where there are no column headers to tap. */
const PHONE_SORTS = [['inquiryAt:desc', '最新进线（默认）'], ['inquiryAt:asc', '最早进线'], ['priority:asc', '最该处理的在前'], ['nextFollowUpAt:asc', '最早要跟进'], ['lastFollowUpAt:asc', '最久没跟进'], ['estimatedOrderValue:desc', '预估金额最高']] as const;
const FILTER_KEYS = ['buyer','revisit','work','ad','q', 'stage', 'country', 'source', 'owner', 'product', 'grade', 'entry', 'from', 'to', 'wonFrom', 'wonTo', 'qualified', 'behavior', 'period', 'date', 'assign'] as const;

/**
 * Customer list whose filters, sort and page live in the URL: they survive refreshes, opening a customer
 * and coming back, and can be shared. Filtering, sorting and paging happen on the server.
 * Each user picks their own columns (「定制列」); the customer column opens a side preview.
 * 新客户 (/customers) and 旧客户 (/customers/legacy) are two pages of the same list, one group each.
 */
export function CustomerList({ boot, revision, group = 'current', initialColumns, onFollow, onChanged }: {
  boot: Bootstrap; revision: number; group?: CustomerGroup; initialColumns?: readonly CustomerColumnKey[]; onFollow: (c: Customer) => void; onChanged: (message: string) => void;
}) {
  const pathname = usePathname(), params = useSearchParams();
  const admin = boot.user.role === 'ADMIN';
  const tz = boot.settings.timezone;
  const [needle,find]=useState(params.get('q')||'');
  const [restored,ready]=useState(false);
  const start=useRef<{id:string;left:number;top:number;container:number;window:number;query:string}|null>(null);
  const list=useRef<HTMLElement>(null);
  const drawer=useRef<HTMLElement>(null);
  const memory='crm:position:'+boot.user.id;
  const board=params.get('board')==='1';
  const all=group!=='legacy'&&params.get('group')==='all';
  const clean=new URLSearchParams(params);
  const colPages:Record<string,string>={};
  for(const k of [...clean.keys()]){
    if(k.startsWith('column_'))colPages[k.slice(7)]=clean.get(k)||'1';
    if(k.startsWith('column_')||['q','board','new','import'].includes(k))clean.delete(k);
  }
  clean.set('group',all?'all':group);
  const query=JSON.stringify({filter:{...Object.fromEntries(clean),q:needle},...(board?{columns:colPages}:{})});
  const url=new URLSearchParams(params);
  for(const name of ['q','new','import'])url.delete(name);
  const safeUrl=pathname+(url.size?'?'+url:'');
  const get = (key: string) => params.get(key) ?? '';
  const [data, setData] = useState<CustomerPage>();
  const [error, setError] = useState(''), [loading, setLoading] = useState(true), [retry, setRetry] = useState(0);
  const [search, setSearch] = useState(get('q'));
  const [columns, setColumns] = useState<readonly CustomerColumnKey[]>(initialColumns ?? DEFAULT_CUSTOMER_COLUMNS);
  const [picking, setPicking] = useState(false);
  // On a phone the filters open as a sheet from the bottom (app/mobile-lists.css); on wider screens they are always in the row.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [preview, setPreview] = useState<{ customer: Customer; fromKeyboard: boolean;tab:'概览'|'跟进' }>();

  const update = (patch: Record<string, string>, resetPage = true) => {
    const next = new URLSearchParams(params);next.delete('q');
    if('q' in patch){find(patch.q);delete patch.q;}
    for (const [key, value] of Object.entries(patch)) { if (value) next.set(key, value); else next.delete(key); }
    if(resetPage){
      next.delete('page');
      for(const k of [...next.keys()])if(k.startsWith('column_'))next.delete(k);
      setPreview(undefined);
    }
    const qs = next.toString();
    // Native history keeps useSearchParams in sync without re-rendering the server page; only the list API is called.
    window.history.replaceState(null, '', qs ? `${pathname}?${qs}` : pathname);
  };

  useEffect(()=>{
    if(restored)return;
    try{
      const saved=JSON.parse(sessionStorage.getItem(memory)||'null');
      sessionStorage.removeItem(memory);
      if(saved&&saved.url===safeUrl&&!params.has('q')&&Date.now()-saved.at<30*60*1000){
        start.current=saved;
        setSearch(saved.query);find(saved.query);
      }
    }catch{/* storage is optional */}
    if(params.has('q'))window.history.replaceState(null,'',safeUrl);
    ready(true);
  },[memory,restored,safeUrl,params]);
  useEffect(()=>{
    function consume(){
      try{
        const value=sessionStorage.getItem('crm-search-once');
        if(value){sessionStorage.removeItem('crm-search-once');setSearch(value);}
      }catch{/* private storage */}
    }
    consume();window.addEventListener('crm-search',consume);return ()=>window.removeEventListener('crm-search',consume);
  },[]);
  useEffect(()=>{
    const t=setTimeout(()=>{if(search!==needle)update({q:search});},320);return ()=>clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[search,needle]);
  useEffect(() => {
    if(!restored)return;
    try { sessionStorage.setItem(LIST_URL_KEY+':'+boot.user.id,safeUrl); } catch { /* private mode */ }
    let cancelled=false;
    setLoading(true); setError('');
    api<CustomerPage>('crm/customer-list','POST',JSON.parse(query))
      .then(page=>{if(!cancelled)setData(page);})
      .catch(e=>{if(!cancelled){setData(undefined);setPreview(undefined);setError((e as Error).message);}})
      .finally(()=>{if(!cancelled)setLoading(false);});
    return ()=>{cancelled=true;};
  }, [safeUrl,query,revision,retry,restored,boot.user.id]);

  useEffect(()=>{
    const refresh=()=>setRetry(i=>i+1);
    window.addEventListener('bos:assistant-changed',refresh);
    return ()=>window.removeEventListener('bos:assistant-changed',refresh);
  },[]);
  const page = Number(get('page') || 1), pageSize = Number(get('pageSize') || 10);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  const sort = get('sort') || 'inquiryAt', dir = get('dir') || defaultCustomerSortDirection(sort);
  const tabs = useMemo(() => [
    { key: 'all', label: `${admin ? '全部' : '我的全部'}${all?'客户':group === 'legacy' ? '旧客户' : '新客户'}` },
    ...(admin ? [{ key: 'assign', label: `待分配${data?.pool ? ` ${data.pool}` : ''}` }] : []),
    { key: 'NEW', label: stages.NEW }, { key: 'QUOTED', label: stages.QUOTED },
    { key: 'FOLLOW_UP', label: stages.FOLLOW_UP }, { key: 'WON', label: stages.WON }, { key: 'PAUSED', label: stages.PAUSED }, { key: 'INVALID', label: stages.INVALID },
    ...GRADE_TABS.map(grade => ({ key: `grade:${grade}`, label: `${grade} 级${data?.grades?.[grade] ? ` ${data.grades[grade]}` : ''}` })),
  ], [admin, all,group, data?.pool, data?.grades]);
  const grade = get('grade');
  const gradeTab = (GRADE_TABS as readonly string[]).includes(grade) ? `grade:${grade}` : '';
  const activeTab = get('assign') === 'pending' ? 'assign' : get('stage') || gradeTab || 'all';
  // Each tab is its own view: leaving an A / B / C tab drops its grade; 全部 drops every grouping.
  const openTab = (key: string) => {
    const leaveGrade: Record<string, string> = activeTab.startsWith('grade:') ? { grade: '' } : {};
    if (key === 'all') update({ stage: '', assign: '', grade: '' });
    else if (key.startsWith('grade:')) update({ grade: key.slice('grade:'.length), stage: '', assign: '' });
    else if (key === 'assign') update({ assign: 'pending', stage: '', ...leaveGrade });
    else update({ stage: key, assign: '', ...leaveGrade });
  };
  const filtersActive = !!needle||FILTER_KEYS.some(key => params.get(key));
  const narrowedBy = FILTER_KEYS.filter(key => key !== 'q' && params.get(key)).length;
  const sortValue = `${sort}:${dir}`;
  const otherQuery = new URLSearchParams(params); otherQuery.delete('page');otherQuery.delete('group');otherQuery.delete('q');
  const otherHref = `${group === 'legacy' ? '/customers' : '/customers/legacy'}${otherQuery.toString() ? `?${otherQuery}` : ''}`;
  const select = (label: string, key: string, values: string[] | Record<string, string>) => (
    <select aria-label={label} value={get(key)} onChange={e => update({ [key]: e.target.value })}>
      <option value="">全部{label}</option>
      {Array.isArray(values) ? values.map(v => <option key={v} value={v}>{v}</option>) : <Options items={values} />}
    </select>
  );
  const ownerOptions = Object.fromEntries(boot.users.map(u => [u.id, `${u.name}${u.isActive === false ? '（已停用）' : ''}`]));
  const rows=data?.rows||[],prefs=data?.prefs,summary=data?.summary;
  const previewRow=rows.find(c=>c.id===preview?.customer.id);
  const open=(customer:Customer,fromKeyboard=false,tab:'概览'|'跟进'='概览')=>{
    setPreview({customer,fromKeyboard,tab});
  };
  function rowButton(id:string){return list.current?.querySelector<HTMLButtonElement>('[data-row-id="'+CSS.escape(id)+'"]');}
  function remember(id:string){
    const box=list.current?.querySelector('.sales-table,.v-board');
    const container=list.current?.querySelector('[aria-busy]');
    try{sessionStorage.setItem(memory,JSON.stringify({url:safeUrl,id,left:box?.scrollLeft||0,top:box?.scrollTop||0,
      container:container?.scrollTop||0,window:window.scrollY,query:needle,at:Date.now()}));}catch{/* private storage */}
  }
  useEffect(()=>{
    if(!data||loading||!start.current)return;
    const v=start.current;
    const handle=requestAnimationFrame(()=>{
      start.current=null;
      const box=list.current?.querySelector('.sales-table,.v-board');
      box?.scrollTo({left:v.left,top:v.top,behavior:'instant'});
      list.current?.querySelector('[aria-busy]')?.scrollTo({top:v.container,behavior:'instant'});
      window.scrollTo({top:v.window,behavior:'instant'});
      const button=rowButton(v.id);
      button?.focus({preventScroll:true});
      button?.scrollIntoView({block:'nearest',inline:'nearest'});
    });
    return ()=>cancelAnimationFrame(handle);
  },[data,loading]);
  useEffect(()=>{
    if(preview&&previewRow){
      drawer.current?.scrollTo({top:0});
      if(preview.fromKeyboard)drawer.current?.focus({preventScroll:true});
    }
  },[preview,previewRow]);
  const closePanel=()=>{
    setPreview(undefined);
    if(previewRow)requestAnimationFrame(()=>rowButton(previewRow.id)?.focus({preventScroll:true}));
  };
  async function persist(patch:Partial<NonNullable<CustomerPage['prefs']>>){
   try{await api('crm/preferences','POST',{...prefs,...patch});setRetry(i=>i+1)}catch(e){setError((e as Error).message)}
  }
  const star=!!previewRow&&prefs?.stars.includes(previewRow.id);
  const views=Object.entries({all:'全部客户',today:'今日新增',uncontacted:'未联系',contact:'待联系',reply:'待回复',follow:'待跟进',todo:'综合待办',star:'星标',history:'历史整理'});
  const [more,expand]=useState(false);

  return (
    <section ref={list} onClickCapture={e=>{
      const a=(e.target as HTMLElement).closest('a');
      if(a&&a.getAttribute('href')?.startsWith('/')){
        const button=a.closest('tr,li,article')?.querySelector<HTMLElement>('[data-row-id]');
        remember(button?.dataset.rowId||previewRow?.id||'');
      }
    }} className={'card customer-card sales-customers'+(previewRow?' v-split':'')+(prefs?.dense?' v-dense':'')}>
      <div className="v-tabs v-work">{views.map(([key,title])=><button key={key} aria-pressed={key===(get('work')||'all')} onClick={()=>update({work:key==='all'?'':key})}>{title} <small>{summary?.[key]??'–'}</small></button>)}</div>
      {get('revisit')&&<div className="sales-revisit-tools">
        <strong>待唤醒</strong>
        <button aria-pressed={get('revisit')==='all'} onClick={()=>update({revisit:'all'})}>全部</button>
        {Object.entries(revisitGroups).map(([k,v])=><button key={k} aria-pressed={get('revisit')===k} onClick={()=>update({revisit:k})}>{v.name}</button>)}
        <button onClick={()=>update({revisit:''})}>退出待唤醒</button>
        <small>报价满 3 天、样品已到反馈日、标记等待补货或成交满 {REPEAT_DAYS} 天。已排除禁联、拒绝及未结跟进。</small>
      </div>}
      {get('work')==='todo'&&<div className="filter-hint">{summary?.todo} 位客户 · {summary?.tasks} 项任务</div>}
      <div className="v-tools"><div className="search"><Search size={16}/><input id="workspace-search" disabled={!restored} placeholder="搜索客户、公司或号码" aria-label="搜索客户" value={search} onChange={e=>setSearch(e.target.value)}/></div>
      <button onClick={()=>{expand(!more);setFiltersOpen(!more)}}><SlidersHorizontal size={14}/>筛选{narrowedBy?' '+narrowedBy:''}</button>
      {!get('revisit')&&<button onClick={()=>update({revisit:'all',work:''})}>待唤醒</button>}
      <select aria-label="客户范围" value={all?'all':group} onChange={e=>{
        const value=e.target.value;
        const target=new URLSearchParams(otherQuery);
        if(value==='all')target.set('group','all');
        for(const key of [...target.keys()])if(key.startsWith('column_'))target.delete(key);
        const path=value==='legacy'?'/customers/legacy':'/customers';
        const targetUrl=path+(target.size?'?'+target:'');
        if(path===pathname)update({group:value==='all'?'all':''});
        else {
          if(needle)try{sessionStorage.setItem('crm-search-once',needle);}catch{/* private storage */}
          window.location.assign(targetUrl);
        }
      }}>
        <option value="current">新客户</option><option value="legacy">旧客户</option><option value="all">新旧全部</option>
      </select>
      <button aria-label="定制列" onClick={()=>setPicking(true)} title="定制列"><Columns3 size={15}/></button>
      <button onClick={()=>persist({dense:!prefs?.dense})}>{prefs?.dense?'标准':'紧凑'}</button>
      <select aria-label="我的视图" value="" onChange={e=>{
       const k=e.target.value;
       if(k==='save'){const name=prompt('视图名称（不保存搜索词）');if(name?.trim()){const p=new URLSearchParams(params);p.delete('q');p.delete('new');p.delete('import');void persist({views:[...(prefs?.views||[]).filter(v=>v.name!==name),{name,query:p.toString()}]})}}
       else if(k==='delete'){const name=prompt('删除的视图名称');if(name)void persist({views:prefs?.views.filter(v=>v.name!==name)})}
       else if(k){setSearch('');find('');window.history.replaceState(null,'',pathname+'?'+prefs?.views[Number(k)]?.query)}
      }}><option value="">视图</option>{prefs?.views.map((v,i)=><option key={v.name} value={String(i)}>{v.name}</option>)}<option value="save">保存当前视图</option><option value="delete">删除视图</option></select>
      <div className="v-tabs"><button aria-pressed={!board} onClick={()=>{setPreview(undefined);update({board:''},false);}}>列表</button><button aria-pressed={!!board} onClick={()=>{setPreview(undefined);update({board:'1'},false)}}>看板</button></div></div>
      {(more||filtersOpen)&&<div className="v-more">
      <div className="tabs" role="tablist" aria-label="客户分组">
        {tabs.map(tab => (
          <button key={tab.key} role="tab" aria-selected={activeTab === tab.key} className={activeTab === tab.key ? 'active' : ''}
            onClick={() => openTab(tab.key)}>
            {tab.label}
          </button>
        ))}
      </div>
      <div className="filters">
        <button onClick={()=>{expand(false);setFiltersOpen(false)}}>收起筛选</button>
        {filtersOpen && <div className="filters-backdrop" onClick={() => {setFiltersOpen(false);expand(false)}} />}
        <div id="customer-filters" className={`filters-more${filtersOpen ? ' is-open' : ''}`}>
        <div className="filters-more-head"><strong>筛选和排序</strong><button type="button" aria-label="关闭筛选" onClick={() => {setFiltersOpen(false);expand(false)}}><X size={20} aria-hidden /></button></div>
        {select('阶段', 'stage', stages)}
        {select('采购身份','buyer',purchases)}
        {select('国家', 'country', data?.countries ?? [])}
        {select('来源', 'source', sources)}
        {select('表单等级', 'grade', { A: 'A 优质', B: 'B 良好', C: 'C 一般', D: 'D 无效', none: '未评级' })}
        {admin && select('负责人', 'owner', ownerOptions)}
        <input aria-label="产品筛选" placeholder="产品 / 型号" defaultValue={get('product')} key={`product-${get('product')}`}
          onBlur={e => { if (e.target.value !== get('product')) update({ product: e.target.value }); }}
          onKeyDown={e => { if (e.key === 'Enter') update({ product: (e.target as HTMLInputElement).value }); }} />
        <input placeholder="广告 ID 或名称" defaultValue={get('ad')} onBlur={e=>update({ad:e.target.value})}/>
        <div className="entry-toggle" role="group" aria-label={`进线时间（工作时间 ${workHoursText(workHoursOf(boot.settings))}）`}>
          {([['', '全部进线'], ['off', '工作时间外'], ['in', '工作时间内']] as const).map(([value, label]) => (
            <button key={value || 'all'} type="button" aria-pressed={get('entry') === value} onClick={() => update({ entry: value })}>{label}</button>
          ))}
        </div>
        <details open={!!(get('from') || get('to') || get('wonFrom') || get('wonTo'))}>
          <summary>日期筛选</summary>
          <div className="date-filters">
            {([['from', '进线起始'], ['to', '进线截止'], ['wonFrom', '成交起始'], ['wonTo', '成交截止']] as const).map(([key, label]) => (
              <label key={key}>{label}<input type="date" value={get(key)} onChange={e => update({ [key]: e.target.value })} /></label>
            ))}
          </div>
        </details>
        <label className="filters-sort">排序
          <select aria-label="排序" value={sortValue} onChange={e => { const [key, order] = e.target.value.split(':'); update({ sort: key, dir: order }); }}>
            {!PHONE_SORTS.some(([value]) => value === sortValue) && <option value={sortValue}>按电脑上选的列排序</option>}
            {PHONE_SORTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {filtersActive && <button className="text-button" onClick={() => { setSearch('');find(''); window.history.replaceState(null, '', pathname); }}>清除筛选</button>}
        <button type="button" className="primary filters-done" onClick={() => {setFiltersOpen(false);expand(false)}}>{loading ? '正在筛选…' : `查看 ${data?.total ?? 0} 位客户`}</button>
        </div>
      </div>
      </div>}
      {!!data?.otherTotal && <div className="filter-hint">{group === 'legacy' ? '新客户' : '旧客户'}里还有 {data.otherTotal} 位符合当前筛选。<Link href={otherHref}>去{group === 'legacy' ? '新客户' : '旧客户'}查看 →</Link></div>}
      {get('period') && <div className="filter-hint">已按 {get('date')} 所在周期的新增客户筛选</div>}
      {get('entry') && <div className="filter-hint">按进线时间筛选：工作时间是 {workHoursText(workHoursOf(boot.settings))}（{boot.settings.timezone === 'Asia/Shanghai' ? '北京时间' : boot.settings.timezone}）。只有日期、没有钟点的客户两边都不算。<Link href="/command-center/plan">改工作时间 →</Link></div>}
      {activeTab.startsWith('grade:') && <div className="filter-hint">按广告表单自动分级：A 优质、B 良好、C 一般。新表单进来时自动评级（配置了 AI 用 AI，否则按表单规则），漏评的由后台补上；没有表单的客户不评级。</div>}
      {activeTab === 'assign' && <div className="filter-hint">自动进入的线索在这里等待分配，请尽快处理：勾选客户后点击「分配 / 转交」。分配后开始计算首联期限，24 小时内的广告留资须在 {boot.settings.adLeadFirstContactMinutes ?? 5} 分钟内联系。</div>}
      {error && <div role="alert" className="error-banner">{error}<button onClick={() => setRetry(v => v + 1)}>重试</button></div>}
      {loading && !data ? <div className="loading">正在加载客户…</div> : (
        <div aria-busy={loading} inert={loading||search!==needle}>
           {board?(data?.board&&<WorkBoard rows={rows} board={data.board} open={open} changed={onChanged}
             onPage={(key,index)=>{setPreview(undefined);update({['column_'+key]:index>1?String(index):''},false);}}/>):<BatchCustomerTable q={needle} key={clean.get('group')+needle+FILTER_KEYS.map(key => params.get(key)).join('|')} rows={data?.rows ?? []} tz={tz} boot={boot} onFollow={customer=>open(customer,false,'跟进')}
            columns={columns} previewId={previewRow?.id} onPreview={open}
            tools={<button type="button" className="column-button" onClick={() => setPicking(true)}><Columns3 size={15} aria-hidden />定制列</button>}
            onSort={key => update({ sort: key, dir: sort === key && dir === 'asc' ? 'desc' : 'asc' })} onChanged={onChanged} />}
        </div>
      )}
      {!board&&<div className="pagination">
        <span>共 {data?.total ?? 0} 位客户</span>
        <div>
          <label className="page-size">每页
            <select aria-label="每页显示客户数量" value={pageSize} onChange={e => update({ pageSize: e.target.value === '10' ? '' : e.target.value })}>
              <option value={10}>10</option><option value={50}>50</option><option value={100}>100</option>
            </select>位
          </label>
          <button aria-label="上一页" disabled={page <= 1} onClick={() => update({ page: page - 1 > 1 ? String(page - 1) : '' }, false)}><ChevronLeft size={16} /></button>
          <span>{page} / {pages}</span>
          <button aria-label="下一页" disabled={page >= pages} onClick={() => update({ page: String(page + 1) }, false)}><ChevronRight size={16} /></button>
        </div>
      </div>}
      {picking && <ColumnPicker value={columns} onClose={() => setPicking(false)}
        onSaved={view => { setColumns(view.columns); setPicking(false); onChanged(view.custom ? '列设置已保存，只对你自己生效' : '已恢复默认列'); }} />}
      {previewRow&&<aside ref={drawer} tabIndex={-1} className="v-drawer">
        <CrmPanel key={previewRow.id+preview?.tab} id={previewRow.id} admin={admin} tz={tz} revision={revision}
          initialTab={preview?.tab} onFollow={()=>onFollow(previewRow)} onChanged={onChanged} star={star}
          onStar={()=>persist({stars:star?prefs?.stars.filter(s=>s!==previewRow.id):[...(prefs?.stars||[]),previewRow.id]})}
          next={rows.length>1?dir=>open(rows[(rows.indexOf(previewRow)+dir+rows.length)%rows.length],true):undefined}
          onClose={closePanel}/>
      </aside>}
    </section>
  );
}
