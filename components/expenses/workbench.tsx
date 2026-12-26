'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CheckCircle2, Download, Paperclip, Plus } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Header, Input, Table } from '@/components/ui/bos';
import { Dialog } from '@/components/ui/dialog';
import { api, dateTimeText } from '@/lib/client';
import {
  expenseActions,
  expenseCurrencies,
  expenseKinds,
  expenseLabel,
  expenseMoney,
  expensePageSize,
  expenseStatuses,
} from '@/lib/expense';
import type { ExpenseReport, expenseAcquisition } from '@/services/expense-service';
import { ConfirmPlan, EntryForm, PlanForm } from './entry-form';
import { ChangeStatus, ExpenseDetail, Reconcile } from './reconcile';
import { failText, type MoneyRow, type Plan } from './shared';

const tabs = { list: '费用明细', group: '分类汇总', match: '投流核对', plans: '预算与固定费用', cost: '获客成本' };
const groups = {
  category: '分类',
  businessLine: '业务线',
  project: '项目',
  adId: '广告',
  customerId: '客户',
  channel: '分摊渠道',
  adAccountId: '账户',
};
type Action = 'UPDATE' | 'REFUND' | 'REVERSE' | 'ARCHIVE' | 'RESTORE' | 'MATCH' | 'UNMATCH' | 'DETAIL';
type Modal = { mode: Action; row: MoneyRow } | { mode: 'CREATE' } | { mode: 'PLAN'; plan?: Plan } | { mode: 'PAY'; plan: Plan };
type Cost = Awaited<ReturnType<typeof expenseAcquisition>>;
const value = expenseMoney;

