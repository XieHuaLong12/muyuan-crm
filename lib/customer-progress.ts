import { fraction, percentile } from './analytics-period';
import { OBJECTIONS } from './assistant';

export const observationWindows = [7, 30, 60] as const;
export type ObservationWindow = (typeof observationWindows)[number];
export const milestones = {
  contact: '首联',
  replied: '真人回复',
  verified: '人工核实需求',
  quoted: '已发正式报价',
  sample: '寄出样品',
  ordered: '非取消订单',
} as const;
export type Milestone = keyof typeof milestones;
type Change = { fromStage?: string | null; toStage: string; changedAt: Date };
const DAY = 24 * 3600000;
const MINUTE = 60000;

export function stageProgress(stage: string, changes: Change[], now: Date) {
  const history = changes.filter((e) => e.changedAt <= now).sort((a, b) => +a.changedAt - +b.changedAt);
  const seen = new Set<string>();
  let latest: Change | undefined;
  for (const event of history) {
    if (event.fromStage) seen.add(event.fromStage);
    seen.add(event.toStage);
    if (event.toStage !== event.fromStage) latest = event;
  }
  // A snapshot alone gives no evidence of when this stay began. Re-entry starts a new stay.
  const since = latest?.toStage === stage ? latest.changedAt : null;
  return { seen: [...seen], since: since?.toISOString() || null, minutes: since ? Math.floor((+now - +since) / MINUTE) : null };
}

export function lossEvidence(changes: Change[], lostAt: Date | null, reason: string, manual: unknown, now: Date) {
  const at = changes.filter((e) => e.toStage === 'LOST' || e.toStage === 'INVALID').map((e) => e.changedAt);
  if (lostAt) at.push(lostAt);
  const raw = (manual as { lossReasons?: unknown } | null)?.lossReasons;
  const labels = Array.isArray(raw)
    ? raw.flatMap((value) => (typeof value === 'string' && Object.hasOwn(OBJECTIONS, value) ? [OBJECTIONS[value]] : []))
    : [];
  if (reason.trim()) labels.push(reason.trim().slice(0, 100));
  return { dates: at.filter((t) => t <= now).map(Number), reasons: labels.length ? [...new Set(labels)] : ['未记录原因'] };
}

export type CustomerTimeline = {
  id: string;
  inquiry: number;
  estimated: boolean;
  events: Record<Milestone, number | null>;
  loss: { dates: number[]; reasons: string[] };
};

export function firstEvent(start: Date, now: Date, events: (Date | undefined | null)[]) {
  const times = events.flatMap((t) => (t && t >= start && t <= now ? [+t] : []));
  return times.length ? Math.min(...times) : null;
}

/** One customer per event. A later event never fills an earlier missing milestone. */
export function cohort<T extends CustomerTimeline>(rows: T[], days: ObservationWindow, now: number) {
  const deadline = (c: T) => c.inquiry + days * DAY;
  const estimated = rows.filter((c) => c.estimated);
  const pending = rows.filter((c) => !c.estimated && deadline(c) > now);
  const mature = rows.filter((c) => !c.estimated && deadline(c) <= now);
  const steps = (Object.keys(milestones) as Milestone[]).map((key) => {
    const people = mature.filter((c) => c.events[key] !== null && c.events[key] >= c.inquiry && c.events[key] <= deadline(c));
    const duration = people.map((c) => (c.events[key]! - c.inquiry) / MINUTE);
    return {
      key,
      label: milestones[key],
      people,
      ...fraction(people.length, mature.length),
      median: percentile(duration, 0.5),
    };
  });
  const lost = mature.filter((c) => c.loss.dates.some((at) => at >= c.inquiry && at <= deadline(c)));
  const reasons = new Map<string, T[]>();
  for (const c of lost)
    for (const reason of c.loss.reasons) {
      if (!reasons.has(reason)) reasons.set(reason, []);
      reasons.get(reason)!.push(c);
    }
  return { days, estimated, pending, mature, steps, lost, reasons: [...reasons].sort((a, b) => b[1].length - a[1].length) };
}

export type SpendComparison = {
  id: string;
  currency: string | null;
  verifiedSpend: string | null;
  customers: number;
  qualified: number;
};
/** Conservative diagnostic. Never use incompatible currencies, incomplete periods or tiny groups. */
export function highSpendSignals<T extends SpendComparison>(rows: T[], complete: boolean, min = 20) {
  const signals: { row: T; averageSpend: number; baseline: number; customers: number; campaigns: number }[] = [];
  if (!complete) return signals;
  const eligible = rows.filter(
    (r) =>
      r.id &&
      r.id !== 'UNATTRIBUTED' &&
      r.currency &&
      r.currency !== 'UNKNOWN' &&
      Number(r.verifiedSpend) > 0 &&
      r.customers >= min,
  );
  for (const currency of new Set(eligible.map((r) => r.currency))) {
    const peers = eligible.filter((r) => r.currency === currency);
    if (peers.length < 2) continue;
    const customers = peers.reduce((n, r) => n + r.customers, 0);
    const averageSpend = peers.reduce((n, r) => n + Number(r.verifiedSpend), 0) / peers.length;
    const baseline = peers.reduce((n, r) => n + r.qualified, 0) / customers;
    for (const row of peers) {
      if (Number(row.verifiedSpend) >= averageSpend && row.qualified / row.customers < baseline * 0.5)
        signals.push({ row, averageSpend, baseline, customers, campaigns: peers.length });
    }
  }
  return signals;
}
