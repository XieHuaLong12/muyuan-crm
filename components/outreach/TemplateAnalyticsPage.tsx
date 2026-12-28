'use client';
import { useState, type FormEvent } from 'react';
import { ArrowUpRight, CheckCheck, ChevronRight, Image as Picture, ListFilter, RefreshCw, Search, Text } from 'lucide-react';
import { Button, Card, EmptyState, Header } from '@/components/ui/bos';
import { Dialog } from '@/components/ui/dialog';
import { api, dateTimeText } from '@/lib/client';
import type { Result, TemplateAnalyticsData, TemplateLine, TemplateQuery, TemplateRecord, WatchItem } from '@/lib/template-analytics';
import s from './TemplateAnalyticsPage.module.css';

const rate = (n: number | null) => n == null ? '—' : n + '%';
function duration(minutes: number | null) {
  if (minutes == null) return '—';
  if (minutes < 1) return '不足 1 分钟';
  const rounded = Math.round(minutes);
  return rounded < 60 ? rounded + ' 分钟' : Math.floor(rounded / 60) + ' 小时' + (rounded % 60 ? ' ' + rounded % 60 + ' 分' : '');
}
const approval: Record<string, string> = {
  HISTORY: '历史记录', UNKNOWN: '状态待核对', APPROVED: '已批准', PENDING: '待审核', SUBMITTED: '已提交',
  PAUSED: '已暂停', REJECTED: '未通过', DISABLED: '已停用', DELETED: '已删除',
};
const resultLabel: Record<Result, string> = {
  hit: '已回复', miss: '24 小时未回', watching: '观察中', unknown: '待核对', failed: '发送失败', queued: '待确认发送',
};
function Identity({ item }: { item: WatchItem }) {
  const Icon = item.type === 'IMAGE' ? Picture : Text;
  return <span className={s.identity}>
    <span className={s.name}>{item.name}</span>
    <span className={s.meta}><Icon size={14} aria-hidden />
      {item.type === 'IMAGE' ? '图文' : item.type === 'TEXT' ? '纯文字' : '类型待核对'}
      {' · '}{item.language === 'en' ? '英语' : item.language || '语言待核对'} · {item.account} · {approval[item.status] || item.status}
    </span>
  </span>;
}
function RateBar({ value, count, total, second = false }: { value: number | null; count: number; total: number; second?: boolean }) {
  return <span className={s.rate}>
    <span><b>{rate(value)}</b><small>{count} / {total}</small></span>
    <span className={s.track} aria-hidden><i className={second ? s.green : ''} style={{ width: (value ?? 0) + '%' }} /></span>
  </span>;
}
function detailText(row: TemplateRecord) {
  if (row.state === 'hit' && row.effective) return '有效回复';
  if (row.state === 'watching' && row.replyAt) return '已回复 · 观察中';
  return resultLabel[row.state];
}
function Details({ line, timezone, close }: { line: TemplateLine; timezone: string; close: () => void }) {
  const [filter, setFilter] = useState('all');
  const rows = line.records.filter(r => filter === 'all' || r.state === filter ||
    (filter === 'effective' && r.state === 'hit' && r.effective));
  const m = line.metrics;
  return <Dialog open title="首发客户明细" onClose={close} className={s.panel}>
    <div className={s.inner}>
      <Identity item={line} />
      <div className={s.recap}>
        <span>送达率 <b>{rate(m.deliveredRate)}</b></span><span>已读率 <b>{rate(m.readRate)}</b></span>
        <span>回复中位时间 <b>{duration(m.medianMinutes)}</b></span>
        <span>30 天内报价 <b>{m.quoted}</b></span><span>30 天内下单 <b>{m.ordered}</b></span>
      </div>
      <div className={s.bar}>
        <select aria-label="筛选回复状态" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">全部记录</option><option value="effective">有效回复</option>
          {Object.entries(resultLabel).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <small>{line.truncated ? '仅展示最近 100 条，可缩短统计日期' : '时间按 ' + timezone + ' 显示'}</small>
      </div>
      <div className={s.scroll}>
        {rows.map((row, i) => <a key={row.customerId + row.at + i} href={row.href} className={s.detail}>
          <span><b>{row.name || '未命名客户'}</b><small>{row.grade ? row.grade + ' 类' : '未分级'} · {row.country || '未知市场'}</small></span>
          <span>{dateTimeText(row.at, timezone)}<small>{row.read ? '已读' : row.delivered ? '已送达' : row.state === 'failed' ? '失败' : row.state === 'queued' ? '待确认' : '已发出'}</small></span>
          <span data-hit={row.state === 'hit'}><b>{detailText(row)}</b><small>{row.replyAt ? duration((Date.parse(row.replyAt) - Date.parse(row.at)) / 60000) + '后回复' : ''}{row.quoted ? ' 已报价' : ''}{row.ordered ? ' 已下单' : ''}</small></span>
          <ArrowUpRight size={16} aria-label="查看会话" />
        </a>)}
        {!rows.length && <p className={s.empty}>当前条件下没有记录</p>}
      </div>
    </div>
  </Dialog>;
}

export function TemplateAnalyticsPage({ data, initialError = '' }: { data: TemplateAnalyticsData; initialError?: string }) {
  const [report, setReport] = useState(data);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [detail, setDetail] = useState<TemplateLine | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const [custom, setCustom] = useState(data.query.range === 'custom');
  const [from, setFrom] = useState(data.from);
  const [to, setTo] = useState(data.to);
  const { overall: m, query } = report;
  const catalog = report.catalog.filter(item => item.name.toLowerCase().includes(search.trim().toLowerCase()));
  const edit = () => { setDraft(report.selected); setSearch(''); setError(''); };
  async function request(next: TemplateQuery = query, method = 'GET') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const params = new URLSearchParams(next);
      if (next.range !== 'custom') { params.delete('from'); params.delete('to'); }
      const response = await api<TemplateAnalyticsData>('outreach/templates?' + params, method, method === 'PUT' ? { keys: draft } : undefined);
      setReport(response);
      if (method === 'PUT') setDraft(null);
      if (method === 'POST') setDraft(d => d?.filter(k => response.catalog.some(item => item.key === k)) ?? null);
      if (method === 'GET') {
        setFrom(response.from); setTo(response.to); setCustom(response.query.range === 'custom');
        if (window.location.pathname === '/outreach/templates') window.history.replaceState(null, '', '?' + params);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取失败，请重试');
    } finally { setBusy(false); }
  }
  function applyDates(e: FormEvent) {
    e.preventDefault();
    void request({ ...query, range: 'custom', from, to });
  }
  const errorBox = error && <p role="alert" className={s.error}>{error}</p>;
  const pick = <Button variant="primary" disabled={busy} onClick={edit}><ListFilter size={17} />选择模板</Button>;
  return <div className={s.page} aria-busy={busy}>
    <Header title="破冰模板分析" description="按新客户首次成功触达时使用的 Gupshup 模板统计。"
      actions={<><Button onClick={() => request()} disabled={busy}><RefreshCw size={15} />{busy ? '更新中' : '刷新'}</Button>{pick}</>} />
    <div className={s.controls}>
      <div className={s.segment} role="group" aria-label="首发时间">
        {(['7', '30', '90'] as const).map(n => <button key={n} disabled={busy} aria-pressed={!custom && query.range === n}
          onClick={() => request({ ...query, from: '', to: '', range: n })}>近 {n} 天</button>)}
        <button disabled={busy} aria-pressed={custom} onClick={() => setCustom(true)}>自定义</button>
      </div>
      {custom && <form onSubmit={applyDates} className={s.dates}>
        <input type="date" required disabled={busy} aria-label="开始日期" value={from} onChange={e => setFrom(e.target.value)} />
        <span>至</span>
        <input type="date" required disabled={busy} aria-label="结束日期" value={to} onChange={e => setTo(e.target.value)} />
        <Button type="submit" disabled={busy}>查询</Button>
      </form>}
      <select value={query.grade} aria-label="客户等级" disabled={busy}
        onChange={e => request({ ...query, grade: e.target.value as TemplateQuery['grade'] })}>
        <option value="ALL">全部等级</option>{['A', 'B', 'C'].map(g => <option key={g} value={g}>{g} 类客户</option>)}
      </select>
      <small className={s.period}>{report.from} 至 {report.to} · {report.timezone}</small>
    </div>
    {draft === null && errorBox}
    {!report.lines.length ? <Card><EmptyState title="选择要跟踪的破冰模板"
      description="可从历史记录中选择模板。管理员还可以同步 Gupshup 目录，提前关注尚未使用的模板。" action={pick} /></Card> : <>
      <Card className={s.totals}>
        <div><span>成功首发</span><strong>{m.sent}</strong><small>送达 {m.delivered} · 已读 {m.read}</small></div>
        <div><span>24 小时回复率</span><strong className={s.accent}>{rate(m.replyRate)}</strong><small>{m.replied} 人回复 / {m.mature} 人可统计</small></div>
        <div><span>有效回复率</span><strong>{rate(m.effectiveRate)}</strong><small>{m.effective} 人有效 / {m.mature} 人可统计</small></div>
        <div><span>未满 24 小时</span><strong>{m.watching}</strong><small>待核对 {m.unknown} · 待确认 {m.queued} · 失败 {m.failed}</small></div>
      </Card>
      <Card className={s.compare}>
        <div className={s.bar}><h2>模板对比 <small>已选 {report.lines.length} 个</small></h2>
          <small>更新于 {dateTimeText(report.asOf, report.timezone)}</small></div>
        <div className={s.head} aria-hidden><span>模板名称</span><span>首发 / 送达 / 已读</span>
          <span>24 小时回复率</span><span>有效回复率</span><span>报价 / 下单</span><span /></div>
        {report.lines.map(item => {
          const n = item.metrics;
          return <button type="button" key={item.key} disabled={busy} className={s.row} onClick={() => setDetail(item)}
            aria-label={item.name + '，回复率 ' + rate(n.replyRate) + '，有效回复率 ' + rate(n.effectiveRate) + '，查看首发明细'}>
            <Identity item={item} />
            <span className={s.volume}><small className={s.mobile}>首发 / 送达 / 已读</small>
              <b>{n.sent} / {n.delivered} / {n.read}</b><small>观察中 {n.watching} · 待核对 {n.unknown}</small></span>
            <span><small className={s.mobile}>24 小时回复率</small><RateBar value={n.replyRate} count={n.replied} total={n.mature} /></span>
            <span><small className={s.mobile}>有效回复率</small><RateBar value={n.effectiveRate} count={n.effective} total={n.mature} second /></span>
            <span className={s.orders}><small className={s.mobile}>报价 / 下单</small><b>{n.quoted} / {n.ordered}</b><small>失败 {n.failed} · 待确认 {n.queued}</small></span>
            <ChevronRight aria-hidden size={17} />
          </button>;
        })}
        <p className={s.note}><CheckCheck size={16} aria-hidden />点击模板查看客户明细。客户等级和客源会影响回复率，建议在同一等级内比较文字版与图文版。</p>
      </Card>
      <details className={s.rules}><summary>统计口径与归因规则</summary>
        <p>默认按首发时间筛选，沿用话术库的新客户范围。每人只算首次成功触达，失败重试单列。后续改发其他模板不会增加破冰人数。</p>
        <p>24 小时回复率 = 首发后 24 小时内有真人回复的人数 ÷ 已满 24 小时且可判定的成功首发人数。自动回复和其他会话不计。出现后续独立触达时，回复归入最近一次触达。</p>
        <p>有效回复率使用相同分母，首条真人回复须达到系统标记的有效互动或高意向。未满 24 小时的客户即使已回也暂不计入两项比率。分母为零时显示「—」。</p>
        <p>送达率按成功首发人数计算，已读率按已送达人数计算。报价与下单统计首发后 30 天内有正式报价或未取消订单的客户数，观察期未满时会继续更新。</p>
      </details>
    </>}
    <Dialog open={draft !== null} title="选择模板" onClose={() => { if (!busy) { setDraft(null); setError(''); } }} className={s.panel}>
      {draft !== null && <div className={s.inner}>
        <p>只调整你看到的统计范围。保存后会回看历史首发记录，取消勾选也会保留原始记录。</p>
        <div className={s.bar}>
          <label className={s.search}><Search size={16} /><input data-dialog-focus type="search" value={search} aria-label="搜索模板" placeholder="搜索模板名称"
            onChange={e => setSearch(e.target.value)} /></label>
          {report.canSync && <Button disabled={busy} onClick={() => request(query, 'POST')}><RefreshCw size={15} />同步 Gupshup</Button>}
        </div>
        <small>{report.syncedAt ? '上次同步 ' + dateTimeText(report.syncedAt, report.timezone) :
          report.canSync ? '可同步当前业务号的模板目录，包括待审核模板。' : '当前可选范围为有权查看的历史模板。'}</small>
        {errorBox}
        <div className={s.scroll}>
          {catalog.map(item => <label key={item.key} className={s.choice}>
            <input type="checkbox" disabled={busy} checked={draft.includes(item.key)} aria-label={item.name}
              onChange={e => setDraft(e.target.checked ? [...draft, item.key] : draft.filter(k => k !== item.key))} />
            <Identity item={item} />
          </label>)}
          {!catalog.length && <p className={s.empty}>{search ? '没有匹配的模板' : '暂无可选模板'}</p>}
        </div>
        <div className={s.bar}><small>已选 {draft.length} 个</small>
          <Button disabled={busy} variant="primary" onClick={() => request(query, 'PUT')}>保存选择</Button></div>
      </div>}
    </Dialog>
    {detail && <Details line={detail} timezone={report.timezone} close={() => setDetail(null)} />}
  </div>;
}
