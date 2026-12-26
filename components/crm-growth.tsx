'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowUpRight, ChevronLeft, ChevronRight, RefreshCw, Search } from 'lucide-react';
import { api, dateTimeText } from '@/lib/client';
import type { CustomerPage } from '@/lib/types';
import { sourceQuality } from '@/lib/crm-source';
import {
  intakeGroups,
  intakeChannels,
  feedbackStates,
  feedbackTypes,
  type IntakeGroup,
  type IntakeChannel,
} from '@/lib/crm-intake';
import { socialStates } from '@/lib/social-contract';
import type { GrowthLedger, FeedbackDiagnostics, ImportRuns, IntakePreview } from '@/services/crm-growth-service';
import { ManualSource } from './crm-source';
import { MetaLeadIntake } from './meta-lead-intake';
import { Dialog } from './ui/dialog';
import './crm-growth.css';

type Row = GrowthLedger['rows'][number];
const tabs = { events: '进线核对', health: '接入状态', manual: '手工渠道', imports: '导入批次', feedback: '转化回传' } as const;
const channelLabel = (row: Row) => row.customerName || row.preview || row.label;
const parsePage = (text: string | null) => Math.max(1, Math.min(100000, Number.parseInt(text || '', 10) || 1));
type PagerProps = { total: number; page: number; size: number; go: (page: number) => void };
function Pager({ total, page, size, go }: PagerProps) {
  const max = Math.max(1, Math.ceil(total / size));
  return (
    <div className="sales-intake-pager">
      <span>共 {total} 条</span>
      <button aria-label="上一页" disabled={page === 1} onClick={() => go(page - 1)}>
        <ChevronLeft size={15} />
      </button>
      <span>
        {page} / {max}
      </span>
      <button aria-label="下一页" disabled={page >= max} onClick={() => go(page + 1)}>
        <ChevronRight size={15} />
      </button>
    </div>
  );
}
function HistoryPanel({
  tab,
  tz,
  revision,
  onImport,
}: {
  tab: 'feedback' | 'imports';
  tz: string;
  revision: number;
  onImport: () => void;
}) {
  const [page, go] = useState(1);
  const [status, pick] = useState('');
  const [feedback, save] = useState<FeedbackDiagnostics>();
  const [runs, setRuns] = useState<ImportRuns>();
  const [error, fail] = useState('');
  const [retry, again] = useState(0);
  useEffect(() => {
    let active = true;
    fail('');
    save(undefined);
    setRuns(undefined);
    const call =
      tab === 'feedback'
        ? api<FeedbackDiagnostics>('crm/feedback-diagnostics?' + new URLSearchParams({ page: String(page), status })).then(
            (v) => {
              if (active) save(v);
            },
          )
        : api<ImportRuns>('crm/import-runs?page=' + page).then((v) => {
            if (active) setRuns(v);
          });
    call.catch((e) => {
      if (active) fail(e.message);
    });
    return () => {
      active = false;
    };
  }, [page, status, revision, tab, retry]);
  if (error)
    return (
      <p role="alert">
        {error} <button onClick={() => again((i) => i + 1)}>重试</button>
      </p>
    );
  if (!feedback && !runs) return <p role="status">正在读取记录…</p>;
  return (
    <>
      {runs && (
        <>
          <div className="sales-intake-bar">
            <p>历史导入与实时线索分别核对。上传后先检查字段、重复和错误行。</p>
            <Link href="/customers?group=all&work=history">历史档案 ↗</Link>
            <button onClick={onImport}>核对表单与文件</button>
          </div>
          <section className="sales-event-list">
            {runs.rows.map((r) => (
              <article key={r.key}>
                <strong>批次 {r.key}</strong>
                <span>
                  {r.by} · {dateTimeText(r.at, tz)}
                </span>
                <p>
                  {r.counts
                    ? '新建 ' + r.counts.created + ' 人　追加 ' + r.counts.repeated + ' 次　跳过 ' + r.counts.skipped + ' 行'
                    : '历史批次缺少明细'}
                </p>
              </article>
            ))}
            {!runs.rows.length && <p className="empty">暂无已提交的导入批次</p>}
          </section>
          <Pager page={page} total={runs.total} size={runs.pageSize} go={go} />
        </>
      )}
      {feedback && (
        <>
          <div className="sales-intake-bar">
            <strong>{feedback.connected ? '回传开关与凭据已设置，实际结果见事件' : '回传未启用或缺少凭据'}</strong>
            <span>符合排队条件 {['PENDING', 'PROCESSING', 'SENT'].reduce((n, k) => n + (feedback.summary[k] || 0), 0)} 条</span>
            <select
              value={status}
              aria-label="回传状态"
              onChange={(e) => {
                pick(e.target.value);
                go(1);
              }}
            >
              <option value="">全部状态 · {feedback.total}</option>
              {Object.entries(feedbackStates).map(([k, v]) => (
                <option key={k} value={k}>
                  {v} · {feedback.summary[k] || 0}
                </option>
              ))}
            </select>
          </div>
          <p className="muted">按唯一事件编号去重。打开本页不会发起回传。平台接受仅表示已接收事件。</p>
          <section className="sales-event-list">
            {feedback.rows.map((r) => (
              <article key={r.id}>
                <div>
                  <strong>
                    {feedbackTypes[r.type] || r.type} · {r.name}
                  </strong>
                  <small>{dateTimeText(r.at, tz)}</small>
                </div>
                <div>
                  <b>{feedbackStates[r.status as keyof typeof feedbackStates] || r.status}</b>
                  <small>
                    {r.sentAt
                      ? '接收 ' + dateTimeText(r.sentAt, tz)
                      : r.next
                        ? '计划重试 ' + dateTimeText(r.next, tz)
                        : r.code || '尝试 ' + r.retries + ' 次'}
                  </small>
                </div>
                <details>
                  <summary>查看关联事件</summary>
                  <p>去重编号 {r.eventId}</p>
                  <p>来源 {r.leadKey || '无可核实广告触点'}</p>
                  {r.code && <p>核对原因 {r.code}</p>}
                  {r.orderId && <Link href={'/orders/detail/' + r.orderId}>查看成交单 ↗</Link>}
                </details>
                <Link href={'/customers/' + r.customerId + '?tab=records'}>查看档案 ↗</Link>
              </article>
            ))}
            {!feedback.rows.length && <p className="empty">暂无此类回传事件</p>}
          </section>
          <Pager page={page} total={status ? feedback.summary[status] || 0 : feedback.total} size={feedback.pageSize} go={go} />
        </>
      )}
    </>
  );
}
function CustomerSearch({ onChoose }: { onChoose: (id: string, name: string) => void }) {
  const [keyword, set] = useState('');
  const [result, show] = useState<CustomerPage>();
  const [busy, pending] = useState(false);
  const [error, fail] = useState('');
  return (
    <>
      <form
        className="sales-intake-bar"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || keyword.trim().length < 2) return;
          pending(true);
          fail('');
          show(undefined);
          try {
            show(await api<CustomerPage>('crm/customer-list', 'POST', { filter: { q: keyword.trim(), group: 'all' } }));
          } catch (e) {
            fail((e as Error).message);
          } finally {
            pending(false);
          }
        }}
      >
        <input
          aria-label="查找已有客户"
          placeholder="输入姓名、公司或号码"
          maxLength={100}
          value={keyword}
          onChange={(e) => {
            set(e.target.value);
            show(undefined);
          }}
          disabled={busy}
        />
        <button disabled={busy || keyword.trim().length < 2}>
          <Search size={14} />
          {busy ? '查找中…' : '查找客户'}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p>{result.total ? '符合条件 ' + result.total + ' 人，最多显示前 10 位。请核对归属。' : '未找到客户'}</p>
          <div className="sales-pick-list">
            {result.rows.map((c) => (
              <button key={c.id} onClick={() => onChoose(c.id, c.name)}>
                {c.name} · {c.companyName || c.country || '资料待核实'} · {c.owner.name}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}
function EventDialog({
  row: r,
  tz,
  onClose,
  done,
  onImport,
}: {
  row: Row;
  tz: string;
  onClose: () => void;
  done: (message: string) => void;
  onImport: () => void;
}) {
  const [busy, pending] = useState(false);
  const [error, fail] = useState('');
  const [reason, explain] = useState('');
  const [target, choose] = useState<{ id: string; name: string }>();
  const [candidate, load] = useState<IntakePreview>();
  const [confirm, ask] = useState<{ action: string; label: string }>();
  const waiting = r.kind === 'wa' && r.bucket === 'pending';
  const restoring = r.kind === 'wa' && r.bucket === 'ignored';
  useEffect(() => {
    if (!waiting) return;
    let current = true;
    api<IntakePreview>('crm/intake-events', 'POST', { id: r.id, kind: r.kind })
      .then((v) => {
        if (current) load(v);
      })
      .catch((e) => {
        if (current) fail(e.message);
      });
    return () => {
      current = false;
    };
  }, [waiting, r.id, r.kind]);
  async function apply(action: string) {
    if (busy) return;
    pending(true);
    fail('');
    try {
      const result = await api<{ message: string }>('crm/intake-events', 'PATCH', {
        id: r.id,
        action,
        reason,
        version: r.revision,
        leadKey: r.claimKey,
        customerId: target?.id,
        expected: candidate?.expected,
      });
      done(result.message);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      pending(false);
    }
  }
  return (
    <Dialog
      open
      className="sales-form-dialog"
      title={'核对进线 · ' + r.label}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="sales-inspect">
        <strong>
          {channelLabel(r)} · {dateTimeText(r.at, tz)}
        </strong>
        <p>{r.reason}</p>
        {r.preview && <p dir="auto">{r.preview}</p>}
        {r.fields.map((f) => (
          <div className="v-kv" key={f.name}>
            <span>{f.name}</span>
            <div>{f.value}</div>
          </div>
        ))}
        {r.customerId && (
          <Link
            href={
              '/customers/' +
              r.customerId +
              '?tab=records' +
              (r.submissionId ? '&submission=' + r.submissionId + '#submission-' + r.submissionId : '')
            }
          >
            {r.submissionId ? '原始表单与中文答案' : '查看客户档案'} ↗
          </Link>
        )}
        {r.adId && (
          <Link
            href={
              '/analytics/ads/' +
              encodeURIComponent(r.adId) +
              (r.accountId ? '?accountId=' + encodeURIComponent(r.accountId) : '')
            }
          >
            查看广告与素材 ↗
          </Link>
        )}
        {r.accountId && (
          <Link href={'/analytics/ads/reconcile?tab=history&accountId=' + encodeURIComponent(r.accountId)}>
            核对广告账户历史 ↗
          </Link>
        )}
        {r.manual && r.customerId && (
          <ManualSource tz={tz} original={r.manual} id={r.customerId} onChange={() => done('人工标记已更正')} />
        )}
        {r.kind === 'review' && (
          <button
            onClick={() => {
              onClose();
              onImport();
            }}
          >
            在导入核对中处理
          </button>
        )}
        {waiting && !candidate && !error && <p role="status">正在核对同一业务号与会话…</p>}
        {candidate && (
          <>
            <strong>本次处理将涉及同一接收身份、同一会话的 {candidate.expected.length} 条待确认消息。</strong>
            {candidate.candidates
              .filter((c) => c.samePhone)
              .map((c) => (
                <button
                  key={c.id}
                  onClick={() => {
                    choose({ id: c.id, name: c.name });
                    ask(undefined);
                  }}
                >
                  同号候选 {c.name} · {c.companyName} · {c.owner.name}
                </button>
              ))}
          </>
        )}
        {(candidate || r.claimKey) && (
          <CustomerSearch
            onChoose={(id, name) => {
              choose({ id, name });
              ask(undefined);
            }}
          />
        )}
        {(r.claimKey || restoring) && (
          <label>
            核对依据或原因
            <textarea required maxLength={300} value={reason} onChange={(e) => explain(e.target.value)} />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        {r.kind === 'callback' && <Link href="/settings/channels">核对原接收账号的授权 ↗</Link>}
        {r.bucket === 'pending' && r.kind !== 'callback' && (
          <Link href="/analytics/data-quality">查看身份冲突与原始线索 ↗</Link>
        )}
        {!confirm ? (
          <div className="sales-intake-bar">
            {target && (
              <button
                disabled={!!r.claimKey && reason.trim().length < 2}
                onClick={() => ask({ action: r.claimKey ? 'claim' : 'link', label: '关联到 ' + target.name })}
              >
                关联到 {target.name}
              </button>
            )}
            {candidate?.canCreate && (
              <button onClick={() => ask({ action: 'create', label: '根据已核实号码建立新档案' })}>新建档案</button>
            )}
            {candidate && <button onClick={() => ask({ action: 'ignore', label: '忽略上述消息，不建档' })}>忽略</button>}
            {restoring && (
              <button
                disabled={reason.trim().length < 2}
                onClick={() => ask({ action: 'restore', label: '将这一条消息恢复为待确认' })}
              >
                恢复待确认
              </button>
            )}
            {r.kind === 'callback' && r.revision && (
              <button onClick={() => ask({ action: 'recheck', label: '仅按到达时的接收账号重新核对这条本地记录' })}>
                重新核对接收账号
              </button>
            )}
            {r.canRetry && (
              <button onClick={() => ask({ action: 'retry', label: '请求 Meta 再次读取这一条表单事件' })}>重试此事件</button>
            )}
          </div>
        ) : (
          <div className="sales-intake-bar">
            <strong>{confirm.label}？</strong>
            <button disabled={busy} onClick={() => ask(undefined)}>
              取消
            </button>
            <button className="primary" disabled={busy} onClick={() => void apply(confirm.action)}>
              {busy ? '正在处理…' : '确认处理'}
            </button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

export function GrowthWorkspace({
  timezone,
  revision,
  onImport,
}: {
  timezone: string;
  revision: number;
  onImport: () => void;
}) {
  const params = useSearchParams();
  const tab = Object.hasOwn(tabs, params.get('tab') || '') ? (params.get('tab') as keyof typeof tabs) : 'events';
  const group = Object.hasOwn(intakeGroups, params.get('group') || '') ? (params.get('group') as IntakeGroup) : 'all';
  const channel = Object.hasOwn(intakeChannels, params.get('channel') || '') ? (params.get('channel') as IntakeChannel) : 'all';
  const page = parsePage(params.get('page'));
  const [data, store] = useState<GrowthLedger>();
  const [error, fail] = useState('');
  const [retry, reload] = useState(0);
  const [feedback, say] = useState('');
  const [event, inspect] = useState<Row>();
  const [manual, setManual] = useState<{ id: string; name: string }>();
  const query = new URLSearchParams({ group, channel, page: String(page) }).toString();
  useEffect(() => {
    let active = true;
    fail('');
    store(undefined);
    api<GrowthLedger>('crm/intake-events?' + query)
      .then((d) => {
        if (active) store(d);
      })
      .catch((e) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [query, revision, retry]);
  function change(values: Record<string, string>) {
    inspect(undefined);
    say('');
    const next = new URLSearchParams(params);
    if (!values.page && !values.tab) next.delete('page');
    for (const [k, v] of Object.entries(values))
      if (v && v !== 'all') next.set(k, v);
      else next.delete(k);
    window.history.replaceState(null, '', window.location.pathname + (next.size ? '?' + next : ''));
  }
  function changed(message: string) {
    inspect(undefined);
    say(message);
    reload((n) => n + 1);
  }
  return (
    <section className="sales-intake">
      <div className="sales-intake-bar">
        <div className="v-tabs" role="group" aria-label="获客工具">
          {Object.entries(tabs).map(([k, v]) => (
            <button key={k} aria-pressed={k === tab} onClick={() => change({ tab: k })}>
              {v}
            </button>
          ))}
        </div>
        <Link href="/settings/channels">
          账号授权 <ArrowUpRight size={14} />
        </Link>
        <Link href="/analytics/ads/reconcile?tab=history">
          广告同步与缺口 <ArrowUpRight size={14} />
        </Link>
      </div>
      {feedback && <p role="status">{feedback}</p>}
      {error && (
        <p role="alert">
          {error} <button onClick={() => reload((n) => n + 1)}>重试</button>
        </p>
      )}
      {tab === 'events' && (
        <>
          {!data && !error && <p role="status">正在核对进线记录…</p>}
          {data && (
            <>
              <div className="sales-intake-info">
                <div>
                  <strong>{data.formConfigured ? '表单读取凭据已设置' : 'Meta 表单尚未配置'}</strong>
                  <small>
                    {data.sync
                      ? '上次同步 ' + dateTimeText(data.sync.at, timezone) + ' · ' + data.sync.status
                      : '未找到同步记录'}
                  </small>
                </div>
                <div>
                  <strong>{data.channels.length} 个社交接收账号</strong>
                  <small>
                    {data.channels.some((c) => c.gapSince) ? '存在记录缺口，请查看接入状态' : '账号权限与最近同步见接入状态'}
                  </small>
                </div>
                <div>
                  <strong>全部已关联触点</strong>
                  <small>
                    {Object.entries(data.quality)
                      .map(([k, n]) => sourceQuality[k as keyof typeof sourceQuality] + ' ' + n)
                      .join(' · ')}
                  </small>
                </div>
              </div>
              <div className="sales-intake-bar">
                <select aria-label="渠道" value={channel} onChange={(e) => change({ channel: e.target.value })}>
                  {Object.entries(intakeChannels).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <div className="v-tabs">
                  {Object.entries(intakeGroups).map(([k, v]) => (
                    <button key={k} aria-pressed={k === group} onClick={() => change({ group: k })}>
                      {v} · {data.totals[k as IntakeGroup]}
                    </button>
                  ))}
                </div>
                <button aria-label="刷新进线记录" onClick={() => reload((n) => n + 1)}>
                  <RefreshCw size={14} />
                </button>
              </div>
              <section className="sales-event-list">
                {data.rows.map((r) => (
                  <article key={r.kind + r.id}>
                    <div>
                      <strong>{r.label}</strong>
                      <small>
                        {dateTimeText(r.at, timezone)} · {r.quality ? sourceQuality[r.quality] : '接收记录'}
                      </small>
                    </div>
                    <div>
                      <b data-bucket={r.bucket}>{intakeGroups[r.bucket]}</b>
                      <small>{r.customerName || '未关联客户'}</small>
                    </div>
                    <div>
                      <p>{r.reason}</p>
                      <small dir="auto">{r.preview}</small>
                    </div>
                    <button onClick={() => inspect(r)}>核对记录</button>
                  </article>
                ))}
                {!data.rows.length && <p className="empty">当前范围暂无进线记录。可在接入状态中核对授权与最近一次同步。</p>}
              </section>
              <Pager
                total={data.totals[group]}
                page={data.page}
                size={data.pageSize}
                go={(page) => change({ page: String(page) })}
              />
              <small className="muted">
                按接收记录计数，重复事件单独保留，不增加客户或询盘。社交私信与评论在收件箱逐项确认。
              </small>
            </>
          )}
        </>
      )}
      {tab === 'health' && (
        <>
          <section className="sales-event-list">
            {data?.channels.map((c) => (
              <article key={c.id}>
                <strong>{[c.platform, c.brand, c.name].filter(Boolean).join(' · ')}</strong>
                <b>{socialStates[c.state]}</b>
                <div>
                  <p>{c.reason || '授权状态以最近一次检测为准'}</p>
                  <small>
                    上次同步 {dateTimeText(c.lastSyncAt, timezone)}
                    {c.gapSince ? ' · 缺口起点 ' + dateTimeText(c.gapSince, timezone) : ''}
                  </small>
                </div>
                <Link href="/settings/channels">管理授权 ↗</Link>
              </article>
            ))}
          </section>
          <MetaLeadIntake timezone={timezone} />
        </>
      )}
      {tab === 'manual' && (
        <section className="sales-manual">
          <h3>为已有客户登记来源</h3>
          <p>
            展会、官网、转介绍、自然 WhatsApp 和 UTM 分别标记。新客户请先<Link href="/customers?new=1">建立档案</Link>。
          </p>
          <CustomerSearch onChoose={(id, name) => setManual({ id, name })} />
          {manual && (
            <div className="sales-intake-bar">
              <strong>{manual.name}</strong>
              <ManualSource key={manual.id} id={manual.id} tz={timezone} onChange={() => changed('人工来源已登记')} />
            </div>
          )}
          <button onClick={() => change({ tab: 'events', channel: 'manual', group: 'all', page: '1' })}>
            查看人工来源记录
          </button>
        </section>
      )}
      {(tab === 'feedback' || tab === 'imports') && (
        <HistoryPanel key={tab} tab={tab} tz={timezone} revision={revision} onImport={onImport} />
      )}
      {event && <EventDialog row={event} tz={timezone} onClose={() => inspect(undefined)} done={changed} onImport={onImport} />}
    </section>
  );
}
