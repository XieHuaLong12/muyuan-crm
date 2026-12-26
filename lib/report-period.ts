import { z } from 'zod';
import { formatInTimeZone } from 'date-fns-tz';
import { addDays, dateField } from './analytics-period';
import { dayKey, localDate } from './time';
import { reportRanges, type ReportQuery, type ReportPeriod, type ReportBucket } from './report-contract';

const input = z.object({
  range: z.enum(reportRanges).default('month'),
  startDate: dateField,
  endDate: dateField,
  compare: z.enum(['previous', 'year']).default('previous'),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, '请选择币种')
    .optional(),
  view: z.enum(['actual', 'cohort']).default('actual'),
  window: z
    .union([
      z.literal('latest'),
      z.literal('period'),
      z.coerce.number().pipe(z.union([z.literal(30), z.literal(60), z.literal(90)])),
    ])
    .default('latest'),
});
const invalid = (message: string): never => {
  throw new z.ZodError([{ code: 'custom', message, path: ['range'] }]);
};
const key = (d: Date) => d.toISOString().slice(0, 10);
const count = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
const startMonth = (s: string) => s.slice(0, 7) + '-01';
function shiftMonths(s: string, n: number) {
  const date = new Date(s),
    month = date.getUTCMonth() + n;
  return key(
    new Date(
      Date.UTC(
        date.getUTCFullYear(),
        month,
        Math.min(date.getUTCDate(), new Date(Date.UTC(date.getUTCFullYear(), month + 1, 0)).getUTCDate()),
      ),
    ),
  );
}
type Grain = 'hour' | 'day' | 'week' | 'month';

const wallFormat = "yyyy-MM-dd'T'HH:mm:ss.SSS";
// Calendar arithmetic is done on date labels, then converted back to instants.
// A skipped local time moves forward by the actual gap, as in cohort deadlines.
// A repeated midnight starts at its first occurrence so both hours belong to the day.
function businessTime(target: string, tz: string) {
  const result = localDate(target, tz);
  const actual = formatInTimeZone(result, tz, wallFormat);
  if (actual < target) return new Date(+result + (Date.parse(target + 'Z') - Date.parse(actual + 'Z')));
  if (target.endsWith('T00:00:00.000') && dayKey(new Date(+result - 1), tz) === target.slice(0, 10)) {
    const before = new Date(+result - 86400000);
    const first = new Date(
      +before + (Date.parse(target + 'Z') - Date.parse(formatInTimeZone(before, tz, wallFormat) + 'Z')),
    );
    if (first < result && formatInTimeZone(first, tz, wallFormat) === target) return first;
  }
  return result;
}
const dayStart = (s: string, tz: string) => businessTime(s + 'T00:00:00.000', tz);

