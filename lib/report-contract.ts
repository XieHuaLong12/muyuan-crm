export const reportRanges = [
  'month',
  'yesterday',
  'lastWeek',
  'lastMonth',
  'rollingYear',
  'custom',
  'today',
  'week',
  'quarter',
  'year',
] as const;
export type ReportRange = (typeof reportRanges)[number];
export type ReportWindow = 'latest' | 'period' | 30 | 60 | 90;
export type ReportView = 'actual' | 'cohort';
export type ReportQuery = {
  range: ReportRange;
  startDate?: string;
  endDate?: string;
  compare: 'previous' | 'year';
  currency: string;
  view: ReportView;
  window: ReportWindow;
};
export type ReportBucket = { start: Date; end: Date; label: string; startKey: string; endKey: string };
export type ReportPeriod = Omit<ReportBucket, 'label'> & { buckets: ReportBucket[] };
export type ReportGroup =
  | 'highGrade'
  | 'firstContact'
  | 'unassigned'
  | 'overdue'
  | 'promises'
  | 'uncontacted'
  | 'noReply'
  | 'unquoted'
  | 'quotedOpen'
  | 'missingDate'
  | 'marketCountry'
  | 'marketChannel'
  | 'marketProduct';
export type ReportEvidence = {
  id: string;
  title: string;
  text: string;
  reason: string;
  check: string;
  // Ordered on the server. Older evidence receipts have no presentation metadata.
  role?: 'result' | 'issue' | 'context';
  priority?: number;
  question?: string;
  group?: ReportGroup;
  dimension?: 'country' | 'channel' | 'product';
  // Authenticated local rendering only. Excluded from model input and archived rule snapshots.
  localText?: string;
};
export type ReportFacts = {
  id: string;
  dataVersion: string;
  query: ReportQuery;
  label: string;
  currency: string;
  timezone: string;
  asOf: string;
  view: ReportView;
  evidence: ReportEvidence[];
  period: { start: string; end: string };
  comparison: { start: string; end: string };
};
export const rangeLabels: Record<ReportRange, string> = {
  month: '本月至今',
  yesterday: '昨天',
  lastWeek: '上周',
  lastMonth: '上个月',
  rollingYear: '过去一年',
  custom: '自定义',
  today: '今天',
  week: '本周',
  quarter: '本季度',
  year: '本年',
};
export const viewLabels = { actual: '本期实际成交', cohort: '本期获客后续成交' } as const;
export function reportParams(query: ReportQuery) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v != null) params.set(k, String(v));
  return params;
}
