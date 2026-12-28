'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Badge, Button, Card, EmptyState, Input, Skeleton, Table } from '@/components/ui/bos';
import { feedbackLabel } from '@/lib/ad-feedback';
import { api, ApiError } from '@/lib/client';
import type { AdReconciliation, AdReconciliationRow } from '@/services/ad-reconciliation-service';

const coverage = { OK: '已同步', PARTIAL: '部分同步', FAILED: '同步失败', UNKNOWN: '覆盖未知', OPEN:'尚未结束' };
type Filters = { ledger?:Record<string,string>;from: string; to: string; adId?: string; accountId?:string };

function Comparison({ row,accountId,ledger }: { row: AdReconciliationRow;accountId:string;ledger?:Record<string,string> }) {
  const feedback = Object.entries(row.feedback).filter(([, count]) => count > 0);
  return <tr>
    <td>
      <time dateTime={row.date}>{row.date}</time>
      <small><Link href={'/analytics/ads/'+encodeURIComponent(row.adId)+'?'+new URLSearchParams({...ledger,accountId,calendar:'account',from:row.date,to:row.date})}>{row.adId}</Link></small>
      <Badge tone={row.coverage === 'OK' ? 'green' : 'warning'}>{coverage[row.coverage]}</Badge>
    </td>
    <td>
      <strong>{row.currency ?? '币种未知'}</strong> {row.spend ?? '—'}
      <small>ROAS {row.metaPurchaseRoas ?? '—'}</small>
    </td>
    <td>
      {row.platformLeads ?? '—'} / {row.crmLeads}
      <small>差额 {row.leadDelta ?? '—'}</small>
    </td>
    <td>{row.matchedLeads} / {row.qualifiedCustomers}</td>
    <td>
      {row.metaPurchases ?? '—'} / {row.orders}
      <small>差额 {row.purchaseDelta ?? '—'}</small>
    </td>
    <td>
      {row.metaPurchaseValue ?? '—'} / {row.revenue ?? '—'}
      <small>差额 {row.valueDelta ?? '—'}</small>
    </td>
    <td>
      {feedback.length ? feedback.map(([status, count]) => <div key={status}>{feedbackLabel(status)} {count}</div>) : '—'}
      {row.gaps.map(gap => <small key={gap}>{gap}</small>)}
    </td>
  </tr>;
}

export function AdReconciliationPanel({ from, to, adId = '',accountId,ledger }: Filters) {
  const [query, setQuery] = useState({ from, to, adId, page: 1 });
  const [report, setReport] = useState<AdReconciliation | null>(null);
  const [error, setError] = useState('');
  const loading = !report && !error;

  function load(next: typeof query) {
    setError('');
    setReport(null);
    setQuery(next);
  }

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ from: query.from, to: query.to, page: String(query.page) });
    if (query.adId) params.set('adId', query.adId);
    const path=accountId?'meta/ads/accounts/'+encodeURIComponent(accountId)+'/reconciliation':'analytics/ads/reconciliation';
    api<AdReconciliation>(`${path}?${params}`)
      .then(data => { if (active) setReport(data); })
      .catch(reason => {
        if (active) setError(reason instanceof ApiError ? reason.message : '读取对账数据失败，请稍后重试。');
      });
    return () => { active = false; };
  }, [query,accountId]);

  return <>
    <Card>
      <form className="identity-filters" onSubmit={event => {
        event.preventDefault();
        const input = new FormData(event.currentTarget);
        load({ from: String(input.get('from')), to: String(input.get('to')), adId: String(input.get('adId')).trim(), page: 1 });
      }}>
        <label>开始日期<Input type="date" name="from" required defaultValue={from}/></label>
        <label>结束日期<Input type="date" name="to" required defaultValue={to}/></label>
        <label>广告 ID<Input name="adId" maxLength={191} defaultValue={adId} placeholder="全部广告"/></label>
        <Button type="submit" variant="primary" disabled={loading}>{loading ? '查询中…' : '查询对账'}</Button>
      </form>
      <p className="bos-channel-description">按广告账户时区查询，每次最多 31 天。金额按原币列示。</p>
      {error && <p role="alert" className="bos-sales-error">{error}</p>}
    </Card>
    {loading && <Skeleton/>}
    {report && <Card>
      <div className="bos-section-title">
        <div>
          <h2>逐日对账</h2>
          <p>{report.from} 至 {report.to} · 账户 {report.accountId} · {report.timezone}</p>
        </div>
        <Badge>{report.total} 条</Badge>
      </div>
      {report.correctedLeads > 0 && <p role="status">已按同步证据纠正 {report.correctedLeads} 条 WhatsApp 历史留资的账户归属。原记录和已锁定订单保持不变。</p>}
      {(report.unassignedLeads > 0 || report.unassignedOrders > 0) && <p>
        <Badge tone="warning">归属待核对</Badge> 另有 {report.unassignedLeads} 条留资、{report.unassignedOrders} 笔订单未计入广告明细。{report.conflictingLeads > 0 && `其中 ${report.conflictingLeads} 条留资的广告账户证据有冲突。`}
      </p>}
      {report.rows.length ? <>
        <p>差额为 Meta 减 CRM，缺失值显示为“—”。平台接收回传后仍需匹配和归因。</p>
        <p className="bos-channel-description">Meta 按曝光日及广告组归因设置统计，CRM 按留资日和成交日统计。单日差额仅供核对。</p>
        <Table caption="广告每日平台与 CRM 数据对比" headings={[
          '日期 / 广告 ID / 同步', 'Meta 花费 / 回报', '留资 · Meta / CRM', '匹配留资 / 有效客户',
          '成交 · Meta / CRM', '成交额 · Meta / CRM', '成交回传与缺口',
        ]}>
          {report.rows.map(row => <Comparison accountId={report.accountId} ledger={ledger} key={`${row.date}:${row.adId}:${row.currency}`} row={row}/>)}
        </Table>
      </> : <EmptyState title="暂无对账明细" description="请检查广告 ID、日期范围和历史同步覆盖情况。"/>}
      {(report.page > 1 || report.total > report.pageSize) && <div className="bos-actions">
        <Button disabled={report.page <= 1} onClick={() => load({ ...query, page: report.page - 1 })}>上一页</Button>
        <span aria-live="polite">第 {report.page} 页，共 {Math.ceil(report.total / report.pageSize)} 页</span>
        <Button disabled={report.page * report.pageSize >= report.total} onClick={() => load({ ...query, page: report.page + 1 })}>下一页</Button>
      </div>}
    </Card>}
  </>;
}