function CostReport({ params }: { params: string }) {
  const [data, setData] = useState<Cost>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setData(undefined);
    setError('');
    api<Cost>('expenses?' + params)
      .then((v) => {
        if (active) setData(v);
      })
      .catch((e) => {
        if (active) setError(failText(e));
      });
    return () => {
      active = false;
    };
  }, [params, attempt]);
  if (error)
    return (
      <Card>
        <p role="alert">
          {error} <Button onClick={() => setAttempt((n) => n + 1)}>重试</Button>
        </p>
      </Card>
    );
  if (!data)
    return (
      <Card>
        <p role="status">正在核对获客客户与费用…</p>
      </Card>
    );
  return (
    <Card>
      <h2>Meta 获客成本</h2>
      <p>
        {data.from} 至 {data.to} · 仅比较已结束的账户自然日。综合成本为核实投流加明确分摊至 Meta
        的开支，再除以同期独立归因客户数。
      </p>
      {data.details.length ? (
        <Table
          caption="原币获客成本"
          headings={[
            '原币',
            '已核实投流',
            '分摊至 Meta',
            '未分配',
            '其他渠道分摊',
            '独立客户',
            '纯投流 / 客',
            '综合 / 客',
            '限制',
          ]}
        >
          {data.details.map((r) => (
            <tr key={r.currency}>
              <td>{r.currency}</td>
              <td>{value(r.media)}</td>
              <td>{value(r.acquisition)}</td>
              <td>{value(r.unallocated)}</td>
              <td>{value(r.otherChannels)}</td>
              <td>{r.customers}</td>
              <td>{value(r.pure)}</td>
              <td>{value(r.combined)}</td>
              <td>{r.reason || '可比较'}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <EmptyState title="暂无可比费用" description="核对已授权广告账户的消耗和来源后再查看。" />
      )}
      <h3>分摊明细</h3>
      {data.allocations.length ? (
        data.allocations.map((r) => (
          <p key={r.id}>
            {r.date}　{r.channel}　{r.category}　{r.currency} {value(r.allocated)}
          </p>
        ))
      ) : (
        <p>暂无明确分摊的费用。</p>
      )}
    </Card>
  );
}

const alertName = (plan: Plan) =>
  plan.kind === 'BUDGET' ? (Number(plan.percent) >= 100 ? '已达预算' : '接近预算') : '待确认续费';
export function ExpenseWorkbench({ data }: { data: ExpenseReport }) {
  const router = useRouter(),
    params = useSearchParams();
  const q = data.query;
  const raw = params.get('view') || 'list';
  const tab = Object.hasOwn(tabs, raw) ? (raw as keyof typeof tabs) : 'list';
  const openNew = params.get('new') === '1';
  const [modal, show] = useState<Modal | undefined>(openNew ? { mode: 'CREATE' } : undefined);
  useEffect(() => {
    // Quick-create is also available while this same ledger is already open.
    if (openNew) show((current) => current ?? { mode: 'CREATE' });
  }, [openNew]);
  const [notice, setNotice] = useState('');
  function link(changes: Record<string, string | number> = {}, apiPath = false) {
    const next = new URLSearchParams(params);
    next.delete('new');
    next.delete('page');
    next.set('month', q.month);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, String(v));
      else next.delete(k);
    }
    return (apiPath ? '/api/expenses?' : '/expenses?') + next;
  }
  const changeTab = (key: string) =>
    link({
      view: key,
      status: key === 'match' ? 'PENDING' : '',
      kind: key === 'match' ? 'ESTIMATE' : '',
      ...(key === 'cost' ? { q: '', category: '', customerId: '', orderId: '', businessLine: '', project: '' } : {}),
    });
  function close() {
    show(undefined);
    if (params.has('new')) {
      // The one-shot flag is client state. A new server request here can replace
      // a just-reopened form and lose the user's next entry or its return focus.
      const url = new URL(window.location.href);
      url.searchParams.delete('new');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  }
  function done(message: string) {
    close();
    setNotice(message);
    router.refresh();
  }
  const alerts = data.plans.filter((p) => p.alert);
  const wideFilters = !!(q.kind || q.category || q.project || q.businessLine || q.adId || q.customerId || q.orderId);
  const gaps = data.coverage.filter((a) => a.confirmed < a.total);
  const title =
    modal?.mode === 'PLAN'
      ? modal.plan
        ? '修改提醒'
        : '新建预算或固定费用'
      : modal?.mode === 'PAY'
        ? '确认固定费用'
        : modal?.mode === 'CREATE'
          ? '记一笔'
          : modal?.mode === 'DETAIL'
            ? '凭证与历史'
            : modal
              ? expenseActions[modal.mode]
              : '';
  const trail = { ledgerMonth: q.month, ...(q.currency ? { ledgerCurrency: q.currency } : {}) };
  function actions(row: MoneyRow) {
    const adOrigin = { ...trail, accountId: row.adAccountId, from: row.date, to: row.date };
    const proof =
      row.adId && row.adAccountId ? (
        <Link href={'/analytics/ads/reconcile?' + new URLSearchParams({ ...adOrigin, adId: row.adId, tab: 'daily' })}>
          逐日核对
        </Link>
      ) : null;
    if (row.kind === 'MEDIA')
      return (
        <div className="em-row-actions">
          <Link
            href={
              '/analytics/ads/' +
              encodeURIComponent(row.adId) +
              '?' +
              new URLSearchParams({ ...adOrigin, from: data.defaults.from, to: data.defaults.to })
            }
          >
            查看广告
          </Link>
          {proof}
        </div>
      );
    const button = (mode: Action, label: string) => (
      <Button variant="ghost" onClick={() => show({ mode, row })}>
        {label}
      </Button>
    );
    const free = !row.refundOf && !row.planId && ['CONFIRMED', 'PENDING'].includes(row.status) && row.kind !== 'REVERSAL';
    return (
      <div className="em-row-actions">
        {row.status === 'PENDING' && (row.adAccountId ? button('MATCH', '核对') : button('UPDATE', '绑定账户'))}
        {button('DETAIL', '凭证与历史')}
        <details>
          <summary>更多</summary>
          <div>
            {proof}
            {free && row.matched === '0.00' && button('UPDATE', '修改')}
            {row.status === 'CONFIRMED' && row.kind === 'EXPENSE' && (
              <>
                {button('REFUND', '登记退款')}
                {button('REVERSE', '冲销')}
              </>
            )}
            {row.matched !== '0.00' && button('UNMATCH', '撤销核销')}
            {(free || row.refundOf) && row.status !== 'ARCHIVED' && row.matched === '0.00' && button('ARCHIVE', '归档')}
            {row.status === 'ARCHIVED' && !row.refundOf && button('RESTORE', '恢复')}
            {(row.status === 'REVERSED' || row.kind === 'REVERSAL' || (row.status === 'ARCHIVED' && row.refundOf)) && (
              <span>保留历史</span>
            )}
          </div>
        </details>
      </div>
    );
  }
  return (
    <div className="em-page">
      <Header
        title="记账"
        actions={
          <>
            <a className="bos-button" href={link({ format: 'csv' }, true)} download>
              <Download aria-hidden size={15} />
              导出明细
            </a>
            <Button variant="primary" onClick={() => show({ mode: 'CREATE' })}>
              <Plus aria-hidden size={16} />
              记一笔
            </Button>
          </>
        }
      />
      {notice && (
        <p className="em-notice" role="status">
          <CheckCircle2 size={16} />
          {notice}
          <Button variant="ghost" onClick={() => setNotice('')}>
            知道了
          </Button>
        </p>
      )}
      <datalist id="em-lines">
        {data.lines.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
      <datalist id="em-projects">
        {data.projects.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
      <form className="em-filters">
        <input type="hidden" name="view" value={tab} />
        <label>
          月份
          <Input type="month" name="month" min="2000-01" max="2099-12" defaultValue={q.month} />
        </label>
        <label>
          原币
          <select name="currency" defaultValue={q.currency}>
            <option value="">全部原币</option>
            {[...new Set([...expenseCurrencies, ...data.balances.map((b) => b.currency), q.currency])]
              .filter(Boolean)
              .map((v) => (
                <option key={v}>{v}</option>
              ))}
          </select>
        </label>
        <label>
          广告账户
          <select name="adAccountId" defaultValue={q.adAccountId}>
            <option value="">所有账户</option>
            {data.accounts.map((a) => (
              <option key={a.externalId} value={a.externalId}>
                {a.name || a.externalId} · {a.externalId}
              </option>
            ))}
          </select>
        </label>
        {tab !== 'cost' ? (
          <>
            <label>
              状态
              <select name="status" defaultValue={q.status}>
                <option value="">未归档</option>
                {Object.entries(expenseStatuses).map(([v, t]) => (
                  <option value={v} key={v}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <label className="em-search">
              查找
              <Input type="search" name="q" placeholder="备注、项目、关联编号" defaultValue={q.q} maxLength={100} />
            </label>
            <details open={wideFilters && tab !== 'match'}>
              <summary>更多筛选</summary>
              <div className="em-options">
                <label>
                  性质
                  <select name="kind" defaultValue={q.kind}>
                    <option value="">全部性质</option>
                    {Object.entries(expenseKinds).map(([v, t]) => (
                      <option key={v} value={v}>
                        {t}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  分类
                  <select name="category" defaultValue={q.category}>
                    <option value="">全部分类</option>
                    {[...new Set([...data.categories, '投流'])].map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label>
                  业务线
                  <Input list="em-lines" name="businessLine" defaultValue={q.businessLine} />
                </label>
                <label>
                  项目
                  <Input list="em-projects" name="project" defaultValue={q.project} />
                </label>
                <label>
                  广告 ID
                  <Input name="adId" defaultValue={q.adId} />
                </label>
                <label>
                  客户 ID
                  <Input name="customerId" defaultValue={q.customerId} />
                </label>
                <label>
                  订单 ID
                  <Input name="orderId" defaultValue={q.orderId} />
                </label>
              </div>
            </details>
          </>
        ) : (
          <label>
            广告 ID
            <Input name="adId" defaultValue={q.adId} />
          </label>
        )}
        <Button type="submit">筛选</Button>
        <Link href={'/expenses?month=' + q.month + '&view=' + tab}>清除筛选</Link>
      </form>
      {data.balances.length > 0 && (
        <div className="em-balance">
          {data.balances.map((b) => (
            <section key={b.currency} aria-label={b.currency + ' 费用合计'}>
              <div>
                <small>净费用 · {b.currency}</small>
                <strong>{value(b.total)}</strong>
              </div>
              <div>
                <small>已核实投流</small>
                <b>{value(b.media)}</b>
              </div>
              <div>
                <small>其他净费用</small>
                <b>{value(b.other)}</b>
              </div>
              <div>
                <small>待核对</small>
                <b>{value(b.pending)}</b>
              </div>
              <div>
                <small>充值资金流</small>
                <b>{value(b.funds)}</b>
              </div>
            </section>
          ))}
        </div>
      )}
      {!!alerts.length && tab !== 'plans' && (
        <Link className="em-warning" href={changeTab('plans')}>
          {alerts.length} 项提醒 ·{' '}
          {alerts
            .slice(0, 2)
            .map((p) => p.title + ' ' + alertName(p))
            .join('，')}
          　查看
        </Link>
      )}
      {!!gaps.length && (
        <details className="em-warning">
          <summary>
            {gaps.length} 个账户的已结束日期存在缺口，投流仅列核实小计。
            {data.skippedMedia > 0 && '另有 ' + data.skippedMedia + ' 条未核实或未结束的广告记录未计入。'}
          </summary>
          {gaps.map((g) => (
            <p key={g.accountId}>
              {g.accountId} · {g.timezone || '时区待核对'} · 已核实 {g.confirmed}/{g.total} 天　
              <Link
                href={
                  '/analytics/ads/reconcile?' +
                  new URLSearchParams({
                    ...trail,
                    tab: 'history',
                    accountId: g.accountId,
                    from: data.defaults.from,
                    to: g.last,
                  })
                }
              >
                核对缺口
              </Link>
              {g.issues.map((r) => (
                <small key={r.day} style={{ display: 'block' }}>
                  {r.day} · {r.status === 'FAILED' ? '重拉失败' : '数据未齐'} {dateTimeText(r.attempt, 'Asia/Shanghai')} ·{' '}
                  {r.retainedAt ? '保留上次核实小计 ' + dateTimeText(r.retainedAt, 'Asia/Shanghai') : '无可用核实记录'}
                  （北京时间）
                </small>
              ))}
            </p>
          ))}
        </details>
      )}
      <nav className="em-tabs" aria-label="月账视图">
        {Object.entries(tabs).map(([k, v]) => (
          <Link key={k} aria-current={tab === k ? 'page' : undefined} href={changeTab(k)} scroll={false}>
            {v}
          </Link>
        ))}
      </nav>
      {tab === 'cost' ? (
        <CostReport params={link({ view: 'cost' }, true).split('?')[1]} />
      ) : tab === 'plans' ? (
        <Card>
          <div className="em-between">
            <h2>当月预算与续费</h2>
            <Button onClick={() => show({ mode: 'PLAN' })}>新建提醒</Button>
          </div>
          <p>按预算指定的业务线和分类核对，固定费用需要手动确认。此处不接支付账户。</p>
          {!data.plans.length ? (
            <EmptyState title="本月还没有提醒" description="可设置月度开支上限或每月固定费用。" />
          ) : (
            data.plans.map((p) => (
              <article key={p.id} className="em-plan">
                <div>
                  <strong>{p.title}</strong>
                  <small>
                    {p.businessLine || '全部业务线'} · {p.category || '全部分类'} ·{' '}
                    {p.kind === 'BUDGET' ? '预算' : '续费 ' + p.due}
                  </small>
                </div>
                <div>
                  <b>
                    {p.currency} {value(p.amount)}
                  </b>
                  <small>
                    {p.kind === 'BUDGET' ? `已用 ${value(p.spent)} · ${p.percent}%` : p.paid ? '本月已登记' : '尚未确认'}
                  </small>
                </div>
                <div>
                  {p.alert && <Badge tone="warning">{alertName(p)}</Badge>}
                  {!p.enabled && <Badge>已暂停</Badge>}
                  {p.kind === 'SUBSCRIPTION' && p.enabled && !p.paid && (
                    <Button onClick={() => show({ mode: 'PAY', plan: p })}>确认入账</Button>
                  )}
                  <Button variant="ghost" onClick={() => show({ mode: 'PLAN', plan: p })}>
                    编辑
                  </Button>
                </div>
              </article>
            ))
          )}
        </Card>
      ) : tab === 'group' ? (
        <Card>
          <div className="em-between">
            <h2>原币汇总</h2>
            <select
              aria-label="汇总维度"
              value={q.group}
              onChange={(e) => router.push(link({ group: e.target.value }), { scroll: false })}
            >
              {Object.entries(groups).map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {data.groups.length ? (
            <Table
              caption="费用分组"
              headings={[groups[q.group], '原币', '笔数', '净费用', '其中投流', '退款及冲销', '待核对', '充值', '获客分摊']}
            >
              {data.groups.map((g) => (
                <tr key={g.currency + g.key}>
                  <td>
                    {g.key !== '未分类' && q.group !== 'channel' ? (
                      <Link href={link({ view: 'list', currency: g.currency, [q.group]: g.key })}>{g.key}</Link>
                    ) : (
                      g.key
                    )}
                  </td>
                  <td>{g.currency}</td>
                  <td>{g.count}</td>
                  <td>{value(g.total)}</td>
                  <td>{value(g.media)}</td>
                  <td>{value(g.refund)}</td>
                  <td>{value(g.pending)}</td>
                  <td>{value(g.funds)}</td>
                  <td>{value(g.allocated)}</td>
                </tr>
              ))}
            </Table>
          ) : (
            <EmptyState title="未找到可汇总的费用" description="可调整月份或清除筛选。" />
          )}
        </Card>
      ) : (
        <Card>
          <div className="em-between">
            <h2>{tabs[tab]}</h2>
            <small>共 {data.total} 笔 · 原币分列</small>
          </div>
          {tab === 'match' && <p>先预览平台消耗，核对后每份消耗只能抵扣一次。核销历史在已核销状态中保留。</p>}
          {data.rows.length ? (
            <Table caption="费用明细" headings={['发生日', '分类与归属', '金额', '状态', '备注或广告', '操作']}>
              {data.rows.map((r) => (
                <tr key={r.kind + ':' + r.id}>
                  <td>{r.date}</td>
                  <td>
                    <strong>{r.category}</strong>
                    <small>{[expenseLabel(expenseKinds, r.kind), r.businessLine, r.project].filter(Boolean).join(' · ')}</small>
                  </td>
                  <td>
                    <b>
                      {r.currency} {value(r.amount)}
                    </b>
                    {r.status === 'PENDING' && r.amount !== r.estimate && <small>余 {value(r.estimate)}</small>}
                  </td>
                  <td>
                    <Badge
                      tone={r.changed || r.status === 'PENDING' ? 'warning' : r.status === 'VERIFIED' ? 'green' : 'neutral'}
                    >
                      {r.changed ? '金额有变化' : expenseLabel(expenseStatuses, r.status)}
                    </Badge>
                  </td>
                  <td>
                    <span className="em-note-cell">
                      {!!r.receipts && <Paperclip size={14} />} {r.note || r.adId || '—'}
                    </span>
                    {r.adAccountId && (
                      <small>
                        账户 {r.adAccountId}
                        {r.adId && ' · ' + r.adId}
                      </small>
                    )}
                  </td>
                  <td>{actions(r)}</td>
                </tr>
              ))}
            </Table>
          ) : (
            <EmptyState
              title={tab === 'match' ? '暂无待核对的投流' : '这个范围暂无费用'}
              description={
                tab === 'match'
                  ? '手记投流会先作为暂估保留，核对后从待核对中移除。'
                  : '选择其他月份，或用「记一笔」登记已发生的费用。'
              }
            />
          )}
          {(q.page > 1 || data.total > expensePageSize) && (
            <nav className="em-pager" aria-label="费用分页">
              {q.page > 1 && <Link href={link({ page: q.page - 1 })}>上一页</Link>} 第 {q.page} 页
              {q.page * expensePageSize < data.total && <Link href={link({ page: q.page + 1 })}>下一页</Link>}
            </nav>
          )}
        </Card>
      )}
      <Dialog className="em-dialog" title={title} open={!!modal} onClose={close}>
        {modal &&
          (modal.mode === 'CREATE' ? (
            <EntryForm data={data} done={done} close={close} />
          ) : modal.mode === 'PLAN' ? (
            <PlanForm data={data} row={modal.plan} done={done} close={close} />
          ) : modal.mode === 'PAY' ? (
            <ConfirmPlan data={data} row={modal.plan} done={done} close={close} />
          ) : modal.mode === 'DETAIL' ? (
            <ExpenseDetail row={modal.row} timezone={data.defaults.timezone} done={done} close={close} />
          ) : modal.mode === 'MATCH' ? (
            <Reconcile row={modal.row} done={done} close={close} />
          ) : modal.mode === 'UPDATE' || modal.mode === 'REFUND' ? (
            <EntryForm data={data} row={modal.row} refund={modal.mode === 'REFUND'} done={done} close={close} />
          ) : (
            <ChangeStatus row={modal.row} op={modal.mode} today={data.defaults.today} done={done} close={close} />
          ))}
      </Dialog>
    </div>
  );
}
