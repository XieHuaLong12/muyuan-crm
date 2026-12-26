'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api, dateTimeText } from '@/lib/client';
import type { MetaLeadHealth } from '@/services/meta-lead-intake-service';

const seconds = (value: number | null) => value === null ? '—' : value < 90 ? `${Math.round(value)} 秒` : `${Math.round(value / 60)} 分钟`;
const tokenTypes: Record<string, string> = { PAGE: '主页 Token', USER: '用户 Token', SYSTEM_USER: '系统用户 Token' };

function permissionText(p: NonNullable<MetaLeadHealth['live']>['permissions'], timezone: string) {
  if (!p.ok) return `无法检测 · ${p.error}`;
  return [
    p.type ? tokenTypes[p.type] ?? p.type : null,
    p.valid ? null : '已失效',
    p.missing.length ? `缺少 ${p.missing.join('、')}` : '读取线索所需权限齐全',
    p.pageGranted === false ? 'leads_retrieval 未包含该主页' : null,
    p.expiresAt ? `${dateTimeText(p.expiresAt, timezone)} 过期` : '不过期',
    p.appMatches ? null : '不是本应用（META_APP_ID）生成的',
  ].filter(Boolean).join(' · ');
}

/**
 * Administrator view of the ad lead pipeline: is every form submission reaching the CRM, how fast, and what
 * needs fixing. The webhook is the real-time path; the 5-minute poll recovers anything it missed.
 */
