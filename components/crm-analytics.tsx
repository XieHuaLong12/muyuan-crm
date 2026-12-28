'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams, usePathname } from 'next/navigation';
import {
  ArrowUpRight,
  Handshake,
  PhoneCall,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
} from 'lucide-react';
import type { adsAnalytics } from '@/services/identity-analytics-service';
import type { profileStats, adOptions } from '@/services/crm-report-service';
import { dateTimeText } from '@/lib/client';
import { stages } from '@/lib/constants';
import { buyerGroups } from '@/lib/analytics-buyer';
import { Dialog } from './ui/dialog';
import { Table } from '@/components/ui/bos';
import { CrmPanel } from '@/components/crm-panel';
import { AdFactsDialog,AdFilters,entries,type Drill } from './metrics/ad-evidence';
import { AdHistoryPanel } from './bos/AdHistoryPanel';
import { historyRange } from '@/lib/ad-quality';
import { percentile } from '@/lib/analytics-period';
import { cohort,highSpendSignals,type ObservationWindow } from '@/lib/customer-progress';
import { minutes } from './metrics/common';
import { initials, WorkTags, waiting as waitingText } from './customer-table';
type Ads = Awaited<ReturnType<typeof adsAnalytics>>;
type Stats = Awaited<ReturnType<typeof profileStats>>;
type Options = Awaited<ReturnType<typeof adOptions>>;
type AdPerson = Ads['breakdown']['people'][number];
type Person = { id: string; name: string; note?:string;href?:string;acquisition?: AdPerson['acquisition'] };
type Inquiry={person:AdPerson;touch:AdPerson['acquisition']['history'][number]};
type Popup = {title:string;people?:Person[];orders?:Ads['current']['details'];text?:string;inquiries?:Inquiry[]};
const colors = ['#7162df', '#47b7a1', '#78a8ef', '#f0b365', '#d781a4', '#8692a7', '#428a9b'];
const rate = (n: number, total: number) =>
  total ? ((n * 100) / total).toFixed(1).replace(/\.0$/, '') + '%' : '—';
const value = (n: number | string | null | undefined) =>
  n == null ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const roas = (n: number | null) => (n == null ? '—' : n.toFixed(2) + '×');
