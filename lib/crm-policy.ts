import { z } from 'zod';
import { dayKey, localDate } from './time';

export const sendKinds = ['manual', 'quick', 'draft', 'welcome', 'offline', 'icebreaker', 'autoAnswer'] as const;
export type SendKind = (typeof sendKinds)[number];
export const kinds: Record<SendKind, string> = {
  manual: '人工发送',
  quick: '快捷话术',
  draft: '人工确认 AI 草稿',
  welcome: '欢迎语',
  offline: '非工作提示',
  icebreaker: '自动破冰',
  autoAnswer: 'AI 自动答疑',
};
export const validZone = (v: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return !!v;
  } catch {
    return false;
  }
};
const minute = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const numberOf = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
const calendar = z
  .object({
    zone: z.string().max(80).refine(validZone, '时区无效'),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    periods: z
      .array(z.tuple([minute, minute]))
      .min(1)
      .max(8),
    levels: z.array(z.number().int().min(1).max(525600)).min(1).max(5),
  })
  .superRefine((v, ctx) => {
    const slots = new Set<number>();
    if (v.levels.some((m, i) => i > 0 && v.levels[i - 1] >= m))
      ctx.addIssue({ code: 'custom', message: '预警阈值须递增' });
    for (const d of v.days)
      for (const [a, b] of v.periods) {
        const start = numberOf(a),
          end = numberOf(b);
        if (start === end) {
          ctx.addIssue({ code: 'custom', message: '起止时间不能相同' });
          return;
        }
        for (let m = start; m < (end > start ? end : end + 1440); m++) {
          const k = (d * 1440 + m) % 10080;
          if (slots.has(k)) {
            ctx.addIssue({ code: 'custom', message: '工作时段重叠' });
            return;
          }
          slots.add(k);
        }
      }
  });
export const crmPolicy = z.object({
  contact: calendar,
  reply: calendar,
  messages: z
    .record(z.enum(sendKinds), z.object({ contact: z.boolean(), reply: z.boolean() }))
    .refine((v) => sendKinds.every((k) => !!v[k]), '请选择所有类型的判定方式'),
});
export type Policy = z.infer<typeof crmPolicy>;
export type Calendar = z.infer<typeof calendar>;
export function policyFor(s: {
  crmPolicy: unknown;
  timezone: string;
  workStartHour: number;
  workEndHour: number;
}): Policy {
  const raw = crmPolicy.safeParse(s.crmPolicy);
  if (raw.success) return raw.data;
  const hh = (n: number) => String(n % 24).padStart(2, '0') + ':00';
  const contact: Calendar = {
    days: [1, 2, 3, 4, 5],
    zone: s.timezone,
    periods: [[hh(s.workStartHour), hh(s.workEndHour)]],
    levels: [30, 60],
  };
  return {
    contact,
    reply: { ...contact, levels: [15, 30] },
    messages: Object.fromEntries(sendKinds.map((k, i) => [k, { contact: i < 3, reply: i < 3 }])),
  };
}
const cache = new Map<string, number>();
// Natural dates step in UTC, wall-clock endpoints are converted separately across DST.
export function elapsed(start: Date, end: Date, rule: Calendar) {
  const real = Math.max(0, +end - +start);
  let work = 0;
  const wall = (date: string, hour: string) => {
    const key = rule.zone + date + hour;
    if (cache.size > 8000) cache.clear();
    if (!cache.has(key)) cache.set(key, +localDate(date + 'T' + hour + ':00', rule.zone));
    return cache.get(key)!;
  };
  const last = Date.parse(dayKey(end, rule.zone));
  for (let d = Date.parse(dayKey(start, rule.zone)) - 86400000; d <= last; d += 86400000) {
    if (!rule.days.includes(new Date(d).getUTCDay())) continue;
    for (const [a, b] of rule.periods) {
      const lo = wall(new Date(d).toISOString().slice(0, 10), a);
      const hi = wall(new Date(d + (b < a ? 86400000 : 0)).toISOString().slice(0, 10), b);
      work += Math.max(0, Math.min(hi, +end) - Math.max(lo, +start));
    }
  }
  return {
    actual: Math.floor(real / 60000),
    working: Math.floor(work / 60000),
    level: rule.levels.filter((v) => work >= v * 60000).length,
  };
}
export const crmChannels = [
  'WhatsApp',
  '手机',
  '固定电话',
  '邮箱',
  'Facebook',
  'Instagram',
  'LinkedIn',
  'Telegram',
  '微信',
  'TikTok',
  'LINE',
  '自定义',
] as const;
export const contactFields = [
  'name',
  'companyName',
  'country',
  'city',
  'phone',
  'whatsapp',
  'email',
  'productInterest',
  'productModel',
  'purchaseTimeline',
  'language',
] as const;
export function reconcileIds(platform: string[], received: string[], complete: boolean) {
  const a = new Set(platform),
    b = new Set(received);
  return {
    complete,
    platform: a.size,
    received: b.size,
    duplicates: platform.length - a.size,
    missing: complete ? [...a].filter((id) => !b.has(id)) : null,
    extra: complete ? [...b].filter((id) => !a.has(id)) : null,
  };
}
