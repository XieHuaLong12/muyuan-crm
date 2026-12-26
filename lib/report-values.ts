import type { ReportQuery } from './report-contract';
import type { ReportSales, ReportPerson } from '@/services/report-sales';
import type { ReportAds } from '@/services/report-ads';

export const metricNames = {
  spend: '广告消耗',
  leads: '新增客户',
  qualified: '有效客户',
  cost: '广告有效获客成本',
  customers: '成交客户',
  amount: '成交额',
};
export const metricIds = Object.keys(metricNames) as Metric[];
export type Metric = keyof typeof metricNames;
export type Reading = Record<Metric, number | null>;
export const moneyMetric = (k: Metric) => k === 'spend' || k === 'cost' || k === 'amount';
export const funnelNames = {
  leads: '新增客户',
  contacted: '已联系',
  replied: '客户已回复',
  qualified: '有效客户',
  quoted: '已报价',
  won: '已成交',
};
export type Stage = keyof typeof funnelNames;
export const marketDimensions = { country: '国家', product: '产品', ad: '广告', channel: '渠道' };
export type MarketDimension = keyof typeof marketDimensions;
export const pivotLabels = { qualified: '有效客户', quoted: '报价客户', won: '成交客户', amount: '成交额' };
export type PivotMetric = keyof typeof pivotLabels;
export const percent = (n: number | null, d: number | null) =>
  n === null || !d ? '—' : ((100 * n) / d).toFixed(1).replace(/\.0$/, '') + '%';
export const visible = (n: number | null | undefined) =>
  n == null ? '—' : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
export function cash(n: number | null | undefined, code: string, compact = false) {
  if (n == null) return '—';
  const unit = code === 'CNY' ? '¥' : code === 'USD' ? '$' : code === 'EUR' ? '€' : code + ' ';
  if (compact && Math.abs(n) >= 1e8) return unit + visible(n / 1e8) + '亿';
  if (compact && Math.abs(n) >= 1e5) return unit + visible(n / 1e4) + '万';
  return unit + visible(n);
}
export const metricValue = (k: Metric, value: number | null, code: string, compact = false) =>
  moneyMetric(k) ? cash(value, code, compact) : visible(value);
export function compareRate(n: number | null, p: number | null) {
  if (n == null || p == null || p <= 0) return null;
  return Math.round(((n - p) / p) * 1000) / 10;
}
export const signed = (n: number) => (n > 0 ? '+' : '') + n;
export const windowLabel = (w: ReportQuery['window']) =>
  w === 'latest' ? '截至最新' : w === 'period' ? '截至期末' : 'D' + w;
export function values(s: ReportSales | null, a: ReportAds | null, q: ReportQuery): Reading {
  const selected = s?.[q.view],
    missing = q.view === 'cohort' && !s?.cohort.eligible;
  return {
    spend: a?.spend ?? null,
    cost: a?.cost ?? null,
    leads: s?.funnel.leads ?? null,
    qualified: s?.funnel.qualified ?? null,
    customers: missing ? null : (selected?.customers ?? null),
    amount: missing ? null : (selected?.amount ?? null),
  };
}
export function sameAge(k: Metric, q: ReportQuery) {
  return !(['amount', 'customers'].includes(k) && q.view === 'cohort' && typeof q.window !== 'number');
}
// The two cohort totals remain visible for audit. Never infer a trend from
// unequal observation windows or fewer than ten mature samples on either side.
type ComparedCohort = { cohort?: { eligible: number } };
export function comparableMetric(
  k: Metric,
  d: { query: ReportQuery; current: ComparedCohort; previous: ComparedCohort },
) {
  if (!sameAge(k, d.query)) return false;
  if (d.query.view !== 'cohort' || (k !== 'customers' && k !== 'amount')) return true;
  return (d.current.cohort?.eligible ?? 0) >= 10 && (d.previous.cohort?.eligible ?? 0) >= 10;
}
export function markets(people: ReportPerson[], key: MarketDimension) {
  const groups = new Map<string, number>();
  for (const p of people) if (p.qualified) groups.set(p[key], (groups.get(p[key]) ?? 0) + 1);
  return [...groups.entries()]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'zh-CN'))
    .map(([name, count]) => ({ name, count }));
}
export function pivotRows(
  people: ReportPerson[],
  dimension: MarketDimension,
  filter: string,
  metric: PivotMetric,
) {
  const cells = new Map<
    string,
    { country: string; product: string; count: number; ids: string[]; value: number | null }
  >();
  for (const p of people) {
    if (filter && p[dimension] !== filter) continue;
    const key = JSON.stringify([p.country, p.product]);
    const cell = cells.get(key) ?? { country: p.country, product: p.product, count: 0, ids: [], value: 0 };
    cell.count++;
    if (metric === 'amount' ? p.won : p[metric]) {
      cell.ids.push(p.id);
      if (metric === 'amount') {
        if (p.amount !== null)
          cell.value = (Math.round((cell.value ?? 0) * 100) + Math.round(p.amount * 100)) / 100;
        else if (cell.ids.length === 1) cell.value = null;
      } else cell.value = (cell.value ?? 0) + 1;
    }
    cells.set(key, cell);
  }
  return [...cells.values()].sort(
    (a, b) => (b.value ?? -1) - (a.value ?? -1) || a.country.localeCompare(b.country, 'zh-CN'),
  );
}
