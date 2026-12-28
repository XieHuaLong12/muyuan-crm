import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisPeriod } from '../lib/analytics-period';
import type { ContactMessage, ContactOptions, ContactRoom, ReplyEvidence } from '../lib/contact-turns';
import { policyFor } from '../lib/crm-policy';
import { DAY } from '../lib/outreach';
import {
  receipt, replyEvidence, summarizeTemplates, templateEntry, templateFilter, unresolved, watchKeys,
  type Evidence, type TemplateRecord,
} from '../lib/template-analytics';

const start = Date.parse('2026-12-01T01:00:00Z');
const at = (ms: number) => new Date(start + ms);
const policy = policyFor({ crmPolicy: null, timezone: 'Asia/Shanghai', workStartHour: 8, workEndHour: 22 });
const options = (ms = 2 * DAY): ContactOptions => ({
  now: at(ms), period: { start: at(0), end: at(3 * DAY) }, groupMinutes: 10,
  calendar: policy.reply, contact: policy.contact,
});
const send = { id: 't0', sentAt: at(0), status: 'SENT', readAt: null, deliveredAt: null };
const outbound: ContactMessage = {
  ...send, content: 'Hi', direction: 'OUTBOUND', messageType: 'TEMPLATE', templateName: '01_pb_mattress_english',
  senderId: 'jason', bos: true, countsContact: true, countsReply: true,
};
const reply = (ms: number, content = 'Price?', id = 'in'): ContactMessage => ({
  id, sentAt: at(ms), content, direction: 'INBOUND', status: 'RECEIVED', messageType: 'TEXT',
  bos: false, templateName: null, senderId: null, countsContact: null, countsReply: null,
});
const room = (...messages: ContactMessage[]): ContactRoom => ({
  id: 'wa:one', platform: 'WHATSAPP', label: 'WhatsApp', href: '/messages', messages: [outbound, ...messages],
});
const review = (quality: string): Map<string, ReplyEvidence> => new Map([
  ['in', { quality, humanEdited: true, judgedBy: 'HUMAN', judgeStatus: 'DONE', needsHuman: false }],
]);
const row = (e: Evidence, overrides: Partial<TemplateRecord> = {}): TemplateRecord => ({
  ...e, name: '买家', customerId: 'one', grade: 'A', country: 'AU', at: at(0).toISOString(), status: 'SENT',
  delivered: false, read: false, href: '/messages', quoted: false, ordered: false, ...overrides,
});

test('破冰模板 · 首联满 24 小时才纳入分母，提前收到的真人回复保留时间但不抢先计分', () => {
  const early = replyEvidence(send, [room(reply(60_000))], new Map(), options(DAY - 1));
  assert.equal(early.state, 'watching');
  assert.equal(early.replyAt, at(60_000).toISOString());
  const waiting = replyEvidence(send, [room()], new Map(), options(DAY - 1));
  assert.deepEqual(waiting, unresolved('watching'));
  const stats = summarizeTemplates([row(early), row(waiting, { customerId: 'two' })]);
  assert.deepEqual([stats.watching, stats.replied, stats.effective, stats.mature, stats.replyRate], [2, 0, 0, 0, null]);
  assert.deepEqual(replyEvidence(send, [room()], new Map(), options(DAY)), unresolved('miss'));
  assert.deepEqual(replyEvidence(send, [room(reply(DAY))], new Map(), options(DAY)),
    { state: 'hit', replyAt: at(DAY).toISOString(), effective: true });
  assert.deepEqual(replyEvidence(send, [room(reply(DAY + 1))], new Map(), options()), unresolved('miss'));
});

test('破冰模板 · 同一条来信不会同时归给后续外发与首联，不跨会话记功', () => {
  const followup = { ...outbound, ...send, id: 't1', sentAt: at(11 * 60_000) };
  const incoming = reply(15 * 60_000);
  assert.deepEqual(replyEvidence(send, [room(followup, incoming)], new Map(), options()), unresolved('miss'));
  const another = { ...room(), id: 'wa:two', messages: [incoming] };
  assert.deepEqual(replyEvidence(send, [another, room()], new Map(), options()), unresolved('miss'));
  assert.deepEqual(replyEvidence(followup, [room(followup, incoming)], new Map(), options()), unresolved('unknown'));
  assert.deepEqual(replyEvidence(send, [room({ ...followup, status: 'FAILED' }, incoming)], new Map(), options()),
    { state: 'hit', replyAt: incoming.sentAt.toISOString(), effective: true });
});

