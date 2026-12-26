import { allowedWaMessages } from './wa-visibility';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { scope, HttpError, type Actor } from '@/lib/auth';
import { identityKey } from '@/lib/contact-identity';
import { dayKey } from '@/lib/time';
import { retryTransaction } from '@/lib/transaction-retry';
import { lockCustomer } from './contact-identity-service';
import { automatedTask } from './workflow-service';
import { socialPromiseSource } from './social-inbox-service';

const id = z.string().trim().min(1).max(191);
const reference = z.object({ source: z.enum(['whatsapp', 'social']), customerId: id, messageId: id });
const save = reference
  .extend({
    version: z.string().regex(/^[a-f0-9]{64}$/, '请重新读取原消息'),
    title: z.string().trim().min(1, '请填写承诺').max(180, '内容最多 180 字'),
    due: z.string().datetime({ offset: true, message: '请确认到期时间' }),
    confirmed: z.literal(true),
  })
  .strict();

// A relative date belongs to the message, never the date the agent clicked the menu.
// Dates are interpreted on the company's calendar and always require a second click.
export function promiseDate(text: string, at: Date, zone: string) {
  const origin = dayKey(at, zone);
  const dates = [...text.matchAll(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/g)];
  const relative = [...text.matchAll(/后天|明天|明早|今天|今晚|\b(?:day after tomorrow|tomorrow|today|demain|mañana)\b/gi)];
  if (dates.length + relative.length !== 1) return '';
  if (dates.length) {
    const [, year, month, day] = dates[0];
    const date = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
    return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) ? date : '';
  }
  const word = relative[0][0].toLowerCase();
  const days = ['后天', 'day after tomorrow'].includes(word) ? 2 : ['今天', '今晚', 'today'].includes(word) ? 0 : 1;
  return new Date(Date.parse(origin) + days * 86400000).toISOString().slice(0, 10);
}

type Origin = z.infer<typeof reference>;
async function sourceMessage(user: Actor, ref: Origin, tx: Prisma.TransactionClient = db) {
  if (ref.source === 'social') return socialPromiseSource(user, ref.customerId, ref.messageId, tx);
  const message = await tx.whatsAppMessage.findFirst({
    where: { ...(await allowedWaMessages(tx)), id: ref.messageId, customerId: ref.customerId, customer: scope(user) },
    select: { content: true, sentAt: true, conversationId: true },
  });
  if (!message?.content.trim()) throw new HttpError(404, '原消息不可用，请核对客户与会话');
  const params = new URLSearchParams({ customer: ref.customerId, message: ref.messageId });
  if (message.conversationId) params.set('conversation', message.conversationId);
  else params.set('archive', ref.messageId);
  return { text: message.content, at: message.sentAt, href: '/messages?' + params };
}
const promiseKey = (ref: Origin) => 'promise:' + identityKey(ref.source, ref.customerId, ref.messageId);
const versionOf = (ref: Origin, msg: { text: string; at: Date }) =>
  identityKey(ref.source, ref.customerId, ref.messageId, msg.text, msg.at.toISOString());

export async function promisePreview(user: Actor, input: unknown) {
  const v = reference.strict().parse(input);
  const [customer, setting, message, task] = await Promise.all([
    db.customer.findFirst({ where: { ...scope(user), id: v.customerId }, select: { name: true, remarkName: true } }),
    db.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { timezone: true } }),
    sourceMessage(user, v),
    db.task.findFirst({
      where: { automationKey: promiseKey(v), customer: scope(user) },
      select: { id: true, status: true, title: true, dueDate: true, deletedAt: true },
    }),
  ]);
  if (!customer) throw new HttpError(404, '客户不可用');
  return {
    customer: customer.remarkName || customer.name,
    text: message.text,
    at: message.at.toISOString(),
    version: versionOf(v, message),
    zone: setting.timezone,
    date: promiseDate(message.text, message.at, setting.timezone),
    existing: task
      ? {
          id: task.id,
          title: task.title,
          due: task.dueDate.toISOString(),
          status: task.deletedAt ? '已取消' : task.status === 'DONE' ? '已完成' : '待跟进',
        }
      : null,
  };
}

export async function savePromise(user: Actor, input: unknown) {
  const v = save.parse(input);
  return retryTransaction(() =>
    db.$transaction(async (tx) => {
      await lockCustomer(tx, v.customerId);
      const customer = await tx.customer.findFirst({ where: { id: v.customerId, ...scope(user) }, select: { id: true } });
      if (!customer) throw new HttpError(404, '客户不可用');
      const source = await sourceMessage(user, v, tx);
      if (versionOf(v, source) !== v.version) throw new HttpError(409, '原消息有变化，请重新确认');
      const automationKey = promiseKey(v);
      const old = await tx.task.findUnique({
        where: { automationKey },
        select: { id: true, title: true, dueDate: true, status: true, deletedAt: true },
      });
      if (old) {
        if (old.deletedAt || old.status === 'DONE') throw new HttpError(409, '这条承诺已处理，请查看跟进记录');
        return { id: old.id, repeated: true, title: old.title, due: old.dueDate.toISOString() };
      }
      const task = await automatedTask(tx, {
        customerId: v.customerId,
        createdBy: user.id,
        title: v.title,
        type: 'FOLLOW_UP',
        dueDate: new Date(v.due),
        automationKey,
        source: 'PROMISE',
        description: '依据会话中的承诺，由本人确认后登记',
      });
      await tx.identityAudit.create({
        data: {
          entityType: 'CRM_WORK',
          entityId: v.customerId,
          actorId: user.id,
          reason: 'promise',
          detail: { taskId: task.id, source: v.source, messageId: v.messageId, version: v.version, due: v.due },
        },
      });
      return { id: task.id, repeated: false, title: task.title, due: task.dueDate.toISOString() };
    }),
  );
}

export type PromisePreview = Awaited<ReturnType<typeof promisePreview>>;
