'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { ChevronLeft, ChevronRight, Columns3, Search, SlidersHorizontal, X } from 'lucide-react';
import { api } from '@/lib/client';
import { sources, stages } from '@/lib/constants';
import type { Bootstrap, Customer, CustomerPage } from '@/lib/types';
import { DEFAULT_CUSTOMER_COLUMNS, defaultCustomerSortDirection, type CustomerColumnKey } from '@/lib/customer-columns';
import type { CustomerGroup } from '@/lib/customer-group';
import { Options } from './forms';
import { BatchCustomerTable } from './customer-batch';
import { ColumnPicker } from './customer-columns';
import {CrmPanel} from './crm-panel';
import {WorkBoard} from './crm-list-tools';
import {CustomerPreview} from './customer-preview';
import { workHoursOf, workHoursText } from '@/lib/entry-time';

/** Remembered so "back to list" from a customer returns to the same filters and page. */
export const LIST_URL_KEY = 'crm:customer-list-url';
export function rememberedListUrl() {
  try { return sessionStorage.getItem(LIST_URL_KEY) || '/customers'; } catch { return '/customers'; }
}

/** Automatic form grades with their own tab (D stays in the grade filter). */
const GRADE_TABS = ['A', 'B', 'C'] as const;
/** Sort choices offered on a phone, where there are no column headers to tap. */
const PHONE_SORTS = [['inquiryAt:desc', '最新进线（默认）'], ['inquiryAt:asc', '最早进线'], ['priority:asc', '最该处理的在前'], ['nextFollowUpAt:asc', '最早要跟进'], ['lastFollowUpAt:asc', '最久没跟进'], ['estimatedOrderValue:desc', '预估金额最高']] as const;
const FILTER_KEYS = ['work','ad','q', 'stage', 'country', 'source', 'owner', 'product', 'grade', 'entry', 'from', 'to', 'wonFrom', 'wonTo', 'qualified', 'behavior', 'period', 'date', 'assign'] as const;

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
  const clean=new URLSearchParams(params);clean.delete('board');clean.delete('q');
  if(needle)clean.set('q',needle);
  const query=clean.toString();
  const get = (key: string) => params.get(key) ?? '';
  const [data, setData] = useState<CustomerPage>();
  const [error, setError] = useState(''), [loading, setLoading] = useState(true), [retry, setRetry] = useState(0);
  const [search, setSearch] = useState(get('q'));
  const [columns, setColumns] = useState<readonly CustomerColumnKey[]>(initialColumns ?? DEFAULT_CUSTOMER_COLUMNS);
  const [picking, setPicking] = useState(false);
  // On a phone the filters open as a sheet from the bottom (app/mobile-lists.css); on wider screens they are always in the row.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [preview, setPreview] = useState<{ customer: Customer; fromKeyboard: boolean }>();

  const update = (patch: Record<string, string>, resetPage = true) => {
    const next = new URLSearchParams(params);next.delete('q');
    if('q' in patch){find(patch.q);delete patch.q;}
    for (const [key, value] of Object.entries(patch)) { if (value) next.set(key, value); else next.delete(key); }
    if (resetPage) next.delete('page');
    const qs = next.toString();
    // Native history keeps useSearchParams in sync without re-rendering the server page; only the list API is called.
    window.history.replaceState(null, '', qs ? `${pathname}?${qs}` : pathname);
  };

  useEffect(()=>{
    function consume(){const value=sessionStorage.getItem('crm-search-once');if(value){sessionStorage.removeItem('crm-search-once');setSearch(value);}}
    consume();window.addEventListener('crm-search',consume);return ()=>window.removeEventListener('crm-search',consume);
  },[]);
  useEffect(()=>{
    const t=setTimeout(()=>{if(search!==needle)update({q:search})},320);return ()=>clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[search,needle]);
  useEffect(() => {
    const safe=new URLSearchParams(params);safe.delete('q');
    try { sessionStorage.setItem(LIST_URL_KEY, `${pathname}${safe.size ? `?${safe}` : ''}`); } catch { /* private mode */ }
    let cancelled = false;
    setLoading(true); setError('');
    const groupQuery = group === 'legacy' ? 'group=legacy' : '';
    const apiQuery = [groupQuery, query].filter(Boolean).join('&');
    api<CustomerPage>(`customers${apiQuery ? `?${apiQuery}` : ''}`)
      .then(page => { if (!cancelled) setData(page); })
      .catch(e => { if (!cancelled) {setData(undefined);setPreview(undefined);setError((e as Error).message);} })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [pathname, query, group, revision, retry, params]);

  useEffect(()=>{
    const refresh=()=>setRetry(i=>i+1);
    window.addEventListener('bos:assistant-changed',refresh);
    return ()=>window.removeEventListener('bos:assistant-changed',refresh);
  },[]);
  const page = Number(get('page') || 1), pageSize = Number(get('pageSize') || 10);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  const sort = get('sort') || 'inquiryAt', dir = get('dir') || defaultCustomerSortDirection(sort);
  const tabs = useMemo(() => [
    { key: 'all', label: `${admin ? '全部' : '我的全部'}${group === 'legacy' ? '旧客户' : '新客户'}` },
    ...(admin ? [{ key: 'assign', label: `待分配${data?.pool ? ` ${data.pool}` : ''}` }] : []),
    { key: 'NEW', label: stages.NEW }, { key: 'QUOTED', label: stages.QUOTED },
    { key: 'FOLLOW_UP', label: stages.FOLLOW_UP }, { key: 'WON', label: stages.WON }, { key: 'PAUSED', label: stages.PAUSED }, { key: 'INVALID', label: stages.INVALID },
    ...GRADE_TABS.map(grade => ({ key: `grade:${grade}`, label: `${grade} 级${data?.grades?.[grade] ? ` ${data.grades[grade]}` : ''}` })),
  ], [admin, group, data?.pool, data?.grades]);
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
  const filtersActive = FILTER_KEYS.some(key => params.get(key));
  const narrowedBy = FILTER_KEYS.filter(key => key !== 'q' && params.get(key)).length;
  const sortValue = `${sort}:${dir}`;
  const otherQuery = new URLSearchParams(params); otherQuery.delete('page');
  const otherHref = `${group === 'legacy' ? '/customers' : '/customers/legacy'}${otherQuery.toString() ? `?${otherQuery}` : ''}`;
  const select = (label: string, key: string, values: string[] | Record<string, string>) => (
    <select aria-label={label} value={get(key)} onChange={e => update({ [key]: e.target.value })}>
      <option value="">全部{label}</option>
      {Array.isArray(values) ? values.map(v => <option key={v} value={v}>{v}</option>) : <Options items={values} />}
    </select>
  );
  const ownerOptions = Object.fromEntries(boot.users.map(u => [u.id, `${u.name}${u.isActive === false ? '（已停用）' : ''}`]));
  // The previewed customer follows list reloads (stage changes, follow-ups) while it is on the page.
  const [old,setOld]=useState(false);
  const [closed,close]=useState(false);
  const [wide,setWide]=useState(false);
  useEffect(()=>{const mq=matchMedia('(min-width:941px)');const check=()=>setWide(mq.matches);check();mq.addEventListener('change',check);return ()=>mq.removeEventListener('change',check)},[]);
  const rows=data?.rows||[],prefs=data?.prefs,summary=data?.summary;
  const previewRow=rows.find(c=>c.id===preview?.customer.id)??(!closed&&wide&&!get('board')?rows[0]:undefined);
  const open=(customer:Customer,fromKeyboard=false)=>{close(false);setPreview({customer,fromKeyboard})};
  async function persist(patch:Partial<NonNullable<CustomerPage['prefs']>>){
   try{await api('crm/preferences','POST',{...prefs,...patch});setRetry(i=>i+1)}catch(e){setError((e as Error).message)}
  }
  const star=!!previewRow&&prefs?.stars.includes(previewRow.id);
  const views=Object.entries({all:'全部客户',today:'今日新增',uncontacted:'未联系',contact:'待联系',reply:'待回复',follow:'待跟进',todo:'综合待办',star:'星标',history:'历史整理'});
  const [more,expand]=useState(false);

  return (
    <section className={'card customer-card'+(previewRow?' v-split':'')+(prefs?.dense?' v-dense':'')}>
      <div className="v-tabs v-work">{views.map(([key,title])=><button key={key} aria-pressed={key===(get('work')||'all')} onClick={()=>update({work:key==='all'?'':key})}>{title} <small>{summary?.[key]??'–'}</small></button>)}</div>
      {get('work')==='todo'&&<div className="filter-hint">{summary?.todo} 位客户 · {summary?.tasks} 项任务</div>}
      <div className="v-tools"><div className="search"><Search size={16}/><input id="workspace-search" placeholder="搜索客户、公司或号码" aria-label="搜索客户" value={search} onChange={e=>setSearch(e.target.value)}/></div>
      <button onClick={()=>{expand(!more);setFiltersOpen(!more)}}><SlidersHorizontal size={14}/>筛选{narrowedBy?' '+narrowedBy:''}</button>
      <button onClick={()=>setPicking(true)} title="定制列"><Columns3 size={15}/></button>
      <button onClick={()=>persist({dense:!prefs?.dense})}>{prefs?.dense?'标准':'紧凑'}</button>
      <select aria-label="我的视图" value="" onChange={e=>{
       const k=e.target.value;
       if(k==='save'){const name=prompt('视图名称（不保存搜索词）');if(name?.trim()){const p=new URLSearchParams(params);p.delete('q');void persist({views:[...(prefs?.views||[]).filter(v=>v.name!==name),{name,query:p.toString()}]})}}
       else if(k==='delete'){const name=prompt('删除的视图名称');if(name)void persist({views:prefs?.views.filter(v=>v.name!==name)})}
       else if(k){setSearch('');window.history.replaceState(null,'',pathname+'?'+prefs?.views[Number(k)]?.query)}
      }}><option value="">视图</option>{prefs?.views.map((v,i)=><option key={v.name} value={String(i)}>{v.name}</option>)}<option value="save">保存当前视图</option><option value="delete">删除视图</option></select>
      <div className="v-tabs"><button aria-pressed={!get('board')} onClick={()=>update({board:''},false)}>列表</button><button aria-pressed={!!get('board')} onClick={()=>{setPreview(undefined);update({board:'1'},false)}}>看板</button></div></div>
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
        <div aria-busy={loading}>
           {get('board')?<WorkBoard rows={rows} open={open} changed={onChanged}/>:<BatchCustomerTable q={needle} key={needle+FILTER_KEYS.map(key => params.get(key)).join('|')} rows={data?.rows ?? []} tz={tz} boot={boot} onFollow={onFollow}
            columns={columns} previewId={previewRow?.id} onPreview={open}
            tools={<button type="button" className="column-button" onClick={() => setPicking(true)}><Columns3 size={15} aria-hidden />定制列</button>}
            onSort={key => update({ sort: key, dir: sort === key && dir === 'asc' ? 'desc' : 'asc' })} onChanged={onChanged} />}
        </div>
      )}
      <div className="pagination">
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
      </div>
      {picking && <ColumnPicker value={columns} onClose={() => setPicking(false)}
        onSaved={view => { setColumns(view.columns); setPicking(false); onChanged(view.custom ? '列设置已保存，只对你自己生效' : '已恢复默认列'); }} />}
      {previewRow&&<aside className="v-drawer"><CrmPanel key={previewRow.id} id={previewRow.id} admin={admin} tz={tz} revision={revision} onChanged={onChanged} star={star} onStar={()=>persist({stars:star?prefs?.stars.filter(s=>s!==previewRow.id):[...(prefs?.stars||[]),previewRow.id]})}
       next={dir=>open(rows[(rows.indexOf(previewRow)+dir+rows.length)%rows.length],true)}
       onClose={()=>{close(true);setPreview(undefined);document.querySelector<HTMLElement>('.is-previewing .customer-preview-button')?.focus()}}
       more={<button onClick={()=>setOld(true)}>查看原跟进和成交摘要</button>}/></aside>}
       {old&&previewRow&&<CustomerPreview customer={previewRow} tz={tz} revision={revision} autoFocus onClose={()=>setOld(false)} onFollow={onFollow}/>}
    </section>
  );
}