test('破冰模板 · 自动回复和人工排除不计，之后的真人回复仍有机会计入', () => {
  const auto = reply(1_000, 'Thanks for contacting us. We will reply shortly.', 'auto');
  assert.deepEqual(replyEvidence(send, [room(auto)], new Map(), options()), unresolved('miss'));
  assert.deepEqual(replyEvidence(send, [room(reply(2_000))], review('INVALID'), options()), unresolved('miss'));
  assert.deepEqual(replyEvidence(send, [room(auto, reply(2_000))], new Map(), options()),
    { state: 'hit', replyAt: at(2_000).toISOString(), effective: true });
});

test('破冰模板 · 回应和有效互动分开，人工判定优先，其他时间的回复质量不能串入', () => {
  const rooms = [room(reply(2_000, 'Thanks'))];
  for (const quality of ['HIGH', 'ENGAGED', 'LOW', 'REJECT']) {
    const evidence = replyEvidence(send, rooms, review(quality), options(), { repliedAt: at(2_000), replyQuality: 'HIGH' });
    assert.equal(evidence.state, 'hit');
    assert.equal(evidence.effective, ['HIGH', 'ENGAGED'].includes(quality));
  }
  assert.equal(replyEvidence(send, rooms, new Map(), options(), { repliedAt: at(4_000), replyQuality: 'HIGH' }).effective, false);
  assert.equal(replyEvidence(send, rooms, new Map(), options(), { repliedAt: at(2_000), replyQuality: 'ENGAGED' }).effective, true);
});

test('破冰模板 · 缺少会话、身份未配对、通讯缺口和未核实附件均为不可判定', () => {
  for (const rooms of [
    [],
    [{ ...room(reply(1_000)), unpaired: true }],
    [{ ...room(reply(1_000)), gap: [{ from: at(10), to: at(900) }] }],
    [room({ ...reply(1_000, ''), messageType: 'IMAGE' })],
  ]) assert.deepEqual(replyEvidence(send, rooms, new Map(), options()), unresolved('unknown'));
});

test('破冰模板 · 已读推定送达，送达不推定已读，空分母不显示为零', () => {
  assert.deepEqual(receipt(send), { delivered: false, read: false });
  assert.deepEqual(receipt({ ...send, status: 'READ' }), { delivered: true, read: true });
  assert.deepEqual(receipt({ ...send, deliveredAt: at(1) }), { delivered: true, read: false });
  assert.deepEqual(receipt({ ...send, readAt: at(2) }), { delivered: true, read: true });
  for (const status of ['PENDING', 'ENQUEUED', 'FAILED', 'UNKNOWN']) {
    assert.deepEqual(receipt({ ...send, status, deliveredAt: at(1), readAt: at(2) }), { delivered: false, read: false });
  }
  const s = summarizeTemplates([]);
  assert.deepEqual([s.deliveredRate, s.readRate, s.replyRate, s.effectiveRate, s.medianMinutes], Array(5).fill(null));
});

test('破冰模板 · 仅按已判定首联统计回复率及耗时中位数，失败和排队独立计数', () => {
  const records = [
    ...[12, 98, 3].map((minutes, i) => row({
      state: 'hit', replyAt: at(minutes * 60_000).toISOString(), effective: i !== 1,
    }, { customerId: String(i), delivered: true, read: i === 0, status: i === 0 ? 'READ' : 'DELIVERED', quoted: i <= 1, ordered: !i })),
    row(unresolved('miss'), { customerId: '3' }),
    row(unresolved('watching'), { customerId: '4' }),
    row(unresolved('unknown'), { customerId: '5' }),
    row(unresolved('queued'), { customerId: '6', status: 'ENQUEUED' }),
    row(unresolved('failed'), { customerId: '7', status: 'FAILED', quoted: true }),
  ];
  assert.deepEqual(summarizeTemplates(records), {
    sent: 6, delivered: 3, read: 1, deliveredRate: 50, readRate: 33.3, failed: 1, queued: 1,
    unknown: 1, watching: 1, mature: 4, replied: 3, effective: 2, replyRate: 75, effectiveRate: 50,
    medianMinutes: 12, quoted: 2, ordered: 1,
  });
});

