'use client';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowUpRight,
  ChartNoAxesCombined,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileText,
  MessageCircleMore,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type { Bootstrap } from '@/lib/types';
import type { AdminReport } from '@/services/admin-report-service';
import type { ReportAi } from '@/services/report-ai';
import { BOSShell } from '@/components/bos/BOSShell';
import { PeriodPicker } from '@/components/period-picker';
import { Button, EmptyState } from '@/components/ui/bos';
import { openReportAssistant } from '@/components/assistant/report-context';
import {
  metricValue,
  metricNames,
  metricIds,
  compareRate,
  sameAge,
  comparableMetric,
  signed,
  percent,
  windowLabel,
  type Metric,
  type MarketDimension,
} from '@/lib/report-values';
import { reportParams, reportRanges, viewLabels, type ReportQuery } from '@/lib/report-contract';
import { loginHref } from '@/lib/workspace-return';
import { ReportSkeleton } from './report-skeleton';
import {
  Popover,
  reportSummary,
  adReading,
  rangeText,
  reportTime,
  type Panel,
  type SwitchQuery,
  type OpenPanel,
} from './report-controls';
import { Insights, Progress, Trend, Sparkline } from './report-charts';
import { ReportDrawer } from './report-drawer';
import './admin-report.css';

type State = { search: string; data?: AdminReport; error?: string };
function useSnapshot(actor: string) {
  const params = useSearchParams();
  const search = params.toString();
  const [state, set] = useState<State>();
  const [nonce, retry] = useState(0);
  const [refreshing, busy] = useState(false);
  useEffect(() => {
    let gone = false,
      active: AbortController | undefined,
      timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      if (document.hidden) return;
      active?.abort();
      clearTimeout(timer);
      const controller = new AbortController();
      active = controller;
      busy(true);
      try {
        const res = await fetch('/api/bos/report?' + search, {
          cache: 'no-store',
          signal: controller.signal,
        });
        const body = await res
          .json()
          .catch(() => ({ success: false, error: '报告服务暂不可用，请稍后重试' }));
        if (gone || controller.signal.aborted) return;
        if (res.status === 401) {
          set(undefined);
          location.replace(loginHref(location.pathname + location.search));
          return;
        }
        if (res.status === 403 || (body.success && body.data.viewerId !== actor)) {
          set(undefined);
          location.replace('/');
          return;
        }
        if (!body.success) throw Error(body.error || '数据读取失败');
        const data = body.data as AdminReport;
        set({ data, search });
        const until = Date.parse(data.midnight) - Date.parse(data.asOf);
        timer = setTimeout(refresh, Math.min(300000, Math.max(1000, until + 250)));
      } catch (e) {
        if (!gone && !controller.signal.aborted) {
          set({ search, error: e instanceof Error ? e.message : '报告暂时无法加载' });
          timer = setTimeout(refresh, 60000);
        }
      } finally {
        if (!gone && !controller.signal.aborted) busy(false);
      }
    }
    function clear() {
      set(undefined);
      active?.abort();
      clearTimeout(timer);
    }
    const visible = () => {
      if (!document.hidden) void refresh();
    };
    const restored = (e: PageTransitionEvent) => {
      if (e.persisted) visible();
    };
    void refresh();
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('crm:work-changed', visible);
    window.addEventListener('crm:signed-out', clear);
    window.addEventListener('pagehide', clear);
    window.addEventListener('pageshow', restored);
    return () => {
      gone = true;
      active?.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('crm:work-changed', visible);
      window.removeEventListener('crm:signed-out', clear);
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('pageshow', restored);
    };
  }, [actor, search, nonce]);
  const range = reportRanges.find((r) => r === params.get('range')) ?? 'month';
  const pending =
    state?.data && state.search !== search
      ? {
          today: state.data.today,
          query: { ...state.data.query, range },
          current: {
            startKey: params.get('startDate') || state.data.today,
            endKey: params.get('endDate') || state.data.today,
          },
        }
      : null;
  return {
    pending,
    state: state?.search === search ? state : undefined,
    refreshing,
    refresh: () => retry((n) => n + 1),
  };
}

