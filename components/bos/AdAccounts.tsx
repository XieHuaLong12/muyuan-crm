'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Card, Table, Badge } from '@/components/ui/bos';
import { api, dateTimeText } from '@/lib/client';
import type { AdvertisingAccounts } from '@/services/meta-ad-history-service';

type Props = { ledger?: Record<string, string>; accounts: AdvertisingAccounts; active: string; tab: string; zone: string };
export function AdAccounts({ accounts, active, tab, zone, ledger }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  async function check(id: string) {
    if (!window.confirm('核验账户 ' + id + ' 的读取权限、时区和币种？只读取账户资料，不调整投放。')) return;
    setBusy(id);
    setError('');
    try {
      await api('meta/ads/accounts/' + encodeURIComponent(id) + '/verify', 'POST', {});
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '账户核验失败，请稍后重试');
    } finally {
      setBusy('');
    }
  }
  function select(accountId: string, from?: string, to?: string) {
    const params = new URLSearchParams({ ...ledger, accountId, tab });
    if (from && to) {
      params.set('from', from);
      params.set('to', to);
      params.set('tab', 'history');
    }
    router.push('/analytics/ads/reconcile?' + params, { scroll: false });
  }
  return (
    <Card>
      <h2>账户与同步记录</h2>
      <p>按各账户最近 30 个已结束的自然日核对。资料核验不代表消耗已同步，历史账户须单独加入同步。</p>
      <Table
        caption="广告账户授权与最近同步"
        headings={['账户', '时区与原币', '授权与同步', '上次核实日消耗', '可核对日期', '操作']}
      >
        {accounts.map((a) => (
          <tr key={a.accountId}>
            <td>
              <strong>{a.name || '待核对名称'}</strong>
              <small>{a.accountId}</small>
            </td>
            <td>
              {a.timezone || '时区待核实'}
              <small>{a.currency || '币种待核实'}</small>
              {a.today && <small>{a.today} 尚未结束</small>}
            </td>
            <td>
              <Badge tone={!a.configured || !a.authorizedAt || a.resumeFrom || a.recoverAt || a.coverage?.gaps.length || a.failureAt ? 'warning' : 'neutral'}>{a.state}</Badge>
              <small>
                {a.configured ? '已配置凭据' : a.listed ? '待配置独立凭据' : '仅保留历史资料'}
                {a.authorizedAt && ' · 资料核验 ' + dateTimeText(a.authorizedAt, zone)}
              </small>
              {a.recoverAt && <small>可重试时间 {dateTimeText(a.recoverAt, zone)}</small>}
            </td>
            <td>
              {a.lastSuccessAt ? dateTimeText(a.lastSuccessAt, zone) : '暂无成功记录'}
              {a.trustedThrough && <small>最近可信日 {a.trustedThrough}</small>}
              {a.failureAt && (
                <small>
                  待复核 {a.failureDay} · 失败或不完整于 {dateTimeText(a.failureAt, zone)}
                </small>
              )}
            </td>
            <td>
              {a.coverage ? (
                <details>
                  <summary>
                    日消耗 {a.coverage.confirmed}/{a.coverage.total} 天
                  </summary>
                  {a.coverage.gaps.map((g) => (
                    <Button key={g.from} variant="ghost" onClick={() => select(a.accountId, g.from, g.to)}>
                      {g.from} – {g.to} · {g.status === 'FAILED' ? '失败' : g.status === 'PARTIAL' ? '部分' : '缺失'}
                    </Button>
                  ))}
                  {!a.coverage.gaps.length && <small>本期无缺口</small>}
                </details>
              ) : (
                '待核实时区'
              )}
              {a.hourlyCoverage && <details>
                <summary>小时明细 {a.hourlyCoverage.confirmed}/{a.hourlyCoverage.total} 天</summary>
                {a.hourlyCoverage.gaps.map(g => <Button key={g.from} variant="ghost" onClick={() => select(a.accountId, g.from, g.to)}>
                  {g.from} – {g.to} · {g.status === 'FAILED' ? '失败' : g.status === 'PARTIAL' ? '部分' : '缺失'}
                </Button>)}
                {!a.hourlyCoverage.gaps.length && <small>本期无缺口</small>}
              </details>}
            </td>
            <td>
              <div className="bos-actions">
                {active === a.accountId ? <Badge>当前账户</Badge> : <Button onClick={() => select(a.accountId)}>切换</Button>}
                {a.configured && (
                  <Button disabled={!!busy} onClick={() => check(a.accountId)}>
                    {busy === a.accountId ? '核验中…' : '核验授权'}
                  </Button>
                )}
                {a.configured && a.resumeFrom && a.resumeTo && (
                  <Button onClick={() => select(a.accountId, a.resumeFrom, a.resumeTo)}>从 {a.resumeFrom} 继续</Button>
                )}
              </div>
            </td>
          </tr>
        ))}
      </Table>
      {error && <p role="alert">{error}</p>}
    </Card>
  );
}