test('破冰模板 · 筛选仅接受有效日期和等级，并按公司时区处理日期边界', () => {
  assert.deepEqual(templateFilter.parse({}), { from: '', to: '', grade: 'ALL', range: '30' });
  assert.equal(templateFilter.safeParse({ from: '2026-02-29' }).success, false);
  assert.equal(templateFilter.safeParse({ grade: 'D' }).success, false);
  assert.equal(templateFilter.safeParse({ range: '45' }).success, false);
  assert.equal(templateFilter.parse({ from: '2026-12-01', to: '2026-12-02' }).range, 'custom');
  const query = templateFilter.parse({ from: '2026-12-01', to: '2026-12-01', grade: 'C', range: 'custom' });
  const period = analysisPeriod(query, 'Asia/Shanghai', at(0));
  assert.equal(period.start.toISOString(), '2026-11-30T16:00:00.000Z');
  assert.equal(+period.end - +period.start, DAY);
  assert.throws(() => analysisPeriod({ ...query, from: '2026-12-02' }, 'Asia/Shanghai', at(0)));
  assert.throws(() => analysisPeriod({ ...query, from: '2025-01-01' }, 'Asia/Shanghai', at(0)));
});

test('破冰模板 · 关注列表校验键名和数量，模板目录拒绝不支持的视频类型', () => {
  const key = 'a'.repeat(64);
  const item = { key, name: '02_pb_mattress_english', type: 'IMAGE', language: 'en', account: '•••• 1234', status: 'APPROVED' };
  assert.equal(templateEntry.safeParse(item).success, true);
  assert.equal(templateEntry.safeParse({ ...item, type: 'VIDEO' }).success, false);
  assert.equal(watchKeys.safeParse([]).success, true);
  assert.equal(watchKeys.safeParse([item.name]).success, false);
  assert.equal(watchKeys.safeParse([key]).success, true);
  assert.equal(watchKeys.safeParse(Array(101).fill(key)).success, false);
});

test('破冰模板 · 自动和真人回复同一秒到达时，以实际归属的消息判断有效性', () => {
  const messages = room(reply(60_000, 'Thanks for contacting us', 'bot'), reply(60_000, 'Price?'));
  const reviews = review('HIGH');
  reviews.set('bot', { humanEdited: true, quality: 'INVALID', judgedBy: 'HUMAN', judgeStatus: 'DONE', needsHuman: false });
  assert.deepEqual(replyEvidence(send, [messages], reviews, options()), {
    state: 'hit', replyAt: at(60_000).toISOString(), effective: true,
  });
});

test('破冰模板 · 同一时刻的多条消息只有实际首发可获回复，同秒其他会话的质量不串入', () => {
  const other = { ...outbound, ...send, id: 't1' };
  const chat = room(other, reply(60_000, 'Thanks'));
  const parallel = { ...room(), id: 'wa:two', messages: [reply(60_000, 'Price?', 'elsewhere')] };
  const touch = { repliedAt: at(60_000), replyQuality: 'HIGH' };
  assert.deepEqual(replyEvidence(other, [chat], new Map(), options()), unresolved('unknown'));
  assert.deepEqual(replyEvidence(send, [chat, parallel], new Map(), options(), touch), {
    state: 'hit', replyAt: at(60_000).toISOString(), effective: false,
  });
  assert.deepEqual(replyEvidence({ ...send, status: 'ENQUEUED' }, [chat], new Map(), options()), unresolved('unknown'));
});

test('破冰模板 · 首发跨日后只取首条真人回复，重复回调、同组附件和未确认外发不抢归属', () => {
  const firstReply = { ...reply(18 * 3_600_000, 'Thanks'), externalKey: 'same-inbound' };
  const chat = room(
    { ...outbound, id: 'document', messageType: 'DOCUMENT', sentAt: at(10 * 60_000) },
    { ...outbound, id: 'waiting', status: 'ENQUEUED', sentAt: at(12 * 60_000) },
    { ...outbound, id: 'invite', countsContact: false, sentAt: at(14 * 60_000) },
    firstReply,
    { ...firstReply, id: 'copy', content: 'Price?', sentAt: at(18 * 3_600_000 + 1) },
    reply(20 * 3_600_000, 'Price?', 'later'),
  );
  const period = analysisPeriod({ range: 'custom', from: '2026-12-01', to: '2026-12-01' }, 'Asia/Shanghai', at(2 * DAY));
  assert.ok(firstReply.sentAt > period.end);
  assert.deepEqual(replyEvidence(send, [chat], new Map(), { ...options(), period }), {
    state: 'hit', replyAt: firstReply.sentAt.toISOString(), effective: false,
  });
});
