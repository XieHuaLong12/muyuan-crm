'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Printer } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button, Table } from '@/components/ui/bos';
import type { Bootstrap } from '@/lib/types';
import { api, ApiError } from '@/lib/client';
import { PinnedCharts } from '@/components/assistant/canvas/pinned-charts';
import { DailyBriefCard } from './DailyBriefCard';
import type { DailyBrief } from '@/services/boss-brief-service';
import type { AdminReport, ReportDetails, ReportSide } from '@/services/admin-report-service';
import type { ReportAi } from '@/services/report-ai';
import type { ReportDeal, ReportPerson, ReportTotals } from '@/services/report-sales';
import { viewLabels, type ReportWindow } from '@/lib/report-contract';
import {
  cash,
  compareRate,
  percent,
  metricNames,
  metricIds,
  metricValue,
  comparableMetric,
  sameAge,
  signed,
  visible,
  funnelNames,
  windowLabel,
  pivotLabels,
  pivotRows,
  marketDimensions,
  type MarketDimension,
  type Stage,
  type PivotMetric,
} from '@/lib/report-values';
import { isNamedMarket } from '@/lib/report-brief';
import { reportLink } from '@/lib/report-links';
import { chartLines, type ChartMode } from './report-charts';
import { adReading, reportTime, reportSummary, type Panel, type SwitchQuery } from './report-controls';