function span(startKey: string, endKey: string, end: Date, tz: string, grain: Grain): ReportPeriod {
  const midnight = (s: string) => dayStart(s, tz);
  const start = midnight(startKey),
    buckets: ReportBucket[] = [];
  if (grain === 'hour') {
    // Advance one physical hour inside the business day, keeping both repeated local hours on a DST overlap.
    for (let at = +start; at < +end; at += 3600000) {
      const from = new Date(at),
        label = formatInTimeZone(from, tz, 'HH:mm');
      const duplicate = buckets.find((b) => b.label === label);
      if (duplicate) duplicate.label += ' ' + formatInTimeZone(duplicate.start, tz, 'XXX');
      buckets.push({
        start: from,
        end: new Date(Math.min(at + 3600000, +end)),
        label: duplicate ? label + ' ' + formatInTimeZone(from, tz, 'XXX') : label,
        startKey,
        endKey,
      });
    }
  } else {
    let from = start;
    for (let s = startKey; s <= endKey && from < end;) {
      const next =
        grain === 'day'
          ? addDays(s, 1)
          : grain === 'week'
            ? addDays(s, 7 - ((new Date(s).getUTCDay() + 6) % 7))
            : shiftMonths(startMonth(s), 1);
      const last = next > endKey ? endKey : addDays(next, -1);
      const boundary = midnight(next);
      const to = next > endKey ? end : boundary;
      const label =
        grain === 'month'
          ? s.slice(2, 7).replace('-', '/') + (startMonth(s) !== s || to < boundary ? '*' : '')
          : s.slice(5).replace('-', '/');
      if (from < to) buckets.push({ start: from, end: to, label, startKey: s, endKey: last });
      s = next;
      from = to;
    }
  }
  return { start, end, startKey, endKey, buckets };
}
export function reportCalendar(raw: unknown, timezone: string, currency: string, now = new Date()) {
  const q = input.parse(raw),
    r = q.range;
  const today = dayKey(now, timezone),
    thisMonth = startMonth(today),
    js = new Date(today);
  const monday = addDays(today, -((js.getUTCDay() + 6) % 7));
  let a = today,
    b = today,
    pa = addDays(today, -1),
    pb = pa;
  let current = true,
    clamped = false;
  let title = '今日经营日报';
  const comparable = (months: number) => {
    pa = shiftMonths(a, -months);
    pb = shiftMonths(b, -months);
    clamped = b.slice(-2) !== pb.slice(-2);
  };
  switch (r) {
    case 'today':
      break;
    case 'month':
      a = thisMonth;
      comparable(1);
      title = Number(a.slice(5, 7)) + ' 月经营月报';
      break;
    case 'quarter':
      a = shiftMonths(thisMonth, -(js.getUTCMonth() % 3));
      comparable(3);
      title = '第 ' + (Math.floor(js.getUTCMonth() / 3) + 1) + ' 季度经营报告';
      break;
    case 'year':
      a = today.slice(0, 4) + '-01-01';
      comparable(12);
      title = a.slice(0, 4) + ' 年经营年报';
      break;
    case 'week':
      a = monday;
      pa = addDays(a, -7);
      pb = addDays(today, -7);
      title = '本周经营周报';
      break;
    case 'yesterday':
      a = b = addDays(today, -1);
      pa = pb = addDays(today, -2);
      current = false;
      title = '昨日经营日报';
      break;
    case 'lastWeek':
      a = addDays(monday, -7);
      b = addDays(monday, -1);
      pa = addDays(a, -7);
      pb = addDays(b, -7);
      current = false;
      title = '上周经营周报';
      break;
    case 'lastMonth':
      a = shiftMonths(thisMonth, -1);
      b = addDays(thisMonth, -1);
      pa = shiftMonths(a, -1);
      pb = addDays(a, -1);
      current = false;
      title = Number(a.slice(5, 7)) + ' 月经营月报';
      break;
    case 'rollingYear':
      a = shiftMonths(today, -12);
      b = addDays(today, -1);
      pa = shiftMonths(a, -12);
      pb = addDays(a, -1);
      current = false;
      title = '过去一年经营年报';
      break;
    case 'custom':
      a = q.startDate;
      b = q.endDate;
      if (!a || !b || a > b || b > today) invalid('请按先后顺序选择日期，结束日不能晚于今天');
      if (count(a, b) > 366) invalid('单次最多查看 366 天，可选择过去一年');
      current = b === today;
      if (q.compare === 'year') comparable(12);
      else {
        pb = addDays(a, -1);
        pa = addDays(a, -count(a, b));
      }
      title = a === b ? '单日经营日报' : '自定义经营报告';
      break;
  }
  const days = count(a, b),
    prevDays = count(pa, pb);
  const grain: Grain =
    ['today', 'yesterday'].includes(r) || (r === 'custom' && days === 1)
      ? 'hour'
      : r === 'rollingYear' || r === 'year' || days > 92
        ? 'month'
        : r === 'quarter' || days > 31
          ? 'week'
          : 'day';
  const end = (s: string) => dayStart(addDays(s, 1), timezone);
  const priorClock = current && !clamped ? pb + 'T' + formatInTimeZone(now, timezone, 'HH:mm:ss.SSS') : null;
  const priorEnd = priorClock ? businessTime(priorClock, timezone) : end(pb);
  const period = span(a, b, current ? now : end(b), timezone, grain),
    comparison = span(pa, pb, priorEnd, timezone, grain);
  const query: ReportQuery = {
    range: r,
    ...(r === 'custom' ? { startDate: a, endDate: b } : {}),
    compare: r === 'custom' ? q.compare : 'previous',
    view: q.view,
    currency: q.currency || currency,
    window: q.window,
  };
  const notes: string[] = [];
  if (clamped) notes.push('对比月无对应日，取月末。');
  if (days !== prevDays || clamped) notes.push('本期 ' + days + ' 天，对比期 ' + prevDays + ' 天。');
  if (priorClock && formatInTimeZone(priorEnd, timezone, wallFormat) !== priorClock)
    notes.push(
      '对比日因夏令时跳过该时刻，截止时间顺延至 ' + formatInTimeZone(priorEnd, timezone, 'HH:mm') + '。',
    );
  if (+period.start === +period.end) notes.push('当前周期刚开始，尚无可统计时段。');
  const note = notes.join('');
  return {
    query,
    period,
    comparison,
    title,
    grain,
    today,
    note,
    midnight: end(today).toISOString(),
    current,
    clamped,
  };
}
export type ReportCalendar = ReturnType<typeof reportCalendar>;