export function Dashboard({ boot }: { boot: Bootstrap }) {
  const { pending, state, refresh, refreshing } = useSnapshot(boot.user.id);
  const data = state?.data;
  return (
    <BOSShell boot={boot} reportDates={data?.current}>
      {state?.error ? (
        <EmptyState
          title="经营报告加载失败"
          description={state.error}
          action={
            <>
              <Button onClick={refresh}>重试</Button> <Link href="/command-center">查看本月至今</Link>
            </>
          }
        />
      ) : data ? (
        <Board key={data.id} data={data} boot={boot} refresh={refresh} refreshing={refreshing} />
      ) : (
        <ReportSkeleton
          tools={
            pending ? (
              <header className="rp-tools">
                <span>正在核对所选时段…</span>
                <div className="rp-actions">
                  <PeriodPicker
                    report={{
                      data: pending,
                      change: (patch) => {
                        const next = new URLSearchParams(location.search);
                        for (const [key, v] of Object.entries(patch)) {
                          if (v == null) next.delete(key);
                          else next.set(key, String(v));
                        }
                        history.pushState(null, '', '/command-center?' + next);
                      },
                    }}
                  />
                </div>
              </header>
            ) : undefined
          }
        />
      )}
    </BOSShell>
  );
}

function Headline({
  data: d,
  ai,
  open,
  ask,
  assistant,
}: {
  data: AdminReport;
  ai: ReportAi;
  open: OpenPanel;
  ask: () => void;
  assistant: boolean;
}) {
  const { real, main, lines } = reportSummary(d, ai);
  const diff = compareRate(d.current.values.amount, d.previous.values.amount);
  const actual = d.view === 'actual';
  const eligible = d.current.cohort?.eligible;
  const old = d.current.actual?.old.amount;
  const total = d.current.values.amount;
  const highlight =
    actual && old && total && old / total >= 0.5
      ? { title: '往期客户成交额占比', value: percent(old, total) }
      : !actual
        ? {
            title: windowLabel(d.query.window) + ' · 成交客户 / 样本',
            value: eligible ? d.current.cohort?.customers + ' / ' + eligible : '样本不足',
          }
        : diff !== null
          ? { title: '实际成交额较对比期', value: signed(diff) + '%' }
          : {
              title: d.current.funnel?.leads ? '当前有效率' : '数据覆盖',
              value: d.current.funnel?.leads
                ? percent(d.current.funnel.qualified, d.current.funnel.leads)
                : '样本不足',
            };
  return (
    <section className="rp-brief" aria-label="经营摘要">
      <div className="rp-brief-copy">
        <div className="rp-source">
          <span>
            {real ? <Sparkles size={14} /> : <ChartNoAxesCombined size={14} />}
            {real ? 'AI 经营简报' : '经营简报 · 数据摘要'}
          </span>
          <span>{viewLabels[d.view]}</span>
          <span>
            {real && ai.generatedAt
              ? '生成于 ' + reportTime(ai.generatedAt, d.timezone)
              : ai.reason || '依据业务记录计算'}
          </span>
          {ai.canGenerate && <button onClick={() => open({ kind: 'generate' })}>生成 AI 解读</button>}
        </div>
        <h2>{main?.title ?? '本期可用证据不足'}</h2>
        <div className="rp-proof">
          {lines.map((e) => (
            <button key={e.label} onClick={() => open({ kind: 'facts', id: e.id })}>
              <b>{e.label}</b>
              <span>{e.text}</span>
              <ChevronRight size={13} />
            </button>
          ))}
        </div>
      </div>
      <div className="rp-summary-number">
        <button onClick={() => open({ kind: actual && total == null ? 'facts' : 'deals', id: 'sales' })}>
          <span>{highlight.title}</span>
          <strong>{highlight.value}</strong>
        </button>
        <div>
          <button className="rp-read" onClick={() => open({ kind: 'full' })}>
            <FileText size={14} />
            查看完整报告
          </button>
          <button
            className="rp-ask"
            onClick={ask}
            title={assistant ? '根据这份报告追问' : '助手未启用，查看配置说明'}
          >
            <MessageCircleMore size={14} />
            追问
          </button>
        </div>
      </div>
    </section>
  );
}

