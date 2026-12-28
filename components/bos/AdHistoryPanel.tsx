'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Button, Card, Input, Table } from '@/components/ui/bos';
import { api, dateTimeText } from '@/lib/client';
import type { AdHistoryCoverage, syncAdHistory } from '@/services/meta-ad-history-service';

type Batch = Awaited<ReturnType<typeof syncAdHistory>>['data'];

const labels: Record<string, string> = { OK: '完整', PARTIAL: '部分同步', FAILED: '失败', UNKNOWN: '未核实' };

export function AdHistoryPanel(props: { from: string; to: string; timezone: string; accountId?:string; maxDate?:string; canSync?:boolean }) {
  const router = useRouter();
  const endpoint=props.accountId?'meta/ads/accounts/'+encodeURIComponent(props.accountId)+'/history':'meta/ads/history';
  const [range, setRange] = useState({ from: props.from, to: props.to });
  const [report, setReport] = useState<AdHistoryCoverage | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [onlyGaps, setOnlyGaps] = useState(true);
  const stop = useRef(false);
  useEffect(() => () => { stop.current = true; }, []);

  async function check() {
    setNotice('');
    setError('');
    setBusy(true);
    setReport(null);
    try {
      const verified = await api<AdHistoryCoverage>(endpoint + '?' + new URLSearchParams(range));
      setReport(verified);
      setOnlyGaps(verified.incompleteDays > 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取覆盖情况失败');
    } finally {
      setBusy(false);
    }
  }

  async function sync(repair: boolean) {
    if (!report || props.canSync===false || busy || !window.confirm(`账户 ${report.accountId} 将按 ${props.timezone} ${repair ? '仅补拉未核实的日期和维度' : '重新同步所选日期的全部维度'}（${range.from} 至 ${range.to}）？不会发送转化事件。`)) return;
    stop.current = false;
    setError('');
    setBusy(true);
    setReport(null);
    let next: string | null = range.from;
    try {
      while (next && !stop.current) {
        setNotice(`正在同步 ${next} 起的广告数据，每批最多 30 天。`);
        const result: Batch = await api<Batch>(endpoint, 'POST', { from: next, to: range.to, onlyGaps: repair });
        if (result.nextFrom && result.nextFrom <= next) throw new Error('同步日期未推进，请检查同步状态');
        next = result.nextFrom;
      }
      setNotice(next ? `已暂停，可从 ${next} 继续补拉。` : '补拉完成，已刷新覆盖情况。');
    } catch (e) {
      setNotice('');
      setError(`${e instanceof Error ? e.message : '补拉失败'}。请核对下表，可从 ${next} 重试。`);
    } finally {
      try {
        const verified = await api<AdHistoryCoverage>(endpoint + '?' + new URLSearchParams(range));
        setReport(verified);
        setOnlyGaps(verified.incompleteDays > 0);
        if (!next && verified.incompleteDays) setNotice(`请求已完成，仍有 ${verified.incompleteDays} 天待核对，请检查下表。`);
        router.refresh();
      } catch {
        setNotice('无法刷新覆盖情况，请重新检查。');
      }
      setBusy(false);
    }
  }

  const rows = report?.days.filter(d => !onlyGaps || !d.complete) ?? [];
  return <>
    <Card>
      <h2>检查广告数据覆盖</h2>
      {props.canSync===false&&<p role="status">该账户仅可核对本地记录，尚未配置独立的广告读取凭据。</p>}
      <p>按 {props.timezone} 已结束的自然日查询，最多 366 天。先检查，再按需补拉。未核实的日期可能已有旧数据。</p>
      <form className="identity-filters" onSubmit={e => { e.preventDefault(); void check(); }}>
        {(['from', 'to'] as const).map(key => <label key={key}>{key === 'from' ? '开始日期' : '结束日期'}
          <Input required disabled={busy} type="date" max={props.maxDate||props.to} value={range[key]} onChange={e => {
            setRange({ ...range, [key]: e.target.value }); setReport(null); setNotice(''); setError('');
          }}/>
        </label>)}
        <Button disabled={busy} type="submit" variant="primary">检查覆盖</Button>
        {report && props.canSync!==false && <>
          {report.incompleteDays > 0 && <Button disabled={busy} onClick={() => sync(true)}>只补缺口</Button>}
          <Button disabled={busy} onClick={() => sync(false)}>补拉所选日期</Button>
        </>}
        {busy && notice && <Button onClick={() => { stop.current = true; }}>本批完成后暂停</Button>}
      </form>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" className="bos-sales-error">{error}</p>}
    </Card>
    {report && <Card>
      <div className="bos-section-title">
        <h2>{report.days.length} 天中有 {report.incompleteDays} 天待核对</h2>
        <Button onClick={() => setOnlyGaps(!onlyGaps)}>{onlyGaps ? '显示全部日期' : '只看缺口'}</Button>
      </div>
      <p>消耗仅计广告日明细，各原币分列。完整且为 0 条表示平台返回空结果。缺失不计为零，保留金额注明上次核实时间。</p>
      {rows.length > 0 && <Table caption="按日期检查广告数据是否同步完整" headings={['账户日期', '原币消耗', '广告', '平台', '国家', '小时']}>
        {rows.map(day => <tr key={day.date}><td>{day.date}</td>
          <td>{day.spend.length ? day.spend.map(v => <div key={v.currency}>{v.currency} {v.amount}</div>) : '未核实'}
            {day.retainedAt && <small>沿用 {dateTimeText(day.retainedAt, report.timezone)}</small>}
          </td>
          {day.results.map(g => <td key={g.grain}>
            <Badge tone={g.status === 'OK' ? 'green' : 'warning'}>{labels[g.status] ?? '未核实'}</Badge>
            {g.rowCount !== null && g.status !== 'FAILED' && <small>{g.rowCount} 条</small>}
            {g.unbalanced && <small>小时明细与日消耗未核平</small>}
          </td>)}
        </tr>)}
      </Table>}
    </Card>}
  </>;
}
