import { z } from 'zod';
import { fraction, percentile, periodFields, uncertainty } from './analytics-period';
import { HOUR } from './contact-turns';

export const socialMetricNames = {
  comments: '有效外部评论',
  visitors: '互动身份',
  unlinked: '未关联访客',
  dm: '私信会话',
  incoming: '私信来信组',
  proactive: '主动来信',
  public: '已公开回复',
  skipped: '无需公开回复',
  invites: '成功私邀',
  mature: '成熟私邀',
  returned: '已核实回流',
  watching: '观察中',
  ambiguous: '无法唯一匹配',
  gap: '覆盖不足',
  replies: '客户回复',
  speed: '我方私信响应',
  customers: '独立客户',
  inquiries: '确认询盘',
  validInquiries: '有效询盘',
  qualified: '有效客户',
  wholesale: '有效批发客户',
  quoted: '正式报价客户',
  orders: '成交订单',
  pendingComment: '待处理评论',
  pendingDm: '待回私信',
} as const;
export type SocialMetric = keyof typeof socialMetricNames;
export const socialGroups = { asset: '账号', platform: '平台', post: '帖子', ad: '可靠广告' } as const;
export type SocialGroup = keyof typeof socialGroups;
const key = z.string().trim().max(191).default('');
export const socialFilters = z.object({
  ...periodFields,
  group: z.enum(['asset', 'platform', 'post', 'ad']).catch('asset'),
  metric: z.enum(Object.keys(socialMetricNames) as [SocialMetric, ...SocialMetric[]]).catch('comments'),
  dimension: key,
  asset: key,
  adId: key,
  post: key,
  country: key,
  product: key,
  brand: key,
  traffic: z.enum(['', 'paid', 'natural', 'unknown']).catch(''),
  platform: z.enum(['', 'INSTAGRAM', 'FACEBOOK']).catch(''),
  clock: z.enum(['company', 'local', 'beijing']).catch('company'),
  heat: z.enum(['comments', 'incoming', 'proactive', 'replies', 'speed', 'public']).catch('comments'),
  slot: z
    .string()
    .regex(/^(?:-1|\d{1,3})$/)
    .or(z.literal(''))
    .catch(''),
  page: z.coerce.number().int().min(1).max(1000000).catch(1),
});
export type SocialFilters = z.infer<typeof socialFilters>;
export type Gap = { from: Date; to: Date };
export type Visibility = { from: Date | null; gaps: Gap[]; active: boolean };
export function coverage(v: Visibility, from: Date, to: Date) {
  if (!v.active || !v.from || v.from >= to || from >= to) return { percent: null, complete: false };
  const blocked = [{ from, to: v.from }, ...v.gaps].filter((g) => g.to > from && g.from < to).sort((a, b) => +a.from - +b.from);
  let covered = 0,
    pointer = +from;
  for (const gap of blocked) {
    covered += Math.max(0, +gap.from - pointer);
    pointer = Math.max(pointer, +gap.to);
  }
  covered += Math.max(0, +to - pointer);
  return { percent: Math.floor((1000 * covered) / (+to - +from)) / 10, complete: covered === +to - +from };
}

type ReplyProof = { thread: string; id: string; asset: string; human: boolean | null; at: Date; replyTo: string | null };
type Invitation = {
  sentAt: Date;
  asset: string;
  externalId: string | null;
  returnMessageId: string | null;
  returnThreadId: string | null;
  returnAt: Date | null;
};
export function classifyInvite(
  invite: Invitation,
  now: Date,
  visibility: Visibility,
  receipt: ReplyProof | undefined,
  ambiguous: boolean,
  used: Set<string>,
) {
  const deadline = new Date(+invite.sentAt + 7 * 24 * HOUR);
  if (deadline > now) return 'watching';
  if (!coverage(visibility, invite.sentAt, deadline).complete) return 'gap';
  if (!invite.externalId) return 'ambiguous';
  if (invite.returnAt && invite.returnAt > deadline) return 'unanswered';
  if (invite.returnThreadId || invite.returnMessageId || invite.returnAt) {
    if (
      !receipt ||
      receipt.asset !== invite.asset ||
      receipt.id !== invite.returnMessageId ||
      receipt.thread !== invite.returnThreadId ||
      !invite.returnAt ||
      +invite.returnAt !== +receipt.at ||
      receipt.at < invite.sentAt ||
      receipt.human !== true ||
      receipt.replyTo !== invite.externalId ||
      used.has(receipt.id)
    )
      return 'ambiguous';
    used.add(receipt.id);
    return 'returned';
  }
  return ambiguous ? 'ambiguous' : 'unanswered';
}

export type Interaction = {
  threadId: string;
  assetId: string;
  assetName: string;
  brand: string;
  platform: string;
  postId: string;
  post: string;
  adId: string;
  ad: string;
  traffic: 'paid' | 'natural' | 'unknown';
  visitorId: string;
  visitorName: string;
  customerId: string;
  customerName: string;
  country: string;
  product: string;
  timezone: string | null;
  basis: string;
  kind: string;
  source: string;
  candidateCount: number;
  href: string;
  externalId: string;
  parentId: string;
};
export type Touch = Interaction & {
  metric: SocialMetric;
  key: string;
  at: Date;
  label: string;
  minutes?: number;
  target?: string;
};
export type MetricSets = Partial<Record<SocialMetric, Map<string, Touch>>>;
export function summarizeSocial(rows: Touch[]) {
  const sets: MetricSets = {};
  for (const event of rows) {
    const group = (sets[event.metric] ??= new Map<string, Touch>());
    const old = group.get(event.key);
    if (!old || event.at < old.at) group.set(event.key, event);
  }
  const count = (key: SocialMetric) => sets[key]?.size || 0;
  const totals = Object.fromEntries((Object.keys(socialMetricNames) as SocialMetric[]).map((k) => [k, count(k)])) as Record<
    SocialMetric,
    number
  >;
  const durations = (metric: SocialMetric) =>
    Array.from(sets[metric]?.values() || []).flatMap((r) => (r.minutes === undefined ? [] : [r.minutes]));
  const speed = (metric: SocialMetric) => {
    const samples = durations(metric);
    return { median: percentile(samples, 0.5), p90: percentile(samples, 0.9), count: samples.length };
  };
  const ages = [...durations('pendingComment'), ...durations('pendingDm')];
  return {
    totals,
    ratio: fraction(totals.returned, totals.mature),
    interval: uncertainty(totals.returned, totals.mature),
    publicTime: speed('public'),
    inviteTime: speed('invites'),
    dmTime: speed('speed'),
    longest: ages.reduce<number | null>((a, b) => (a === null ? b : Math.max(a, b)), null),
  };
}