function Metrics({
  data: d,
  choice,
  select,
  change,
  open,
}: {
  data: AdminReport;
  choice: Metric | 'pair';
  select: (k: Metric) => void;
  change: SwitchQuery;
  open: OpenPanel;
}) {
  const q = d.query;
  const group = q.view === 'cohort';
  const item = (k: Metric) => {
    const n = d.current.values[k],
      p = d.previous.values[k],
      diff = compareRate(n, p);
    const comparable = comparableMetric(k, d);
    const missing = n == null;
    const partial = missing && k === 'spend';
    const native = partial && !!d.current.ads?.native.length;
    const reason = missing
      ? k === 'cost' || k === 'spend'
        ? d.current.ads?.reason || '广告数据缺失'
        : group && !d.current.cohort?.eligible
          ? '暂无成熟样本'
          : d.current.funnel
            ? '无同币种金额'
            : '来源不可用'
      : !comparable
        ? sameAge(k, q)
          ? '同龄样本不足'
          : '累计值不作环比'
        : diff === null
          ? p === 0
            ? '对比期为零'
            : '对比期不可比'
          : '';
    const name =
      group && k === 'amount'
        ? typeof q.window === 'number'
          ? '窗口成交额'
          : '累计成交额'
        : group && k === 'customers'
          ? '该批成交客户'
          : metricNames[k];
    const hint = k === 'leads' || k === 'qualified' ? '位' : '';
    return (
      <div
        key={k}
        className="rp-cell"
        data-long={
          metricValue(k, n, d.currency, true).length > 9 ||
          reason.length > 8 ||
          Math.abs(diff ?? 0) >= 10000 ||
          undefined
        }
        data-partial={partial || undefined}
        data-active={k === choice || undefined}
      >
        <button
          type="button"
          className="rp-pick"
          onClick={() => select(k)}
          aria-pressed={k === choice}
          aria-label={name + '趋势'}
        >
          <span>
            {name}
            {native ? ' · 原币小计' : ''}
          </span>
          <strong title={partial ? adReading(d.current.ads) : metricValue(k, n, d.currency)}>
            {partial
              ? adReading(d.current.ads, true)
              : missing && k === 'cost'
                ? '暂不可算'
                : metricValue(k, n, d.currency, true)}
          </strong>
          <span className="rp-vs" title={reason || '对比期 ' + metricValue(k, p, d.currency) + hint}>
            {native ? (
              '账户当地已核实日 · 不作比较'
            ) : reason ? (
              reason.split('、')[0]
            ) : (
              <>
                <em
                  data-good={
                    diff === 0 ? 'flat' : diff! > 0 !== (k === 'cost' || k === 'spend') ? 'up' : 'down'
                  }
                >
                  {signed(diff!)}%
                </em>
                <span>较上期</span>
              </>
            )}
          </span>
          <Sparkline values={d.current.trend.map((t) => t.values[k])} />
        </button>
        <button
          className="rp-more-data"
          aria-label={name + '明细'}
          title="查看明细"
          onClick={() =>
            open(
              k === 'cost' || k === 'spend'
                ? { kind: 'cost' }
                : k === 'amount' || k === 'customers'
                  ? { kind: 'deals' }
                  : { kind: 'funnel', id: k },
            )
          }
        >
          <ArrowUpRight size={14} />
        </button>
      </div>
    );
  };
  return (
    <section className="rp-kpis rp-white" aria-label="六项经营指标">
      {metricIds.slice(0, 4).map(item)}
      <div className="rp-contract">
        <div className="rp-switch">
          <Popover
            name="切换成交口径"
            label={
              <>
                {viewLabels[q.view]}
                <ChevronDown size={12} />
              </>
            }
          >
            {(['actual', 'cohort'] as const).map((view) => (
              <button key={view} aria-current={view === q.view} onClick={() => change({ view })}>
                {viewLabels[view]}
              </button>
            ))}
          </Popover>
          {group && (
            <select
              value={String(q.window)}
              aria-label="成交观察窗口"
              onChange={(e) => change({ window: windowFrom(e.target.value) })}
            >
              {windows}
            </select>
          )}
        </div>
        {metricIds.slice(4).map(item)}
      </div>
    </section>
  );
}
const windows = (['latest', 'period', 30, 60, 90] as const).map((k) => (
  <option key={k} value={k}>
    {windowLabel(k)}
  </option>
));
const windowFrom = (s: string): ReportQuery['window'] =>
  s === 'latest' || s === 'period' ? s : (Number(s) as 30 | 60 | 90);

