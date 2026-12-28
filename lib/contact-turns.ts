import { groupChannel, groupMessages, ruleReply, type FlowMessage } from './outreach';
import { elapsed, type Calendar } from './crm-policy';
import { fraction, percentile, uncertainty, within } from './analytics-period';

export const modes = {
  inbound: '私信来信',
  first: '首次来信',
  forms: '表单首询',
  comments: '公开评论',
  replies: '客户回复',
  sent: '首次联系',
  followup: '再次触达',
  speed: '我方响应',
  firstwait: '首联等待',
  queue: '现在待回',
  quiet: '沉默 3 天',
  theirs: '等待客户',
  outgoing: '全部发出',
  review: '待核对',
} as const;
export type Mode = keyof typeof modes;
export type Period = { start: Date; end: Date };
export type Platform = 'WHATSAPP' | 'FACEBOOK' | 'INSTAGRAM' | 'MANUAL';
export type ContactMessage = FlowMessage & {
  status: string;
  externalKey?: string | null;
  countsContact: boolean | null;
  countsReply: boolean | null;
  // undefined = pre-ledger history, null = explicitly unanswered.
  answeredBy?: string | null;
  human?: boolean | null;
};
export type ReplyEvidence = {
  quality: string;
  needsHuman: boolean;
  judgedBy: string;
  judgeStatus: string;
  humanEdited: boolean;
};
export type ContactRoom = {
  id: string;
  href: string;
  platform: Platform;
  label: string;
  messages: ContactMessage[];
  unpaired?: boolean;
  gap?: { from: Date; to: Date }[];
};
export type Moment = {
  mode: Mode;
  at: Date;
  href: string;
  platform: Platform;
  label: string;
  channel?: string;
  replyAt?: Date;
  unknownAt?: Date;
  unknown?: string;
  evidence?: string;
  minutes?: number;
  working?: number;
  age?: number;
  workingAge?: number;
  gap?: { from: Date; to: Date }[];
};
type RecordInput = {
  rooms: ContactRoom[];
  reviews: Map<string, ReplyEvidence>;
  manualAt?: Date | null;
  manualHref?: string;
  inquiryAt?: Date | null;
  forms?: { at: Date; platform: Platform; href: string }[];
  comments?: { at: Date; platform: Platform; href: string; label: string }[];
};
export type ContactOptions = {
  skipTiming?: boolean;
  // Optional server-side evidence. Never put message bodies or IDs on report events.
  matchedMessages?: Map<Moment, { sent: ContactMessage; reply?: ContactMessage }>;
  now: Date;
  period: Period;
  groupMinutes: number;
  calendar: Calendar;
  contact: Calendar;
};
export const HOUR = 3600000;

function identify(m: ContactMessage, review?: ReplyEvidence) {
  if (m.human !== undefined)
    return {
      real: m.human,
      why: m.human === true ? '渠道确认真人' : m.human === false ? '已识别自动事件' : '渠道未提供真人依据',
    };
  if (review?.humanEdited || review?.judgedBy === 'HUMAN') {
    if (review.quality === 'INVALID') return { real: false, why: '人工排除' };
    if (['LOW', 'ENGAGED', 'HIGH', 'REJECT'].includes(review.quality)) return { real: true, why: '人工复核' };
  }
  const evidence = ruleReply(m.content, !!m.messageType && m.messageType !== 'TEXT', !!m.content.trim());
  if (evidence.quality === 'INVALID' || review?.quality === 'INVALID') return { real: false, why: '已识别自动答复' };
  if (review?.needsHuman || review?.judgeStatus === 'REVIEW') return { real: null, why: '需人工复核' };
  if (review?.judgeStatus === 'DONE' && ['LOW', 'ENGAGED', 'HIGH', 'REJECT'].includes(review.quality))
    return { real: true, why: review.judgedBy === 'BUTTON' ? '交互按钮记录' : '已复核回复质量' };
  if (['HIGH', 'LOW', 'REJECT'].includes(evidence.quality)) return { real: true, why: '明确采购、礼貌或拒绝信号' };
  return { real: null, why: '未能确认真人回复' };
}
const success = new Set(['SENT', 'DELIVERED', 'READ']);
const excluded = new Set(['FAILED', 'PENDING', 'UNKNOWN', 'QUEUED', 'ENQUEUED', 'DELETED', 'UNSENT']);
const system = new Set(['SYSTEM', 'STATUS', 'RECEIPT', 'REACTION', 'DELETED', 'PROTOCOL', 'UNSUPPORTED']);
function responseTime(start: Date, answer: Date | undefined, now: Date, calendar: Calendar) {
  const minutes = answer ? (+answer - +start) / 60000 : undefined;
  const limit = new Date(Math.min(+now, +start + 8 * 24 * HOUR));
  const reply = answer ? elapsed(start, answer, calendar) : null;
  // Computing years of working days on every historical turn is unnecessary: a completed
  // turn beyond either deadline stays mature. Only unresolved turns need a current age.
  const recent = answer && reply!.working >= 60 ? reply! : elapsed(start, answer ? limit : now, calendar);
  const age = answer && limit < now && recent.working < 60 ? elapsed(start, now, calendar) : recent;
  return { minutes, working: reply?.working, age: (+now - +start) / 60000, workingAge: age.working, replyAt: answer };
}

