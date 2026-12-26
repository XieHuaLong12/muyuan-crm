import { visibleInquiryOwners } from './crm-touch-service';
import { createHmac } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { type Actor, HttpError, scope } from '@/lib/auth';
import { adAccountKey } from '@/lib/ad-account';
import { canonicalPhone, identityKey } from '@/lib/contact-identity';
import { db } from '@/lib/db';
import { safeEqual } from '@/lib/secret';
import { retryTransaction } from '@/lib/transaction-retry';
import type { SocialIdentityResult } from '@/lib/social-contract';
import { lockCustomer, lockIdentity, rememberCustomerContacts, resolveActiveContact } from './contact-identity-service';
import { initializeFirstContact } from './workflow-service';
import { settleSocialFirstContact, undoSocialFirstContact } from './social-contact-service';
import { scopedSocialThread } from './social-inbox-service';
import { checkThreadVersion, lockAsset, masked, socialThreadScope } from './social-policy';
import { recomputeSocialWaiting } from './social-settlement-service';

const id = z.string().trim().min(1).max(191);
const schema = z
  .object({
    threadId: id,
    version: z.number().int().positive(),
    authVersion: z.number().int().positive(),
    kind: z.enum(['LINK', 'CREATE', 'UNLINK', 'IGNORE', 'RESTORE', 'DEFER', 'INQUIRY']),
    customerId: id.optional(),
    phone: z.string().trim().max(40).optional(),
    name: id.optional(),
    inquiry: z.boolean().optional(),
    inquiryId: id.optional(),
    messageId: id.optional(),
    reason: z.string().trim().max(400).optional(),
    proof: z.string().trim().max(100).optional(),
  })
  .strict();
