import { visibleLegacyTaskSource, visibleLegacyFollowUps } from './wa-legacy-visibility';
import { allowedWaMessages } from './wa-visibility';
import { z } from 'zod';
import { scope, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import { dayKey, localDate } from '@/lib/time';
import { socialStates } from '@/lib/social-contract';
import { socialHealth } from './social-inbox-service';
import { customerGroupWhere } from '@/lib/customer-group';
import { followWhere } from './crm-work-service';

const query = z
  .object({ group: z.enum(['current', 'legacy', 'all']).default('all'), mine: z.enum(['0', '1']).default('0') })
  .strict();
const limit = 40;
// These are review prompts. A missing result is inferred from absence of a later note;
// an unverified delivery is never retried or marked successful here.
export async function dayReview(user: Actor, input: unknown, now = new Date()) {
  const q = query.parse(input);
  const customer = {
    ...scope(user),
    ...(q.mine === '1' ? { ownerId: user.id } : {}),
    ...(q.group === 'all' ? {} : customerGroupWhere(q.group)),
  };
  const [{ timezone }, visibleTasks, visibleFollowUps, allowedMessages] = await Promise.all([
    db.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { timezone: true } }),
    visibleLegacyTaskSource(),
    visibleLegacyFollowUps(user),
    allowedWaMessages(),
  ]);
  const start = localDate(dayKey(now, timezone) + 'T00:00', timezone);
  const period = { gte: start, lte: now };
  const customerSelect = { id: true, name: true, remarkName: true };
  const [unfulfilled, finished, failures, translationErrors, metaErrors, channels] = await Promise.all([
    db.task.findMany({
      where: { ...followWhere, customer, source: 'PROMISE', dueDate: { lt: now } },
      orderBy: { dueDate: 'asc' },
      take: limit + 1,
      select: { id: true, title: true, dueDate: true, customer: { select: customerSelect } },
    }),
    db.task.findMany({
      where: { ...followWhere, AND: visibleTasks, customer, status: 'DONE', completedAt: period },
      orderBy: { completedAt: 'desc' },
      take: limit + 1,
      select: {
        id: true,
        title: true,
        completedAt: true,
        customer: {
          select: {
            ...customerSelect,
            followUps: {
              where: visibleFollowUps,
              orderBy: { followUpAt: 'desc' },
              take: 1,
              select: { followUpAt: true },
            },
          },
        },
      },
    }),
    db.whatsAppMessage.findMany({
      where: {
        ...allowedMessages,
        customer,
        direction: 'OUTBOUND',
        status: { in: ['FAILED', 'UNKNOWN', 'UNCERTAIN'] },
        updatedAt: period,
      },
      orderBy: { updatedAt: 'desc' },
      take: limit + 1,
      select: { id: true, status: true, updatedAt: true, conversationId: true, customer: { select: customerSelect } },
    }),
    db.aiUsageLog.count({
      where: {
        actorId: user.id,
        createdAt: period,
        status: 'FAILED',
        scene: { in: ['translate_in', 'translate_out', 'quick_reply_translate'] },
      },
    }),
    user.role === 'ADMIN'
      ? db.metaLeadEvent.count({
          where: {
            OR: [
              { status: 'FAILED', createdAt: period },
              { status: 'RECEIVED', createdAt: { lt: new Date(+now - 30 * 60000) } },
            ],
          },
        })
      : 0,
    socialHealth(user),
  ]);
  const issues = channels
    .filter((a) => a.gapSince || ['INTERRUPTED', 'REAUTH', 'LIMITED'].includes(a.state))
    .map((a) => ({
      label: [a.brand, a.name].filter(Boolean).join(' · '),
      info: a.reason || socialStates[a.state],
      href: user.role === 'ADMIN' ? '/settings/channels' : '/messages',
    }));
  if (metaErrors) issues.push({ label: '表单接入', info: metaErrors + ' 条失败或延迟，需核对', href: '/growth/intake' });
  if (translationErrors)
    issues.push({
      label: '翻译异常',
      info: '本人今天有 ' + translationErrors + ' 次翻译请求失败，重试前请先核对已有译文',
      href: user.role === 'ADMIN' ? '/settings/ai' : '/messages',
    });
  for (const m of failures.slice(0, limit)) {
    const p = new URLSearchParams({ customer: m.customer.id, message: m.id });
    if (m.conversationId) p.set('conversation', m.conversationId);
    else p.set('archive', m.id);
    issues.push({
      label: m.customer.remarkName || m.customer.name,
      info: m.status === 'FAILED' ? '消息发送失败' : '发送结果待核对，请勿重复发送',
      href: '/messages?' + p,
    });
  }
  const promises = unfulfilled
    .slice(0, limit)
    .flatMap((t) =>
      t.customer
        ? [
            {
              task: t.id,
              title: t.title,
              at: t.dueDate.toISOString(),
              name: t.customer.remarkName || t.customer.name,
              id: t.customer.id,
            },
          ]
        : [],
    );
  const missing = finished
    .slice(0, limit)
    .flatMap((t) =>
      t.customer && t.completedAt && (!t.customer.followUps[0] || t.customer.followUps[0].followUpAt < t.completedAt)
        ? [
            {
              task: t.id,
              title: t.title,
              at: t.completedAt.toISOString(),
              name: t.customer.remarkName || t.customer.name,
              id: t.customer.id,
            },
          ]
        : [],
    );
  return {
    issues,
    promises,
    missing,
    timezone,
    limited: [unfulfilled, finished, failures].some((items) => items.length > limit),
    limit,
  };
}
export type DayReview = Awaited<ReturnType<typeof dayReview>>;