export function contactTurns(c: RecordInput, opt: ContactOptions) {
  const { period, now } = opt;
  const events: Moment[] = [],
    touches: Moment[] = [];
  const exclusions = { system: 0, duplicate: 0, automation: 0, unknown: 0, unconfirmed: 0 };
  const add = (event: Moment) => {
    if (within(event.at, period) && event.at <= now) events.push(event);
  };
  const firstAt = new Map<Platform, Moment>();
  let latest: Moment | undefined;
  for (const r of c.rooms) {
    const base = { platform: r.platform, href: r.href, label: r.label };
    const source = new Map<string, ContactMessage>();
    const seen = new Set<string>();
    for (const m of r.messages) {
      if (m.sentAt > now) continue;
      const withinRange = within(m.sentAt, period);
      const status = m.status.toUpperCase();
      if (
        excluded.has(status) ||
        system.has(m.messageType.toUpperCase()) ||
        (m.direction === 'OUTBOUND' && !success.has(status))
      ) {
        if (withinRange) exclusions.system++;
        continue;
      }
      const key = m.externalKey || m.id;
      if (seen.has(key)) {
        if (withinRange) exclusions.duplicate++;
        continue;
      }
      seen.add(key);
      source.set(m.id, m);
    }
    const groups = groupMessages([...source.values()], opt.groupMinutes);
    const responseIds = new Map<string, Date>();
    let legacyPending: Date | undefined;
    let pending: Moment | undefined;
    const track = (at: Date, answer?: Date) => {
      if (opt.skipTiming || !within(at, period)) return;
      add({ ...base, mode: 'speed', at, ...responseTime(at, answer, now, opt.calendar) });
    };
    for (const group of groups) {
      const messages = group.messages.map((m) => source.get(m.id)!);
      if (group.direction === 'OUTBOUND') {
        const touch = messages.find((m) => m.countsContact !== false);
        const response = messages.find((m) => m.countsReply !== false);
        const channel = groupChannel(group);
        if (response && legacyPending && response.sentAt > legacyPending) {
          track(legacyPending, response.sentAt);
          legacyPending = undefined;
        }
        if (!touch) {
          if (within(group.at, period)) exclusions.unconfirmed++;
          continue;
        }
        const out: Moment = { ...base, mode: 'outgoing', at: touch.sentAt, channel };
        add(out);
        if (!latest || latest.at < out.at) latest = out;
        const moment: Moment = {
          ...out,
          mode: 'followup',
          gap: r.gap,
          unknown: r.unpaired ? '缺少业务号或会话标识' : undefined,
        };
        touches.push(moment);
        opt.matchedMessages?.set(moment, { sent: touch });
        // One customer's first human reply belongs to at most one touch. With a later
        // reminder in the same room, credit the most recent eligible delivery only.
        pending = moment;
        continue;
      }
      let inbound: Moment | undefined;
      let inboundMessage: ContactMessage | undefined;
      for (const m of messages) {
        const signal = identify(m, c.reviews.get(m.id));
        if (!signal.real) {
          if (within(m.sentAt, period)) exclusions[signal.real === null ? 'unknown' : 'automation']++;
          if (signal.real === null) {
            if (pending && !pending.unknownAt && m.sentAt > pending.at) pending.unknownAt = m.sentAt;
            add({ ...base, mode: 'review', at: m.sentAt, evidence: signal.why });
          }
          continue;
        }
        if (!inbound) {
          inbound = { ...base, mode: 'inbound', at: m.sentAt, evidence: signal.why };
          inboundMessage = m;
        }
        if (m.answeredBy === undefined) {
          legacyPending ??= m.sentAt;
        } else if (!m.answeredBy?.startsWith('ignore:')) {
          const matched = m.answeredBy ? source.get(m.answeredBy) : undefined;
          const answer =
            matched && matched.direction === 'OUTBOUND' && matched.countsReply !== false && matched.sentAt >= m.sentAt
              ? matched
              : undefined;
          const key = answer?.id || '';
          if (!responseIds.has(key)) {
            responseIds.set(key, m.sentAt);
            track(m.sentAt, answer?.sentAt);
          }
        }
      }
      if (!inbound) continue;
      add(inbound);
      if (!latest || latest.at < inbound.at) latest = inbound;
      const first = firstAt.get(r.platform);
      if (!first || first.at > inbound.at) firstAt.set(r.platform, { ...inbound, mode: 'first' });
      if (pending && inbound.at > pending.at && !r.unpaired) {
        pending.replyAt = inbound.at;
        const matched = opt.matchedMessages?.get(pending);
        if (matched) matched.reply = inboundMessage;
        add({ ...inbound, mode: 'replies', channel: pending.channel, minutes: (+inbound.at - +pending.at) / 60000 });
        pending = undefined;
      }
    }
    if (legacyPending) track(legacyPending);
  }
  firstAt.forEach(add);
  const form = c.forms?.filter((m) => m.at <= now).sort((a, b) => +a.at - +b.at)[0];
  if (form) add({ ...form, mode: 'forms', label: '表单首次留资' });
  for (const m of c.comments || []) add({ ...m, mode: 'comments' });
  if (c.manualAt && c.manualAt <= now)
    touches.push({
      mode: 'followup',
      at: c.manualAt,
      platform: 'MANUAL',
      label: '手工确认',
      href: c.manualHref || '',
      unknown: '手工确认未指定会话',
    });
  touches.sort((a, b) => +a.at - +b.at || Number(a.platform === 'MANUAL') - Number(b.platform === 'MANUAL'));
  const first = touches[0];
  if (first) first.mode = 'sent';
  for (const t of touches) add(t);
  if (c.inquiryAt && within(c.inquiryAt, period) && c.inquiryAt <= now && (!first || first.at >= c.inquiryAt)) {
    add({
      mode: 'firstwait',
      at: c.inquiryAt,
      href: first?.href || c.manualHref || '',
      platform: first?.platform || 'MANUAL',
      label: first?.label || '尚未首联',
      ...responseTime(c.inquiryAt, first?.at, now, opt.contact),
    });
  }
  return { events, exclusions, latest, first };
}