type Tx = Prisma.TransactionClient;
type Thread = Awaited<ReturnType<typeof scopedSocialThread>>;
type Input = z.infer<typeof schema>;
const labels = {
  LINK: '关联现有客户',
  CREATE: '确认新客户',
  UNLINK: '撤销身份关联',
  IGNORE: '忽略此访客',
  RESTORE: '恢复此访客',
  DEFER: '暂不建档',
  INQUIRY: '确认一次询盘',
};
function proofFor(
  actor: Actor,
  v: Input,
  t: Thread,
  customerVersion: string,
  count: number,
  at: string,
  first: string,
  last: string,
) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new HttpError(503, '未配置确认凭据，请联系管理员');
  const digest = createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'social-review',
        actor.id,
        actor.role,
        { ...v, proof: undefined },
        t.assetId,
        t.visitorId,
        t.visitor.version,
        t.visitor.customerId,
        customerVersion,
        count,
        first,
        last,
        at,
      ]),
    )
    .digest('hex');
  return at + '.' + digest;
}
async function checkPhone(tx: Tx, phone: string | undefined, customerId: string | null) {
  if (!phone) return;
  const normalized = canonicalPhone(phone);
  if (!normalized) throw new HttpError(400, '请先核实含国家码的完整号码');
  const result = await resolveActiveContact({ phones: [normalized] }, tx);
  if (result.status === 'AMBIGUOUS' || (result.status === 'MATCHED' && result.customerId !== customerId)) {
    throw new HttpError(409, '已有号码记录或存在跨客户冲突，不能自动建档，请先核对号码归属');
  }
  if (customerId && result.status !== 'MATCHED') throw new HttpError(409, '该号码尚未核实为目标客户的联系方式');
}
async function attachInquiry(tx: Tx, t: Thread, v: Input, customerId: string) {
  // A confirmed interaction is a CRM touch. It is not a form submission, and it does not trigger CAPI.
  const msg = await tx.socialMessage.findFirst({
    where: {
      threadId: t.id,
      direction: 'INBOUND',
      deletedAt: null,
      id: v.messageId,
    },
    orderBy: [{ sentAt: 'desc' }, { seq: 'desc' }],
  });
  if (!msg) throw new HttpError(409, '原互动已变化，无法生成询盘');
  const key = 'social:' + identityKey(t.assetId, t.id, msg.id);
  const existing = await tx.customerLeadAttribution.findUnique({ where: { leadKey: key } });
  if (existing?.customerId && existing.customerId !== customerId)
    throw new HttpError(409, '此次互动已关联其他客户，请先撤销错误关联');
  const candidates = msg.adId
    ? await tx.adDimension.findMany({ where: { adId: msg.adId }, orderBy: { syncedAt: 'desc' }, take: 10 })
    : [];
  const dim = new Set(candidates.map((x) => adAccountKey(x.accountId))).size === 1 ? candidates[0] : null;
  const record = await tx.customerLeadAttribution.upsert({
    where: { leadKey: key },
    create: {
      leadKey: key,
      customerId,
      status: 'MATCHED',
      matchMethod: 'MANUAL',
      confidence: 100,
      source: 'SOCIAL',
      platform: t.asset.platform,
      occurredAt: msg.sentAt,
      adId: msg.adId,
      adName: msg.adName || dim?.adName,
      accountId: dim?.accountId,
      adsetId: dim?.adsetId,
      adsetName: dim?.adsetName,
      campaignId: dim?.campaignId,
      campaignName: dim?.campaignName,
      creativeId: dim?.creativeId,
      creativeName: dim?.creativeName,
      answers: { interaction: t.kind, reference: msg.id },
    },
    update: { status: 'MATCHED', customerId, matchMethod: 'MANUAL' },
  });
  return record.id;
}
async function bindVisitor(tx: Tx, t: Thread, customerId: string) {
  const normalized = 'social:' + t.visitor.key;
  const kind = t.asset.platform === 'FACEBOOK' ? 'Facebook' : 'Instagram';
  const value = [t.asset.brand, t.asset.name, masked(t.visitor.externalId)].join(' · ').slice(0, 191);
  await tx.contactIdentity.upsert({
    where: { customerId_kind_normalized: { customerId, kind: 'SOCIAL', normalized } },
    create: { customerId, kind: 'SOCIAL', normalized, rawValue: value, source: 'SOCIAL_REVIEW' },
    update: { source: 'SOCIAL_REVIEW' },
  });
  const channel = await tx.crmChannel.findUnique({ where: { customerId_kind_normalized: { customerId, kind, normalized } } });
  if (!channel)
    await tx.crmChannel.create({
      data: { customerId, kind, normalized, value, source: 'SOCIAL_REVIEW', valid: true, available: true },
    });
  else if (channel.source === 'SOCIAL_UNLINKED') {
    await tx.crmChannel.update({ where: { id: channel.id }, data: { source: 'SOCIAL_REVIEW', valid: true, available: true } });
  }
}
async function unlinkVisitor(tx: Tx, t: Thread, customerId: string, visitorThreads: string[]) {
  await undoSocialFirstContact(tx, t.visitorId, customerId);
  const normalized = 'social:' + t.visitor.key;
  await tx.crmChannel.updateMany({
    where: { customerId, normalized, source: 'SOCIAL_REVIEW' },
    data: {
      valid: false,
      available: false,
      primaryContact: false,
      source: 'SOCIAL_UNLINKED',
    },
  });
  await tx.contactIdentity.updateMany({
    where: { customerId, normalized, kind: 'SOCIAL' },
    data: { source: 'SOCIAL_UNLINKED' },
  });
  // Undo only events created from this visitor. Existing inquiry/quote/order attribution remains immutable.
  const touches = await tx.socialAudit.findMany({
    where: {
      visitorId: t.visitorId,
      customerId,
      kind: { in: ['LINK', 'CREATE', 'INQUIRY'] },
    },
    select: { evidence: true },
  });
  const ids = touches.flatMap((row) => {
    const proof = row.evidence as { createdTouch?: unknown } | null;
    return typeof proof?.createdTouch === 'string' ? [proof.createdTouch] : [];
  });
  if (ids.length)
    await tx.customerLeadAttribution.updateMany({
      where: {
        id: { in: ids },
        customerId,
        source: 'SOCIAL',
      },
      data: { customerId: null, status: 'UNLINKED' },
    });
  await tx.socialThread.updateMany({ where: { id: { in: visitorThreads } }, data: { inquiryId: null } });
}
async function processReview(tx: Tx, user: Actor, v: Input, assetId: string): Promise<SocialIdentityResult> {
  await lockIdentity(tx);
  await lockAsset(tx, assetId);
  const t = await scopedSocialThread(tx, user, v.threadId);
  checkThreadVersion(t, v);
  if (user.role !== 'ADMIN' && !t.asset.grants.some((g) => g.canWrite && g.canReviewVisitors))
    throw new HttpError(403, '无权核对该账号的访客身份');
  const previous = t.visitor.customerId;
  if ((v.kind === 'LINK' || v.kind === 'CREATE' || v.kind === 'DEFER' || v.kind === 'IGNORE') && previous)
    throw new HttpError(409, '已存在客户关联，如需纠正请先解除错绑');
  if ((v.kind === 'UNLINK' || v.kind === 'INQUIRY') && !previous) throw new HttpError(409, '请先关联客户');
  if (v.kind === 'LINK' && !v.customerId) throw new HttpError(400, '请选择已有客户');
  if (v.kind === 'CREATE' && !v.name) throw new HttpError(400, '请填写核实后的客户姓名');
  if (v.kind === 'RESTORE' && t.visitor.status !== 'IGNORED') throw new HttpError(409, '此访客当前未被忽略');
  let customerId = v.kind === 'LINK' ? v.customerId! : previous;
  if (customerId) await lockCustomer(tx, customerId);
  const customer = customerId ? await tx.customer.findFirst({ where: { id: customerId, ...scope(user) } }) : null;
  if (customerId && !customer) throw new HttpError(404, '客户不可用');
  if (v.kind === 'LINK' || v.kind === 'CREATE') await checkPhone(tx, v.phone, customerId);
  const threads = await tx.socialThread.findMany({
    where: { assetId: t.assetId, visitorId: t.visitorId, deletedAt: null },
    select: { id: true },
  });
  const ids = threads.map((r) => r.id);
  const authorized = await tx.socialThread.count({ where: { AND: [socialThreadScope(user), { id: { in: ids } }] } });
  if (authorized !== ids.length) throw new HttpError(403, '该访客存在当前权限不可查看的互动，请由有权管理员核对');
  const period = await tx.socialMessage.aggregate({
    where: { threadId: { in: ids }, deletedAt: null },
    _min: { sentAt: true },
    _max: { sentAt: true },
  });
  const from = (period._min.sentAt ?? t.lastAt).toISOString(),
    to = (period._max.sentAt ?? t.lastAt).toISOString();
  const at = v.proof?.split('.')[0] || String(Date.now());
  const proof = proofFor(user, v, t, customer?.updatedAt.toISOString() ?? '', ids.length, at, from, to);
  const name = customer?.remarkName || customer?.name || v.name || t.visitor.name || '匿名访客';
  const makeInquiry = v.kind === 'INQUIRY' || (['LINK', 'CREATE'].includes(v.kind) && !!(v.inquiry || v.inquiryId));
  let linkedId: string | null = null;
  if (makeInquiry && v.inquiryId) {
    const existing = customerId
      ? await tx.customerLeadAttribution.findFirst({
          where: {
            OR: [{ id: v.inquiryId }, { leadKey: v.inquiryId }],
            customerId,
            status: 'MATCHED',
          },
          select: { id: true },
        })
      : null;
    if (!existing || (await visibleInquiryOwners(user, [existing.id], tx)).get(existing.id) !== customerId) {
      throw new HttpError(404, '请选择本客户已核实且有权查看的询盘');
    }
    linkedId = existing.id;
  }
  const message =
    labels[v.kind] +
    ' · ' +
    t.asset.brand +
    ' / ' +
    t.asset.name +
    ' · ' +
    name +
    ' · ' +
    ids.length +
    ' 条互动串' +
    (makeInquiry ? (v.inquiryId ? ' · 关联指定询盘' : ' · 将选中互动确认为一次询盘') : '');
  if (!v.proof) return { proof, confirmed: false, customerId, name, threads: ids.length, from, to, message };
  if (!/^\d{13}$/.test(at) || Date.now() - Number(at) >= 300_000 || Number(at) > Date.now() || !safeEqual(proof, v.proof))
    throw new HttpError(409, '预览已过期或目标已变化，请重新核对');
  if (v.kind === 'CREATE') {
    const now = new Date();
    const created = await tx.customer.create({
      data: {
        name: v.name!,
        phone: v.phone || '',
        ownerId: user.id,
        inquiryAt: new Date(from),
        source: t.asset.platform,
        sourceDetail:
          (t.asset.platform === 'FACEBOOK' ? 'Facebook' : 'Instagram') + ' · ' + (t.kind === 'DM' ? '私信' : '评论'),
        createdAt: now,
      },
    });
    customerId = created.id;
    await tx.stageHistory.create({
      data: { customerId, fromStage: null, toStage: created.stage, changedAt: now, changedBy: user.id },
    });
    await rememberCustomerContacts(tx, customerId, 'SOCIAL_REVIEW');
    await initializeFirstContact(tx, customerId, user.id);
  }
  if (v.kind === 'UNLINK' && previous) {
    await unlinkVisitor(tx, t, previous, ids);
    customerId = null;
  } else if ((v.kind === 'LINK' || v.kind === 'CREATE') && customerId) {
    await bindVisitor(tx, t, customerId);
    if (await tx.socialThread.count({ where: { visitorId: t.visitorId, kind: 'DM', pendingSince: { not: null } } }))
      await settleSocialFirstContact(tx, {
        assetId: t.assetId,
        threadId: t.id,
        customerId,
        visitorId: t.visitorId,
        actorId: user.id,
      });
  }
  const inquiryId = makeInquiry && customerId ? (linkedId ?? (await attachInquiry(tx, t, v, customerId))) : null;
  if (inquiryId) await tx.socialThread.update({ where: { id: t.id }, data: { inquiryId } });
  const status = customerId ? 'LINKED' : v.kind === 'IGNORE' ? 'IGNORED' : v.kind === 'DEFER' ? 'DEFERRED' : 'UNMATCHED';
  const changed = await tx.socialVisitor.updateMany({
    where: { id: t.visitorId, version: t.visitor.version },
    data: { customerId, status, version: { increment: 1 } },
  });
  if (!changed.count) throw new HttpError(409, '身份已被其他操作修改，请重新预览');
  await tx.socialThread.updateMany({
    where: { id: { in: ids } },
    data: { version: { increment: 1 }, ...(status === 'IGNORED' ? { pendingSince: null } : {}) },
  });
  if (t.visitor.status === 'IGNORED' && status !== 'IGNORED')
    for (const threadId of ids) await recomputeSocialWaiting(tx, threadId);
  await tx.socialAudit.create({
    data: {
      assetId: t.assetId,
      actorId: user.id,
      kind: v.kind,
      threadId: t.id,
      visitorId: t.visitorId,
      customerId,
      previousCustomerId: previous,
      reason: v.reason || labels[v.kind],
      evidence: {
        threads: ids.length,
        from,
        to,
        createdTouch: v.inquiryId ? null : inquiryId,
        linkedTouch: linkedId,
        ...(v.kind === 'CREATE'
          ? { origin: { platform: t.asset.platform, kind: t.kind, brand: t.asset.brand, account: t.asset.name } }
          : {}),
      },
    },
  });
  return { proof: '', confirmed: true, customerId, name, threads: ids.length, from, to, message };
}
export async function reviewSocialIdentity(user: Actor, input: unknown) {
  const v = schema.parse(input);
  if (['IGNORE', 'UNLINK'].includes(v.kind) && !v.reason) throw new HttpError(400, '请说明忽略或解除关联的原因');
  const entry = await db.socialThread.findFirst({
    where: { AND: [socialThreadScope(user), { id: v.threadId }] },
    select: { assetId: true },
  });
  if (!entry) throw new HttpError(404, '无法核对该记录');
  return retryTransaction(() => db.$transaction((tx) => processReview(tx, user, v, entry.assetId), { timeout: 15_000 }));
}