export function MetaLeadIntake({ timezone }: { timezone: string }) {
  const [health, setHealth] = useState<MetaLeadHealth>();
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [days, setDays] = useState(7);
  const load = useCallback(async (live = false) => {
    try { const next = await api<MetaLeadHealth>(`meta/leads${live ? '?live=1' : ''}`); setHealth(next); setError(''); return next; }
    catch (e) { setError((e as Error).message); return null; }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const run = async (key: string, action: () => Promise<string>) => {
    setBusy(key); setError(''); setMessage('');
    try { setMessage(await action()); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  const live = health?.live;
  return (
    <section className="card full" id="meta-leads">
      <h3>Meta 广告线索接入</h3>
      <p className="muted">
        推送、补拉与自动重试共用同一事件编号。当前首联提醒阈值为 {health?.adLeadFirstContactMinutes??5} 分钟。
        页面默认读取已保存的记录，点检测或补拉才会访问平台。
      </p>
      {!health && !error && <p className="muted">加载中…</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {health && (
        <>
          {health.alerts.length ? (
            <ul className="notice" role="status">{health.alerts.map(alert => <li key={alert}>⚠ {alert}</li>)}</ul>
          ) : !health.problems.length && <div className="notice">已存记录中未发现接入异常，实时授权状态需单独检测</div>}
          {health.problems.map(problem => (
            <div key={problem.cause} className="meta-lead-problem" role="alert">
              <strong>⚠ {problem.cause}</strong>
              <p className="muted">出现在：{problem.sources.join('；')}</p>
              <ol>{problem.fix.map(step => <li key={step}>{step}</li>)}</ol>
              <p className="muted">原始报错：{problem.errors.map(e => <code key={e}>{e}</code>)}</p>
            </div>
          ))}
          <dl>
            <div><dt>今天收到</dt><dd>{health.today.received} 条（Webhook {health.today.viaWebhook} · 补拉 {health.today.viaPoll}）</dd></div>
            <div><dt>今天建档</dt><dd>新客户 {health.today.created} · 老客户再次留资 {health.today.linked} · 失败 {health.today.failed}</dd></div>
            <div><dt>提交到入库</dt><dd>中位 {seconds(health.latencySeconds.p50)} · 90% 在 {seconds(health.latencySeconds.p90)} 内（近 7 天 {health.latencySeconds.samples} 条）</dd></div>
            <div><dt>待分配</dt><dd>{health.pool.count} 位{health.pool.oldestAt ? ` · 最早 ${dateTimeText(health.pool.oldestAt, timezone)} 进入` : ''} <Link href="/customers?assign=pending">去分配 →</Link></dd></div>
            <div><dt>最近一次 Webhook 线索</dt><dd>{health.lastWebhookAt ? dateTimeText(health.lastWebhookAt, timezone) : '还没有收到'}</dd></div>
            <div><dt>最近一次定时补拉</dt><dd>{health.lastPoll ? `${dateTimeText(health.lastPoll.at, timezone)} · ${health.lastPoll.status === 'OK' ? '成功' : health.lastPoll.status === 'RUNNING' ? '进行中' : '部分失败'}` : '尚未运行'}</dd></div>
            <div><dt>自动重试中</dt><dd>{health.retrying} 条</dd></div>
          </dl>
          {live && (
            <dl>
              <div><dt>主页 Token</dt><dd>{live.token.ok ? `可用 · ${live.token.pageName ?? ''}${live.token.pageMatches === false ? '（不是 META_PAGE_ID 对应的主页）' : ''}` : `不可用 · ${live.token.error}`}</dd></div>
              <div><dt>Token 权限</dt><dd>{permissionText(live.permissions, timezone)}</dd></div>
              <div><dt>读取线索</dt><dd className="meta-lead-checks">{live.leadRead.length ? live.leadRead.map(check => (
                <span key={check.target}>{check.ok ? `✓ ${check.target}：可以读取` : `✗ ${check.target}：读取失败，原因见上方`}</span>
              )) : '还没有表单或线索可供检测'}</dd></div>
              <div><dt>leadgen 订阅</dt><dd>{!live.subscription ? '未配置 META_PAGE_ID，无法检测' : !live.subscription.ok ? `检测失败 · ${live.subscription.error}` : live.subscription.leadgen ? `已订阅（${live.subscription.appName ?? '本应用'}）` : live.subscription.appFound ? '本应用未订阅 leadgen' : '主页没有订阅本应用'}</dd></div>
            </dl>
          )}
          {health.forms.length > 0 && (
            <div className="table-scroll">
              <table>
                <thead><tr><th>表单</th><th>Meta 累计线索</th><th>CRM 已入库</th><th>最近补拉</th></tr></thead>
                <tbody>
                  {health.forms.map(f => (
                    <tr key={f.formId}><td>{f.name || f.formId}</td><td>{f.leadsCount}</td><td>{f.crmLeads}</td><td>{f.polledAt ? dateTimeText(f.polledAt, timezone) : '—'}</td></tr>
                  ))}
                </tbody>
              </table>
              <p className="muted">Meta 累计数包含接入 CRM 之前的线索，两列不必相等；补拉会读取最近 90 天内未入库的线索。</p>
            </div>
          )}
          {health.needsHuman.total > 0 && (
            <>
              <h3>需要人工处理（{health.needsHuman.total}）</h3>
              <ul>{health.needsHuman.rows.map(r => <li key={r.leadgenId}>{dateTimeText(r.createdAt, timezone)} · {r.error.slice(0, 80)}</li>)}</ul>
              <Link href="/analytics/data-quality">去认领留资 →</Link>
            </>
          )}
        </>
      )}
      <div className="inline-form meta-lead-actions">
        <button disabled={!!busy} onClick={() => run('live', async () => {
          const next = await load(true);
          if(!next?.live)throw Error('未取得实时检测结果，请核对授权后重试');
          const readable = next?.live?.leadRead.length && next.live.leadRead.every(check => check.ok);
          return readable && next.retrying ? `线索可以正常读取，点「立即重试失败线索」导入等待中的 ${next.retrying} 条` : '已完成连接检测';
        })}>{busy === 'live' ? '检测中…' : '检测连接'}</button>
        <button className="primary" disabled={!!busy} onClick={() => run('poll', async () => {
          const r = await api<{ status: string; fetched: number; recovered: number; retried: number; failed: number; errors: unknown[] }>('meta/leads', 'POST', { action: 'poll', days });
          await load();
          return r.status === 'NOT_CONNECTED' ? '未配置 META_PAGE_ACCESS_TOKEN，无法补拉' : `读取 ${r.fetched} 条，补回 ${r.recovered} 条，重新导入 ${r.retried} 条，失败 ${r.failed} 条${r.errors.length ? `，${r.errors.length} 个表单读取失败（原因见上方）` : ''}`;
        })}>{busy === 'poll' ? '补拉中…' : `补拉最近 ${days} 天`}</button>
        <select aria-label="补拉天数" value={days} onChange={e => setDays(Number(e.target.value))}>
          {[1, 7, 30, 90].map(d => <option key={d} value={d}>{d} 天</option>)}
        </select>
        <button disabled={!!busy} onClick={() => run('retry', async () => {
          const r = await api<{ status:string; succeeded: number; failed: number }>('meta/leads', 'POST', { action: 'retry' });
          await load();
          if(r.status==='NOT_CONNECTED')return '缺少 Meta 授权，未发起重试';
          return `重试成功 ${r.succeeded} 条，仍失败 ${r.failed} 条`;
        })}>{busy === 'retry' ? '重试中…' : '立即重试失败线索'}</button>
        {live?.subscription?.ok && !live.subscription.leadgen && (
          <button disabled={!!busy} onClick={() => run('subscribe', async () => {
            await api('meta/leads', 'POST', { action: 'subscribe' });
            await load(true);
            return '已为主页订阅 leadgen，请用 Meta 线索测试工具提交一条测试线索确认';
          })}>{busy === 'subscribe' ? '订阅中…' : '订阅 leadgen'}</button>
        )}
      </div>
      {message && <p className="muted" role="status">{message}</p>}
    </section>
  );
}
