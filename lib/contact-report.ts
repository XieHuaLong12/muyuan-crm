import { formatInTimeZone } from 'date-fns-tz';
import { z } from 'zod';
import { addDays, periodFields, within } from './analytics-period';
import { weekendDifference } from './analytics';
import { clockIn } from './entry-time';
import { localDate, dayKey } from './time';
import { conversion, timing, outcome, type Moment, type Mode, type Period } from './contact-turns';
import type { BuyerGroup } from './analytics-buyer';

const dayIn = z
  .string()
  .regex(/^[0-6]$/)
  .or(z.literal(''))
  .catch('');
const hourIn = z
  .string()
  .regex(/^(?:[0-9]|1[0-9]|2[0-3])$/)
  .or(z.literal(''))
  .catch('');
const short = z.string().trim().max(191).default('');
export const contactFilters = z.object({
  ...periodFields,
  clock: z.enum(['local', 'company', 'beijing']).catch('company'),
  mode: z
    .enum([
      'inbound',
      'first',
      'forms',
      'comments',
      'replies',
      'sent',
      'followup',
      'speed',
      'firstwait',
      'queue',
      'quiet',
      'theirs',
      'outgoing',
      'review',
    ])
    .catch('inbound'),
  owner: short,
  source: short,
  country: short,
  product: short,
  adId: short,
  grade: z.enum(['', 'A', 'B', 'C', 'D']).catch(''),
  segment: z.enum(['all', 'qualified']).catch('all'),
  buyer: z.enum(['', 'WHOLESALE', 'PERSONAL', 'RETAIL', 'BUSINESS', 'UNKNOWN']).catch(''),
  platform: z.enum(['', 'WHATSAPP', 'FACEBOOK', 'INSTAGRAM', 'MANUAL']).catch(''),
  channel: z.enum(['', 'BOS_TEMPLATE', 'BOS_FREE', 'PHONE']).catch(''),
  window: z.enum(['24', '72']).catch('24'),
  time: z.enum(['natural', 'work']).catch('natural'),
  weekday: dayIn,
  hour: hourIn,
  unknown: z.enum(['', '1']).catch(''),
  state: z.enum(['', 'hit', 'miss', 'unknown', 'watching', 'pending', 'done', 'late']).catch(''),
  page: z.coerce.number().int().min(1).max(1000000).catch(1),
});
export type ContactFilters = z.infer<typeof contactFilters>;
export type ContactPerson = {
  id: string;
  name: string;
  country: string;
  grade: string;
  buyer: BuyerGroup;
  owner: string;
  ownerName: string;
  timezone: string | null;
  basis: 'CITY' | 'CONFIRMED' | 'UNKNOWN';
};
export type Fact = Moment & { person: ContactPerson };
const BJ = 'Asia/Shanghai';
function clockPair(at: Date, zone: string | null) {
  const fmt = 'yyyy-MM-dd HH:mm';
  const beijing = formatInTimeZone(at, BJ, fmt);
  const local = zone ? formatInTimeZone(at, zone, fmt) : null;
  return {
    beijing,
    local,
    difference: local ? Math.round((Date.parse(local.slice(0, 10)) - Date.parse(beijing.slice(0, 10))) / 86400000) : null,
  };
}
export function nextWindow(zone: string, weekday: number, hour: number, now: Date) {
  const today = dayKey(now, zone);
  for (let i = 0; i < 15; i++) {
    const target = addDays(today, i) + 'T' + String(hour).padStart(2, '0') + ':00';
    const at = localDate(target, zone);
    const current = clockIn(at, zone);
    // A missing spring-forward hour has no local occurrence. Never silently move to another hour.
    if (at > now && current.weekday === weekday && current.hour === hour && current.minute === 0) {
      return { ...clockPair(at, zone), end: formatInTimeZone(new Date(+at + 3600000), BJ, 'yyyy-MM-dd HH:mm'), zone };
    }
  }
  return null;
}

type DataBucket = ReturnType<typeof conversion> & { key: number; zones: string[] };
export function trialSlot(buckets: DataBucket[], threshold: number, now: Date, qualified: boolean) {
  const adequate = buckets.filter((v) => v.key >= 0 && v.denominator >= threshold && v.interval && v.unknown === 0);
  if (adequate.length < 2) return { reason: '至少需要两个样本充分、没有未决记录的可比时段。', trial: null };
  if (!qualified) return { reason: '请先限定同一国家或品类，减少不同客群造成的差异。', trial: null };
  adequate.sort((a, b) => b.rate! - a.rate!);
  const first = adequate[0];
  if (adequate.slice(1).some((other) => first.interval![0] <= other.interval![1]))
    return { reason: '成熟样本差异不足，95% 区间仍有重叠，继续观察。', trial: null };
  if (first.zones.length !== 1 || !first.zones[0])
    return { reason: '客户时区未确认或不一致，暂不给出具体的北京时间。', trial: null };
  const slot = nextWindow(first.zones[0], Math.floor(first.key / 24), first.key % 24, now);
  return slot
    ? { reason: '样本存在差异，仅供安排测试，不能证明联系时间影响了结果。', trial: { ...first, slot } }
    : { reason: '无法确认下一个当地时间窗口。', trial: null };
}

