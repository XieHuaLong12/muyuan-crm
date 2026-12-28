import { z } from 'zod';
import { periodFields, percentile } from './analytics-period';
import { contactTurns, outcome, type ContactOptions, type ContactRoom, type ReplyEvidence } from './contact-turns';
import { DAY, isEffective, percent, ruleReply } from './outreach';

export const templateFilter = z.object({
  ...periodFields,
  range: z.enum(['7', '30', '90', 'custom']).default('30'),
  grade: z.enum(['ALL', 'A', 'B', 'C']).default('ALL'),
}).superRefine(({ from, to, range }, ctx) => {
  if (!from && !to && range !== 'custom') return;
  if (!from || !to || from > to || Date.parse(to) - Date.parse(from) > 365 * DAY) {
    ctx.addIssue({ code: 'custom', message: '请完整选择起止日期，最多查询 366 天', path: ['from'] });
  }
}).transform(query => query.from && query.to ? { ...query, range: 'custom' as const } : query);
export const watchKeys = z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(100, '最多关注 100 个模板');
export const templateEntry = z.object({
  key: z.string().regex(/^[a-f0-9]{64}$/),
  name: z.string().min(1).max(200),
  type: z.enum(['TEXT', 'IMAGE', 'UNKNOWN']),
  language: z.string().max(20),
  account: z.string().max(24),
  status: z.string().max(40),
});
export type WatchItem = z.infer<typeof templateEntry>;
export type TemplateQuery = z.infer<typeof templateFilter>;
export type Result = 'hit' | 'miss' | 'watching' | 'unknown' | 'failed' | 'queued';
export type Evidence = {
  state: Result;
  replyAt: string | null;
  effective: boolean;
};
export type TemplateRecord = Evidence & {
  name: string;
  customerId: string;
  grade: string;
  country: string;
  at: string;
  status: string;
  delivered: boolean;
  read: boolean;
  href: string;
  quoted: boolean;
  ordered: boolean;
};
type Send = {
  id: string;
  sentAt: Date;
  status: string;
  readAt: Date | null;
  deliveredAt: Date | null;
};
export const confirmed = ['SENT', 'DELIVERED', 'READ'];
export function receipt(m: Send) {
  if (!confirmed.includes(m.status)) return { read: false, delivered: false };
  const read = m.status === 'READ' || !!m.readAt;
  return { read, delivered: read || m.status === 'DELIVERED' || !!m.deliveredAt };
}
export const unresolved = (state: Result): Evidence => ({ state, replyAt: null, effective: false });

// The actual first message identifies the template. A recommendation (or an identical text) never does.
export function replyEvidence(
  send: Send,
  rooms: ContactRoom[],
  reviews: Map<string, ReplyEvidence>,
  opt: ContactOptions,
  touch?: { repliedAt: Date | null; replyQuality: string },
): Evidence {
  if (!confirmed.includes(send.status)) return unresolved('unknown');
  const room = rooms.find(r => r.platform === 'WHATSAPP' && r.messages.some(m => m.id === send.id));
  if (!room || room.unpaired) return unresolved('unknown');
  const matchedMessages: NonNullable<ContactOptions['matchedMessages']> = new Map();
  const first = contactTurns({ rooms: [room], reviews }, { ...opt, skipTiming: true, matchedMessages }).first;
  const matched = first && matchedMessages.get(first);
  if (!first || matched?.sent.id !== send.id || +first.at !== +send.sentAt) return unresolved('unknown');
  const state = outcome(first, 24, opt.now);
  if (!first.replyAt || +first.replyAt - +send.sentAt > DAY || state === 'unknown') return unresolved(state);
  const inbound = matched.reply;
  if (!inbound) return unresolved('unknown');
  const review = reviews.get(inbound.id);
  // A legacy T0 quality was captured across the customer's entire WhatsApp history.
  // A tied timestamp cannot identify the message or room that supplied that quality.
  const uniqueTouch = !review?.quality && touch?.repliedAt && +touch.repliedAt === +inbound.sentAt &&
    !rooms.some(r => r.platform === 'WHATSAPP' && r.messages.some(m =>
      m.id !== inbound.id && m.direction === 'INBOUND' && +m.sentAt === +inbound.sentAt));
  const quality = review?.quality || (uniqueTouch ? touch.replyQuality : '')
    || ruleReply(inbound.content, inbound.messageType !== 'TEXT', !!inbound.content.trim()).quality;
  return { state, replyAt: first.replyAt.toISOString(), effective: isEffective(quality) };
}

// Count first contacts, not message events. The window is complete for everyone in the denominator.
export function summarizeTemplates(records: TemplateRecord[]) {
  const sent = records.filter(r => confirmed.includes(r.status));
  const decided = sent.filter(r => r.state === 'hit' || r.state === 'miss');
  const hits = decided.filter(r => r.state === 'hit');
  const effective = hits.filter(r => r.effective).length;
  const delivered = sent.filter(r => r.delivered).length;
  const read = sent.filter(r => r.read).length;
  return {
    sent: sent.length, delivered, read, deliveredRate: percent(delivered, sent.length), readRate: percent(read, delivered),
    failed: records.filter(r => r.state === 'failed').length,
    queued: records.filter(r => r.state === 'queued').length,
    unknown: sent.filter(r => r.state === 'unknown').length,
    watching: sent.filter(r => r.state === 'watching').length,
    replied: hits.length, effective, mature: decided.length,
    replyRate: percent(hits.length, decided.length), effectiveRate: percent(effective, decided.length),
    medianMinutes: percentile(hits.flatMap(r => r.replyAt ? [(Date.parse(r.replyAt) - Date.parse(r.at)) / 60000] : []), .5),
    quoted: sent.filter(r => r.quoted).length, ordered: sent.filter(r => r.ordered).length,
  };
}
export type TemplateLine = WatchItem & {
  metrics: ReturnType<typeof summarizeTemplates>;
  records: TemplateRecord[];
  truncated: boolean;
};
export type TemplateAnalyticsData = {
  query: TemplateQuery;
  from: string;
  to: string;
  timezone: string;
  asOf: string;
  catalog: WatchItem[];
  syncedAt: string | null;
  canSync: boolean;
  selected: string[];
  lines: TemplateLine[];
  overall: ReturnType<typeof summarizeTemplates>;
};
