import { choiceText } from '@/lib/lead-presentation';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { type Actor, HttpError, scope, requireAdmin } from '@/lib/auth';
import { policyFor, crmPolicy, elapsed, validZone, crmChannels } from '@/lib/crm-policy';
import { dayKey, localDate } from '@/lib/time';
import { retryTransaction } from '@/lib/transaction-retry';
import { lockCustomer, lockIdentity } from './contact-identity-service';
import { createTaskInTx, updateTaskInTx, taskReminders } from './task-service';
import { resolveRule } from './workflow-service';
import { addChannel, decideField } from './crm-fields-service';
import { TERMINAL_STAGES } from '@/lib/constants';
import { currentCustomers, NEW_CUSTOMERS_FROM } from '@/lib/customer-group';

const id = z.string().trim().min(1).max(191);
const stamp = z.string().datetime({ offset: true });
const target = z.object({ id, version: stamp });
const words = z.string().trim().max(191);
const layout = z.object({
  dense: z.boolean(),
  views: z.array(z.object({ name: z.string().trim().min(1).max(42), query: z.string().max(900) })).max(20),
  stars: z.array(id).max(2000),
});
const fields = z
  .object({
    remarkName: words,
    gender: words.max(32),
    province: words,
    contactTimezone: words.max(80).refine((v) => !v || validZone(v), '请填写有效的 IANA 时区'),
    preferredLanguage: words,
    preferredChannel: words.max(40),
    jobTitle: words,
    address: z.string().max(1500),
    avatarUrl: z
      .string()
      .max(512)
      .refine((v) => !v || /^\/api\/whatsapp\/media\/[a-z0-9_-]+$/i.test(v), '只能使用已上传的图片'),
  })
  .partial();
