import { z } from 'zod';
import { db } from '@/lib/db';
import { scope, HttpError, type Actor } from '@/lib/auth';
import { identityKey } from '@/lib/contact-identity';
import { manualChannels, manualEntry, type ManualChannel } from '@/lib/crm-source';
import { retryTransaction } from '@/lib/transaction-retry';
import { lockCustomer } from './contact-identity-service';

const id = z.string().trim().min(1).max(191);
const term = z.string().trim().max(160).default('');
const draft = z
  .object({
    customerId: id,
    requestId: z.string().uuid(),
    channel: z.enum(Object.keys(manualChannels) as [ManualChannel, ...ManualChannel[]]),
    description: z.string().trim().min(2, '请说明来源依据').max(500),
    occurredAt: z.string().datetime({ offset: true }),
    utmSource: term,
    utmMedium: term,
    utmCampaign: term,
    utmContent: term,
    utmTerm: term,
    correction: z
      .object({ leadKey: id, revision: z.string().datetime(), reason: z.string().trim().min(2).max(400) })
      .optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.channel === 'UTM' && (!v.utmSource || !v.utmMedium))
      ctx.addIssue({ code: 'custom', path: ['utmSource'], message: '请填写 utm_source 与 utm_medium' });
    if (Date.parse(v.occurredAt) > Date.now() + 60000)
      ctx.addIssue({ code: 'custom', path: ['occurredAt'], message: '发生时间不能晚于现在' });
    if (
      [v.description, v.utmSource, v.utmMedium, v.utmCampaign, v.utmContent, v.utmTerm].some((s) =>
        /(?:access_token|authorization|api_key|client_secret|token)\s*[=:]/i.test(s),
      )
    )
      ctx.addIssue({ code: 'custom', path: ['description'], message: '请移除密钥和授权参数' });
  });

/** Manual evidence never enters MATCHED ad attribution or feedback delivery. */
export async function saveManualSource(user: Actor, input: unknown) {
  const { customerId, requestId, correction, occurredAt, ...answers } = draft.parse(input);
  const time = new Date(occurredAt);
  const leadKey = correction?.leadKey || 'manual:' + identityKey(customerId, requestId);
  const request = identityKey(customerId, user.id, requestId);
  return retryTransaction(() =>
    db.$transaction(async (tx) => {
      await lockCustomer(tx, customerId);
      if (!(await tx.customer.findFirst({ where: { ...scope(user), id: customerId }, select: { id: true } })))
        throw new HttpError(404, '客户不存在或无权查看');
      const old = await tx.customerLeadAttribution.findUnique({ where: { leadKey } });
      if (old && (old.source !== 'MANUAL' || old.customerId !== customerId || old.adId || old.status !== 'MANUAL'))
        throw new HttpError(409, '不能通过手工标记改动平台归因');
      const before = manualEntry(old?.answers);
      if (old) {
        const last = await tx.identityAudit.findFirst({
          where: { entityType: 'CRM_SOURCE', entityId: old.id },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });
        const detail = last?.detail as { request?: string } | null;
        if (detail?.request === request) {
          if (JSON.stringify(before) !== JSON.stringify(manualEntry(answers)) || +time !== Number(old.occurredAt))
            throw new HttpError(409, '请求已处理，请刷新核对');
          return { id: old.id, leadKey, repeated: true, revision: old.updatedAt.toISOString() };
        }
      }
      if (correction ? !old || !before || +old.updatedAt !== Date.parse(correction.revision) : !!old)
        throw new HttpError(409, '来源已改变，请重新打开记录');
      const data = { answers, occurredAt: time, platform: manualChannels[answers.channel] };
      const row = old
        ? await tx.customerLeadAttribution.update({
            where: { id: old.id },
            data: { ...data, updatedAt: new Date(Math.max(Date.now(), +old.updatedAt + 1)) },
          })
        : await tx.customerLeadAttribution.create({
            data: { customerId, leadKey, source: 'MANUAL', status: 'MANUAL', matchMethod: 'MANUAL', confidence: 0, ...data },
          });
      await tx.identityAudit.create({
        data: {
          entityType: 'CRM_SOURCE',
          entityId: row.id,
          toCustomerId: customerId,
          actorId: user.id,
          reason: correction?.reason || '登记人工来源',
          detail: {
            request,
            before: before ? { ...before, at: old?.occurredAt?.toISOString() || null } : null,
            after: { ...answers, at: time.toISOString() },
          },
        },
      });
      return { id: row.id, leadKey, repeated: false, revision: row.updatedAt.toISOString() };
    }),
  );
}