type Detail = ReportDetails['current'];
type Props = {
  d: AdminReport;
  ai: ReportAi;
  saved: (a: ReportAi) => void;
  boot: Bootstrap;
  choice: ChartMode;
  dimension: MarketDimension;
  panel: Panel;
  close: () => void;
  change: SwitchQuery;
  refresh: () => void;
};
const headers = {
  full: '完整经营报告',
  deals: '成交口径与明细',
  cost: '广告消耗与获客成本',
  pinned: '我的图表',
  morning: '今日晨报',
  facts: '数据依据',
  findings: '关键发现',
  table: '趋势数据表',
  market: '国家 × 产品透视',
  demand: '需求变化',
  point: '趋势点明细',
  funnel: '本期获客进展',
  generate: '生成 AI 经营摘要',
};
const personLink = (id: string) => '/customers/' + encodeURIComponent(id);
const label = (d: AdminReport, n: number | null) => cash(n, d.currency);
const link = (href: string, text: string) => (
  <Link href={href} prefetch={false} target="_blank" rel="noreferrer">
    {text}
    <ArrowUpRight size={13} />
  </Link>
);
const sourceName = { new: '本期新客', old: '往期客户', unknown: '首询未知' };
function People({ rows, d }: { rows: ReportPerson[]; d: AdminReport }) {
  const [limit, more] = useState(30);
  return (
    <>
      <h3>相关客户 · {rows.length} 位</h3>
      {rows.slice(0, limit).map((p) => (
        <div key={p.id} className="rp-line">
          {link(personLink(p.id), p.name)}
          <span>
            {p.country} · {p.product}
            <br />
            {p.estimated ? '建档估算' : '首次询盘'} {reportTime(p.inquiryAt, d.timezone, true)}
          </span>
        </div>
      ))}
      {limit < rows.length && <Button onClick={() => more((n) => n + 30)}>加载更多客户</Button>}
    </>
  );
}
function Deals({ d, rows }: { d: AdminReport; rows: ReportDeal[] }) {
  const [limit, more] = useState(30);
  return (
    <>
      <h3>有效成交 · {rows.length} 笔</h3>
      {rows.slice(0, limit).map((row) => (
        <div key={row.id} className="rp-line">
          <div>
            {link(personLink(row.customerId), row.name)}
            <small>
              {sourceName[row.group]} · {row.after ? '期后' : '期内'}{' '}
              {row.inquiryAt ? ' · 首询 ' + reportTime(row.inquiryAt, d.timezone, true) : ''}
            </small>
            {row.adId && <small>锁定归因 · {row.adId}</small>}
          </div>
          <span>
            {row.currency} {visible(row.amount)}
            <small>签单 {reportTime(row.at, d.timezone, true)}</small>
          </span>
        </div>
      ))}
      {limit < rows.length && <Button onClick={() => more((n) => n + 30)}>加载更多成交</Button>}
    </>
  );
}
function totalRow(d: AdminReport, name: string, t: ReportTotals) {
  return (
    <div className="rp-line" key={name}>
      <span>{name}</span>
      <span>
        {t.customers} 位 · {t.count} 笔
      </span>
      <b>{label(d, t.amount)}</b>
    </div>
  );
}
function Breakdown({ d, s }: { d: AdminReport; s: ReportSide }) {
  const a = s.actual,
    c = s.cohort;
  if (!a || !c) return <p>成交数据暂不可用</p>;
  return (
    <>
      <h3>本期实际成交 · 按签单日期</h3>
      {totalRow(d, '全部有效成交', a)}
      {totalRow(d, '本期新客', a.new)}
      {totalRow(d, '往期客户', a.old)}
      {totalRow(d, '首询时间未知', a.unknown)}
      <h3>本期获客后续成交 · 按首次询盘</h3>
      {totalRow(d, '截至期末', c.atEnd)}
      {totalRow(d, '期后增加', c.after)}
      {totalRow(d, '截至最新', c.latest)}
      <p>
        截至{' '}
        {reportTime(
          d.query.window === 'period' ? new Date(+new Date(s.to) - 1).toISOString() : d.asOf,
          d.timezone,
          true,
        )}
        ，该批已观察 {c.minDays}–{c.maxDays} 天。期内、期后人数可重叠。
        {c.estimated ? '缺首询时间 ' + c.estimated + ' 位，已排除。' : ''}
      </p>
      {typeof d.query.window === 'number' && (
        <p>
          {windowLabel(d.query.window)} ·{' '}
          {c.eligible
            ? c.customers +
              ' / ' +
              c.eligible +
              ' 位成交，' +
              percent(c.customers, c.eligible) +
              '，' +
              label(d, c.amount)
            : '尚无成熟样本'}
          ，{c.immature} 位未成熟。{c.eligible < 10 ? '样本较少，不判断趋势。' : ''}
        </p>
      )}
      <h3>各币种独立汇总</h3>
      {[a, c].map((t, i) => (
        <p key={i}>
          {i ? '本期获客 · ' + windowLabel(d.query.window) : '实际成交'}　
          {t.byCurrency.map((row) => row.currency + ' ' + visible(row.amount)).join(' / ') ||
            '无适用成交记录'}
        </p>
      ))}
      <p>
        人数按客户跨币种去重。成交额仅统计所选原币，广告换算汇率不适用于成交额。两种视角可能包含同一笔成交，不能相加，也不能据此直接认定广告贡献。
      </p>
    </>
  );
}
function SpendCell({ s, currency }: { s: ReportSide; currency: string }) {
  const a = s.ads;
  if (a?.spend != null)
    return (
      <>
        {cash(a.spend, currency)}
        {a.fx.length > 0 && <small> 含折算</small>}
      </>
    );
  return (
    <div className="rp-amount">
      {adReading(a)}
      <small>{a?.native.length ? '账户当地已核实小计' : a?.reason.split('、')[0] || '缺少同步记录'}</small>
    </div>
  );
}

