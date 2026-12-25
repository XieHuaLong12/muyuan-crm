import { z } from 'zod';
import { db } from '@/lib/db';
import { type Actor, requireAdmin, HttpError } from '@/lib/auth';
import { dayKey, localDate } from '@/lib/time';
import { pagedGraphGet } from '@/lib/meta-graph';
import { reconcileIds } from '@/lib/crm-policy';
import { formsEnv } from './meta-form-service';
import { parseGraphLead, GRAPH_LEAD_FIELDS } from './meta-lead-service';
import { leadSourceInstant } from './meta-lead-source';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => !isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s), '日期无效');
const key = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{1,186}$/);
const query = z.object({
  formId: key,
  from: date.optional(),
  to: date.optional(),
  manual: z.array(key).max(10000).optional(),
  complete: z.boolean().default(false),
});
export async function intakeOptions(user: Actor) {
  requireAdmin(user);
  const [forms, review] = await Promise.all([
    db.metaLeadForm.findMany({ select: { name: true, formId: true, pageId: true }, orderBy: { name: 'asc' } }),
    db.crmReview.findMany({
      where: { status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, reason: true, payload: true, createdAt: true, updatedAt: true },
    }),
  ]);
  return { forms, review };
}
export async function reconcileIntake(user: Actor, input: unknown) {
  requireAdmin(user);
  const q = query.parse(input);
  const form = await db.metaLeadForm.findUnique({ where: { formId: q.formId } });
  if (!form) throw new HttpError(404, '请先同步并选择表单');
  const { timezone } = await db.setting.findUniqueOrThrow({ where: { id: 'system' } });
  if (q.from && q.to && q.from > q.to) throw new HttpError(400, '开始日期晚于结束日期');
  const start = q.from ? localDate(q.from + 'T00:00', timezone) : undefined;
  const end = q.to
    ? localDate(new Date(Date.parse(q.to) + 86400000).toISOString().slice(0, 10) + 'T00:00', timezone)
    : undefined;
  const { token, pageId } = formsEnv();
  if (pageId && form.pageId && form.pageId !== pageId && !q.manual)
    throw new HttpError(409, '表单不属于已配置的主页');
  const bounds = [
    ...(start ? [{ field: 'time_created', operator: 'GREATER_THAN', value: +start / 1000 - 1 }] : []),
    ...(end ? [{ field: 'time_created', operator: 'LESS_THAN', value: +end / 1000 }] : []),
  ];
  const page = q.manual
    ? { rows: [], error: q.complete ? '' : '外部清单未确认完整' }
    : !token
      ? { rows: [], error: '未连接 Meta 表单读取权限' }
      : await pagedGraphGet<unknown>(q.formId + '/leads', token, {
          fields: GRAPH_LEAD_FIELDS,
          limit: '100',
          ...(bounds.length ? { filtering: JSON.stringify(bounds) } : {}),
        });
  const seen = await db.metaLeadEvent.findMany({
    where: {
      formId: q.formId,
      ...(start || end ? { OR: [{ metaCreatedAt: { gte: start, lt: end } }, { metaCreatedAt: null }] } : {}),
    },
    take: 10001,
    select: { leadgenId: true, status: true, metaCreatedAt: true, error: true, attempts: true },
  });
  if (seen.length > 10000 || page.rows.length > 10000) throw new HttpError(413, '超过 10000 条，请按日期分批核对');
  const valid = page.rows
    .map(parseGraphLead)
    .filter(
      (l) =>
        l &&
        (!l.form_id || l.form_id === form.formId) &&
        (!l.page_id || l.page_id === form.pageId) &&
        leadSourceInstant(l.created_time) &&
        key.safeParse(l.id).success,
    );
  const ids = q.manual || valid.map((l) => l!.id);
  const error =
    page.error ||
    (valid.length !== page.rows.length
      ? '平台存在无效行或缺少时间'
      : (start || end) && seen.some((r) => !r.metaCreatedAt)
        ? '存在提交时间未知的记录，无法做精确区间对账'
        : '');
  // Historical imports and real-time events share the same meta:<lead id> identity.
  const submissions = await db.leadSubmission.findMany({
    where: { leadId: { in: ids } },
    select: { leadId: true },
  });
  const diff = reconcileIds(
    ids,
    [
      ...new Set([
        ...seen.map((r) => r.leadgenId),
        ...submissions.map((r) => r.leadId).filter((v): v is string => !!v),
      ]),
    ],
    !error,
  );
  const missing = new Set(diff.missing);
  const rows = valid.flatMap((l) => {
    if (!l || !missing.delete(l.id)) return [];
    const at = leadSourceInstant(l.created_time)!;
    if ((start && at < start) || (end && at >= end)) return [];
    const fields = Object.fromEntries(l.field_data.map((f) => [f.name, f.values.join(' | ')]));
    return [
      {
        ...fields,
        id: l.id,
        form_id: form.formId,
        created_time: at.toISOString(),
        platform: l.platform || '',
        ad_id: l.ad_id || '',
        ad_name: l.ad_name || '',
        adset_id: l.adset_id || '',
        campaign_id: l.campaign_id || '',
        campaign_name: l.campaign_name || '',
      } as Record<string, string>,
    ];
  });
  const batches: string[] = [];
  const encode = (values: string[]) => values.map((v) => '"' + v.replaceAll('"', '""') + '"').join(',');
  for (let n = 0; n < rows.length; n += 250) {
    const batch = rows.slice(n, n + 250);
    const headers = [...new Set(batch.flatMap((r) => Object.keys(r)))];
    batches.push([encode(headers), ...batch.map((row) => encode(headers.map((h) => row[h] || '')))].join('\r\n'));
  }
  return {
    ...diff,
    origin: q.manual ? '人工清单' : 'Meta 可读取范围',
    asOf: dayKey(new Date(), timezone),
    error,
    batches,
    processed: seen.filter((v) => ['CREATED', 'LINKED'].includes(v.status)).length,
    pending: seen.filter((v) => v.status === 'RECEIVED' || v.status === 'SKIPPED').length,
    failed: seen.filter((v) => v.status === 'FAILED'),
  };
}

// Recording a decision never substitutes for a confirmed receipt or a verified contact.
export async function decideReview(user: Actor, input: unknown) {
  requireAdmin(user);
  const v = z
    .object({
      id: key,
      version: z.string().datetime(),
      decision: z.enum(['RESOLVED', 'DISMISSED']),
      note: z.string().trim().min(2).max(400),
    })
    .strict()
    .parse(input);
  return db.$transaction(async (tx) => {
    const changed = await tx.crmReview.updateMany({
      where: { id: v.id, status: 'PENDING', updatedAt: new Date(v.version) },
      data: { status: v.decision },
    });
    if (!changed.count) throw new HttpError(409, '记录已由他人处理或版本过期，请刷新');
    await tx.identityAudit.create({
      data: {
        actorId: user.id,
        entityType: 'CRM_REVIEW',
        entityId: v.id,
        reason: v.decision,
        detail: { note: v.note, version: v.version },
      },
    });
    return { id: v.id, status: v.decision };
  });
}
