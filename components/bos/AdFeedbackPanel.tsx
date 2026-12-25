'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Badge, Button, Card, EmptyState, Input, Skeleton, Table } from '@/components/ui/bos';
import { feedbackEvents, feedbackLabel, feedbackStates } from '@/lib/ad-feedback';
import { api, dateTimeText } from '@/lib/client';
import type { FeedbackDiagnostics } from '@/services/ad-feedback-diagnostics';

const endpoint = 'advertising-feedback';
const causes: Record<string, string> = {
  CTWA_PAGE_ID_MISSING: '缺少主页 ID', CTWA_CLICK_ID_MISSING: '缺少点击标识',
  CTWA_NOT_AD: '消息来源不是广告', CTWA_IDENTIFIERS_CHANGED: '点击标识或主页已变更',
  CTWA_LEAD_MISMATCH: 'WhatsApp 归属不一致', CTWA_TIME_MISMATCH: '点击与转化时间不符',
  LEAD_MISMATCH: '留资归属不一致', LEAD_TIME_MISMATCH: '留资与转化时间不符',
  EVENT_ID_MISMATCH: '事件 ID 不一致', NETWORK_OR_RESPONSE_ERROR: '网络或响应异常',
};

export function AdFeedbackPanel({ timezone }: { timezone: string }) {
  const [query, setQuery] = useState({ status: '', eventName: '', page: 1 });
  const [report, setReport] = useState<FeedbackDiagnostics | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState(false);
  const [loading, setLoading] = useState(true);

  function load(next: typeof query) {
    setError('');
    setLoading(true);
    setQuery({ ...next });
  }
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ page: String(query.page) });
    if (query.eventName) params.set('eventName', query.eventName);
    if (query.status) params.set('status', query.status);
    api<FeedbackDiagnostics>(endpoint + '?' + params)
      .then(result => { if (active) setReport(result); })
      .catch(e => { if (active) { setReport(null); setError(e.message); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query]);

  async function send(action: 'retry' | 'test', input: Record<string, string>) {
    const retry = action === 'retry';
    if (!window.confirm(retry ? '将向正式数据集重试这一条失败事件，确认发送？' : '确认向独立测试数据集发送一条合成事件？')) return;
    setWorking(true);
    setNotice('');
    try {
      const result = await api<{ eventId?: string }>(endpoint + '/' + action, 'POST', input);
      setNotice(retry ? 'Meta 已接收本次重试。' : 'Meta 已接收测试事件，请在事件管理工具核对 ' + result.eventId);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '未确认接收，请核对后再试');
    } finally {
      setWorking(false);
      if (retry) load(query);
    }
  }

  const disabled = working || loading;
  return <>
    <Card>
      <div className="bos-section-title"><h2>转化回传队列</h2>
        <Button onClick={() => load(query)} disabled={disabled}>刷新</Button>
      </div>
      {report && <>
        <Badge tone={report.configured ? 'neutral' : 'warning'}>{report.configured ? '已配置，需核对接收结果' : '正式回传未启用或配置不全'}</Badge>
        {!report.pageIdConfigured && <Badge tone="warning">WhatsApp 回传缺少主页 ID</Badge>}
        <p>全部积压 {report.queue.pending} 条 · 最早入队 {report.queue.oldestMinutes === null ? '—' : report.queue.oldestMinutes + ' 分钟前'} · 处理中超过 5 分钟 {report.queue.stalled} 条</p>
        <p>失败 {report.queue.counts.FAILED ?? 0} 条 · 未连接 {report.queue.counts.NOT_CONNECTED ?? 0} 条 · 超出时间范围 {report.queue.counts.STALE ?? 0} 条</p>
        <p>平台已接收只代表收到事件。请在 Meta 事件管理工具中核对匹配情况，再到逐日对账查看平台归因。</p>
        <details>
          <summary>发送合成测试事件</summary>
          {report.testConfigured ? <form className="identity-filters" onSubmit={e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            void send('test', { testEventCode: String(form.get('code')), eventName: String(form.get('eventName')) });
          }}>
            <label>测试数据集的事件代码<Input name="code" required autoComplete="off" placeholder="TEST…" maxLength={64}/></label>
            <label>合成事件<select name="eventName"><option>Lead</option><option>QualifiedLead</option><option>Purchase</option></select></label>
            <Button type="submit" disabled={disabled}>发送测试</Button>
          </form> : <p>需先配置独立测试数据集和访问令牌。测试不会读取客户或订单。</p>}
        </details>
      </>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </Card>
    <Card>
      <div className="identity-filters">
        <label>发送状态<select disabled={disabled} value={query.status} onChange={e => load({ ...query, status: e.target.value, page: 1 })}>
          <option value="">全部状态</option>
          {feedbackStates.map(s => <option key={s} value={s}>{feedbackLabel(s)}</option>)}
        </select></label>
        <label>转化事件<select disabled={disabled} value={query.eventName} onChange={e => load({ ...query, eventName: e.target.value, page: 1 })}>
          <option value="">全部事件</option>
          {feedbackEvents.map(s => <option key={s} value={s}>{feedbackLabel(s)}</option>)}
        </select></label>
      </div>
      {loading ? <Skeleton/> : report && (report.rows.length ? <>
        <p>共 {report.total} 条 · 第 {report.page} 页 · 时间按 {timezone} 显示</p>
        <Table caption="转化回传记录" headings={['事件 / 发生时间', '金额', '状态 / 诊断', '尝试次数', '平台接收 / 下次尝试', '操作']}>
          {report.rows.map(r => <tr key={r.id}>
            <td>{feedbackLabel(r.eventName)}<small>{dateTimeText(r.eventTime, timezone)}</small>
              {r.orderId && <Link href={'/orders/detail/' + encodeURIComponent(r.orderId)}>查看订单</Link>}</td>
            <td>{r.value === null ? '—' : r.currency + ' ' + r.value}</td>
            <td><Badge tone={r.status === 'SENT' ? 'green' : r.status === 'FAILED' ? 'warning' : 'neutral'}>{feedbackLabel(r.status)}</Badge>
              {r.receipt?.error && <small>{causes[r.receipt.error]}</small>}
              {r.receipt?.httpStatus && <small>HTTP {r.receipt.httpStatus}{r.receipt.code != null && ' · Meta ' + r.receipt.code}</small>}</td>
            <td>{r.retryCount}</td>
            <td>{dateTimeText(r.sentAt ?? (['FAILED','NOT_CONNECTED','PENDING'].includes(r.status) ? r.nextAttemptAt : null), timezone)}</td>
            <td>{r.status === 'FAILED' && !r.sentAt ? <Button disabled={disabled || !report.configured} onClick={() => send('retry', { id: r.id })}>重试此条</Button> : '—'}</td>
          </tr>)}
        </Table>
      </> : <EmptyState title="没有符合条件的回传记录" description="可切换事件或状态查看其他记录。"/> )}
      {report && (query.page > 1 || report.total > report.pageSize) && <div className="bos-actions">
        <Button disabled={disabled || query.page <= 1} onClick={() => load({ ...query, page: query.page - 1 })}>上一页</Button>
        <Button disabled={disabled || query.page * report.pageSize >= report.total} onClick={() => load({ ...query, page: query.page + 1 })}>下一页</Button>
      </div>}
    </Card>
  </>;
}
