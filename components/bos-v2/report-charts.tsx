'use client';
import { useRef, useState, useEffect } from 'react';
import { ArrowUpRight, ChevronRight, Globe2, Lightbulb, MessagesSquare, Table2 } from 'lucide-react';
import type { AdminReport } from '@/services/admin-report-service';
import type { ReportAi } from '@/services/report-ai';
import {
  funnelNames,
  marketDimensions,
  metricNames,
  metricIds,
  moneyMetric,
  metricValue,
  percent,
  signed,
  comparableMetric,
  visible,
  windowLabel,
  type Metric,
  type Stage,
  type MarketDimension,
} from '@/lib/report-values';
import { reportSummary, reportTime, type OpenPanel } from './report-controls';

type Base = { d: AdminReport; open: OpenPanel };
export type ChartMode = Metric | 'pair';
const purple = 'var(--mu-brand)',
  teal = '#1f9487',
  gray = '#9297a7';
type Value = number | null;
function draw(values: Value[], x: (i: number) => number, y: (n: number) => number) {
  return values
    .map((v, i) =>
      v === null ? '' : (values[i - 1] == null ? 'M' : 'L') + x(i).toFixed(2) + ' ' + y(v).toFixed(2),
    )
    .join(' ');
}
export function Sparkline({ values }: { values: Value[] }) {
  const all = values.filter((v) => v !== null);
  if (!all.length) return null;
  const top = Math.max(...all),
    low = Math.min(...all);
  return (
    <svg aria-hidden="true" className="rp-mini" viewBox="0 0 60 20" preserveAspectRatio="none">
      <path
        d={draw(
          values,
          (i) => 1 + (i * 58) / Math.max(1, values.length - 1),
          (v) => (top === low ? 12 : 18 - (16 * (v - low)) / (top - low)),
        )}
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.6"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
export function chartLines(d: AdminReport, choice: ChartMode) {
  const pair = choice === 'pair',
    key = pair ? 'leads' : choice;
  const compare = !pair && comparableMetric(key, d);
  const first = d.current.trend,
    second = pair ? first : compare ? d.previous.trend : [];
  const n = Math.max(first.length, second.length);
  return {
    n,
    key,
    pair,
    compare,
    first,
    second,
    rows: Array.from({ length: n }, (_, i) => {
      const a = first[i],
        b = second[i];
      return {
        a,
        b,
        label: a?.label ?? b.label,
        v: a?.values[key] ?? null,
        u: b?.values[pair ? 'qualified' : key] ?? null,
      };
    }),
  };
}
const steps = (peak: number) => {
  const base = Math.pow(10, Math.floor(Math.log10(peak || 1)));
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((i) => i * base).find((n) => n >= peak) ?? peak;
};
export function Trend({
  d,
  choice,
  choose,
  point,
  pick,
  open,
}: Base & {
  choice: ChartMode;
  choose: (k: ChartMode) => void;
  point: number | null;
  pick: (i: number | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ w: 640, h: 160 });
  const [focused, focus] = useState(false);
  useEffect(() => {
    const watcher = new ResizeObserver(([v]) => resize({ w: v.contentRect.width, h: v.contentRect.height }));
    if (ref.current) watcher.observe(ref.current);
    return () => watcher.disconnect();
  }, []);
  const { rows, key, n, pair, compare } = chartLines(d, choice);
  const secondLabel = pair ? '有效客户' : '对比期',
    firstLabel = pair ? '新增客户' : '本期';
  const one = rows.map((r) => r.v),
    two = rows.map((r) => r.u);
  const values = [...one, ...two].filter((v) => v !== null);
  const hasData = values.length > 0,
    money = moneyMetric(key);
  const peak = steps(Math.max(money ? 1 : 4, ...values));
  const top = money ? peak : Math.ceil(peak / 4) * 4;
  const { w, h } = size,
    margin = money ? 64 : top >= 1000 ? 51 : top >= 100 ? 36 : 28,
    end = w - 16,
    bottom = h - 26;
  const x = (i: number) => (n <= 1 ? (margin + end) / 2 : margin + ((end - margin) * i) / (n - 1));
  const y = (v: number) => bottom - ((bottom - 10) * v) / top;
  const legend = pair || compare;
  const show = (i: number) => pick(Math.max(0, Math.min(n - 1, i)));
  const active = point !== null && point < n ? point : null;
  const hint = active !== null ? rows[active] : null;
  const numTicks = Math.min(n, Math.max(2, Math.floor((end - margin) / 68)));
  const marks = Array.from({ length: numTicks }, (_, i) =>
    Math.round(((n - 1) * i) / Math.max(1, numTicks - 1)),
  );
  const value = (n: Value) => metricValue(key, n, d.currency);
  const dealGroup = (key === 'customers' || key === 'amount') && d.view === 'cohort';
  const hasPartial = d.current.trend.some((t) => t.label.endsWith('*'));
  const dayOnly = !hasData && d.grain === 'hour' && (key === 'cost' || key === 'spend');
  const describe = (i: number) => {
    const r = rows[i];
    return r
      ? [
          r.a?.startKey || r.b?.startKey,
          r.label,
          firstLabel,
          value(r.v),
          legend ? secondLabel + ' ' + value(r.u) : '',
          key === 'cost'
            ? '消耗 ' + visible(r.a?.values.spend) + '，广告有效客户 ' + visible(r.a?.denominator)
            : '',
          r.v == null ? r.a?.reason : '',
        ].join(' ')
      : '暂无趋势数据';
  };
  return (
    <section className="rp-white rp-trend">
      <div className="rp-head">
        <h2>经营趋势</h2>
        <select aria-label="趋势指标" value={choice} onChange={(e) => choose(e.target.value as ChartMode)}>
          <option value="pair">获客与质量</option>
          {metricIds.map((k) => (
            <option key={k} value={k}>
              {metricNames[k]}
            </option>
          ))}
        </select>
        <div className="rp-legend">
          <i />
          {firstLabel}
          {legend && (
            <>
              <i className={pair ? 'pair' : 'comparison'} />
              {secondLabel}
            </>
          )}
        </div>
        <button className="rp-table-link" aria-label="查看趋势数据表" onClick={() => open({ kind: 'table' })}>
          <Table2 size={15} />
          <span>数据表</span>
        </button>
      </div>
      <div className="rp-axis-note">
        {money ? d.currency : '人数'} ·{' '}
        {{ hour: '按小时', day: '按日', week: '按周', month: '按月' }[d.grain]}
        {dealGroup ? ' · 按获客日归组，' + windowLabel(d.query.window) : ''}
        {hasPartial ? ' · * 非整月' : ''}
        {!pair && !compare
          ? typeof d.query.window === 'number'
            ? ' · 同龄样本不足'
            : ' · 累计值不作环比'
          : ''}
      </div>
      <div ref={ref} className="rp-plot">
        {!hasData ? (
          <button
            onClick={() => open({ kind: money && key !== 'amount' ? 'cost' : 'table' })}
            className="rp-blank"
          >
            {dayOnly
              ? '广告仅有日汇总，当日' +
                metricNames[key] +
                ' ' +
                value(d.current.values[key]) +
                '，无分时记录'
              : '该指标暂无可比数据，查看口径'}
            <ChevronRight size={14} />
          </button>
        ) : (
          <>
            <svg
              width="100%"
              height="100%"
              role="img"
              aria-label={
                metricNames[key] +
                '趋势，' +
                (pair ? '青绿色为有效客户' : compare ? '灰色虚线为对比期' : '按获客日汇总')
              }
            >
              {Array.from({ length: 5 }, (_, i) => {
                const n = (top * i) / 4;
                return (
                  <g key={i}>
                    <line
                      x1={margin}
                      x2={end}
                      y1={y(n)}
                      y2={y(n)}
                      stroke="var(--mu-line)"
                      strokeDasharray={i ? '3 4' : undefined}
                    />
                    <text x={margin - 8} y={y(n) + 4} textAnchor="end">
                      {n >= 1e8 ? visible(n / 1e8) + '亿' : n >= 10000 ? visible(n / 1e4) + '万' : visible(n)}
                    </text>
                  </g>
                );
              })}
              {marks.map((i) => (
                <text
                  key={i}
                  x={x(i)}
                  y={h - 4}
                  textAnchor={n === 1 ? 'middle' : !i ? 'start' : i === n - 1 ? 'end' : 'middle'}
                >
                  {rows[i].label}
                </text>
              ))}
              {[two, one].map((series, j) => {
                if (!j && !legend) return null;
                const color = j ? purple : pair ? teal : gray;
                return (
                  <g key={j}>
                    <path
                      d={draw(series, x, y)}
                      fill="none"
                      stroke={color}
                      strokeWidth={j ? 2.5 : 2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      strokeDasharray={!j && !pair ? '5 5' : undefined}
                    />
                    {series.map((v, i) =>
                      v !== null &&
                      (active === i || i === n - 1 || (series[i - 1] == null && series[i + 1] == null)) ? (
                        <circle
                          key={i}
                          cx={x(i)}
                          cy={y(v)}
                          r={active === i ? 4 : 3}
                          fill={color}
                          stroke="white"
                          strokeWidth="1.5"
                        />
                      ) : null,
                    )}
                  </g>
                );
              })}
              {active !== null && (
                <line
                  x1={x(active)}
                  x2={x(active)}
                  y1={8}
                  y2={bottom}
                  stroke={purple}
                  opacity={0.55}
                  strokeDasharray="2 3"
                />
              )}
            </svg>
            <div
              className="rp-cursor"
              role="slider"
              tabIndex={0}
              aria-label="趋势点，方向键选择，回车查看明细"
              aria-valuemin={1}
              aria-valuemax={n}
              aria-valuenow={(active ?? 0) + 1}
              aria-valuetext={describe(active ?? 0)}
              onFocus={() => {
                focus(true);
                if (active === null) show(0);
              }}
              onBlur={() => focus(false)}
              onKeyDown={(e) => {
                const i = active ?? 0;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  open({ kind: 'point', index: i });
                  return;
                }
                if (e.key === 'Escape') {
                  pick(null);
                  return;
                }
                const k = (
                  {
                    ArrowLeft: i - 1,
                    ArrowRight: i + 1,
                    ArrowUp: i + 1,
                    ArrowDown: i - 1,
                    Home: 0,
                    End: n - 1,
                  } as Record<string, number>
                )[e.key];
                if (k != null) {
                  e.preventDefault();
                  show(k);
                }
              }}
              onPointerMove={(e) => {
                if (e.pointerType === 'mouse')
                  show(
                    Math.round(
                      ((e.clientX - e.currentTarget.getBoundingClientRect().left - margin) / (end - margin)) *
                        (n - 1),
                    ),
                  );
              }}
              onPointerLeave={() => {
                if (!focused) pick(null);
              }}
              onClick={(e) => {
                const i = Math.max(
                  0,
                  Math.min(
                    n - 1,
                    Math.round(
                      ((e.clientX - e.currentTarget.getBoundingClientRect().left - margin) / (end - margin)) *
                        (n - 1),
                    ),
                  ),
                );
                pick(i);
                open({ kind: 'point', index: i });
              }}
            />
            {hint && active !== null && (
              <div
                className="rp-tip"
                style={{
                  left: x(active) > w / 2 ? undefined : Math.min(w - 198, x(active) + 7),
                  right: x(active) > w / 2 ? Math.min(w - 198, w - x(active) + 7) : undefined,
                }}
              >
                <strong>
                  {hint.a?.startKey ?? hint.b?.startKey} {d.grain === 'hour' ? hint.label : ''}
                </strong>
                <span>
                  {firstLabel}　{value(hint.v)}
                </span>
                {legend && (
                  <span>
                    {secondLabel} {compare ? hint.b?.startKey : ''}　{value(hint.u)}
                  </span>
                )}
                {key === 'cost' && (
                  <span>
                    消耗 {visible(hint.a?.values.spend)} ÷ {visible(hint.a?.denominator)} 人
                  </span>
                )}
                {hint.v == null && <span>{money && key !== 'amount' ? hint.a?.reason : '暂无可用样本'}</span>}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

export function Progress({ d, open }: Base) {
  const f = d.current.funnel;
  return (
    <section className="rp-white rp-progress">
      <div className="rp-head">
        <h2>本期获客进展</h2>
        <button
          className="rp-next"
          aria-label="查看获客进展"
          onClick={() => open({ kind: 'funnel', id: 'leads' })}
        >
          <ArrowUpRight size={16} />
        </button>
      </div>
      <p>
        占全部新增 ·{' '}
        {typeof d.query.window === 'number'
          ? 'D' + d.query.window + ' 成交占成熟样本'
          : d.query.window === 'period'
            ? '截至期末'
            : '截至 ' + reportTime(d.asOf, d.timezone).split(' ')[0]}
      </p>
      <div className="rp-bars">
        {(Object.keys(funnelNames) as Stage[]).map((k) => {
          const v = f?.[k] ?? null,
            den =
              (k === 'won' && typeof d.query.window === 'number' ? d.current.cohort?.eligible : f?.leads) ??
              0;
          const none = k === 'won' && typeof d.query.window === 'number' && !d.current.cohort?.eligible;
          return (
            <button key={k} onClick={() => open({ kind: 'funnel', id: k })}>
              <span>{funnelNames[k]}</span>
              <span className="rp-track">
                <i style={{ width: (none || !den ? 0 : (100 * (v ?? 0)) / den) + '%' }} />
              </span>
              <b>{none ? '—' : visible(v)}</b>
              <span>{none ? '—' : percent(v, den)}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
function Market({
  d,
  open,
  dimension,
  setDimension,
}: Base & { dimension: MarketDimension; setDimension: (k: MarketDimension) => void }) {
  const list = d.current.markets[dimension],
    prev = d.previous.markets[dimension];
  const head = list[0]?.count;
  return (
    <section className="rp-white rp-market">
      <div className="rp-head">
        <button onClick={() => open({ kind: 'market' })}>
          <Globe2 size={16} />
          市场表现
          <ChevronRight size={14} />
        </button>
        <select
          aria-label="市场维度"
          value={dimension}
          onChange={(e) => setDimension(e.target.value as MarketDimension)}
        >
          {Object.entries(marketDimensions).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <div className="rp-list">
        {list.length === 0 ? (
          <p>{dimension === 'ad' && !d.current.sourceAvailable ? '首询归属待核实' : '暂无有效客户记录'}</p>
        ) : (
          list.slice(0, 4).map((r) => {
            const old = prev.find((p) => p.name === r.name)?.count ?? 0;
            return (
              <button
                key={r.name}
                aria-label={
                  r.name +
                  ' · 有效客户 ' +
                  r.count +
                  ' 位，占比 ' +
                  percent(r.count, d.current.funnel?.qualified ?? 0) +
                  '，较对比期 ' +
                  (d.previous.funnel ? signed(r.count - old) : '不可比')
                }
                title={r.name + ' · 有效客户、占比、较对比期人数增减'}
                onClick={() => open({ kind: 'market', id: r.name })}
              >
                <span title={r.name}>{r.name}</span>
                <i>
                  <i style={{ width: (100 * r.count) / head + '%' }} />
                </i>
                <b>{r.count} 位</b>
                <span>{percent(r.count, d.current.funnel?.qualified ?? 0)}</span>
                <span title="有效客户数较对比期增减">
                  {d.previous.funnel && (dimension !== 'ad' || d.previous.sourceAvailable)
                    ? signed(r.count - old)
                    : '—'}
                </span>
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}
export function Insights({
  d,
  open,
  ai,
  dimension,
  setDimension,
}: Base & { ai: ReportAi; dimension: MarketDimension; setDimension: (k: MarketDimension) => void }) {
  const demand = d.current.demand;
  const { real, main, lines } = reportSummary(d, ai);
  const exclude = [main?.id, ...lines.map((line) => line.id), 'lag', 'review'];
  const ranked = [...new Set([...(real ? ai.insightIds : []), ...d.evidence.map((e) => e.id)])]
    .map((id) => d.evidence.find((e) => e.id === id))
    .filter((e) => e && !exclude.includes(e.id))
    .slice(0, 3);
  return (
    <div className="rp-insights">
      <Market d={d} open={open} dimension={dimension} setDimension={setDimension} />
      <section className="rp-white rp-demand">
        <div className="rp-head">
          <button onClick={() => open({ kind: 'demand' })}>
            <MessagesSquare size={16} />
            需求变化
            <ChevronRight size={14} />
          </button>
          <span>
            {demand
              ? '样本 ' + demand.sample + ' · 覆盖 ' + percent(demand.recognized, demand.sample)
              : '来源缺失'}
          </span>
        </div>
        <div className="rp-list">
          {!demand?.topics.length ? (
            <p>本期暂无可核实的需求主题</p>
          ) : (
            demand.topics.slice(0, 4).map((t) => {
              const prev = d.previous.demand?.topics.find((i) => i.label === t.label);
              const sufficient =
                (d.previous.demand?.sample ?? 0) > 0 &&
                !/暂不可用|同步中断/.test(demand.note + (d.previous.demand?.note ?? ''));
              return (
                <button key={t.label} onClick={() => open({ kind: 'demand', id: t.label })}>
                  <span>{t.label}</span>
                  <b>{t.count} 位</b>
                  <span>
                    {sufficient ? '较上期 ' + signed(t.count - (prev?.count ?? 0)) : '对比样本不足'}
                  </span>
                  <ChevronRight size={13} />
                </button>
              );
            })
          )}
        </div>
      </section>
      <section className="rp-white rp-findings">
        <div className="rp-head">
          <button onClick={() => open({ kind: 'findings' })}>
            <Lightbulb size={16} />
            关键发现
            <ChevronRight size={14} />
          </button>
        </div>
        <div className="rp-list">
          {!ranked.length ? (
            <p>暂无可核实的异常变化</p>
          ) : (
            ranked.map(
              (e) =>
                e && (
                  <button key={e.id} onClick={() => open({ kind: 'facts', id: e.id })}>
                    <i data-kind={e.id} />
                    <span>{e.title}</span>
                    <ChevronRight size={14} />
                  </button>
                ),
            )
          )}
        </div>
      </section>
    </div>
  );
}