export function aggregateContacts(
  facts: Fact[],
  q: ContactFilters,
  period: Period,
  zone: string,
  now: Date,
  threshold: number,
) {
  const live = new Set<Mode>(['quiet', 'queue', 'theirs']);
  const filtered = facts.filter(
    (f) => (!q.platform || q.platform === f.platform) && (!q.channel || !f.channel || q.channel === f.channel),
  );
  const current = filtered.filter((f) => live.has(f.mode) || within(f.at, period));
  const previous = filtered.filter((f) => !live.has(f.mode) && f.at < period.start);
  const total = (mode: Mode) => current.filter((f) => f.mode === mode);
  const distinct = (rows: Fact[]) => new Set(rows.map((r) => r.person.id)).size;
  const rows = total(q.mode),
    hours = Number(q.window),
    work = q.time === 'work';
  const measured = q.mode === 'sent' || q.mode === 'followup';
  const speed = q.mode === 'speed' || q.mode === 'firstwait';
  const byMode = {} as Partial<Record<Mode, { count: number; customers: number; previous: number }>>;
  const names = new Set([...current, ...previous].map((f) => f.mode));
  for (const mode of names) {
    const group = total(mode);
    byMode[mode] = {
      count: group.length,
      customers: distinct(group),
      previous: previous.filter((f) => f.mode === mode).length,
    };
  }

  const buckets = new Map<number, Fact[]>();
  const bucketZone = (r: Fact) => (q.clock === 'company' ? zone : q.clock === 'beijing' ? BJ : r.person.timezone);
  const days = new Map<string, number>();
  const keys = new Map<Fact, number>();
  const addCell = (r: Fact) => {
    const z = bucketZone(r);
    const clock = z ? clockIn(r.at, z) : null;
    const key = clock ? clock.weekday * 24 + clock.hour : -1;
    keys.set(r, key);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(r);
    const day = dayKey(r.at, zone);
    days.set(day, (days.get(day) || 0) + 1);
  };
  rows.forEach(addCell);
  const matrix = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const cells = [...buckets.entries()].map(([key, items]) => {
    if (key >= 0) matrix[Math.floor(key / 24)][key % 24] = items.length;
    const time = timing(items, speed && work);
    return {
      key,
      count: items.length,
      customers: distinct(items),
      median: time.median,
      pending: time.pending,
      ...conversion(items, hours, now),
      zones: [...new Set(items.map((r) => (r.person.timezone ? bucketZone(r) || '' : '')))],
    };
  });
  const comparison = q.mode === 'sent' ? trialSlot(cells, threshold, now, !!(q.country || q.product)) : null;
  const chosen = rows.filter((r) => {
    const key = keys.get(r)!;
    if (q.unknown) return key === -1;
    if (q.weekday !== '' && Math.floor(key / 24) !== Number(q.weekday)) return false;
    if (q.hour !== '' && key % 24 !== Number(q.hour)) return false;
    return true;
  });
  const state = (r: Fact) => {
    if (measured) return outcome(r, hours, now);
    if (speed) return r.minutes === undefined ? 'pending' : 'done';
    if (q.mode === 'queue') return (r.age || 0) >= 120 ? 'late' : 'pending';
    return '';
  };
  const detail = chosen.filter((r) => !q.state || state(r) === q.state);
  detail.sort(
    (a, b) => (q.mode === 'queue' || q.mode === 'quiet' ? 1 : -1) * (+a.at - +b.at) || a.person.id.localeCompare(b.person.id),
  );
  const pages = Math.max(1, Math.ceil(detail.length / 25));
  const page = Math.min(pages, q.page);
  const list = detail.slice((page - 1) * 25, page * 25).map((r) => ({
    ...clockPair(r.at, r.person.timezone),
    person: r.person,
    platform: r.platform,
    label: r.label,
    channel: r.channel,
    time: formatInTimeZone(r.at, zone, 'yyyy-MM-dd HH:mm'),
    href: r.href,
    evidence: r.evidence || r.unknown || '',
    reply: r.replyAt ? formatInTimeZone(r.replyAt, zone, 'yyyy-MM-dd HH:mm') : null,
    minutes: r.minutes,
    working: r.working,
    age: r.age,
    workingAge: r.workingAge,
    status: state(r),
    conversion: measured ? [outcome(r, 24, now), outcome(r, 72, now)] : null,
  }));
  const owner = new Map<string, { id: string; name: string; rows: Fact[] }>();
  for (const r of current) {
    const id = r.person.owner;
    if (!owner.has(id)) owner.set(id, { id, name: r.person.ownerName, rows: [] });
    owner.get(id)!.rows.push(r);
  }
  const owners = [...owner.values()]
    .map((o) => {
      const recipients = o.rows.filter((r) => r.mode === 'inbound'),
        sends = o.rows.filter((r) => r.mode === 'outgoing');
      const speed = timing(
        o.rows.filter((r) => r.mode === 'speed'),
        work,
      );
      return {
        id: o.id,
        name: o.name,
        customers: distinct([...recipients, ...sends]),
        received: recipients.length,
        sent: sends.length,
        waiting: o.rows.filter((r) => r.mode === 'queue').length,
        median: speed.median,
        within5: speed.within5,
      };
    })
    .sort((a, b) => b.received + b.sent - a.received - a.sent);
  const split = total('outgoing').reduce<Record<string, number>>((counts, r) => {
    if (r.channel) counts[r.channel] = (counts[r.channel] || 0) + 1;
    return counts;
  }, {});
  return {
    byMode,
    cells,
    comparison,
    weekend: weekendDifference(matrix),
    trend: [...days].sort(([a], [b]) => a.localeCompare(b)),
    owners,
    split,
    unknown: cells.find((c) => c.key === -1)?.count || 0,
    expired: total('queue').filter((r) => (r.age || 0) >= 120).length,
    selected: {
      count: chosen.length,
      customers: distinct(chosen),
      times: timing(chosen),
      work: timing(chosen, true),
      h24: conversion(chosen, 24, now),
      h72: conversion(chosen, 72, now),
    },
    list,
    page,
    pages,
    total: detail.length,
  };
}