export function outcome(t: Moment, hours: number, now: Date) {
  const deadline = +t.at + hours * HOUR;
  if (deadline > +now) return 'watching';
  if (t.unknown || t.gap?.some((g) => +g.from < deadline && +g.to > +t.at)) return 'unknown';
  if (t.replyAt && +t.replyAt <= deadline) return 'hit';
  if (t.unknownAt && +t.unknownAt <= deadline) return 'unknown';
  return 'miss';
}

export function conversion(rows: Moment[], hours: number, now: Date) {
  let hits = 0,
    mature = 0,
    watching = 0,
    unknown = 0;
  for (const row of rows) {
    const status = outcome(row, hours, now);
    if (status === 'watching') watching++;
    else if (status === 'unknown') unknown++;
    else {
      mature++;
      if (status === 'hit') hits++;
    }
  }
  return { ...fraction(hits, mature), watching, unknown, interval: uncertainty(hits, mature) };
}

export function timing(rows: Moment[], working = false) {
  const values: number[] = [];
  let eligible5 = 0,
    eligible60 = 0,
    met5 = 0,
    met60 = 0;
  const waiting: number[] = [];
  for (const row of rows) {
    const time = working ? row.working : row.minutes;
    const age = working ? row.workingAge : row.age;
    if (time !== undefined) values.push(time);
    else if (age !== undefined) waiting.push(age);
    if (age !== undefined && age >= 5) {
      eligible5++;
      if (time !== undefined && time <= 5) met5++;
    }
    if (age !== undefined && age >= 60) {
      eligible60++;
      if (time !== undefined && time <= 60) met60++;
    }
  }
  const histogram = (samples: number[]) =>
    [5, 30, 60, 240, 1440, Infinity].map(
      (max, i, ranges) => samples.filter((n) => n <= max && n > (i ? ranges[i - 1] : -1)).length,
    );
  return {
    completed: values.length,
    pending: waiting.length,
    median: percentile(values, 0.5),
    p90: percentile(values, 0.9),
    longest: waiting.length ? waiting.reduce((a, b) => Math.max(a, b), 0) : null,
    within5: fraction(met5, eligible5),
    within60: fraction(met60, eligible60),
    distribution: histogram(values),
    waiting: histogram(waiting),
  };
}