function Ledger({ s, currency }: { s: ReportSide; currency: string }) {
  const a = s.ads;
  if (!a) return <p>广告来源暂不可用</p>;
  return (
    <>
      <p>
        匹配广告的有效客户 {visible(a.qualified)} 位，未归因 {visible(a.unattributed)} 位。
        {a.corrected > 0 && '已依据广告记录纠偏 ' + a.corrected + ' 位。'}
        {a.conflicts > 0 && '归属冲突 ' + a.conflicts + ' 位，暂不计算获客成本。'}
      </p>
      {a.reason && <p>{a.reason}</p>}
      {a.accounts.map((row) => (
        <div className="rp-line rp-ledger" key={row.accountId}>
          <div>
            {link(
              reportLink(
                '/analytics/ads/reconcile',
                { startKey: row.from, endKey: row.to },
                { accountId: row.accountId },
              ),
              row.name,
            )}
            <small>
              {row.accountId} · {row.timezone || '时区待核实'} · {row.currency || '币种待核实'} ·{' '}
              {row.connection}
            </small>
            <small>
              当地已核实 {row.confirmed}/{row.expected} 天{row.through && ' · 最后核实日 ' + row.through}
            </small>
            {row.required && <small>对齐报表需当地 {row.required}</small>}
            <small>{row.reason || '覆盖完整'}</small>
          </div>
          <div>
            <strong>{row.amount === null ? '待核实' : row.currency + ' ' + visible(row.amount)}</strong>
            <small>当地原币小计</small>
            {row.currency !== currency && row.converted != null && (
              <small>
                折合 {currency} {visible(row.converted)}
              </small>
            )}
            {row.retained != null && (
              <small>
                另保留上次值 {row.currency} {visible(row.retained)}
              </small>
            )}
            {row.aligned !== null && (
              <small>
                报表时段 {currency} {visible(row.aligned)}
              </small>
            )}
          </div>
        </div>
      ))}
      {a.fx.map((r) => (
        <p key={r.from + r.to + r.date}>
          1 {r.from} = {r.rate} {r.to}　{r.date} 生效 · {r.source}
        </p>
      ))}
      <p>{a.scope}</p>
    </>
  );
}