function PeopleList({ rows,zone }: { rows: Person[];zone:string }) {
  const [customer,open]=useState('');
  const [limit, setLimit] = useState(40);
  if(customer)return <div className="bos muyuan crm-v3 mr-inset">
    <button type="button" className="bos-button" onClick={()=>open('')}>返回本组名单</button>
    <CrmPanel key={customer} id={customer} admin tz={zone} onClose={()=>open('')}
      next={dir=>open(rows[(rows.findIndex(c=>c.id===customer)+dir+rows.length)%rows.length].id)}/>
  </div>;
  return <>
    {rows.slice(0, limit).map(c => {
      const a = c.acquisition;
      const chosen = a?.history.find(t => t.selected);
      return <div className="v-line" key={c.id}>
        <div className="aq-customer">
          <button type="button" className="bos-text-link" onClick={()=>open(c.id)}>{c.name||'未命名客户'} ↗</button>
          {c.note&&<small>{c.note}</small>}
          {a && chosen && <>
            <small>{chosen.day} · {chosen.channel} · {chosen.ad}</small>
            <small>{stages[a.stage as keyof typeof stages] || a.stage} · {a.qualified ? '有效' : a.stage === 'INVALID' ? '无效' : '尚未认定有效'}
              {a.quoted&&' · 已发正式报价'}{a.sampled&&' · 已寄样'} · {buyerGroups[a.buyer]}</small>
            {a.quotes.map(q=><small key={q.id}><Link href={'/products/quotes/'+encodeURIComponent(q.id)}>正式报价 {q.number} ↗</Link></small>)}
            {a.samples.map((d,i)=><small key={i}>寄样 {dateTimeText(d,'Asia/Shanghai')} 北京时间</small>)}
            {a.history.length > 1 && <details>
              <summary>本期 {a.history.length} 次询盘</summary>
              {a.history.map((t, i) => <small key={i}>{t.day} · {t.channel} · {t.ad}{t.selected && ' · 计入获客'}</small>)}
            </details>}
          </>}
        </div>
        <a href={c.href||'/messages?customer=' + encodeURIComponent(c.id)}>打开会话 <ArrowUpRight size={13} /></a>
      </div>;
    })}
    {limit < rows.length && <button className="aq-more" onClick={() => setLimit(limit + 40)}>继续查看（还有 {rows.length - limit} 人）</button>}
  </>;
}
function useReport(zone='Asia/Shanghai') {
  const [popup, show] = useState<Popup>();
  const params = useSearchParams(),
    path = usePathname();
  function update(patch: Record<string, string>) {
    const next = new URLSearchParams(params);
    next.delete('page');
    for (const [key, v] of Object.entries(patch))
      if (v) next.set(key, v);
      else next.delete(key);
    window.location.assign(path + '?' + next.toString());
  }
  const key = path + '?' + params;
  useEffect(() => {
    const pane = document.getElementById('bos-main');
    if (!pane) return;
    const store = 'crm-scroll:' + key;
    pane.scrollTop = Number(sessionStorage.getItem(store) || 0);
    const save = () => sessionStorage.setItem(store, String(pane.scrollTop));
    pane.addEventListener('scroll', save);
    return () => pane.removeEventListener('scroll', save);
  }, [key]);
  const detail = popup && (
    <Dialog
      open
      onClose={() => show(undefined)}
      title={popup.title+' · '+(popup.people||popup.orders||popup.inquiries||[]).length}
      className="v-drill"
    >
      {popup.text && <p>{popup.text}</p>}
      {popup.people && <PeopleList key={popup.title} rows={popup.people} zone={zone}/>}
      {popup.inquiries?.map(({person,touch})=><div className="v-line" key={touch.id}>
        <div className="aq-customer">
          <a href={'/customers/'+encodeURIComponent(person.id)}>{person.name||'未命名客户'} ↗</a>
          <small>{dateTimeText(touch.at,zone)} · {entries[touch.entry]} · {touch.channel}</small>
          <small>{touch.ad} {touch.form&&' · '+touch.form} {touch.creative&&' · '+touch.creative}</small>
          <small>{touch.accountId && '账户 '+touch.accountId+' · '}{touch.ownerStatus==='CORRECTED'&&'已纠正历史默认账户 · '}{touch.ownerStatus==='CONFLICT'&&'账户冲突待核对 · '}{touch.selected?'计入本次获客':'保留触点，不重复计客'}</small>
        </div>
        {touch.adId&&<Link href={'/analytics/ads/'+encodeURIComponent(touch.adId)+(touch.accountId?'?accountId='+encodeURIComponent(touch.accountId):'')}>素材与广告 ↗</Link>}
      </div>)}
      {popup.orders?.map((o) => (
        <div className="v-line" key={o.id}>
          <a href={'/orders/detail/' + o.id}>{o.orderNo} ↗</a>
          <span>
            {o.currency} {value(o.amount)} · {o.ad || '未归因'} · {o.source || '无快照来源'}
          </span>
          <a href={'/customers/' + o.customerId}>客户</a>
        </div>
      ))}
      {!(popup.people || popup.orders || popup.inquiries)?.length && <p>当前范围暂无记录</p>}
    </Dialog>
  );
  return { show, detail, update, params };
}
function groups<T>(rows: T[], by: (row: T) => string) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = by(row);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(row);
  }
  return Array.from(map, ([label, items]) => ({ label, items })).sort((a, b) => b.items.length - a.items.length);
}
function Tile({
  label,
  figure,
  caption,
  icon: Icon,
  onClick,
}: {
  label: string;
  figure: string;
  caption: string;
  icon: typeof Users;
  onClick: () => void;
}) {
  return (
    <button type="button" className="v-tile" onClick={onClick}>
      <span>
        <Icon size={17} />
        {label}
      </span>
      <strong>{figure}</strong>
      <small>{caption}</small>
    </button>
  );
}
function Block({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="v-block">
      <header>
        <h2>{title}</h2>
        {extra}
      </header>
      {children}
    </section>
  );
}
function Switch({ items, selected, set }: { items: string[]; selected: string; set: (v: string) => void }) {
  return (
    <div className="v-tabs">
      {items.map((v) => (
        <button key={v} onClick={() => set(v)} aria-pressed={selected === v}>
          {v}
        </button>
      ))}
    </div>
  );
}
function Ring({ rows, by, show }: { rows: Person[]; by: (row: Person) => string; show: (p: Popup) => void }) {
  const sets = groups(rows, by);
  if (!rows.length) return <div className="empty">暂无匹配客户</div>;
  if (sets.length > 6) sets.push({ label: '其他', items: sets.splice(6).flatMap((g) => g.items) });
  let end = 0;
  const fill = sets
    .map(({ items }, i) => {
      const start = end;
      end += (items.length * 100) / rows.length;
      return colors[i] + ' ' + start + '% ' + end + '%';
    })
    .join(',');
  return (
    <div className="v-ring">
      <button
        aria-label="全部构成客户"
        onClick={() => show({ title: '全部构成客户', people: rows })}
        style={{ background: 'conic-gradient(' + fill + ')' }}
      >
        <span>
          <strong>{rows.length}</strong>独立客户
        </span>
      </button>
      <div>
        {sets.map(({ label, items }, i) => (
          <button key={label} onClick={() => show({ title: label, people: items })}>
            <i style={{ background: colors[i] }} />
            <span>{label}</span>
            <small>{items.length} 人</small>
            <b>{rate(items.length, rows.length)}</b>
          </button>
        ))}
      </div>
    </div>
  );
}
function Trend({
  points,
  click,
}: {
  points: { date: string; amount: number | null }[];
  click: (d: string) => void;
}) {
  const max = Math.max(1, ...points.map((d) => d.amount || 0)) * 1.18;
  if (!points.some((v) => v.amount != null)) return <p className="empty">所选维度没有可比花费</p>;
  const step = 540 / Math.max(1, points.length - 1);
  const xy = points.map(({ amount }, i) => [
    points.length > 1 ? 40 + i * step : 300,
    170 - (158 * (amount || 0)) / max,
  ]);
  return (
    <div className="v-trend">
      <svg viewBox="0 0 612 202" aria-label="逐日趋势" role="group">
        <defs>
          <linearGradient id="crm-fill" x2="0" y2="1">
            <stop stopColor="#7561ea" stopOpacity=".2" />
            <stop offset="1" stopColor="#7561ea" stopOpacity=".01" />
          </linearGradient>
        </defs>
        {[0, 1, 2, 3, 4].map((i) => (
          <g key={i}>
            <text x="1" y={174 - i * 39}>
              {value(Math.round(((max * i) / 4) * 10) / 10)}
            </text>
            <path d={'M40 ' + (170 - i * 39) + 'h540'} stroke="#e4e5ee" strokeDasharray="3 3" />
          </g>
        ))}
        {points.every((p) => p.amount !== null) && (
          <polygon points={'40,170 ' + xy.join(' ') + ' 580,170'} fill="url(#crm-fill)" />
        )}
        {points.map(({ date, amount }, i) => (
          <g key={date}>
            {i % Math.ceil(points.length / 7) === 0 && (
              <text x={xy[i][0]} y={194} textAnchor="middle">
                {date.slice(5)}
              </text>
            )}
            {amount !== null && (
              <>
                {i > 0 && points[i - 1].amount !== null && (
                  <line
                    x1={xy[i - 1][0]}
                    y1={xy[i - 1][1]}
                    x2={xy[i][0]}
                    y2={xy[i][1]}
                    stroke="#7561ea"
                    strokeWidth="2"
                  />
                )}
                <circle
                  cx={xy[i][0]}
                  cy={xy[i][1]}
                  r={points.length > 50 ? 2 : 4}
                  tabIndex={0}
                  role="button"
                  aria-label={date + ' ' + value(amount)}
                  stroke="#7561ea"
                  strokeWidth="2"
                  fill="white"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') click(date);
                  }}
                  onClick={() => click(date)}
                >
                  <title>{date + ' · ' + value(amount)}</title>
                </circle>
              </>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
}
function Dates({
  from,
  to,
  update,
  ads,
}: {
  from: string;
  to: string;
  ads?: boolean;
  update: (v: Record<string, string>) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button onClick={() => ref.current?.showModal()}>
        {from}　–　{to} ﹀
      </button>
      <dialog className="v-dialog" ref={ref}>
        <form
          className="v-form"
          onSubmit={(e) => {
            e.preventDefault();
            const d = new FormData(e.currentTarget);
            const a = String(d.get('from')),
              b = String(d.get('to'));
            if (a > b || Date.parse(b) - Date.parse(a) > 365 * 86400000) {
              alert('日期需有序，单次最多 366 天');
              return;
            }
            update(
              ads
                ? { preset: 'custom', from: a, to: b, range: '', startDate: '', endDate: '' }
                : { range: 'custom', startDate: a, endDate: b },
            );
            ref.current?.close();
          }}
        >
          <label>
            开始日期
            <input required type="date" name="from" defaultValue={from} />
          </label>
          <label>
            结束日期
            <input required type="date" name="to" defaultValue={to} />
          </label>
          <button className="primary">应用自定义日期</button>
          <button type="button" onClick={() => ref.current?.close()}>
            取消
          </button>
        </form>
      </dialog>
    </>
  );
}
type Profile=Stats['rows'][number];
const profileViews={overview:'客户结构',funnel:'同期转化',quality:'A / B 等级',actions:'行动清单'} as const;
type ProfileView=keyof typeof profileViews;
const stageLabel=(id:string)=>stages[id as keyof typeof stages]||id;
function ProfileFilters({stats,update}:{stats:Stats;update:(p:Record<string,string>)=>void}){
  const {filters:f,options}=stats;
  const active=!!(f.country||f.source||f.owner||f.buyer||f.product||f.grade);
  return <div className="mr-page">
    <div className="mr-toolbar">
      <nav className="mr-tabs" aria-label="按首次询盘筛选日期">
        {Object.entries({today:'今天',week:'本周',month:'本月',quarter:'本季',year:'今年'}).map(([k,v])=>
          <button key={k} type="button" aria-pressed={stats.range===k} onClick={()=>update({range:k,startDate:'',endDate:''})}>{v}</button>)}
      </nav>
      <details className="mr-profile-filter" open={active}>
        <summary>{active?'已选筛选条件':'更多筛选'}</summary>
        <form className="mr-form" onSubmit={event=>{
          event.preventDefault();
          const data=new FormData(event.currentTarget);
          update(Object.fromEntries([...data].map(([key,v])=>[key,String(v)])));
        }}>
          <label>买家身份<select name="buyer" defaultValue={f.buyer}><option value="">全部身份</option>
            {Object.entries(buyerGroups).map(([k,v])=><option key={k} value={k}>{v}</option>)}
          </select></label>
          <label>客户等级<select name="grade" defaultValue={f.grade}><option value="">全部等级</option>
            <option value="effective">A / B 且有效</option><option value="AB">全部 A / B</option>
            {['A','B','C','D'].map(k=><option key={k}>{k}</option>)}<option value="none">未评级</option>
          </select></label>
          <label>国家<select name="country" defaultValue={f.country}><option value="">全部国家</option>
            {[...new Set([...options.countries,f.country].filter(Boolean))].map(k=><option key={k}>{k}</option>)}
          </select></label>
          <label>负责人<select name="owner" defaultValue={f.owner}><option value="">全部负责人</option><option value="pool">待分配</option>
            {options.owners.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
          </select></label>
          <label>渠道<select name="source" defaultValue={f.source}><option value="">全部渠道</option>
            {options.channels.map(o=><option key={o.key} value={o.key}>{o.label}</option>)}
          </select></label>
          <label>产品<input name="product" defaultValue={f.product} maxLength={100} placeholder="产品关键词"/></label>
          <button className="bos-button" type="submit">应用筛选</button>
          {active&&<button className="mr-button" type="button" onClick={()=>update({owner:'',source:'',country:'',buyer:'',grade:'',product:''})}>清除筛选</button>}
        </form>
      </details>
    </div>
  </div>;
}
export function Profiles({stats}:{stats:Stats}){
  const {show,detail,update,params}=useReport(stats.timezone);
  const [slice,setSlice]=useState('买家');
  const [stageMode,setStage]=useState('当前阶段');
  const [qualityGroup,setQuality]=useState('负责人');
  const [days,setDays]=useState<ObservationWindow>(30);
  const raw=params.get('view')||'overview';
  const view:ProfileView=Object.hasOwn(profileViews,raw)?raw as ProfileView:'overview';
  const {rows,previous}=stats,n=rows.length;
  const contacted=rows.filter(c=>c.contacted),verified=rows.filter(c=>c.verified),won=rows.filter(c=>c.won);
  const estimated=rows.filter(c=>c.estimated);
  const ab=rows.filter(c=>['A','B'].includes(c.grade)),effective=ab.filter(c=>c.qualified);
  const alive=rows.filter(c=>c.qualified),wholesale=rows.filter(c=>c.buyer==='WHOLESALE');
  const selected=cohort(rows,days,stats.now);
  const todo=rows.filter(c=>c.work?.reply||c.work?.follow||c.work?.contact)
    .sort((a,b)=>Number(!!b.work?.reply)-Number(!!a.work?.reply)||(b.work?.timing?.actual||0)-(a.work?.timing?.actual||0));
  const page=Math.max(1,Math.min(Math.ceil(todo.length/20),Math.floor(Number(params.get('page')))||1));
  const actions=rows.filter(c=>c.action);
  const context=stats.start+' 至 '+stats.end+' 首询 · '+stats.timezone;
  const list=(title:string,group:Profile[],note?:(c:Profile)=>string)=>show({
    title,text:context,people:group.map(c=>({
      id:c.id,name:c.name,href:c.work?.replyHref,
      note:[c.day+(c.estimated?' 估算':''),c.country,c.grade,stageLabel(c.stage),buyerGroups[c.buyer],
        c.qualified?'有效':'未认定有效',c.verified?'需求已人工核实':'',note?.(c)].filter(Boolean).join(' · '),
    })),
  });
  const link=(title:string,group:Profile[],text?:string,note?:(c:Profile)=>string)=>
    <button type="button" className="mr-link" disabled={!group.length} onClick={()=>list(title,group,note)}>{text??group.length}</button>;
  const display=(p:Popup)=>list(p.title,p.people as Profile[]||[]);
  const by=(c:Profile,k:string)=>k==='产品'?c.product:k==='国家'?c.country:k==='渠道'?c.channel:k==='负责人'?c.owner:
    k==='等级'?c.grade:buyerGroups[c.buyer];
  const seen=stageMode==='曾经到达';
  const stagesFound=[...new Set(rows.flatMap(c=>seen?c.progress.seen:[c.stage]))];
  const stageRows=stagesFound.map(id=>({id,items:rows.filter(c=>seen?c.progress.seen.includes(id):c.stage===id)}))
    .sort((a,b)=>b.items.length-a.items.length);
  const noHistory=rows.filter(c=>!c.progress.seen.length);
  const deadline=ab.filter(c=>c.deadline),onTime=deadline.filter(c=>c.deadline?.onTime);
  const waiting=effective.filter(c=>c.work?.reply);
  const sentSilent=ab.filter(c=>c.contacted&&!c.events.replied);
  return <div className="v-report mr-profile">
    <header>
      <div><h1>客户分析</h1><p>按首次询盘日建群 · {stats.timezone} · 期内新增 {n} 人，上个等长期间 {previous.total} 人</p></div>
      <div className="v-line">
        <select aria-label="档案范围" value={stats.onlyAds?'ads':''} onChange={e=>update({scope:e.target.value})}>
          <option value="">全部档案</option><option value="ads">有已匹配广告</option>
        </select>
        <Dates from={stats.start} to={stats.end} update={update}/>
      </div>
    </header>
    <ProfileFilters stats={stats} update={update}/>
    <div className="v-kpi">
      <Tile label="客户总数" icon={Users} figure={n+' 人'} caption={'首次询盘 · '+estimated.length+' 人按建档日估算'} onClick={()=>list('客户总数',rows)}/>
      <Tile label="已联系" icon={PhoneCall} figure={rate(contacted.length,n)} caption={'已联系 '+contacted.length+' 人'} onClick={()=>list('已联系',contacted)}/>
      <Tile label="已核实需求" icon={UserCheck} figure={rate(verified.length,n)} caption={'人工核实 '+verified.length+' / '+n+' 人'} onClick={()=>list('已核实需求',verified)}/>
      <Tile label="成交客户" icon={Handshake} figure={won.length+' 人'} caption={'有成交登记 · '+rate(won.length,n)} onClick={()=>list('成交客户',won)}/>
    </div>
    <nav className="mr-tabs" aria-label="客户分析视图">{Object.entries(profileViews).map(([k,v])=>
      <button key={k} type="button" onClick={()=>update({view:k==='overview'?'':k})} aria-pressed={view===k}>{v}{k==='actions'&&' '+actions.length}</button>)}</nav>
    {!n&&<p className="empty">所选首次询盘日期与筛选条件下没有客户。可调整时间或清除筛选。</p>}
    {n>0&&view==='overview'&&<>
      <div className="v-charts">
        <Block title="销售进展" extra={<Switch items={['当前阶段','曾经到达']} selected={stageMode} set={setStage}/>}>
          <div className="v-bars">
            {stageRows.map(({id,items},i)=>{
              const measured=items.filter(c=>c.progress.minutes!==null);
              const span=percentile(measured.map(c=>c.progress.minutes!),0.5);
              return <button key={id} onClick={()=>list(stageMode+' · '+stageLabel(id),items,c=>
                seen?'有阶段变更记录':c.progress.minutes===null?'缺少本次进入记录':'当前停留 '+minutes(c.progress.minutes))}>
                <span>{stageLabel(id)}{!seen&&<small className="mr-age">{span===null?'时长未知':'中位 '+minutes(span)+' · '+measured.length+' 人'}</small>}</span>
                <i><b style={{width:rate(items.length,n),background:colors[i%colors.length]}}/></i>
                <strong>{items.length}</strong><small>{rate(items.length,n)}</small>
              </button>;
            })}
          </div>
          <p className="mr-note">{seen?<>只认历史变更。同客可曾进入多个阶段。{link('没有阶段记录',noHistory,noHistory.length+' 人未留记录')}</>:
            '按当前阶段展示。停留时长从最近一次进入计算，无记录不推算。'}</p>
        </Block>
        <Block title="客户构成" extra={<Switch items={['买家','产品','国家','渠道','等级']} selected={slice} set={setSlice}/>}>
          <Ring rows={rows} by={c=>by(c as Profile,slice)} show={display}/>
          <p className="mr-note">采购方式优先取人工核实。未经确认的建议单列为身份未核实。</p>
        </Block>
      </div>
      <Block title="经营质量" extra={<small>有效、核实、回复与等级分别计算</small>}>
        <div className="mr-facts">
          {([['有效客户',alive],['已确认批发',wholesale],['有效批发',wholesale.filter(c=>c.qualified)],['个人买家',rows.filter(c=>c.buyer==='PERSONAL')],
            ['已回复',rows.filter(c=>c.events.replied)],['已发正式报价',rows.filter(c=>c.events.quoted)]] as [string,Profile[]][]).map(([title,people])=>
            <button key={title} onClick={()=>list(title,people)}>{title}<strong>{people.length}</strong><small>{rate(people.length,n)}</small></button>)}
        </div>
        <p className="mr-note">有效客户排除无效阶段，且有效标记成立或当前已报价、跟进中、确认采购、已成交。已回复只计首询后有同会话真人回复依据的客户。</p>
      </Block>
    </>}
    {n>0&&view==='funnel'&&<>
      <Block title="从首询到成交" extra={<Switch items={['7 天','30 天','60 天']} selected={days+' 天'} set={v=>setDays(parseInt(v) as ObservationWindow)}/>}>
        <p className="mr-note">{link('已满观察期',selected.mature,selected.mature.length+' 人已满 '+days+' 天')}　{link('观察中',selected.pending,selected.pending.length+' 人观察中')}　{link('首询日期缺失',selected.estimated,selected.estimated.length+' 人缺首询时间')}。各项仅统计已满观察期的人，按实际发生时间独立计算。</p>
        <div className="v-grid" role="region" aria-label="从首询到成交" tabIndex={0}><table><thead><tr>
          <th>首询后 {days} 天内</th><th>到达人数</th><th>到达率</th><th>耗时中位数</th><th>未见记录</th>
        </tr></thead><tbody>{selected.steps.map(s=>{
          const reached=new Set(s.people.map(c=>c.id));
          const missing=selected.mature.filter(c=>!reached.has(c.id));
          return <tr key={s.key}><td>{s.label}</td><td>{link(s.label,s.people,s.numerator+' / '+s.denominator,
            c=>'发生于 '+dateTimeText(new Date(c.events[s.key]!).toISOString(),stats.timezone)+' · 耗时 '+minutes((c.events[s.key]!-c.inquiry)/60000))}</td>
            <td>{rate(s.numerator,s.denominator)}</td><td>{minutes(s.median)}</td><td>{link('观察期内未见'+s.label,missing)}</td></tr>;
        })}</tbody></table></div>
        {!selected.mature.length&&<p className="empty">暂时没有满足观察期的客户，向前调整首询日期后再看。</p>}
        <p className="mr-note">耗时从首询起算，报价只计真正发送的正式报价。订单只计非取消订单，未寄样也可成交。历史缺口、草稿、过期事件和跳过的步骤不补计。</p>
      </Block>
      <Block title={'同期流失与无效 · '+selected.lost.length+' 人'} extra={<Link href={'/analytics/loss-reasons?range=custom&startDate='+stats.start+'&endDate='+stats.end}>另看 AI 与人工异议 ↗</Link>}>
        <div className="mr-facts">{selected.reasons.map(([reason,people])=>
          <button key={reason} onClick={()=>list(reason,people)}>{reason}<strong>{people.length}</strong><small>{rate(people.length,selected.mature.length)}</small></button>)}</div>
        <p className="mr-note">{!selected.lost.length&&'观察期内暂无流失或无效记录。'}以实际转入流失或无效阶段的时间为准。原因来自人工记录，可多选，不以未寄样或暂无消息判定丢单。</p>
      </Block>
    </>}
    {n>0&&view==='quality'&&<>
      <Block title="A / B 客户" extra={<small>本期 {ab.length} 位 · 上个等长期间 {previous.ab} 位，其中有效 {previous.effective} 位</small>}>
        <div className="mr-facts">{([['A / B 等级',ab],['其中有效',effective],['有效客户待我回复',waiting],['已联未见回复',sentSilent],
          ['有效且报价',effective.filter(c=>c.events.quoted)],['有效且成交',effective.filter(c=>c.won)]] as [string,Profile[]][]).map(([title,group])=>
          <button key={title} onClick={()=>list(title,group)}>{title}<strong>{group.length}</strong><small>{rate(group.length,ab.length)} · 占 A / B</small></button>)}</div>
        <p className="mr-note">首联按时率 {link('按时首联',onTime,rate(onTime.length,deadline.length))} · {link('已到首联期限或已联系',deadline,onTime.length+' / '+deadline.length+' 人')} · 从分配到首联中位数 {minutes(percentile(deadline.flatMap(c=>c.deadline?.minutes==null?[]:[c.deadline.minutes]),.5))}。只统计有时限且已联系或已超时的 A / B 客户。</p>
      </Block>
      <Block title="来源与转化" extra={<Switch items={['负责人','渠道','国家','等级','首询日期']} selected={qualityGroup} set={setQuality}/>}>
        <div className="v-grid" role="region" aria-label="来源与转化" tabIndex={0}><table><thead><tr>{[qualityGroup,'A / B 客户','有效','有效率','已报价','有成交'].map(k=><th key={k}>{k}</th>)}</tr></thead>
          <tbody>{(qualityGroup==='首询日期'?stats.buckets.map(b=>({label:b.label,items:ab.filter(c=>c.day>=b.start&&c.day<=b.end)})):groups(ab,c=>by(c,qualityGroup))).map(({label,items})=>{
            const ok=items.filter(c=>c.qualified);
            return <tr key={label}><td>{label}</td><td>{link(label,items)}</td><td>{link(label+' · 有效',ok)}</td>
              <td>{rate(ok.length,items.length)}</td><td>{link(label+' · 正式报价',ok.filter(c=>c.events.quoted))}</td>
              <td>{link(label+' · 有成交',ok.filter(c=>c.won))}</td></tr>;
          })}</tbody>
        </table></div>
        {!ab.length&&<p className="empty">本次筛选没有 A / B 客户</p>}
        <p className="mr-note">已报价和有成交均统计这组有效客户的真实记录。广告成本按期间触点核对，可到 <Link href={'/analytics/ads?preset=custom&from='+stats.start+'&to='+stats.end}>广告成绩单</Link> 查看。</p>
      </Block>
    </>}
    {n>0&&view==='actions'&&<Block title="可跟进的客户" extra={<small>只列有依据且未安排后续跟进的客户，不自动发送</small>}>
      <div className="mr-facts">{Object.entries({quote:'已报价未回',revisit:'待唤醒',first:'高价值未首联'}).map(([kind,title])=>{
        const items=actions.filter(c=>c.action?.kind===kind);
        if(!items.length)return null;
        return <button key={kind} onClick={()=>list(title,items,c=>c.action?.reason+' · '+c.action?.task)}>
          {title}<strong>{items.length} 人</strong><small>在本期 {n} 人中查看</small></button>;
      })}</div>
      {!actions.length&&<p className="empty">暂无需要提醒的客户。已登记拒绝、禁联、已有计划或依据不充分者不提示。</p>}
      {actions.length>0&&<div className="v-grid" role="region" aria-label="跟进建议" tabIndex={0}><table><thead><tr><th>客户</th><th>时间与依据</th><th>建议动作</th><th>处理</th></tr></thead>
        <tbody>{actions.slice((Math.max(1,Math.min(Math.ceil(actions.length/20),Number(params.get('page'))||1))-1)*20).slice(0,20).map(c=>
          <tr key={c.id}><td><button className="mr-link" onClick={()=>list('客户依据',[c],v=>v.action!.reason)}>{c.name}</button></td>
            <td>{c.action!.reason}<small>{dateTimeText(c.action!.at,stats.timezone)}</small></td>
            <td>{c.action!.task}</td><td><Link href={'/customers/'+encodeURIComponent(c.id)}>查看档案 ↗</Link>　<Link href={'/messages?customer='+encodeURIComponent(c.id)}>会话 ↗</Link></td>
          </tr>)}</tbody></table></div>}
      {actions.length>20&&<Pages page={Math.max(1,Math.min(Math.ceil(actions.length/20),Number(params.get('page'))||1))} total={actions.length} update={update}/>}
      <p className="mr-note">待唤醒复用客户页规则。高价值未首联限 A 级或已确认批发的 B 级新客。<Link href={'/analytics/ads?preset=custom&from='+stats.start+'&to='+stats.end}>按期间触点核对高花费低有效广告 ↗</Link></p>
    </Block>}
    {n>0&&view==='overview'&&<>
      <Block title={'优先处理 · '+todo.length+' 位'} extra={<small>待回复优先，按等待时间排序</small>}>
        <div className="v-grid" role="region" aria-label="需要处理的客户" tabIndex={0}><table><thead><tr>{['需要处理的客户','采购意向','首次来源','当前任务','操作'].map(v=><th key={v}>{v}</th>)}</tr></thead>
          <tbody>{todo.slice((page-1)*20,page*20).map(c=><tr key={c.id}>
            <td><Link href={'/customers/'+encodeURIComponent(c.id)} className="v-person"><span>{initials(c.name)}</span>
              <div>{c.name}<small>{c.country}</small></div></Link></td>
            <td>{c.need||'—'}</td><td>{c.source||'—'}</td><td><WorkTags work={c.work}/>{waitingText(c.work)}</td>
            <td><Link className="v-purple" href={c.work?.replyHref||'/messages?customer='+encodeURIComponent(c.id)}>打开会话 ↗</Link></td>
          </tr>)}</tbody></table>{!todo.length&&<p className="empty">该范围内暂无待办</p>}</div>
      </Block>
      {todo.length>20&&<Pages page={page} total={todo.length} update={update}/>}
    </>}
    {detail}
  </div>;
}
function Pages({
  page,
  total,
  update,
}: {
  page: number;
  total: number;
  update: (v: Record<string, string>) => void;
}) {
  return (
    <div className="v-line">
      <button disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>
        上一页
      </button>
      {page} / {Math.ceil(total / 20)}
      <button disabled={page * 20 >= total} onClick={() => update({ page: String(page + 1) })}>
        下一页
      </button>
    </div>
  );
}
const gapNames = { OPEN:'账户日尚未结束', MISSING: '无核对记录', PARTIAL: '部分同步', FAILED: '同步失败', UNKNOWN: '结果待确认' };
function CoverageInspector({ report, options, note }: { report: Ads['breakdown']; options: Options; note: string }) {
  const [range, setRange] = useState<{from:string;to:string;accountId:string}>();
  const chosen=options.accounts.find(a=>a.accountId===range?.accountId);
  const grain = report.grain === 'COUNTRY' ? '国家' : report.grain === 'PLATFORM' ? '平台' : '广告';
  const names = new Map(options.accounts.map(a => [a.externalId, a]));
  return <>
    <details className="aq-coverage" data-gap={report.incomplete}>
      <summary>
        <span>{note || '投放数据已核对'}</span>
        <b>{report.confirmed} / {report.expected} 账户日 · 核对明细</b>
      </summary>
      <p>按{grain}维度、每个账户的当地日期核对。没有同步记录的日期不当作零花费。历史补拉只覆盖已配置账户中已结束的日期。</p>
      {report.coverageByAccount.map(row => {
        const account = names.get(row.accountId);
        const history=account?.configured&&account.today?account:null;
        const connected=!!history;
        const zeros=report.zeroDays.filter(d=>d.accountId===row.accountId);
        const retained=report.retainedDays.filter(d=>d.accountId===row.accountId);
        return <section key={row.accountId}>
          <div className="aq-status">
            <strong>{account?.name || row.accountId || '未知账户'}</strong>
            <small>{account?.timezone||'时区待确认'} · {account?.currency||'原币待核实'} · {row.confirmed} / {row.total} 天</small>
            <Link href={'/analytics/ads/reconcile?tab=history&accountId='+encodeURIComponent(row.accountId)}>授权与同步 ↗</Link>
          </div>
          {!!zeros.length&&<details><summary>已核实零消耗 {zeros.length} 天</summary><p>{zeros.map(z=>z.date).join('、')}</p></details>}
          {!!retained.length&&<p>最近一次补拉不完整，以下采用上次核实小计，不计算完整周期成本或回报。{retained.map(v=>v.date+'（核实 '+dateTimeText(v.syncedAt,account?.timezone||'Asia/Shanghai')+'，最近尝试 '+(v.attempt?dateTimeText(v.attempt,account?.timezone||'Asia/Shanghai'):'时间未知')+'）').join('、')}</p>}
          {row.gaps.map(gap => {
            const allowed = historyRange(row.accountId, gap, history);
            return <div className="aq-gap" key={gap.from}>
              <span>{gap.from}{gap.from !== gap.to && ' 至 ' + gap.to}</span>
              <span>{gapNames[gap.status]}</span>
              {allowed ? <button type="button" onClick={() => setRange({...allowed,accountId:row.accountId})}>
                {allowed.to === gap.to ? '检查该时段' : '检查至 ' + allowed.to}
              </button> : connected && gap.from >= history.today ? <small>账户日尚未结束</small> : null}
            </div>;
          })}
        </section>;
      })}
      <p><Link href="/analytics/ads/reconcile">逐日对账 ↗</Link>　<Link href="/analytics/ads/reconcile?tab=history">历史补拉 ↗</Link></p>
    </details>
    {range && chosen && <Dialog open title="核对缺口与历史补拉" onClose={() => setRange(undefined)} className="aq-history bos">
      <div className="identity-analytics">
        <div className="aq-status">
          <strong>{chosen.name || chosen.accountId}</strong>
          <button className="bos-button" onClick={() => window.location.reload()}>补拉完成后刷新报表</button>
        </div>
        <p>先检查四个维度的覆盖情况。确认补拉后会同步该账户所选日期的全部广告。</p>
        <AdHistoryPanel key={range.from + range.to} accountId={chosen.accountId} timezone={chosen.timezone} from={range.from} to={range.to} />
      </div>
    </Dialog>}
  </>;
}

function QualityStrip({ people, show, model }: { people: AdPerson[]; show: (p: Popup) => void; model: string }) {
  const segments = [
    ['已联系', '已有首次联系或手动联系记录', people.filter(p => p.acquisition.contacted)],
    ['已回复', '已有首次回复记录', people.filter(p => p.acquisition.replied)],
    ['有效客户', '已判定有效或进入报价及后续有效阶段，排除无效客户', people.filter(p => p.acquisition.qualified)],
    ['已确认批发', '按人工核实采购方式或身份确认批发', people.filter(p => p.acquisition.confirmedWholesale)],
    ['有效批发', '人工确认批发且满足有效定义', people.filter(p => p.acquisition.effectiveWholesale)],
    ['已寄样', '已登记实际寄样事件', people.filter(p=>p.acquisition.sampled)],
    ['已发正式报价', '已有发送成功且带发送日期的正式报价单', people.filter(p => p.acquisition.quoted)],
    ['无效客户', '当前销售阶段为无效客户', people.filter(p => p.acquisition.stage === 'INVALID')],
  ] as const;
  return <Block title="获客质量" extra={<small>按{model}留资去重 · 点击指标查看客户</small>}>
    <div className="aq-strip">
      {segments.map(([label, text, rows]) => <button type="button" key={label} onClick={() =>
        show({ title: label, people: rows, text: text + '。占本期 ' + people.length + ' 位独立客户的比例为 ' + rate(rows.length, people.length) + '。' })}>
        <span>{label}</span>
        <strong>{rows.length} 人</strong>
        <small>{rate(rows.length, people.length)}</small>
        <span className="aq-meter"><span style={{width: (people.length ? rows.length / people.length * 100 : 0) + '%'}} /></span>
      </button>)}
    </div>
    <p>按当前筛选范围内的独立客户计算，联系、回复和报价包含截至目前的历史记录。各项可能重叠。</p>
  </Block>;
}

export function AdReport({ data, options }: { data: Ads; options: Options }) {
  const { show, detail, update, params }=useReport(data.window.timezone);
  const [focus,drill]=useState<Drill>();
  const { query: q, breakdown: r, window: w } = data;
  const currencies = r.summaries.map((v) => v.currency).filter((v): v is string => !!v);
  const pending = r.summaries.find(s=>s.currency===null);
  const requested = params.get('currency');
  const cur = requested==='PENDING'&&pending ? null : requested&&currencies.includes(requested) ? requested : currencies[0] ?? null;
  const summary = r.summaries.find((s) => s.currency === cur);
  const [mode, set] = useState('花费');
  const sort = params.get('rank') || 'spend';
  const qualityRate = (r: Ads['breakdown']['rows'][number]) => r.customers ? r.qualified / r.customers : -1;
  const all = r.rows.filter((v) => v.currency === cur);
  const rows = [...all].sort((a, b) =>
    sort === 'roas'
      ? (b.roas ?? -1) - (a.roas ?? -1)
      : sort === 'qualityRate'
        ? qualityRate(b) - qualityRate(a) || b.customers - a.customers
      : sort === 'qualified'
        ? b.qualified - a.qualified
        : Number(b.verifiedSpend ?? -1) - Number(a.verifiedSpend ?? -1),
  );
  const page = Math.min(q.page, Math.max(1, Math.ceil(rows.length / 20)));
  const people = (ids: string[]) => {
    const keys = new Set(ids);
    return r.people.filter((v) => keys.has(v.id));
  };
  const orders = (ids: string[]) => {
    const keys = new Set(ids);
    return r.details.filter((v) => keys.has(v.id));
  };
  const inquiries=(row:Ads['breakdown']['rows'][number])=>r.people.flatMap(person=>
    person.acquisition.history.filter(t=>t.group===row.id&&t.currency===row.currency&&t.accountId===row.accountId).map(touch=>({person,touch})));
  const customers = people(rows.flatMap((v) => v.customerIds)),
    qualified = people(rows.flatMap((v) => v.qualifiedIds));
  const attributed = orders(rows.flatMap((v) => v.orderIds)).filter((o) => o.attributed);
  const spend = summary?.spend,
    missing =
      r.incomplete || !summary;
  const usable = spend != null && !missing;
  const subtotal = summary?.verifiedSpend;
  const partial = !usable && subtotal != null;
  const coverage = '已核对 ' + r.confirmed + ' / ' + r.expected + ' 个账户日';
  const syncLabel: Record<string,string>={OK:'成功',PARTIAL:'部分完成',FAILED:'失败',RUNNING:'进行中',COMPLETE:'完成'};
  const reason = !cur&&pending ? '当前为币种待核对的记录，暂不计算投放成本' : r.spendStatus==='UNAVAILABLE_FOR_FILTER' || r.spendStatus==='UNAVAILABLE_FOR_CREATIVE_HISTORY'
    ? '所选维度无法分摊广告费用'
    : r.spendStatus!=='AVAILABLE' ? '所选范围没有可用的花费记录'
    : r.incomplete ? '有 ' + (r.expected-r.confirmed) + ' 个账户日待核对'
    : summary?.currencyMismatch ? '成交与花费的币种不同'
    : summary?.attributedRevenue===null?'部分已归因订单尚未登记可核实金额'
    : Number(spend)===0?'已核实花费为零，无法计算 ROAS'
    : '部分广告缺少可比花费';
  const note = missing || !usable || summary?.currencyMismatch || summary?.attributedRevenue===null || Number(spend)===0
    ? reason + '。' + (partial ? '仅显示已核实花费小计。' : '') +
      (summary?.currencyMismatch && usable ? '不计算跨币种回报。' : '相关成本与回报暂不可算。')
    : '';
  const unpriced = pending?.customers || 0;
  const cost = (n: number) => (usable && !unpriced && n ? value(Number(spend) / n) : '—');
  const points = Array.from({ length: w.days }, (_, i) => {
    const date = new Date(Date.parse(w.from) + i * 86400000).toISOString().slice(0, 10);
    return {
      date,
      amount:
        mode === '获客' ? customers.filter((c) => c.day === date).length : (r.daily[date + '|' + cur] ?? null),
    };
  });
  const model = q.model === 'first' ? '周期首次' : '周期末次';
  const title = {account:'广告账户', campaign: '广告系列', adset: '广告组', ad: '广告', creative: '素材' }[q.group];
  const choices = options.series.filter((s) => !q.accountId || s.accountId === q.accountId);
  const selectedAccounts=options.accounts.filter(a=>!q.accountId||a.accountId===q.accountId);
  const changeLevel=(id:string,accountId:string)=>{
    const next=q.group==='account'?{accountId:id,campaignId:'',group:'campaign'}:q.group==='campaign'?{accountId,campaignId:id,group:'adset'}:null;
    if(next)update({...next,adsetId:'',adId:'',creativeId:''});
    else if(q.group==='adset')update({accountId,adsetId:id,adId:'',creativeId:'',group:'ad'});
    else if(q.group==='creative')update({accountId,creativeId:id,group:'ad'});
  };
  const previous=data.previous.summaries.find(s=>s.currency===cur)?.customers ?? 0;
  const campaignKey=(accountId:string,campaignId:string)=>JSON.stringify([accountId,campaignId]);
  const currentCampaign=choices.find(c=>c.campaignId===q.campaignId&&(q.accountId||choices.filter(v=>v.campaignId===q.campaignId).length===1));
  const signals=highSpendSignals(rows,usable&&q.group==='ad'&&r.grain==='AD'&&!unpriced);
  return (
    <div className="v-report">
      <header>
        <div>
          <h1>广告分析</h1>
          <p>客户按{model}留资统计 · 订单日与冻结来源 · 上一等长期间同币种 {previous} 位客户</p>
        </div>
        <div className="v-line">
          <select
            aria-label="广告账户"
            value={q.accountId}
            onChange={(e) => update({ accountId: e.target.value, campaignId: '', adId: '', adsetId: '',creativeId:'',currency:'' })}
          >
            <option value="">全部账户</option>
            {options.accounts.map((a) => (
              <option key={a.externalId} value={a.externalId}>
                {a.name||a.accountId}
              </option>
            ))}
          </select>
          <select
            aria-label="广告系列"
            value={currentCampaign?campaignKey(currentCampaign.accountId,currentCampaign.campaignId):''}
            onChange={(e) => {
              const choice=choices.find(c=>campaignKey(c.accountId,c.campaignId)===e.target.value);
              update({accountId:choice?.accountId||q.accountId,campaignId:choice?.campaignId||'',adId:'',adsetId:'',creativeId:'',currency:''});
            }}
          >
            <option value="">全部广告系列</option>
            {choices.map((c) => (
              <option key={campaignKey(c.accountId,c.campaignId)} value={campaignKey(c.accountId,c.campaignId)}>
                {c.campaignName || c.campaignId}{!q.accountId&&' · '+(options.accounts.find(a=>a.accountId===c.accountId)?.name||c.accountId)}
              </option>
            ))}
          </select>
          <select
            aria-label="快捷日期"
            value={q.preset}
            onChange={(e) =>
              update({ preset: e.target.value, from: '', to: '', range: '', startDate: '', endDate: '' })
            }
          >
            <option value="custom" disabled>
              自定义
            </option>
            <option value="today">今天</option>
            <option value="7d">近 7 天</option>
            <option value="14d">近 14 天</option>
            <option value="30d">近 30 天</option>
            <option value="this_month">本月</option>
            <option value="last_month">上月</option>
          </select>
          {r.summaries.length > 1 && (
            <select aria-label="币种" value={cur || 'PENDING'} onChange={(e) => update({ currency: e.target.value })}>
              {currencies.map((v) => (
                <option key={v}>{v}</option>
              ))}
              {!!pending&&<option value="PENDING">币种待核对</option>}
            </select>
          )}
          <Dates from={w.from} to={w.to} ads update={update} />
        </div>
      </header>
      <AdFilters q={q} options={options} update={update}/>
      {r.expected ? <CoverageInspector report={r} options={options} note={note} /> :
        note && <p className="v-warning" role="status">{note} <Link href="/analytics/ads/reconcile?tab=history">核对同步日期 ↗</Link></p>}
      {!!r.coverage.correctedLeads && <p role="status">本期按同步证据纠正了 {r.coverage.correctedLeads} 条 WhatsApp 留资的历史账户归属，原始记录和已锁定订单保持不变。</p>}
      {!!r.coverage.conflictingLeads && <p role="status">本期有 {r.coverage.conflictingLeads} 条询盘的账户归属冲突，未分配到任何广告账户。</p>}
      {!!unpriced && cur && <p role="status">另有 <button type="button" className="bos-text-link" onClick={()=>update({currency:'PENDING'})}>{unpriced} 位客户的花费币种待核对</button>，未计入当前币种，暂不计算整体获客成本。</p>}
      <div className="v-kpi">
        <Tile
          label={(partial?'已核实花费小计':'广告花费') + (cur ? ' · '+cur : '')}
          icon={Wallet}
          figure={value(usable ? spend : subtotal)}
          caption={r.expected ? coverage : '当前范围无可核对花费'}
          onClick={()=>cur ? drill({currency:cur}) : show({title:'花费币种待核对',people:customers})}
        />
        <Tile
          label="独立客户"
          icon={Users}
          figure={customers.length + ' 人'}
          caption={'平均获客成本 ' + cost(customers.length)}
          onClick={() => show({ title: model + ' · 独立客户', people: customers })}
        />
        <Tile
          label="有效客户"
          icon={UserCheck}
          figure={qualified.length + ' 人'}
          caption={'广告有效率 ' + rate(qualified.length, customers.length) + ' · 成本 ' + cost(qualified.length)}
          onClick={() => show({ title: '广告有效客户', people: qualified })}
        />
        <Tile
          label="广告回报 ROAS"
          icon={TrendingUp}
          figure={roas(usable ? summary.roas : null)}
          caption={'已归因销售额 ' + value(summary?.attributedRevenue)}
          onClick={() =>
            show({
              title: '已归因订单',
              orders: attributed,
              text: '销售额 ' + value(summary?.attributedRevenue) + ' ' + (cur || ''),
            })
          }
        />
      </div>
      {!!signals.length&&<Block title="高花费低有效 · 先复核客源" extra={<small>仅建议核查，不自动调整预算</small>}>
        {signals.map(({row,averageSpend,baseline,customers,campaigns})=><div key={JSON.stringify([row.accountId,row.id])} className="mr-action-row">
          <div><b>{row.name}</b><p>{w.from} 至 {w.to} · {row.currency} {value(row.verifiedSpend)} · 有效 {row.qualified} / {row.customers} 人（{rate(row.qualified,row.customers)}）</p>
            <small>{campaigns} 条同币广告、{customers} 位客户，每条至少 20 人。花费达到均值 {value(averageSpend)} 且有效率低于总体 {(baseline*100).toFixed(1)}% 的一半。</small></div>
          <button className="bos-button" type="button" onClick={()=>show({title:row.name+' · 查看名单',people:people(row.customerIds)})}>查看名单</button>
          <Link href={'/analytics/ads/'+encodeURIComponent(row.id)+'?'+new URLSearchParams({from:w.from,to:w.to,...(row.accountId?{accountId:row.accountId}:{})})}>复核素材 ↗</Link>
        </div>)}
      </Block>}
      <QualityStrip people={customers} model={model} show={show} />
      <div className="v-charts v-ads">
        <Block title="投放趋势" extra={<Switch items={['花费', '获客']} selected={mode} set={set} />}>
          <p>●　{mode === '花费' ? '已核实账户日 · ' + (cur || '—') : 'CRM 独立客户 · ' + w.timezone}</p>
          <Trend
            points={points}
            click={(date) => {
              if(mode==='花费'&&cur)drill({currency:cur,date});
              else show({title:date+' · 独立客户',people:customers.filter(c=>c.day===date)});
            }}
          />
        </Block>
        <Block
          title={model + '获客方式'}
          extra={<button onClick={() => show({ title: model, people: customers })}>查看客户</button>}
        >
          <Ring rows={customers} by={(p) => (p as Ads['current']['people'][number]).channel} show={show} />
        </Block>
      </div>
      <Block
        title={title + '表现'}
        extra={
          <div className="v-line">
            <select aria-label="归因模型" value={q.model} onChange={(e) => update({ model: e.target.value })}>
              <option value="first">首次留资</option>
              <option value="last">末次留资</option>
            </select>
            <select aria-label="分组" value={q.group} onChange={(e) => update({ group: e.target.value })}>
              <option value="account">广告账户</option>
              <option value="campaign">广告系列</option>
              <option value="adset">广告组</option>
              <option value="ad">广告</option>
              <option value="creative">素材</option>
            </select>
            <select aria-label="排序指标" value={sort} onChange={(e) => update({ rank: e.target.value })}>
              <option value="spend">按花费排序</option>
              <option value="qualified">按有效数排序</option>
              <option value="qualityRate">按有效占比排序</option>
              <option value="roas">按回报排序</option>
            </select>
          </div>
        }
      >
        <div className="mr-page mr-rank">
          {rows.length?<Table caption={title+'成绩单'} headings={[title,partial?'核实小计':'媒体花费','询盘','客户 / 成本','有效 / 占比','有效批发 / 成本','正式报价','已寄样','订单 / 销售额','ROAS','更多指标']}>
            {rows.slice((page-1)*20,page*20).map(v=>{
              const segment=people(v.customerIds),booked=orders(v.orderIds);
              const name=v.id==='UNATTRIBUTED'?'未归因':v.id==='UNKNOWN_CREATIVE'?'素材未核实':v.name;
              const comparable=!missing&&v.spend!==null;
              const blocked=['UNATTRIBUTED','UNKNOWN_CREATIVE','VERIFIED_ZERO'].includes(v.id);
              const facts={rowAccountId:v.accountId,currency:v.currency||undefined,groupId:v.id,name};
              const reviewFacts=()=>v.currency?drill(facts):show({title:name+' · 花费币种待核对',inquiries:inquiries(v)});
              const showPeople=(title:string,list:AdPerson[],text?:string)=>
                <button type="button" className="mr-button" onClick={()=>show({title:name+' · '+title,people:list,text})}>{list.length}</button>;
              return <tr key={JSON.stringify([v.accountId,v.id,v.currency])}>
                <td>{blocked?name:q.group==='ad'?
                  <Link href={'/analytics/ads/'+encodeURIComponent(v.id)+'?'+new URLSearchParams({from:w.from,to:w.to,...(v.accountId?{accountId:v.accountId}:{})})}>{name} ↗</Link>:
                  <button type="button" className="mr-button" onClick={()=>changeLevel(v.id,v.hasUnscopedOrder?'':v.accountId)}>{name} ›</button>}
                  <small>{!v.hasUnscopedOrder&&!q.accountId&&q.group!=='account'&&v.accountId&&(options.accounts.find(a=>a.accountId===v.accountId)?.name||v.accountId)+' · '}{v.hasUnscopedOrder&&'含账户待核对订单 · '}{v.currency||'币种待核对'}{!blocked&&v.name!==v.id?' · '+v.id:''}</small></td>
                <td><button type="button" className="mr-button" onClick={reviewFacts}>{value(comparable?v.spend:v.verifiedSpend)}</button>
                  <small>{v.missingSpend?'缺口待核实':''}</small></td>
                <td><button type="button" className="mr-button" onClick={()=>show({title:name+' · 询盘',inquiries:inquiries(v),text:'询盘逐条保留。客户按'+model+'触点去重，订单使用冻结归因。'})}>{v.leads}</button></td>
                <td>{showPeople('独立客户',segment)}<small>{value(comparable?v.cac:null)}</small></td>
                <td>{showPeople('有效客户',people(v.qualifiedIds))}<small>{rate(v.qualified,v.customers)} · {value(comparable?v.cpql:null)}</small></td>
                <td>{showPeople('有效批发',segment.filter(p=>p.acquisition.effectiveWholesale),'已确认批发且满足有效条件。')}<small>{value(comparable?v.cpwholesale:null)}</small></td>
                <td>{showPeople('已发正式报价',segment.filter(p=>p.acquisition.quoted))}<small>{value(comparable?v.costPerQuotedCustomer:null)}</small></td>
                <td>{showPeople('已寄样',segment.filter(p=>p.acquisition.sampled))}</td>
                <td><button type="button" className="mr-button" onClick={()=>show({title:name+' · 非取消订单',orders:booked,text:'销售额按原币展示，不代表已收款。'})}>{v.orders}</button><small>{value(v.revenue)}</small></td>
                <td><button type="button" className="mr-button" onClick={()=>show({title:name+' · 归因订单',orders:booked.filter(o=>o.attributed),text:'归因销售额 '+value(v.attributedRevenue)+' ÷ 核实媒体花费 '+value(comparable?v.spend:null)})}>{roas(comparable?v.roas:null)}</button>
                  <small>{v.currencyMismatch?'币种不一致':v.attributedRevenue===null?'订单金额待补':Number(v.spend)===0&&comparable?'零花费':!comparable?'无可比消耗':''}</small></td>
                <td><details><summary>构成</summary>
                  <small>联系 {showPeople('联系',segment.filter(p=>p.acquisition.contacted))}　回复 {showPeople('回复',segment.filter(p=>p.acquisition.replied))}</small>
                  <small>高意向 {showPeople('高意向',segment.filter(p=>p.acquisition.highIntent))}　确认批发 {showPeople('确认批发',segment.filter(p=>p.acquisition.confirmedWholesale))}</small>
                  <button className="mr-button" type="button" onClick={reviewFacts}>展示、点击与线索</button>
                  <small>{value(v.impressions)} / {value(v.clicks)} / {value(v.platformLeads)}</small>
                  <small>CPL {value(comparable?v.cpl:null)} · CPC {value(comparable?v.cpc:null)} · CPM {value(comparable?v.cpm:null)}</small>
                  <small>每单成本 {value(comparable?v.costPerOrder:null)} · 毛利 {value(v.profit)} · 毛利回报 {roas(comparable?v.profitAdRatio:null)}</small>
                </details></td>
              </tr>;
            })}
          </Table>:<p>暂无匹配广告或询盘，未接入数据不按零消耗计算。</p>}
          <p>客户按期间触点去重，正式报价和样品采用已发送的历史事实。成本以可比原币消耗除以相应客户数。订单按订单日和冻结来源，排除已取消。未分摊或分母为零时显示「—」。</p>
          {summary&&<div className="mr-flex">
            <button className="mr-button" type="button" onClick={()=>show({title:'已归因订单',orders:attributed})}>已归因 {summary.attributedOrders} 单 · 销售额 {value(summary.attributedRevenue)}</button>
            <button className="mr-button" type="button" onClick={()=>show({title:'未归因订单',orders:orders(rows.flatMap(r=>r.orderIds)).filter(o=>!o.attributed)})}>未归因 {summary.unattributedOrders} 单 · 销售额 {value(summary.unattributedRevenue)}</button>
            <small>登记毛利 {value(summary.profit)} · 毛利 ROAS {roas(usable?summary.profitRoas:null)} · 每单成本 {value(usable?summary.costPerOrder:null)}</small>
          </div>}
        </div>
      </Block>
      {rows.length > 20 && <Pages page={page} total={rows.length} update={update} />}
      <p>
        公司日 {w.timezone}　·　账户日{' '}
        {selectedAccounts
          .map(a=>[a.name||a.accountId,a.timezone||'待核对',a.currency||'原币待核对'].join(' · '))
          .join(' / ') || '待核对'}
        　·　最近一次任务 {syncLabel[data.lastAdsSync?.status||''] || '暂无记录'}
        {data.lastAdsSync?.finishedAt && '（公司时间 '+dateTimeText(data.lastAdsSync.finishedAt,w.timezone)+'）'}
        {r.lastConfirmedDate && '　·　最近核实日期 '+r.lastConfirmedDate}　
        <Link href="/analytics/ads/reconcile">逐日对账与回传诊断 ↗</Link>
      </p>
      {focus&&<AdFactsDialog filters={{...q,preset:'custom',from:w.from,to:w.to}} focus={focus} zone={w.timezone} close={()=>drill(undefined)}/>}
      {detail}
    </div>
  );
}