const profile = z.object({
  kind: z.enum(crmChannels),
  value: id,
  primaryContact: z.boolean(),
  valid: z.boolean(),
  available: z.boolean().nullable(),
  blocked: z.boolean(),
  note: z.string().max(800),
});
const company = z.object({ name: id, website: words, country: words, address: z.string().max(800) });
const change = z.discriminatedUnion('action', [
  z.object({ action: z.literal('plan'), title: z.string().trim().min(1).max(180), due: stamp }),
  z.object({
    action: z.literal('adjust'),
    taskId: id,
    updatedAt: stamp,
    due: stamp.optional(),
    done: z.boolean().default(false),
    cancel: z.boolean().default(false),
  }),
  z.object({ action: z.literal('note'), content: z.string().trim().min(1).max(3000) }),
  z.object({ action: z.literal('contact'), contacted: z.boolean(), reason: z.string().trim().min(2).max(400) }),
  z.object({ action: z.literal('fields'), values: fields }),
  z.object({ action: z.literal('channel'), values: profile }),
  z.object({ action: z.literal('conflict'), conflictId: id, decision: z.enum(['keep', 'take', 'extra']) }),
  z.object({
    action: z.literal('company'),
    companyId: id.nullable(),
    primary: z.boolean(),
    create: company.optional(),
  }),
  z.object({
    action: z.literal('history'),
    state: z.enum(['IMPORTED', 'REVIEW', 'ACTIVE', 'CONTACTED', 'UNCONTACTED']),
    tag: words.max(32).optional(),
  }),
]);
const command = z.object({
  targets: z.array(target).min(1).max(100),
  change,
  preview: z.boolean().default(false),
});
export type CrmChange = z.input<typeof change>;
export type Preferences = z.infer<typeof layout>;
const selection = { id: true, title: true, updatedAt: true, dueDate: true, automationKey: true } as const;
export const followWhere: Prisma.TaskWhereInput = {
  type: 'FOLLOW_UP',
  deletedAt: null,
  status: { not: 'DONE' },
  OR: [{ automationKey: null }, { automationKey: { startsWith: 'follow:' } }],
};
const uncontacted: Prisma.CustomerWhereInput = {
  firstContactAt: null,
  manualContactAt: null,
  contactedAt: null,
  historyState: null,
};
export const workKeys = [
  'all',
  'today',
  'uncontacted',
  'contact',
  'reply',
  'follow',
  'todo',
  'star',
  'history',
] as const;
export function workFilters(zone: string, stars: string[], now = new Date()) {
  const key = dayKey(now, zone),
    start = localDate(key + 'T00:00', zone);
  const end = localDate(new Date(Date.parse(key) + 86400000).toISOString().slice(0, 10) + 'T00:00', zone);
  const reply: Prisma.CustomerWhereInput = { replyItems: { some: { answeredBy: null } } };
  const contact: Prisma.CustomerWhereInput = {
    ...uncontacted,
    stage: { notIn: [...TERMINAL_STAGES] },
    replyItems: { none: { answeredBy: null } },
    AND: [currentCustomers],
  };
  const follow: Prisma.CustomerWhereInput = { tasks: { some: { ...followWhere, dueDate: { lt: end } } } };
  return {
    all: {},
    today: { historyState: null, createdAt: { gte: start, lt: end } },
    uncontacted,
    reply,
    contact,
    follow,
    todo: { OR: [contact, reply, follow] },
    star: { id: { in: stars } },
    history: { historyState: { not: null } },
  } satisfies Record<string, Prisma.CustomerWhereInput>;
}
export async function preferences(user: Actor) {
  const raw = await db.userViewPreference.findUnique({
    where: { userId_view: { userId: user.id, view: 'crm.work' } },
  });
  const v = layout.safeParse(raw?.columns);
  const prefs = v.success ? v.data : { dense: false, stars: [], views: [] };
  const ids = prefs.stars.length
    ? await db.customer.findMany({ where: { ...scope(user), id: { in: prefs.stars } }, select: { id: true } })
    : [];
  return { ...prefs, stars: ids.map((v) => v.id) };
}
export async function workSummary(base: Prisma.CustomerWhereInput, zone: string, prefs: Preferences) {
  const filters = workFilters(zone, prefs.stars);
  // Count the same authorized population used by the list. Reuse grouped customers for
  // follow-up and reply badges, and count each outstanding conversation just once.
  const keys = ['all', 'today', 'uncontacted', 'contact', 'todo', 'history', 'star'] as const;
  const [result, plans, replies] = await Promise.all([
    Promise.all(
      keys.map((k) =>
        k === 'star' && !prefs.stars.length ? 0 : db.customer.count({ where: { AND: [base, filters[k]] } }),
      ),
    ),
    db.task.groupBy({
      by: ['customerId'],
      where: { ...filters.follow.tasks!.some, customer: base },
      _count: { _all: true },
    }),
    db.crmInbound.groupBy({ by: ['conversationId', 'customerId'], where: { answeredBy: null, customer: base } }),
  ]);
  const counts = Object.fromEntries(keys.map((k, i) => [k, result[i]])) as Record<(typeof keys)[number], number>;
  return {
    ...counts,
    reply: new Set(replies.map((r) => r.customerId)).size,
    follow: plans.length,
    tasks: plans.reduce((n, p) => n + p._count._all, 0) + replies.length + counts.contact,
  };
}
export async function workRows(
  base: Prisma.CustomerWhereInput,
  ids: string[],
  now = new Date(),
  settings?: Parameters<typeof policyFor>[0],
) {
  const setting = settings ?? (await db.setting.findUniqueOrThrow({ where: { id: 'system' } }));
  const rules = policyFor(setting);
  const filters = workFilters(setting.timezone, [], now);
  const [data, inbox] = await Promise.all([
    db.customer.findMany({
      where: { AND: [base, { id: { in: ids } }] },
      select: {
        id: true,
        createdAt: true,
        inquiryAt: true,
        manualContactAt: true,
        firstContactAt: true,
        contactedAt: true,
        historyState: true,
        stage: true,
        tasks: { where: filters.follow.tasks!.some, orderBy: { dueDate: 'asc' }, select: selection },
        leadAttributions: {
          orderBy: [{ occurredAt: 'desc' }, { leadKey: 'desc' }],
          take: 1,
          select: { source: true, platform: true, adName: true, adId: true },
        },
      },
    }),
    db.crmInbound.groupBy({
      by: ['customerId', 'conversationId'],
      where: { customerId: { in: ids }, customer: base, answeredBy: null },
      _min: { receivedAt: true },
      _count: true,
    }),
  ]);
  const byCustomer = new Map<string, typeof inbox>();
  for (const row of inbox) {
    const list = byCustomer.get(row.customerId) ?? [];
    list.push(row);
    byCustomer.set(row.customerId, list);
  }
  return new Map(
    data.map((c) => {
      const replies = (byCustomer.get(c.id) ?? []).sort((a, b) => +a._min.receivedAt! - +b._min.receivedAt!);
      const start = replies[0]?._min.receivedAt;
      const fresh = !(c.manualContactAt || c.firstContactAt || c.contactedAt || c.historyState);
      const contact =
        fresh &&
        !start &&
        !TERMINAL_STAGES.some((v) => v === c.stage) &&
        +(c.inquiryAt ?? c.createdAt) >= +NEW_CUSTOMERS_FROM;
      const latest = c.leadAttributions[0];
      return [
        c.id,
        {
          fresh,
          contact,
          reply: replies.length,
          follow: c.tasks.length,
          conversationId: replies[0]?.conversationId,
          incoming: replies.reduce((n, r) => n + r._count, 0),
          latest: latest?.source === 'CTWA' ? 'WhatsApp' : latest?.platform || '',
          ad: latest?.adName || latest?.adId || '',
          since: start ?? (fresh ? c.createdAt : null),
          timing: start
            ? elapsed(start, now, rules.reply)
            : fresh
              ? elapsed(c.createdAt, now, rules.contact)
              : null,
        },
      ];
    }),
  );
}
export async function savePreferences(user: Actor, input: unknown) {
  const v = layout.parse(input);
  if (v.stars.length !== (await db.customer.count({ where: { id: { in: v.stars }, ...scope(user) } })))
    throw new HttpError(409, '可见客户已变化，请刷新');
  for (const view of v.views) {
    const p = new URLSearchParams(view.query);
    p.delete('q');
    view.query = p.toString();
  }
  return db.$transaction((tx) =>
    tx.userViewPreference.upsert({
      where: { userId_view: { userId: user.id, view: 'crm.work' } },
      create: { view: 'crm.work', columns: v, userId: user.id },
      update: { columns: v },
      select: { updatedAt: true },
    }),
  );
}
export async function workCommand(user: Actor, input: unknown) {
  const { targets, change: v, preview } = command.parse(input);
  if (v.action === 'history' || v.action === 'company') requireAdmin(user);
  const results = [];
  for (const item of targets) {
    try {
      await retryTransaction(() =>
        db.$transaction(async (tx) => {
          if (['company', 'conflict', 'channel'].includes(v.action)) await lockIdentity(tx);
          await lockCustomer(tx, item.id);
          const c = await tx.customer.findFirst({ where: { id: item.id, ...scope(user) } });
          if (!c) throw new HttpError(404, '客户不可用');
          if (+c.updatedAt !== Date.parse(item.version)) throw new HttpError(409, '档案已变化，请刷新');
          if (v.action === 'history' && !c.historyState && +(c.inquiryAt ?? c.createdAt) >= +NEW_CUSTOMERS_FROM)
            throw new HttpError(409, '请选择历史档案');
          if (preview) return;
          const now = new Date();
          if (v.action === 'plan')
            await createTaskInTx(tx, { customerId: c.id, title: v.title, dueDate: v.due }, user);
          if (v.action === 'adjust') {
            const task = await tx.task.findFirst({
              where: { ...followWhere, customerId: c.id, id: v.taskId, updatedAt: new Date(v.updatedAt) },
            });
            if (!task) throw new HttpError(409, '计划已变化，请刷新');
            if (v.cancel) {
              await tx.task.update({ where: { id: task.id }, data: { deletedAt: now } });
              await taskReminders(tx, task.id, task.dueDate, task.reminderMinutes, true);
            } else
              await updateTaskInTx(
                tx,
                task.id,
                { updatedAt: v.updatedAt, dueDate: v.due, ...(v.done ? { status: 'DONE' } : {}) },
                user,
              );
            if (task.automationKey?.startsWith('follow:')) {
              const next = v.done || v.cancel ? null : v.due ? new Date(v.due) : task.dueDate;
              await tx.customer.updateMany({
                where: { id: c.id, nextFollowUpAt: task.dueDate },
                data: { nextFollowUpAt: next },
              });
              if (next)
                await tx.task.update({
                  where: { id: task.id },
                  data: { automationKey: 'follow:' + c.id + ':' + next.getTime() },
                });
            }
          }
          if (v.action === 'contact') {
            if (
              !v.contacted &&
              (c.firstContactAt ||
                c.contactedAt ||
                (await tx.whatsAppMessage.count({
                  where: { customerId: c.id, confirmedAt: { not: null }, countsContact: true },
                })))
            )
              throw new HttpError(409, '已有独立首联凭据，请交管理员核对，未清除事实');
            await tx.customer.update({ where: { id: c.id }, data: { manualContactAt: v.contacted ? now : null } });
            if (v.contacted) await resolveRule(tx, c.id, 'first-contact:' + c.id + ':');
          }
          if (v.action === 'note')
            await tx.followUp.create({
              data: { customerId: c.id, type: 'OTHER', content: v.content, createdBy: user.id, followUpAt: now },
            });
          if (v.action === 'fields') {
            if (
              v.values.avatarUrl &&
              !(await tx.mediaAsset.count({
                where: {
                  id: v.values.avatarUrl.split('/').pop(),
                  customerId: c.id,
                  mimeType: { startsWith: 'image/' },
                },
              }))
            )
              throw new HttpError(404, '头像文件不可用');
            await tx.customer.update({ where: { id: c.id }, data: v.values });
          }
          if (v.action === 'channel') await addChannel(tx, c, { ...v.values, source: 'MANUAL' });
          if (v.action === 'conflict') await decideField(tx, c, v.conflictId, v.decision, user.id);
          if (v.action === 'company') {
            const co = v.create
              ? await tx.crmCompany.create({
                  data: { ...v.create, domain: domain(v.create.website) || domain(c.email) },
                })
              : v.companyId
                ? await tx.crmCompany.findUnique({ where: { id: v.companyId } })
                : null;
            if (v.companyId && !co) throw new HttpError(404, '企业不可用');
            if (co && v.primary)
              await tx.customer.updateMany({
                where: { companyId: co.id, companyPrimary: true },
                data: { companyPrimary: false },
              });
            await tx.customer.update({
              where: { id: c.id },
              data: { companyId: co?.id ?? null, companyPrimary: !!co && v.primary },
            });
          }
          if (v.action === 'history') {
            await tx.customer.update({ where: { id: c.id }, data: { historyState: v.state } });
            if (v.tag)
              await (
                await import('./customer-tag-service')
              ).tagCustomerInTx(tx, { customerId: c.id, name: v.tag, color: 'blue' }, user);
          }
          await tx.customer.update({
            where: { id: c.id },
            data: { updatedAt: new Date(Math.max(Date.now(), +c.updatedAt + 1)) },
          });
          await tx.identityAudit.create({
            data: {
              entityType: 'CRM_WORK',
              entityId: c.id,
              actorId: user.id,
              reason: v.action,
              detail: JSON.parse(
                JSON.stringify({ change: v, previousCompany: c.companyId, version: item.version }),
              ),
            },
          });
        }),
      );
      results.push({ id: item.id, ok: true, error: '' });
    } catch (e) {
      results.push({
        id: item.id,
        ok: false,
        error: e instanceof HttpError ? e.message : '操作未完成，请刷新后重试',
      });
    }
  }
  if (!preview && v.action === 'contact' && !v.contacted)
    for (const r of results) if (r.ok) await (await import('./workflow-service')).syncCustomerWorkflow(r.id);
  return { preview, results };
}
function domain(text: string) {
  return text
    .toLowerCase()
    .replace(/^.*@|^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0];
}
export async function readProfile(user: Actor, input: unknown) {
  const { customerId, q } = z.object({ customerId: id, q: words.default('') }).parse(input);
  const c = await db.customer.findFirst({
    where: { id: customerId, ...scope(user) },
    include: {
      crmChannels: true,
      crmConflicts: { where: { resolution: null } },
      company: true,
      owner: { select: { name: true } },
      tasks: { where: followWhere, orderBy: { dueDate: 'asc' }, select: selection },
      leadAttributions: {
        orderBy: [{ occurredAt: 'asc' }, { leadKey: 'asc' }],
        select: {
          leadKey: true,
          occurredAt: true,
          platform: true,
          adId: true,
          adName: true,
          campaignName: true,
          source: true,
        },
      },
      submissions: { orderBy: { occurredAt: 'asc' }, select: { eventKey: true, values: true } },
      followUps: { orderBy: { followUpAt: 'desc' }, take: 12 },
      mediaAssets: { select: { id: true, mimeType: true, fileName: true }, take: 50 },
      whatsappContacts: {
        select: {
          provider: true,
          accountId: true,
          phoneE164: true,
          conversations: { select: { id: true, lastMessageAt: true } },
        },
      },
      whatsappMessages: {
        orderBy: { sentAt: 'desc' },
        take: 8,
        select: { content: true, direction: true, sentAt: true, conversationId: true, status: true },
      },
      _count: { select: { quotations: true, deals: true, orders: true, followUps: true, mediaAssets: true } },
    },
  });
  if (!c) throw new HttpError(404, '客户不可用');
  const work = (await workRows(scope(user), [c.id])).get(c.id);
  const logs = await db.identityAudit.findMany({
    where: { entityType: 'CRM_WORK', entityId: c.id },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: { reason: true, createdAt: true, actorId: true },
  });
  const company = c.companyId ? { companyId: c.companyId, ...scope(user) } : null;
  const contacts = company
    ? await db.customer.findMany({
        where: company,
        select: { id: true, name: true, jobTitle: true, companyPrimary: true },
      })
    : [];
  const totals = company
    ? await Promise.all([
        db.customerLeadAttribution.count({ where: { customer: company } }),
        db.task.count({ where: { customer: company, deletedAt: null } }),
        db.order.count({ where: { customer: company, status: { not: 'CANCELLED' } } }),
      ])
    : [];
  const host = domain(c.email);
  const candidates =
    user.role === 'ADMIN'
      ? await db.crmCompany.findMany({
          where: q
            ? { name: { contains: q } }
            : {
                OR: [
                  ...(host ? [{ domain: host }] : []),
                  ...(c.companyName ? [{ name: { contains: c.companyName } }] : []),
                  ...(c.address ? [{ address: c.address }] : []),
                ],
              },
          take: 15,
        })
      : [];
  const { submissions, leadAttributions, ...customer } = c;
  const values = new Map(submissions.map((s) => [s.eventKey, s.values]));
  const leads = leadAttributions.map((l) => {
    let need = '';
    try {
      const f = JSON.parse(values.get(l.leadKey) || '{}');
      need = [typeof f.productInterest==='string' && choiceText(f.productInterest), typeof f.quantity==='string' ? choiceText(f.quantity) : f.quantity, typeof f.purchaseTimeline==='string' && choiceText(f.purchaseTimeline)].filter(Boolean).join(' · ');
    } catch {
      /* Old payload is preserved. */
    }
    return { ...l, need };
  });
  return {
    customer,
    work,
    leads,
    logs,
    contacts,
    totals,
    candidates: candidates.map((co) => ({
      ...co,
      reasons: [
        host && co.domain === host ? '域名一致' : '',
        co.name === c.companyName ? '企业名一致' : '',
        co.country && co.country === c.country ? '国家相同' : '',
        co.address && co.address === c.address ? '地址一致' : '',
      ].filter(Boolean),
    })),
  };
}
export async function policySettings(user: Actor, input?: unknown) {
  requireAdmin(user);
  const s = await db.setting.findUniqueOrThrow({ where: { id: 'system' } });
  if (!input) return { policy: policyFor(s), at: JSON.stringify(s.crmPolicy) };
  const v = z.object({ policy: crmPolicy, preview: z.boolean(), at: z.string().max(8000) }).parse(input);
  const now = new Date(),
    start = new Date(+now - 86400000);
  const preview = { contact: elapsed(start, now, v.policy.contact), reply: elapsed(start, now, v.policy.reply) };
  if (!v.preview)
    await db.$transaction(async (tx) => {
      await lockIdentity(tx);
      const old = await tx.setting.findUniqueOrThrow({ where: { id: 'system' } });
      if (JSON.stringify(old.crmPolicy) !== v.at) throw new HttpError(409, '设置已更新，请刷新');
      await tx.setting.update({ where: { id: 'system' }, data: { crmPolicy: v.policy } });
      await tx.identityAudit.create({
        data: {
          entityType: 'CRM_POLICY',
          entityId: 'system',
          actorId: user.id,
          reason: '调整工作时间与消息规则',
          detail: JSON.parse(JSON.stringify({ before: s.crmPolicy, after: v.policy, effectiveAt: now })),
        },
      });
    });
  return { policy: v.policy, preview, at: v.at, effectiveAt: v.preview ? null : now };
}
