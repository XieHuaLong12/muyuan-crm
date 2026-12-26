'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams, usePathname } from 'next/navigation';
import {
  ArrowUpRight,
  ChevronRight,
  Handshake,
  Package,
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
import { Dialog } from './ui/dialog';
import { AdHistoryPanel } from './bos/AdHistoryPanel';
import { historyRange } from '@/lib/ad-quality';
import { initials, WorkTags, waiting } from './customer-table';
type Ads = Awaited<ReturnType<typeof adsAnalytics>>;
type Stats = Awaited<ReturnType<typeof profileStats>>;
type Options = Awaited<ReturnType<typeof adOptions>>;
type AdPerson = Ads['breakdown']['people'][number];
type Person = { id: string; name: string; acquisition?: AdPerson['acquisition'] };
type Popup = { title: string; people?: Person[]; orders?: Ads['current']['details']; text?: string };
const colors = ['#7162df', '#47b7a1', '#78a8ef', '#f0b365', '#d781a4', '#8692a7', '#428a9b'];
const rate = (n: number, total: number) =>
  total ? ((n * 100) / total).toFixed(1).replace(/\.0$/, '') + '%' : '—';
const value = (n: number | string | null | undefined) =>
  n == null ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const roas = (n: number | null) => (n == null ? '—' : n.toFixed(2) + '×');
function PeopleList({ rows }: { rows: Person[] }) {
  const [limit, setLimit] = useState(40);
  return <>
    {rows.slice(0, limit).map(c => {
      const a = c.acquisition;
      const chosen = a?.history.find(t => t.selected);
      return <div className="v-line" key={c.id}>
        <div className="aq-customer">
          <a href={'/customers/' + encodeURIComponent(c.id)}>{c.name || '未命名客户'} ↗</a>
          {a && chosen && <>
            <small>{chosen.day} · {chosen.channel} · {chosen.ad}</small>
            <small>{stages[a.stage as keyof typeof stages] || a.stage} · {a.qualified ? '有效' : a.stage === 'INVALID' ? '无效' : '尚未认定有效'}
              {a.quoted && ' · 已发正式报价'}{a.wholesale && ' · 批发渠道'}</small>
            {a.history.length > 1 && <details>
              <summary>本期 {a.history.length} 次询盘</summary>
              {a.history.map((t, i) => <small key={i}>{t.day} · {t.channel} · {t.ad}{t.selected && ' · 计入获客'}</small>)}
            </details>}
          </>}
        </div>
        <a href={'/messages?customer=' + encodeURIComponent(c.id)}>打开会话 <ArrowUpRight size={13} /></a>
      </div>;
    })}
    {limit < rows.length && <button className="aq-more" onClick={() => setLimit(limit + 40)}>继续查看（还有 {rows.length - limit} 人）</button>}
  </>;
}
function useReport() {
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
      title={popup.title + ' · ' + (popup.people || popup.orders || []).length}
      className="v-drill"
    >
      {popup.text && <p>{popup.text}</p>}
      {popup.people && <PeopleList key={popup.title} rows={popup.people} />}
      {popup.orders?.map((o) => (
        <div className="v-line" key={o.id}>
          <a href={'/orders/detail/' + o.id}>{o.orderNo} ↗</a>
          <span>
            {o.currency} {value(o.amount)} · {o.ad || '未归因'} · {o.source || '无快照来源'}
          </span>
          <a href={'/customers/' + o.customerId}>客户</a>
        </div>
      ))}
      {!(popup.people || popup.orders)?.length && <p>当前范围暂无记录</p>}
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
export function Profiles({ stats }: { stats: Stats }) {
  const { show, detail, update, params } = useReport();
  const [slice, set] = useState('产品');
  const { rows } = stats,
    n = rows.length;
  const contacted = rows.filter((c) => c.contacted),
    verified = rows.filter((c) => c.verified),
    won = rows.filter((c) => c.won);
  const todo = rows
    .filter((c) => c.work?.reply || c.work?.follow || c.work?.contact)
    .sort(
      (a, b) =>
        Number(!!b.work?.reply) - Number(!!a.work?.reply) ||
        (b.work?.timing?.actual || 0) - (a.work?.timing?.actual || 0),
    );
  const page = Math.max(1, Math.min(Math.ceil(todo.length / 20), Number(params.get('page')) || 1));
  return (
    <div className="v-report">
      <header>
        <div>
          <h1>客户分析</h1>
          <p>按首次询盘日期查看档案 · 全部等级，需求仅计人工核实记录</p>
        </div>
        <div className="v-line">
          <select
            aria-label="档案范围"
            value={stats.onlyAds ? 'ads' : ''}
            onChange={(e) => update({ scope: e.target.value })}
          >
            <option value="">全部档案</option>
            <option value="ads">广告获客</option>
          </select>
          <Dates from={stats.start} to={stats.end} update={update} />
        </div>
      </header>
      {stats.overflow ? (
        <p role="alert">超过 10,000 份档案，请缩短日期或按负责人筛选</p>
      ) : (
        <>
          <div className="v-kpi">
            <Tile
              label="客户总数"
              icon={Users}
              figure={n + ' 人'}
              caption="所选期间首次询盘的客户"
              onClick={() => show({ title: '客户总数', people: rows })}
            />
            <Tile
              label="已联系"
              icon={PhoneCall}
              figure={rate(contacted.length, n)}
              caption={'已联系 ' + contacted.length + ' 人'}
              onClick={() => show({ title: '已联系', people: contacted })}
            />
            <Tile
              label="已核实需求"
              icon={UserCheck}
              figure={rate(verified.length, n)}
              caption={'核实 ' + verified.length + ' / ' + n + ' 人'}
              onClick={() => show({ title: '已核实需求', people: verified })}
            />
            <Tile
              label="成交客户"
              icon={Handshake}
              figure={won.length + ' 人'}
              caption={'客户成交率 ' + rate(won.length, n)}
              onClick={() => show({ title: '成交客户', people: won })}
            />
          </div>
          <div className="v-charts">
            <Block title="当前销售阶段" extra={<small>点击阶段查看客户</small>}>
              <div className="v-bars">
                {groups(rows, (c) => stages[c.stage as keyof typeof stages] || c.stage).map(
                  ({ label, items }, i) => (
                    <button key={label} onClick={() => show({ title: label, people: items })}>
                      <span>{label}</span>
                      <i>
                        <b style={{ width: rate(items.length, n), background: colors[i % colors.length] }} />
                      </i>
                      <strong>{items.length}</strong>
                      <small>{rate(items.length, n)}</small>
                    </button>
                  ),
                )}
                {!n && <p>暂无档案</p>}
              </div>
            </Block>
            <Block title="客户构成" extra={<Switch items={['产品', '国家']} selected={slice} set={set} />}>
              <Ring
                rows={rows}
                by={(c) =>
                  slice === '产品' ? (c as Stats['rows'][number]).product : (c as Stats['rows'][number]).country
                }
                show={show}
              />
            </Block>
          </div>
          <Block title={'优先处理 · ' + todo.length + ' 位'} extra={<small>待回复优先，按等待时间排序</small>}>
            <div className="v-grid">
              <table>
                <thead>
                  <tr>
                    {['需要处理的客户', '采购意向', '首次来源', '当前任务', '操作'].map((v) => (
                      <th key={v}>{v}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {todo.slice((page - 1) * 20, page * 20).map((c) => (
                    <tr key={c.id}>
                      <td>
                        <a href={'/customers/' + c.id} className="v-person">
                          <span>{initials(c.name)}</span>
                          <div>
                            {c.name}
                            <small>{c.country}</small>
                          </div>
                        </a>
                      </td>
                      <td>{c.need || '—'}</td>
                      <td>{c.source || '—'}</td>
                      <td>
                        <WorkTags work={c.work} />
                        {waiting(c.work)}
                      </td>
                      <td>
                        <a
                          className="v-purple"
                          href={
                            '/messages?customer=' +
                            c.id +
                            (c.work?.conversationId ? '&conversation=' + c.work.conversationId : '')
                          }
                        >
                          打开会话 ↗
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!todo.length && <p className="empty">该范围内暂无待办</p>}
            </div>
          </Block>
          {todo.length > 20 && <Pages page={page} total={todo.length} update={update} />}
        </>
      )}
      {detail}
    </div>
  );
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
const gapNames = { MISSING: '无核对记录', PARTIAL: '部分同步', FAILED: '同步失败', UNKNOWN: '结果待确认' };
function CoverageInspector({ report, options, note }: { report: Ads['breakdown']; options: Options; note: string }) {
  const [range, setRange] = useState<{ from: string; to: string }>();
  const history = options.history;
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
        const connected = history && history.accountId === row.accountId;
        return <section key={row.accountId}>
          <div className="aq-status">
            <strong>{account?.name || row.accountId || '未知账户'}</strong>
            <small>{account?.timezone || '时区待确认'} · {row.confirmed} / {row.total} 天</small>
            {!connected && !!row.gaps.length && <Link href="/settings">检查此账户配置 ↗</Link>}
          </div>
          {row.gaps.map(gap => {
            const allowed = historyRange(row.accountId, gap, history);
            return <div className="aq-gap" key={gap.from}>
              <span>{gap.from}{gap.from !== gap.to && ' 至 ' + gap.to}</span>
              <span>{gapNames[gap.status]}</span>
              {allowed ? <button type="button" onClick={() => setRange(allowed)}>
                {allowed.to === gap.to ? '检查该时段' : '检查至 ' + allowed.to}
              </button> : connected && gap.from >= history.today ? <small>账户日尚未结束</small> : null}
            </div>;
          })}
        </section>;
      })}
      <p><Link href="/analytics/ads/reconcile">逐日对账 ↗</Link>　<Link href="/analytics/ads/reconcile?tab=history">历史补拉 ↗</Link></p>
    </details>
    {range && history && <Dialog open title="核对缺口与历史补拉" onClose={() => setRange(undefined)} className="aq-history bos">
      <div className="identity-analytics">
        <div className="aq-status">
          <strong>{names.get(history.accountId)?.name || history.accountId}</strong>
          <button className="bos-button" onClick={() => window.location.reload()}>补拉完成后刷新报表</button>
        </div>
        <p>先检查四个维度的覆盖情况。确认补拉后会同步该账户所选日期的全部广告。</p>
        <AdHistoryPanel key={range.from + range.to} timezone={history.timezone} from={range.from} to={range.to} />
      </div>
    </Dialog>}
  </>;
}

function QualityStrip({ people, show, model }: { people: AdPerson[]; show: (p: Popup) => void; model: string }) {
  const segments = [
    ['已联系', '已有首次联系或手动联系记录', people.filter(p => p.acquisition.contacted)],
    ['已回复', '已有首次回复记录', people.filter(p => p.acquisition.replied)],
    ['有效客户', '已判定有效或进入报价及后续有效阶段，排除无效客户', people.filter(p => p.acquisition.qualified)],
    ['批发渠道', '身份为批发商、进口商或经销商', people.filter(p => p.acquisition.wholesale)],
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
  const { show, detail, update, params } = useReport();
  const { query: q, breakdown: r, window: w } = data;
  const currencies = r.summaries.map((v) => v.currency).filter((v): v is string => !!v);
  const cur = currencies.includes(params.get('currency') || '') ? params.get('currency') : currencies[0];
  const summary = r.summaries.find((s) => s.currency === cur);
  const [mode, set] = useState('花费');
  const sort = params.get('rank') || 'spend';
  const qualityRate = (r: Ads['breakdown']['rows'][number]) => r.customers ? r.qualified / r.customers : -1;
  const all = r.rows.filter((v) => !cur || !v.currency || v.currency === cur);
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
  const inquiries = (row: Ads['breakdown']['rows'][number]) => r.people.filter(p =>
    p.acquisition.history.some(t => t.group === row.id && t.currency === row.currency));
  const customers = people(rows.flatMap((v) => v.customerIds)),
    qualified = people(rows.flatMap((v) => v.qualifiedIds));
  const attributed = orders(rows.flatMap((v) => v.orderIds)).filter((o) => o.attributed);
  const spend = summary?.spend,
    missing =
      r.incomplete || !summary || data.lastAdsSync?.status === 'PARTIAL' || data.lastAdsSync?.status === 'FAILED';
  const usable = spend != null && !missing;
  const subtotal = summary?.verifiedSpend;
  const partial = !usable && subtotal != null;
  const coverage = '已核对 ' + r.confirmed + ' / ' + r.expected + ' 个账户日';
  const syncLabel: Record<string,string>={OK:'成功',PARTIAL:'部分完成',FAILED:'失败',RUNNING:'进行中',COMPLETE:'完成'};
  const reason = r.spendStatus==='UNAVAILABLE_FOR_FILTER' || r.spendStatus==='UNAVAILABLE_FOR_CREATIVE_HISTORY'
    ? '所选维度无法分摊广告费用'
    : r.spendStatus!=='AVAILABLE' ? '所选范围没有可用的花费记录'
    : r.incomplete ? '有 ' + (r.expected-r.confirmed) + ' 个账户日待核对'
    : summary?.currencyMismatch ? '成交与花费的币种不同'
    : data.lastAdsSync?.status==='FAILED'||data.lastAdsSync?.status==='PARTIAL' ? '最近一次广告同步未完整成功'
    : '部分广告缺少可比花费';
  const note = missing || !usable || summary?.currencyMismatch
    ? reason + '。' + (partial ? '仅显示已核实花费小计。' : '') +
      (summary?.currencyMismatch && usable ? '不计算跨币种回报。' : '相关成本与回报暂不可算。')
    : '';
  const unpriced = rows.filter(v => !v.currency).reduce((n,v) => n + v.customers, 0);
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
  const title = { campaign: '广告系列', adset: '广告组', ad: '广告', creative: '素材' }[q.group];
  const choices = options.series.filter((s) => !q.accountId || s.accountId === q.accountId);
  return (
    <div className="v-report">
      <header>
        <div>
          <h1>广告分析</h1>
          <p>客户按{model}留资统计 · 订单使用成交时锁定的归因</p>
        </div>
        <div className="v-line">
          <select
            aria-label="广告账户"
            value={q.accountId}
            onChange={(e) => update({ accountId: e.target.value, campaignId: '', adId: '', adsetId: '' })}
          >
            <option value="">全部账户</option>
            {options.accounts.map((a) => (
              <option key={a.externalId} value={a.externalId}>
                {a.name}
              </option>
            ))}
          </select>
          <select
            aria-label="广告系列"
            value={q.campaignId}
            onChange={(e) => update({ campaignId: e.target.value, adId: '', adsetId: '' })}
          >
            <option value="">全部广告系列</option>
            {choices.map((c) => (
              <option key={c.accountId + c.campaignId} value={c.campaignId}>
                {c.campaignName || c.campaignId}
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
          {currencies.length > 1 && (
            <select aria-label="币种" value={cur || ''} onChange={(e) => update({ currency: e.target.value })}>
              {currencies.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          )}
          <Dates from={w.from} to={w.to} ads update={update} />
        </div>
      </header>
      {r.expected ? <CoverageInspector report={r} options={options} note={note} /> :
        note && <p className="v-warning" role="status">{note} <Link href="/analytics/ads/reconcile?tab=history">核对同步日期 ↗</Link></p>}
      {!!unpriced && cur && <p role="status">含 {unpriced} 位花费币种待确认的客户。保留客户名单，暂不计算整体获客成本。</p>}
      <div className="v-kpi">
        <Tile
          label={(partial?'已核实花费小计':'广告花费') + (cur ? ' · '+cur : '')}
          icon={Wallet}
          figure={value(usable ? spend : subtotal)}
          caption={r.expected ? coverage : '当前范围无可核对花费'}
          onClick={() => set('花费')}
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
      <QualityStrip people={customers} model={model} show={show} />
      <div className="v-charts v-ads">
        <Block title="投放趋势" extra={<Switch items={['花费', '获客']} selected={mode} set={set} />}>
          <p>●　{mode === '花费' ? '已核实账户日 · ' + (cur || '—') : 'CRM 独立客户 · ' + w.timezone}</p>
          <Trend
            points={points}
            click={(date) => {
              const amount = points.find((p) => p.date === date)?.amount;
              show({
                title: date + ' · ' + (mode === '获客' ? '独立客户' : '同日 CRM 客户'),
                people: customers.filter((c) => c.day === date),
                text:
                  mode === '花费'
                    ? '账户日花费 ' + value(amount) + ' ' + cur + '，下方客户按公司自然日展示'
                    : undefined,
              });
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
        <div className="v-grid v-ad-grid">
          <table>
            <thead>
              <tr>
                {[title, partial ? '花费小计' : '花费', '独立客户', '有效客户（占比）', '有效获客成本', '成交金额', 'ROAS', ''].map((v) => (
                  <th key={v}>{v}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice((page - 1) * 20, page * 20).map((v, i) => (
                <tr key={v.id + '|' + v.currency}>
                  <td>
                    <div className="v-person">
                      <span style={{ background: colors[i % colors.length], color: 'white', borderRadius: 8 }}>
                        <Package size={18} />
                      </span>
                      <div>
                        {v.id === 'UNATTRIBUTED' ? '未归因' : v.name}
                        <small>
                          {v.currency || '币种待核对'} · {v.leads ? <button type="button" className="aq-touches"
                            aria-label={v.name + '的 ' + v.leads + ' 次询盘'}
                            onClick={() => show({ title: v.name + ' · 询盘客户', people: inquiries(v),
                              text: '本组共 ' + v.leads + ' 次询盘。重复留资会保留，客户按' + model + '留资计入对应广告，订单保持成交时的归因。' })}>
                            {v.leads} 次询盘
                          </button> : '0 次询盘'}
                        </small>
                      </div>
                    </div>
                  </td>
                  <td data-label={partial?'花费小计':'花费'} title={partial?'已核实账户日小计，未核实日期不计入':undefined}>{value(usable?v.spend:v.verifiedSpend)}</td>
                  <td data-label="独立客户">
                    <button onClick={() => show({ title: v.name + ' · 客户', people: people(v.customerIds) })}>
                      {v.customers}
                    </button>
                  </td>
                  <td data-label="有效客户（占比）">
                    <button
                      className="v-qualified"
                      title={v.customers?'有效客户 '+v.qualified+' 人 ÷ 独立客户 '+v.customers+' 人':'没有独立客户'}
                      onClick={() => show({ title: v.name + ' · 广告有效', people: people(v.qualifiedIds),
                        text: v.customers ? v.customers+' 位独立客户中有 '+v.qualified+' 位有效，占比 '+rate(v.qualified,v.customers)+'。已标记有效或进入已报价、跟进中、确认采购、已成交阶段，排除无效客户。' : '没有独立客户，无法计算占比。' })}
                    >
                      {v.qualified}人（{rate(v.qualified, v.customers)}）
                    </button>
                  </td>
                  <td data-label="有效获客成本">{value(missing ? null : v.cpql)}</td>
                  <td data-label="成交金额">
                    <button
                      onClick={() =>
                        show({
                          title: v.name + ' · 订单',
                          orders: orders(v.orderIds),
                          text: value(v.revenue) + ' ' + (v.currency || ''),
                        })
                      }
                    >
                      {value(v.revenue)}
                    </button>
                  </td>
                  <td data-label="ROAS" className="v-return">{roas(missing ? null : v.roas)}</td>
                  <td>
                    <button
                      aria-label={'查看 ' + v.name}
                      onClick={() => show({ title: v.name, people: people(v.customerIds) })}
                    >
                      <ChevronRight size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <p className="empty">暂无匹配的广告或询盘</p>}
        </div>
      </Block>
      {rows.length > 20 && <Pages page={page} total={rows.length} update={update} />}
      <p>
        公司日 {w.timezone}　·　账户日{' '}
        {options.accounts
          .filter((a) => !q.accountId || a.externalId === q.accountId)
          .map((a) => a.timezone || '待核对')
          .join(' / ') || '待核对'}
        　·　最近一次任务 {syncLabel[data.lastAdsSync?.status||''] || '暂无记录'}
        {data.lastAdsSync?.finishedAt && '（公司时间 '+dateTimeText(data.lastAdsSync.finishedAt,w.timezone)+'）'}
        {r.lastConfirmedDate && '　·　最近核实日期 '+r.lastConfirmedDate}　
        <Link href="/analytics/ads/reconcile">逐日对账与回传诊断 ↗</Link>
      </p>
      {detail}
    </div>
  );
}