function Board({
  data: d,
  boot,
  refresh,
  refreshing,
}: {
  data: AdminReport;
  boot: Bootstrap;
  refresh: () => void;
  refreshing: boolean;
}) {
  const [panel, open] = useState<Panel | null>(null);
  const [choice, choose] = useState<Metric | 'pair'>('pair');
  const [dimension, setDimension] = useState<MarketDimension>('country');
  const [point, setPoint] = useState<number | null>(null);
  const [generated, save] = useState<{ request: string; value: ReportAi }>();
  const trigger = useRef<HTMLElement | null>(null);
  const show: OpenPanel = (p) => {
    trigger.current = document.activeElement as HTMLElement;
    open(p);
  };
  const assistant = !!boot.assistant?.enabled;
  useEffect(() => {
    const check = () => {
      if (location.hash === '#brief') open({ kind: 'morning' });
    };
    check();
    window.addEventListener('hashchange', check);
    return () => {
      window.removeEventListener('hashchange', check);
      openReportAssistant(null);
    };
  }, []);
  const change: SwitchQuery = (patch) => {
    const next = { ...d.query, ...patch };
    const url = '/command-center?' + reportParams(next);
    open(null);
    openReportAssistant(null);
    if (url !== location.pathname + location.search) window.history.pushState(null, '', url);
  };
  const ask = () => {
    if (!assistant) {
      show({ kind: 'facts', id: 'assistant' });
      return;
    }
    openReportAssistant({
      reportId: d.id,
      asOf: d.asOf,
      query: d.query,
      label: d.label,
      questions: reportSummary(d, ai).questions,
    });
  };
  const ai = generated?.request === d.requestId ? generated.value : d.ai;
  const close = () => {
    open(null);
    if (location.hash === '#brief') history.replaceState(null, '', location.pathname + location.search);
    requestAnimationFrame(() => {
      if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
    });
  };
  return (
    <div className="mu-full mrpt" data-report-id={d.id} data-range={d.query.range} aria-busy={refreshing}>
      <header className="rp-tools">
        <div>
          <h1>{d.label}</h1>
          <span>截至 {reportTime(d.asOf, d.timezone)}</span>
          <button
            className="rp-datestamp"
            aria-label="查看统计时段"
            onClick={() => show({ kind: 'full' })}
            title={d.note}
          >
            {rangeText(d.period)}{' '}
            <span>
              对比 {rangeText(d.comparison)} · {d.timezone}
            </span>
            {d.note ? ' · ' + d.note : ''}
          </button>
        </div>
        <div className="rp-actions">
          <PeriodPicker report={{ data: d, change }} />
          <label className="rp-currency">
            <select
              aria-label="报告币种"
              value={d.currency}
              onChange={(e) => change({ currency: e.target.value })}
            >
              {d.currencies.map((code) => (
                <option key={code}>{code}</option>
              ))}
            </select>
            <ChevronDown size={13} />
          </label>
          <Popover name="更多报告操作" className="rp-tools-more" label={<Ellipsis size={18} />}>
            <button onClick={refresh} disabled={refreshing}>
              <RefreshCw size={14} />
              刷新数据
            </button>
            <button onClick={() => show({ kind: 'full' })}>完整报告与打印</button>
            <button onClick={() => show({ kind: 'pinned' })}>我的图表</button>
            <button onClick={() => show({ kind: 'morning' })}>今日晨报</button>
            <Link href="/targets">目标与进度</Link>
            <Link href="/tasks">任务与执行</Link>
            <Link href="/orders">订单与毛利</Link>
            <Link href="/products/quotes">报价单</Link>
          </Popover>
        </div>
      </header>
      <Headline data={d} ai={ai} ask={ask} assistant={assistant} open={show} />
      <Metrics
        data={d}
        choice={choice}
        select={(k) => {
          setPoint(null);
          choose(k);
        }}
        change={change}
        open={show}
      />
      <div className="rp-middle">
        <Trend
          d={d}
          choice={choice}
          choose={(k) => {
            setPoint(null);
            choose(k);
          }}
          point={point}
          pick={setPoint}
          open={show}
        />
        <Progress d={d} open={show} />
      </div>
      <Insights d={d} ai={ai} dimension={dimension} setDimension={setDimension} open={show} />
      {panel && (
        <ReportDrawer
          key={panel.kind + ':' + (panel.id ?? '')}
          d={d}
          ai={ai}
          saved={(value) => save({ value, request: d.requestId })}
          boot={boot}
          choice={choice}
          dimension={dimension}
          panel={panel}
          close={close}
          change={change}
          refresh={refresh}
        />
      )}
    </div>
  );
}
