'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Dialog } from '@/components/ui/dialog';
import { Button, Input, Table } from '@/components/ui/bos';
import { api, dateTimeText } from '@/lib/client';
import { buyerGroups } from '@/lib/analytics-buyer';
import { purchases } from '@/lib/constants';
import type { adFactDetail, adsAnalytics } from '@/services/identity-analytics-service';
import type { adOptions } from '@/services/crm-report-service';
import './metrics.css';

type Report = Awaited<ReturnType<typeof adsAnalytics>>;
type Query = Report['query'];
type Options = Awaited<ReturnType<typeof adOptions>>;
type Facts = Awaited<ReturnType<typeof adFactDetail>>;
export type Drill = { rowAccountId?: string; currency?: string; groupId?: string; date?: string; name?: string };
export const entries: Record<string, string> = {
  FORM: '广告表单',
  CTWA: '直达 WhatsApp',
  SOCIAL: '社交互动',
  MANUAL: '人工补录',
  UNKNOWN: '未知入口',
};
export function AdFilters({
  q,
  options,
  update,
}: {
  q: Query;
  options: Options;
  update: (patch: Record<string, string>) => void;
}) {
  const active = !!(
    q.country ||
    q.adsetId ||
    q.adId ||
    q.creativeId ||
    q.product ||
    q.ownerId ||
    q.customerType ||
    q.buyer ||
    q.entry !== 'ALL' ||
    q.platform !== 'ALL'
  );
  const select = (name: keyof Query, label: string, choices: Record<string, string>, all = '') => (
    <label>
      {label}
      <select name={name} defaultValue={q[name]}>
        <option value={all}>全部</option>
        {Object.entries(choices).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
  const input = (name: keyof Query, label: string, placeholder?: string) => (
    <label>
      {label}
      <Input
        name={name}
        defaultValue={q[name]}
        placeholder={placeholder}
        maxLength={name === 'country' ? 60 : name === 'product' ? 100 : 191}
      />
    </label>
  );
  return (
    <div className="mr-page mr-ad-filters">
      <details open={active}>
        <summary>更多筛选{active ? ' · 已应用' : ''}</summary>
        <form
          className="mr-form"
          onSubmit={(e) => {
            e.preventDefault();
            update(Object.fromEntries([...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v)])));
          }}
        >
          {select('entry', '询盘入口', entries, 'ALL')}
          {select('buyer', '已核实身份', buyerGroups)}
          {select(
            'platform',
            '平台',
            { facebook: 'Facebook', instagram: 'Instagram', messenger: 'Messenger', audience_network: 'Audience Network' },
            'ALL',
          )}
          {select('ownerId', '销售负责人', Object.fromEntries(options.owners.map((o) => [o.id, o.name])))}
          {input('country', '国家或代码', '如 AU / AE')}
          {input('product', '品类', '意向产品')}
          {input('adsetId', '广告组 ID')}
          {input('adId', '广告 ID')}
          {input('creativeId', '素材 ID')}
          {select('customerType', '历史档案或模型身份', { ...purchases, PROJECT: '工程客户', DROPSHIPPING: '代发' })}
          <Button type="submit" variant="primary">
            筛选
          </Button>
          <Button
            onClick={() =>
              update({
                entry: '',
                buyer: '',
                ownerId: '',
                country: '',
                product: '',
                adsetId: '',
                adId: '',
                creativeId: '',
                customerType: '',
                platform: '',
                accountId: '',
                campaignId: '',
                currency: '',
              })
            }
          >
            清除筛选
          </Button>
        </form>
        <p>入口、品类、身份、负责人或历史素材无法准确拆分广告费，只比较有证据的客户结果。核实身份以人工确认的采购方式优先。</p>
      </details>
    </div>
  );
}

export function AdFactsDialog({
  filters,
  focus,
  zone,
  close,
}: {
  filters: Query;
  focus: Drill;
  zone: string;
  close: () => void;
}) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Facts>();
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    setError('');
    setData(undefined);
    api<Facts>('analytics/ads/facts', 'POST', { filters, ...focus, page })
      .then((r) => {
        if (current) setData(r);
      })
      .catch((e) => {
        if (current) setError(e instanceof Error ? e.message : '明细读取失败');
      });
    return () => {
      current = false;
    };
  }, [filters, focus, page, attempt]);
  return (
    <Dialog
      open
      title={(focus.name || focus.date || '核实投流') + ' · 账户日明细'}
      onClose={close}
      className="bos muyuan mr-ad-dialog"
    >
      <div className="mr-page">
        {error ? (
          <div role="alert">
            {error} <Button onClick={() => retry(attempt + 1)}>重新读取</Button>
          </div>
        ) : !data ? (
          <p role="status">正在核对日消耗…</p>
        ) : (
          <>
            <p>按当前筛选的账户自然日核对，合计只含可核实金额。{data.incomplete ? '存在未核对日期，不能计算完整成本。' : ''}</p>
            <strong>{data.verified.map((v) => v.currency + ' ' + v.amount).join('　') || '无可比的消耗行'}</strong>
            {data.facts.length > 0 && (
              <Table
                caption="每日广告消耗事实"
                headings={['日期与账号', '广告 ID', '原币消耗', '展示 / 点击 / 线索', '核实情况']}
              >
                {data.facts.map((row) => (
                  <tr key={JSON.stringify([row.accountId, row.date, row.adId, row.currency])}>
                    <td>
                      {row.date}
                      <small>{row.accountId}</small>
                    </td>
                    <td>
                      <Link
                        href={
                          '/analytics/ads/' +
                          encodeURIComponent(row.adId) +
                          '?accountId=' +
                          encodeURIComponent(row.accountId) +
                          '&from=' +
                          row.date +
                          '&to=' +
                          row.date
                        }
                      >
                        {row.adId}
                      </Link>
                    </td>
                    <td>
                      {row.currency} {row.amount || '—'}
                    </td>
                    <td>
                      {row.impressions ?? '—'} / {row.clicks ?? '—'} / {row.leads ?? '—'}
                    </td>
                    <td>
                      {row.retained ? '保留上次核实值' : row.verified ? '已核实' : '未核实，未计入'}
                      <small>{row.syncedAt ? dateTimeText(row.syncedAt, zone) : '未知'}</small>
                    </td>
                  </tr>
                ))}
              </Table>
            )}
            {data.zeroDays.length > 0 && (
              <details>
                <summary>已核实零行日期 · {data.zeroDays.length}</summary>
                {data.zeroDays.map((v) => (
                  <p key={v.accountId + v.date}>
                    {v.date} · {v.accountId} · {v.currency} 0.00
                  </p>
                ))}
              </details>
            )}
            {data.pages > 1 && (
              <nav className="mr-pager" aria-label="广告日明细翻页">
                <Button disabled={data.page === 1} onClick={() => setPage(data.page - 1)}>
                  上一页
                </Button>
                <small>
                  第 {data.page} / {data.pages} 页 · 共 {data.total} 行
                </small>
                <Button disabled={data.page === data.pages} onClick={() => setPage(data.page + 1)}>
                  下一页
                </Button>
              </nav>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