function Full({ d, ai }: { d: AdminReport; ai: ReportAi }) {
  const f = d.current.funnel;
  const { real, main, lines } = reportSummary(d, ai);
  return (
    <article className="rp-print">
      <Button className="rp-no-print" onClick={() => window.print()}>
        <Printer size={15} />
        打印报告
      </Button>
      <h3>{real ? 'AI 经营简报' : '经营简报 · 数据摘要'}</h3>
      <strong>{main?.title}</strong>
      <p>
        摘要生成于 {reportTime(ai.generatedAt ?? d.asOf, d.timezone, true)} · {ai.reason || '已核对报告依据'}
      </p>
      {lines.map((e) => (
        <p key={e.label}>
          <b>{e.label}</b>　{e.text}
        </p>
      ))}
      <h3>经营结果 · 报表币种 {d.currency}</h3>
      <Table caption="经营结果" headings={['指标', '本期', '对比期', '变化']}>
        {metricIds.map((k) => {
          const n = d.current.values[k],
            b = d.previous.values[k];
          const can = sameAge(k, d.query),
            diff = comparableMetric(k, d) ? compareRate(n, b) : null;
          const reading = (side: ReportSide) =>
            k === 'spend' ? (
              <SpendCell s={side} currency={d.currency} />
            ) : k === 'cost' && side.values.cost == null ? (
              '暂不可算'
            ) : (
              metricValue(k, side.values[k], d.currency)
            );
          return (
            <tr key={k}>
              <td>{metricNames[k]}</td>
              <td>{reading(d.current)}</td>
              <td>{can ? reading(d.previous) : '观察期不同'}</td>
              <td>{diff == null ? '—' : signed(diff) + '%'}</td>
            </tr>
          );
        })}
      </Table>
      <h3>获客质量与进展</h3>
      {f && (
        <p>
          {(Object.keys(funnelNames) as Stage[])
            .map(
              (k) =>
                funnelNames[k] +
                ' ' +
                (k === 'won' && typeof d.query.window === 'number' && !d.current.cohort?.eligible
                  ? '暂无成熟样本'
                  : visible(f[k]) + ' 位'),
            )
            .join('，')}
          。有效率 {percent(f.qualified, f.leads)}，资格按当前状态核对。各节点独立取证。
        </p>
      )}
      <h3>广告消耗与归属</h3>
      <Ledger s={d.current} currency={d.currency} />
      {!!d.previous.ads?.fx.length && (
        <p>
          对比期汇率　
          {d.previous.ads.fx
            .map((r) => '1 ' + r.from + ' = ' + r.rate + ' ' + r.to + ' · ' + r.date + ' ' + r.source)
            .join(' / ')}
        </p>
      )}
      <Breakdown d={d} s={d.current} />
      {typeof d.query.window === 'number' && (
        <p>
          对比期同龄样本 {visible(d.previous.cohort?.eligible)} 位，未成熟{' '}
          {visible(d.previous.cohort?.immature)} 位。
        </p>
      )}
      <h3>市场与需求</h3>
      <p>
        有效客户最多的市场　
        {d.current.markets.country
          .filter(isNamedMarket)
          .slice(0, 5)
          .map((r) => r.name + ' ' + r.count + ' 位')
          .join('，') || '暂无已知国家记录'}
      </p>
      <p>
        客户需求　
        {d.current.demand?.topics.map((t) => t.label + ' ' + t.count + ' 位').join('，') ||
          '暂无可核实的主题'}
        。{d.current.demand?.note}
      </p>
      <h3>风险与机会</h3>
      {d.evidence.map((e) => (
        <p key={e.id}>
          <b>{e.title}</b>　{e.localText ?? e.text} {e.reason} {e.check}
        </p>
      ))}
      <h3>证据与数据限制</h3>
      <p>
        本期与对比期的客户采用首次询盘时间，缺失时以建档时间标注估算。有效成交排除关联取消订单。日汇总不能还原分时消耗。
      </p>
      {['本期', '对比期'].map((title, i) => (
        <p key={title}>
          {title}　{(i ? d.previous : d.current).warnings.join(' / ') || '未发现额外覆盖缺口'}
        </p>
      ))}
      <p>
        报告依据编号　{d.id.slice(0, 16)} · {d.evidence.map((e) => e.id).join(' / ')}
      </p>
    </article>
  );
}
function Pivot({
  d,
  details,
  dimension,
  selected,
}: {
  d: AdminReport;
  details: Detail;
  dimension: MarketDimension;
  selected: string;
}) {
  const [metric, setMetric] = useState<PivotMetric>('qualified');
  const [filter, setFilter] = useState(selected),
    [cell, selectCell] = useState<string[]>();
  const results = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (cell) results.current?.focus();
  }, [cell]);
  const rows = pivotRows(details.people, dimension, filter, metric);
  const unobserved =
    (metric === 'won' || metric === 'amount') &&
    typeof d.query.window === 'number' &&
    !d.current.cohort?.eligible;
  return (
    <>
      <p>
        按所选期获客群体和{windowLabel(d.query.window)}
        统计。每个客户只取一个首询来源和当前主产品，未填单列。排名同数按名称排序，金额不与按签单日统计的总额对账。
      </p>
      <div className="rp-tabs">
        <select
          aria-label="筛选市场"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            selectCell(undefined);
          }}
        >
          <option value="">全部{marketDimensions[dimension]}</option>
          {filter && !d.current.markets[dimension].some((r) => r.name === filter) && (
            <option>{filter}</option>
          )}
          {d.current.markets[dimension].map((row) => (
            <option key={row.name}>{row.name}</option>
          ))}
        </select>
        {(Object.keys(pivotLabels) as PivotMetric[]).map((k) => (
          <button
            key={k}
            aria-pressed={k === metric}
            onClick={() => {
              setMetric(k);
              selectCell(undefined);
            }}
          >
            {pivotLabels[k]}
          </button>
        ))}
      </div>
      {metric === 'quoted' && d.current.funnel?.quoted == null ? (
        <p>报价证据不可用</p>
      ) : unobserved ? (
        <p>尚无成熟样本</p>
      ) : (
        <>
          <div className="rp-line">
            <b>国家</b>
            <b>产品</b>
            <b>{pivotLabels[metric]}</b>
          </div>
          {rows.map((row) => (
            <button
              className="rp-line"
              key={JSON.stringify([row.country, row.product])}
              onClick={() => selectCell(row.ids)}
              aria-pressed={cell?.length !== undefined && cell.join() === row.ids.join()}
            >
              <span>{row.country}</span>
              <span>{row.product}</span>
              <b>{metric === 'amount' ? cash(row.value, d.currency) : visible(row.value) + ' 位'} ↗</b>
            </button>
          ))}
          {!rows.length && <p>此筛选下暂无对应记录。</p>}
          {cell && (
            <div ref={results} tabIndex={-1}>
              <People d={d} rows={details.people.filter((p) => cell.includes(p.id))} />
            </div>
          )}
        </>
      )}
    </>
  );
}
function Cost({ d, s, detail }: { d: AdminReport; s: ReportSide; detail: Detail }) {
  const a = s.ads;
  if (!a) return <p>广告来源暂不可用</p>;
  return (
    <>
      <h3>确认消耗 ÷ 广告归属有效客户</h3>
      {a.cost !== null ? (
        <strong>
          {label(d, a.spend)} ÷ {visible(a.qualified)} 位 = {label(d, a.cost)}
        </strong>
      ) : (
        <div>
          广告消耗 <SpendCell s={s} currency={d.currency} />
          　获客成本暂不可算
        </div>
      )}
      <Ledger s={s} currency={d.currency} />
      {link(reportLink('/analytics/ads/reconcile', s), '逐日核对消耗与同步缺口')}　
      {link(reportLink('/analytics/ads', s), '查看同期广告分析')}
      <h3>核对广告有效客户</h3>
      {detail.ads.map((row) => (
        <div className="rp-line" key={row.id}>
          {link(personLink(row.id), detail.people.find((p) => p.id === row.id)?.name || '查看客户')}
          {link(row.href, '广告 ' + row.adId)}
        </div>
      ))}
    </>
  );
}
function Demand({ s, detail, filter }: { s: ReportSide; detail: Detail; filter?: string }) {
  const [limit, more] = useState(30);
  const r = s.demand;
  if (!r) return <p>需求数据暂不可用</p>;
  return (
    <>
      <p>
        客户 {r.sample} 位，识别到主题 {r.recognized} 位，覆盖率 {percent(r.recognized, r.sample)}。未绑定访客{' '}
        {r.visitors} 位单列。{r.note}
      </p>
      {detail.topics
        .filter((t) => !filter || t.label === filter)
        .map((t) => (
          <div key={t.label}>
            <h3>
              {t.label} · {t.count} 位客户，{t.visitors} 位访客
            </h3>
            <div className="rp-tabs">
              {t.links.slice(0, limit).map((l, i) => (
                <span key={i}>{link(l.href, l.label + ' ' + (i + 1))}</span>
              ))}
            </div>
            {limit < t.links.length && <Button onClick={() => more((n) => n + 30)}>加载更多证据</Button>}
          </div>
        ))}
      {!detail.topics.some((t) => !filter || t.label === filter) && <p>该时段无此主题的可核实记录</p>}
    </>
  );
}
function SeriesTable({ d, choice }: { d: AdminReport; choice: ChartMode }) {
  const { rows, key, pair, compare } = chartLines(d, choice);
  return (
    <>
      <p>
        {d.view === 'cohort' && ['customers', 'amount'].includes(key)
          ? '按获客日归组，' + windowLabel(d.query.window) + '。'
          : ''}{' '}
        {d.grain === 'hour' ? '按当地小时统计，日汇总不拆分。' : '日期含首尾，* 为月内部分区间。'}
      </p>
      <Table
        caption="趋势数据"
        headings={['日期', metricNames[key], pair ? '有效客户' : '对比日期', pair ? '有效率' : '对比值']}
      >
        {rows.map(({ a, b, v, u }, i) => (
          <tr key={i}>
            <td>
              {a?.startKey} {d.grain === 'hour' ? a?.label : a?.endKey !== a?.startKey ? a?.endKey : ''}
            </td>
            <td>
              {metricValue(key, v, d.currency)}
              {key === 'cost' && (
                <small>
                  {visible(a?.values.spend)} ÷ {visible(a?.denominator)}
                </small>
              )}
            </td>
            <td>{pair ? visible(u) : compare ? b?.startKey : '—'}</td>
            <td>{pair ? percent(u, v) : metricValue(key, u, d.currency)}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}
function Evidence({ d, detail, id, all }: { d: AdminReport; detail: Detail; id?: string; all: boolean }) {
  const group = !all && d.evidence.find((e) => e.id === id)?.group;
  const ids = group ? detail.operations[group] : null;
  const matched = new Set(ids ?? []);
  return (
    <>
      {d.evidence
        .filter((e) => all || e.id === id)
        .map((e) => (
          <section key={e.id}>
            <h3>{e.title}</h3>
            <p>数据依据　{e.localText ?? e.text}</p>
            <p>可能原因　{e.reason}</p>
            <p>验证建议　{e.check}</p>
            {e.id === 'needs'
              ? link(reportLink('/command-center/messages', d.current), '核对同期消息与时段')
              : ['ads', 'coverage', 'attribution'].includes(e.id)
                ? link(reportLink('/analytics/ads', d.current), '核对同期广告')
                : link(reportLink('/command-center/customers', d.current), '核对同期客户分析')}
          </section>
        ))}
      {!all && (id === 'sales' || id === 'lag') && (
        <>
          <Breakdown s={d.current} d={d} />
          <Deals
            d={d}
            rows={detail.deals.filter(
              (t) => t[id === 'lag' ? (d.view === 'actual' ? 'cohort' : 'actual') : d.view],
            )}
          />
        </>
      )}
      {!all && ['ads', 'coverage', 'attribution'].includes(id ?? '') && (
        <Cost d={d} s={d.current} detail={detail} />
      )}
      {!all && id === 'needs' && <Demand s={d.current} detail={detail} />}
      {group &&
        (ids ? (
          <People d={d} rows={detail.people.filter((p) => matched.has(p.id))} />
        ) : (
          <p>客户明细暂不可用</p>
        ))}
      {!all && !group && ['quality', 'change', 'quotes'].includes(id ?? '') && (
        <People
          d={d}
          rows={detail.people.filter((p) => id === 'quality' || (id === 'quotes' ? p.quoted : p.qualified))}
        />
      )}
    </>
  );
}

function Drill({
  d,
  details,
  panel,
  dimension,
  choice,
  change,
}: Pick<Props, 'd' | 'panel' | 'dimension' | 'choice' | 'change'> & { details: ReportDetails }) {
  const [side, switchSide] = useState<'current' | 'previous'>('current');
  const [stage, setStage] = useState<Stage>((panel.id as Stage) || 'leads');
  const s = d[side],
    detail = details[side],
    current = side === 'current';
  const node = s.funnel?.[stage];
  const at = panel.index == null ? undefined : s.trend[panel.index];
  const within = (v: string) => !!at && v >= at.from && v < at.to;
  const rows = detail.people.filter((p) => within(p.inquiryAt) && (choice !== 'qualified' || p.qualified));
  const ids = new Set(rows.map((p) => p.id));
  const deals = detail.deals.filter((t) =>
    d.view === 'actual' ? t.actual && within(t.at) : t.cohort && ids.has(t.customerId),
  );
  const key = choice === 'pair' ? 'leads' : choice;
  const noWindow =
    d.view === 'cohort' && typeof d.query.window !== 'number' && ['deals', 'point'].includes(panel.kind);
  return (
    <>
      {['deals', 'funnel', 'point', 'cost', 'demand', 'market'].includes(panel.kind) && (
        <div className="rp-tabs">
          {(['current', 'previous'] as const).map((id) => (
            <button key={id} onClick={() => switchSide(id)} aria-pressed={side === id}>
              {id === 'current' ? '本期' : '对比期'} · {d[id].startKey}
            </button>
          ))}
        </div>
      )}
      {!current && noWindow && <p>观察时间不同，仅供单独核对，不计算涨跌。</p>}
      <div key={side}>
        {panel.kind === 'point' &&
          (at ? (
            <>
              <h3>
                {reportTime(at.from, d.timezone, true)} 至 {reportTime(at.to, d.timezone, true)} 之前
              </h3>
              <p>
                {metricNames[key]} {metricValue(key, at.values[key], d.currency)}
                {choice === 'pair' ? '，有效客户 ' + visible(at.values.qualified) + ' 位' : ''}
              </p>
              {choice === 'customers' || choice === 'amount' ? (
                <>
                  <p>
                    {d.view === 'actual'
                      ? '按成交日统计'
                      : '按首次获客日归组 · ' + windowLabel(d.query.window)}
                  </p>
                  <Deals d={d} rows={deals} />
                </>
              ) : choice === 'cost' || choice === 'spend' ? (
                <>
                  <p>
                    确认消耗 {label(d, at.values.spend)}，广告归属有效人数 {visible(at.denominator)}。
                    {at.reason}
                  </p>
                  {link(reportLink('/analytics/ads', at), '查看该时段的广告日账')}
                  {at.denominator != null && (
                    <People rows={rows.filter((p) => detail.ads.some((a) => a.id === p.id))} d={d} />
                  )}
                </>
              ) : (
                <People d={d} rows={rows} />
              )}
            </>
          ) : (
            <p>本期没有对应时间桶。</p>
          ))}
        {panel.kind === 'deals' && (
          <>
            <div className="rp-tabs">
              {(['latest', 'period', 30, 60, 90] as ReportWindow[]).map((value) => (
                <button
                  key={value}
                  aria-pressed={d.query.window === value && d.view === 'cohort'}
                  onClick={() => change({ view: 'cohort', window: value })}
                >
                  {windowLabel(value)}
                </button>
              ))}
            </div>
            <Breakdown d={d} s={s} />
            <h3>当前视角 · {viewLabels[d.view]}</h3>
            <Deals d={d} rows={detail.deals.filter((t) => t[d.view])} />
          </>
        )}
        {panel.kind === 'funnel' && (
          <>
            <p>
              同批首次获客，资格为当前状态。客户主动来信不等于联系后回复，订单不推断已报价。等龄成交以成熟客户为基数，其他节点以全部新增为基数，不推断流失。
            </p>
            <div className="rp-tabs">
              {(Object.keys(funnelNames) as Stage[]).map((k) => (
                <button key={k} aria-pressed={k === stage} onClick={() => setStage(k)}>
                  {funnelNames[k]}{' '}
                  {k === 'won' && typeof d.query.window === 'number' && !s.cohort?.eligible
                    ? '—'
                    : visible(s.funnel?.[k])}
                </button>
              ))}
            </div>
            {stage === 'won' && typeof d.query.window === 'number' && (
              <p>
                仅成熟客户计入等龄成交。
                {s.cohort?.eligible
                  ? visible(node) +
                    ' / ' +
                    s.cohort.eligible +
                    ' 位，' +
                    percent(node ?? null, s.cohort.eligible)
                  : '暂无成熟样本'}
                ，另有 {s.cohort?.immature} 位未成熟。
              </p>
            )}
            {link(reportLink('/command-center/customers', s), '查看客户分析')}
            {node == null ? (
              <p>暂无可核实的来源</p>
            ) : (
              <People d={d} rows={detail.people.filter((p) => stage === 'leads' || p[stage])} />
            )}
          </>
        )}
        {panel.kind === 'market' && (
          <Pivot d={{ ...d, current: s }} dimension={dimension} details={detail} selected={panel.id || ''} />
        )}
        {panel.kind === 'cost' && <Cost d={d} s={s} detail={detail} />}
        {panel.kind === 'demand' && <Demand s={s} detail={detail} filter={panel.id} />}
        {(panel.kind === 'facts' || panel.kind === 'findings') && (
          <Evidence d={d} detail={detail} id={panel.id} all={panel.kind === 'findings'} />
        )}
      </div>
    </>
  );
}
export function ReportDrawer(props: Props) {
  const { d, ai, boot, panel, close, saved, refresh, choice } = props;
  const { kind } = panel;
  const [detail, set] = useState<ReportDetails>(),
    [brief, morning] = useState<DailyBrief>();
  const [error, fail] = useState(''),
    [pending, wait] = useState(false);
  const disabled = kind === 'facts' && panel.id === 'assistant';
  const needs = !['pinned', 'full', 'table', 'generate'].includes(kind) && !disabled;
  useEffect(() => {
    if (!needs) return;
    let active = true;
    const read = async () => {
      try {
        if (kind === 'morning') {
          const result = await api<DailyBrief>('bos/report/morning');
          if (active) morning(result);
        } else {
          const result = await api<ReportDetails>('bos/report', 'POST', { reportId: d.id, query: d.query });
          if (active && result.reportId === d.id) set(result);
        }
      } catch (e) {
        if (!active) return;
        if (e instanceof ApiError && e.status === 403) {
          location.replace('/');
          return;
        }
        fail(e instanceof Error ? e.message : '明细获取失败');
      }
    };
    void read();
    return () => {
      active = false;
    };
  }, [d.id, d.query, kind, needs]);
  const generate = async () => {
    if (!ai.canGenerate || pending) return;
    wait(true);
    try {
      const answer = await api<ReportAi>('bos/report/generate', 'POST', { reportId: d.id, query: d.query });
      if (answer.reportId === d.id) {
        saved(answer);
        close();
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : '生成失败，已保留数据摘要');
    } finally {
      wait(false);
    }
  };
  return (
    <Dialog
      open
      title={headers[kind]}
      onClose={close}
      className={'rp-drawer' + (kind === 'full' ? ' rp-full' : '')}
    >
      <div className="rp-doc">
        {kind !== 'morning' && kind !== 'pinned' && (
          <header>
            <h2>
              {d.label} · {viewLabels[d.view]}
            </h2>
            <p>
              本期　{d.period.start} 至 {d.period.end}
              <br />
              对比　{d.comparison.start} 至 {d.comparison.end}
              <br />
              {d.timezone} · {d.currency} · 数据截至 {reportTime(d.asOf, d.timezone, true)}
            </p>
            {d.note && <p>{d.note}</p>}
          </header>
        )}
        {error ? (
          <div role="alert">
            <p>{error}</p>
            <Button
              onClick={() => {
                close();
                refresh();
              }}
            >
              刷新报告
            </Button>
          </div>
        ) : (
          <>
            {kind === 'full' && <Full d={d} ai={ai} />}
            {kind === 'table' && <SeriesTable choice={choice} d={d} />}
            {kind === 'morning' && brief && (
              <>
                <p>独立的今日晨报，沿用原定时任务，不随报告周期切换。</p>
                <DailyBriefCard brief={brief} />
              </>
            )}
            {kind === 'pinned' &&
              (boot.assistant?.enabled && boot.assistant.canvas ? (
                <PinnedCharts empty="还没有收藏的图表。可在智能助手画布中固定图表。" />
              ) : (
                <p>当前工作空间未启用助手画布。</p>
              ))}
            {disabled && <p>当前工作空间未启用智能助手。请在管理员配置中核对助手开关及场景权限。</p>}
            {kind === 'generate' && (
              <>
                <p>
                  将发送当前报告的汇总依据，由已配置的晨报模型选择重点。可能消耗模型预算，已生成的同版本会直接复用。
                </p>
                <Button variant="primary" disabled={pending || !ai.canGenerate} onClick={generate}>
                  {pending ? '生成中…' : '确认生成'}
                </Button>
              </>
            )}
            {needs && !detail && !brief && <p role="status">正在核对报告依据…</p>}
            {detail && <Drill {...props} details={detail} />}
          </>
        )}
      </div>
    </Dialog>
  );
}
