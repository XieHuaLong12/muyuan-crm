import { allowedUnmatched, revokedWaMessages } from './wa-visibility';
import { recheckWaReceipt, reviewReason } from './webhook-receipt-service';
import { socialEvidence } from './crm-touch-service';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { type Actor, requireAdmin, scope, HttpError } from '@/lib/auth';
import { identityKey, metaLeadKey } from '@/lib/contact-identity';
import { manualEntry, sourceQuality, type SourceRecord } from '@/lib/crm-source';
import { feedbackStates, intakeGroups, intakeChannels, type IntakeChannel, type IntakeGroup } from '@/lib/crm-intake';
import { needsHuman, retryPendingMetaLeads } from './meta-lead-service';
import { SOURCE_REVIEW } from './meta-lead-source';
import { feedbackConnection } from './advertising-feedback-service';
import { socialHealth } from './social-inbox-service';
import { linkCandidates, linkUnmatchedNumber } from './inbox-service';
import { claimIdentityLead } from './identity-chain-service';
import { retryTransaction } from '@/lib/transaction-retry';
import { lockIdentity } from './contact-identity-service';

const id = z.string().trim().min(1).max(191);
const key = z.enum(['form', 'wa', 'source', 'review', 'replay', 'callback']);
const query = z
  .object({
    group: z.enum(Object.keys(intakeGroups) as [IntakeGroup, ...IntakeGroup[]]).default('all'),
    channel: z.enum(Object.keys(intakeChannels) as [IntakeChannel, ...IntakeChannel[]]).default('all'),
    page: z.coerce.number().int().min(1).max(100000).default(1),
  })
  .strict();
const eventQuery = z.object({ id, kind: key });
const PAGE = 20;
type Indexed = {
  kind: z.infer<typeof key>;
  id: string;
  bucket: Exclude<IntakeGroup, 'all'>;
  channel: Exclude<IntakeChannel, 'all'>;
  at: Date;
};
type LedgerRow = Omit<Indexed, 'at'> & {
  at: string;
  label: string;
  status: string;
  reason: string;
  customerId: string | null;
  customerName: string;
  preview: string;
  reference: string;
  adId: string | null;
  accountId: string | null;
  quality: keyof typeof sourceQuality | null;
  manual: SourceRecord | null;
  canRetry: boolean;
  claimKey: string | null;
  revision: string | null;
  fields: { name: string; value: string }[];
  submissionId: string | null;
};
const customer = { select: { id: true, name: true, remarkName: true, deletedAt: true } };
const preview = (value?: string | null) => value?.trim().slice(0, 300) || '';
const rawReason = (value: string) =>
  preview(value.replace(/(?:access_token|authorization|client_secret|api_key|token)\s*[=:]\s*[^\s&]+/gi, '[密钥已隐藏]'));
const title = (row: { name: string; remarkName: string | null } | null) => row?.remarkName || row?.name || '';
const mask = (value: string | null) => (value ? '•••• ' + value.slice(-4) : '待核实');
const reason: Record<string, string> = {
  NO_MATCH: '没有可信广告证据或唯一客户，先核对归属',
  INVALID_PHONE: '号码缺失或格式不明',
  AMBIGUOUS: '号码有多个候选客户',
  MESSAGE_ID_CONFLICT: '平台消息 ID 冲突',
  MANUAL: '人工确认归属',
  MATCHED: '按可信身份匹配',
  CROSS_SOURCE_DUPLICATE: '跨来源重复消息',
};

// A UNION of ids only. Chat text, raw callbacks and feedback payloads never enter the
// index. The primary event and an actual replay are different observations of ONE inquiry.
// Unresolved ad chats live in the WhatsApp review queue until identity is verified.
const intakeIndex = (excluded: string[]) => Prisma.sql`
  SELECT 'form' AS kind, e.id, 'form' AS channel, e.createdAt AS at,
    CASE WHEN e.error LIKE ${'%' + SOURCE_REVIEW + '%'} THEN 'pending'
      WHEN e.status='CREATED' THEN 'created' WHEN e.status='LINKED' THEN 'linked'
      WHEN e.status='SKIPPED' THEN 'duplicate'
      WHEN e.status='FAILED' AND e.error NOT LIKE '%AMBIGUOUS%' AND e.error NOT LIKE '%缺少可确认%' AND e.error NOT LIKE '%回收站%' THEN 'failed'
      ELSE 'pending' END AS bucket
    FROM MetaLeadEvent e LEFT JOIN Customer c ON c.id=e.customerId WHERE c.deletedAt IS NULL
  UNION ALL
  SELECT 'wa', w.id,'wa',w.createdAt,
    CASE WHEN w.status IN ('IGNORED','REJECTED') THEN 'ignored'
      WHEN w.reason='CROSS_SOURCE_DUPLICATE' THEN 'duplicate' WHEN w.status='IMPORTED' THEN 'linked'
      WHEN w.status='PENDING' THEN 'pending' ELSE 'failed' END
    FROM WhatsAppUnmatchedMessage w LEFT JOIN Customer c ON c.id=w.customerId WHERE c.deletedAt IS NULL
      AND NOT EXISTS(SELECT 1 FROM InboxBusinessPolicy rp WHERE rp.mode='REVOKED'
        AND rp.provider=w.provider AND rp.accountId=COALESCE(w.providerAccountId,w.accountPhone))
      AND NOT EXISTS(SELECT 1 FROM WhatsAppConversation v JOIN WhatsAppContact a ON v.contactId=a.id
        JOIN InboxBusinessPolicy p ON p.provider=a.provider AND p.accountId=a.accountId
        WHERE v.id=w.canonicalConversationId AND p.mode='REVOKED')
  UNION ALL
  SELECT 'callback',j.id,'wa',j.startedAt,'pending' FROM SyncJob j
    WHERE j.jobType='WEBHOOK_INBOX' AND j.provider IN ('WHATSAPP','GUPSHUP') AND j.status='REVIEW'
      AND NOT EXISTS(SELECT 1 FROM InboxBusinessPolicy rp WHERE rp.mode='REVOKED'
        AND JSON_CONTAINS(JSON_EXTRACT(j.detail,'$.accountKeys'),JSON_QUOTE(rp.key))=1)
  UNION ALL
  SELECT 'source', l.id, CASE WHEN l.source='CSV' THEN 'csv' WHEN l.source='CTWA' THEN 'wa' ELSE 'manual' END,l.createdAt,
    CASE WHEN l.matchMethod='CREATED' THEN 'created' WHEN l.customerId IS NULL THEN 'pending' ELSE 'linked' END
    FROM CustomerLeadAttribution l LEFT JOIN Customer c ON c.id=l.customerId
    WHERE c.deletedAt IS NULL AND (l.source IN ('CSV','MANUAL') OR (l.source='CTWA' AND l.customerId IS NOT NULL AND l.matchMethod<>'MANUAL'))
    ${excluded.length ? Prisma.sql`AND l.leadKey NOT IN (${Prisma.join(excluded)})` : Prisma.empty}
  UNION ALL
  SELECT 'replay', a.id,'form',a.createdAt,'duplicate'
    FROM IdentityAudit a LEFT JOIN Customer c ON c.id=a.toCustomerId WHERE a.entityType='META_REPLAY' AND c.deletedAt IS NULL
  UNION ALL
  SELECT 'review',r.id,'review',r.createdAt,CASE WHEN r.status='PENDING' THEN 'pending' WHEN r.status='IGNORED' THEN 'ignored' ELSE 'linked' END
    FROM CrmReview r
`;
export async function growthLedger(user: Actor, input: unknown) {
  requireAdmin(user);
  const q = query.parse(input);
  const channel = q.channel === 'all' ? Prisma.empty : Prisma.sql` AND channel=${q.channel}`;
  const group = q.group === 'all' ? Prisma.empty : Prisma.sql` AND bucket=${q.group}`;
  const evidence = await socialEvidence(user);
  const revoked = await revokedWaMessages();
  const muted = revoked
    ? await db.whatsAppMessage.findMany({
        where: {
          AND: [revoked],
          direction: 'INBOUND',
          sourceMessageId: { not: null },
          customer: { leadAttributions: { some: { source: 'CTWA' } } },
        },
        select: { source: true, providerAccountId: true, sourceMessageId: true },
      })
    : [];
  const excluded = muted.flatMap((m) =>
    m.providerAccountId && m.sourceMessageId ? ['ctwa:' + identityKey(m.source, m.providerAccountId, m.sourceMessageId)] : [],
  );
  const index = intakeIndex(excluded);
  const leadsAllowed: Prisma.CustomerLeadAttributionWhereInput = {
    AND: [evidence.leads, ...(excluded.length ? [{ leadKey: { notIn: excluded } }] : [])],
  };
  const [counts, events, known, channels] = await Promise.all([
    db.$queryRaw<{ bucket: Exclude<IntakeGroup, 'all'>; total: bigint }[]>`
      SELECT bucket,COUNT(*) AS total FROM (${index}) s WHERE 1=1 ${channel} GROUP BY bucket`,
    db.$queryRaw<Indexed[]>`
      SELECT * FROM (${index}) s WHERE 1=1 ${channel} ${group} ORDER BY at DESC,kind,id DESC LIMIT ${PAGE} OFFSET ${(q.page - 1) * PAGE}`,
    db.customerLeadAttribution.groupBy({
      by: ['status', 'source', 'confidence'],
      where: { customer: scope(user), adId: { not: null }, ...leadsAllowed },
      _count: { _all: true },
    }),
    socialHealth(user),
  ]);
  const ids = (name: Indexed['kind']) => events.filter((e) => e.kind === name).map((e) => e.id);
  const [callbacks, forms, chats, replays, reviews, recentSync, manualCount, unknownCount] = await Promise.all([
    db.syncJob.findMany({
      where: { id: { in: ids('callback') }, jobType: 'WEBHOOK_INBOX', status: 'REVIEW' },
      select: { id: true, provider: true, error: true, completedAt: true },
    }),
    db.metaLeadEvent.findMany({
      where: { id: { in: ids('form') } },
      select: {
        id: true,
        leadgenId: true,
        formId: true,
        pageId: true,
        adId: true,
        campaignId: true,
        customer,
        status: true,
        error: true,
        receivedVia: true,
        metaCreatedAt: true,
        attempts: true,
      },
    }),
    db.whatsAppUnmatchedMessage.findMany({
      where: { ...(await allowedUnmatched()), id: { in: ids('wa') } },
      select: {
        id: true,
        provider: true,
        providerAccountId: true,
        status: true,
        customerId: true,
        peerPhone: true,
        peerName: true,
        reason: true,
        content: true,
        direction: true,
        sentAt: true,
        updatedAt: true,
      },
    }),
    db.identityAudit.findMany({
      where: { entityType: 'META_REPLAY', id: { in: ids('replay') } },
      select: { id: true, reason: true, toCustomerId: true, entityId: true },
    }),
    db.crmReview.findMany({ where: { id: { in: ids('review') } }, select: { id: true, reason: true, status: true } }),
    db.syncJob.findFirst({
      where: { provider: 'META', jobType: { in: ['LEAD_POLL', 'LEAD_RETRY'] } },
      orderBy: { startedAt: 'desc' },
      select: { status: true, startedAt: true },
    }),
    db.customerLeadAttribution.count({
      where: { customer: scope(user), source: 'MANUAL', status: 'MANUAL', NOT: { platform: '未知来源' } },
    }),
    db.customerLeadAttribution.count({
      where: {
        customer: scope(user),
        adId: null,
        ...leadsAllowed,
        OR: [{ source: { not: 'MANUAL' } }, { platform: '未知来源' }],
      },
    }),
  ]);
  const leads = await db.customerLeadAttribution.findMany({
    where: {
      ...leadsAllowed,
      OR: [{ id: { in: ids('source') } }, { leadKey: { in: forms.map((f) => metaLeadKey(f.leadgenId)) } }],
    },
    select: {
      id: true,
      leadKey: true,
      customer: true,
      customerId: true,
      status: true,
      confidence: true,
      occurredAt: true,
      matchMethod: true,
      source: true,
      platform: true,
      accountId: true,
      campaignName: true,
      campaignId: true,
      adsetName: true,
      adsetId: true,
      adId: true,
      adName: true,
      formId: true,
      formName: true,
      updatedAt: true,
      answers: true,
    },
  });
  const submissions = await db.leadSubmission.findMany({
    where: { eventKey: { in: leads.map((l) => l.leadKey) }, customer: scope(user) },
    select: { id: true, eventKey: true, ordinal: true, customerId: true },
  });
  const rows: LedgerRow[] = [];
  for (const evt of events) {
    if (evt.kind === 'callback') {
      const job = callbacks.find((j) => j.id === evt.id);
      if (job)
        rows.push({
          ...evt,
          at: evt.at.toISOString(),
          status: 'REVIEW',
          label: job.provider === 'GUPSHUP' ? 'Gupshup 接收账号' : 'WhatsApp 接收账号',
          reason: reviewReason(job.error),
          preview: '仅按到达时的接收身份重核，不能改投其他业务号',
          customerId: null,
          customerName: '',
          reference: '',
          adId: null,
          accountId: null,
          manual: null,
          quality: null,
          fields: [],
          canRetry: false,
          claimKey: null,
          revision: job.completedAt?.toISOString() ?? null,
          submissionId: null,
        });
      continue;
    }
    const form = forms.find((f) => evt.kind === 'form' && f.id === evt.id);
    const chat = chats.find((m) => evt.kind === 'wa' && m.id === evt.id);
    const replay = replays.find((a) => evt.kind === 'replay' && a.id === evt.id);
    const review = reviews.find((r) => evt.kind === 'review' && r.id === evt.id);
    const lead = leads.find((l) =>
      form ? l.leadKey === metaLeadKey(form.leadgenId) : evt.kind === 'source' && l.id === evt.id,
    );
    if (!form && !chat && !replay && !review && !lead) continue;
    const person = form?.customer || lead?.customer || null;
    if (person?.deletedAt) continue;
    const customerId = person?.id || chat?.customerId || replay?.toCustomerId || null;
    const data = lead?.source === 'MANUAL' ? manualEntry(lead.answers) : null;
    const manual =
      data && lead?.occurredAt
        ? { ...data, leadKey: lead.leadKey, occurredAt: lead.occurredAt.toISOString(), revision: lead.updatedAt.toISOString() }
        : null;
    const quality = lead
      ? manual
        ? manual.channel === 'UNKNOWN'
          ? 'unknown'
          : 'manual'
        : lead.adId
          ? lead.confidence === 100 && lead.status === 'MATCHED'
            ? 'matched'
            : 'candidate'
          : 'unknown'
      : null;
    const ref = lead?.leadKey || form?.leadgenId || replay?.entityId || evt.id;
    const fields: { name: string; value: string }[] = [];
    const field = (name: string, value?: string | null) => {
      if (value) fields.push({ name, value });
    };
    field('来源账号', form?.pageId || lead?.accountId || (chat ? mask(chat.providerAccountId) : ''));
    field('表单', lead?.formName || lead?.formId || form?.formId);
    field('广告系列', lead?.campaignName || lead?.campaignId || form?.campaignId);
    field('广告组', lead?.adsetName || lead?.adsetId);
    field('广告', lead?.adName || lead?.adId || form?.adId);
    field('原始事件', ref);
    if (chat) field('对方号码', mask(chat.peerPhone));
    if (manual)
      field(
        'UTM',
        [manual.utmSource, manual.utmMedium, manual.utmCampaign, manual.utmContent, manual.utmTerm].filter(Boolean).join(' / '),
      );
    const submission = submissions.find((s) => s.eventKey === lead?.leadKey && s.customerId === customerId);
    const received = lead?.occurredAt || form?.metaCreatedAt || chat?.sentAt;
    const status = form?.status || chat?.status || review?.status || lead?.status || 'SKIPPED';
    const cause = form?.error || review?.reason || replay?.reason || (chat ? reason[chat.reason] || chat.reason : '');
    rows.push({
      ...evt,
      at: (received || evt.at).toISOString(),
      label: chat
        ? 'WhatsApp · ' + chat.provider
        : lead?.source === 'CTWA'
          ? 'WhatsApp 广告直达'
          : [intakeChannels[evt.channel], lead?.platform, form ? (form.receivedVia === 'POLL' ? '补拉' : '推送') : '']
              .filter(Boolean)
              .join(' · '),
      status,
      reason:
        rawReason(cause) ||
        (submission ? '第 ' + submission.ordinal + ' 次留资' : manual?.description || intakeGroups[evt.bucket]),
      customerId,
      customerName: title(person) || chat?.peerName || '',
      preview: preview(chat?.content || lead?.adName || lead?.formName),
      reference: ref,
      adId: quality === 'matched' ? lead!.adId : null,
      accountId: lead?.accountId || null,
      manual,
      quality,
      fields,
      canRetry: !!form && ['RECEIVED', 'FAILED'].includes(status) && !needsHuman(form.error),
      claimKey: form && lead && !customerId && !form.error.includes(SOURCE_REVIEW) ? lead.leadKey : null,
      revision: chat?.updatedAt.toISOString() || null,
      submissionId: submission?.id || null,
    });
  }
  const totals = Object.fromEntries(Object.keys(intakeGroups).map((k) => [k, 0])) as Record<IntakeGroup, number>;
  for (const row of counts) {
    totals[row.bucket] = Number(row.total);
    totals.all += Number(row.total);
  }
  const verified = known.filter((k) => k.status === 'MATCHED' && k.confidence === 100).reduce((n, t) => n + t._count._all, 0);
  const possible = known.reduce((n, t) => n + t._count._all, 0) - verified;
  const { timezone } = await db.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { timezone: true } });
  return {
    totals,
    rows,
    page: q.page,
    pageSize: PAGE,
    timezone,
    channels,
    quality: { matched: verified, manual: manualCount, unknown: unknownCount, candidate: possible },
    sync: recentSync ? { at: recentSync.startedAt.toISOString(), status: recentSync.status } : null,
    formConfigured: !!(process.env.META_PAGE_ACCESS_TOKEN && process.env.META_PAGE_ID),
  };
}
export type GrowthLedger = Awaited<ReturnType<typeof growthLedger>>;

const check = eventQuery.extend({ q: z.string().trim().max(100).default('') }).strict();
export async function intakePreview(user: Actor, input: unknown) {
  requireAdmin(user);
  const v = check.parse(input);
  if (v.kind !== 'wa') throw new HttpError(400, '当前事件不是 WhatsApp 会话');
  const item = await db.whatsAppUnmatchedMessage.findFirst({ where: { ...(await allowedUnmatched()), id: v.id } });
  if (!item || item.status !== 'PENDING') throw new HttpError(409, '待核对会话已更新');
  if (!['gupshup', 'cloud_api'].includes(item.provider)) throw new HttpError(400, '本地桥接消息请从数据质量页处理');
  const ref = item.canonicalConversationId ? 'thread:' + item.canonicalConversationId : item.peerPhone || item.conversationId;
  const [matches, items] = await Promise.all([
    linkCandidates(user, { key: ref, q: v.q }),
    db.whatsAppUnmatchedMessage.findMany({
      where: {
        ...(await allowedUnmatched()),
        status: 'PENDING',
        provider: { in: ['gupshup', 'cloud_api'] },
        ...(item.canonicalConversationId
          ? { canonicalConversationId: item.canonicalConversationId }
          : { OR: [{ peerPhone: ref }, { conversationId: ref }] }),
      },
      select: { id: true, provider: true, providerAccountId: true, conversationId: true, updatedAt: true },
      take: 201,
    }),
  ]);
  if (
    !items.length ||
    items.length > 200 ||
    items.some(
      (i) =>
        i.provider !== item.provider ||
        i.providerAccountId !== item.providerAccountId ||
        i.conversationId !== item.conversationId,
    )
  )
    throw new HttpError(409, '多个接收身份或超出批量范围，请从数据质量页逐条核对');
  return {
    ...matches,
    expected: items.map((i) => ({ id: i.id, version: i.updatedAt.toISOString() })),
    canCreate: item.direction === 'inbound' && !!item.peerPhone && !matches.candidates.some((c) => c.samePhone),
  };
}
export type IntakePreview = Awaited<ReturnType<typeof intakePreview>>;
const edit = z.discriminatedUnion('action', [
  z.object({ action: z.literal('retry'), id }),
  z.object({ action: z.literal('recheck'), id, version: z.string().datetime() }),
  z.object({ action: z.literal('claim'), customerId: id, leadKey: id, reason: z.string().trim().min(2).max(500) }),
  z.object({ action: z.literal('restore'), id, version: z.string().datetime(), reason: z.string().trim().min(2).max(300) }),
  ...(['link', 'create', 'ignore'] as const).map((action) =>
    z.object({
      action: z.literal(action),
      id,
      customerId: id.optional(),
      expected: z
        .array(z.object({ id, version: z.string().datetime() }))
        .min(1)
        .max(200),
    }),
  ),
]);
export async function handleIntake(user: Actor, input: unknown) {
  requireAdmin(user);
  const v = edit.parse(input);
  if (v.action === 'recheck') return recheckWaReceipt(user, v.id, v.version);
  if (v.action === 'retry') {
    const result = await retryPendingMetaLeads({ eventId: v.id, limit: 1 }, user);
    if (result.status === 'NOT_CONNECTED') throw new HttpError(409, '缺少表单读取授权，未进行重试');
    if (result.failed) throw new HttpError(409, '重试仍失败，查看最近记录核对原因');
    if (!result.succeeded) throw new HttpError(409, '事件不符合重试条件，请先刷新核对');
    return { message: '表单事件已重新处理' };
  }
  if (v.action === 'claim') {
    const lead = await db.customerLeadAttribution.findUnique({ where: { leadKey: v.leadKey } });
    if (!lead || lead.customerId || lead.source === 'MANUAL' || lead.source === 'CTWA')
      throw new HttpError(409, '该留资不可从此处认领');
    const event = lead.leadId ? await db.metaLeadEvent.findUnique({ where: { leadgenId: lead.leadId } }) : null;
    if (!event || event.error.includes(SOURCE_REVIEW)) throw new HttpError(409, '请先核对来源冲突');
    await claimIdentityLead(v, user);
    return { message: '已确认表单归属' };
  }
  if (v.action === 'restore') {
    return retryTransaction(() =>
      db.$transaction(async (tx) => {
        await lockIdentity(tx);
        const row = await tx.whatsAppUnmatchedMessage.findFirst({
          where: {
            ...(await allowedUnmatched(tx)),
            id: v.id,
            updatedAt: new Date(v.version),
            status: { in: ['IGNORED', 'REJECTED'] },
            customerId: null,
          },
        });
        if (!row) throw new HttpError(409, '该消息已处理或状态已变更');
        await tx.whatsAppUnmatchedMessage.update({ where: { id: v.id }, data: { status: 'PENDING' } });
        await tx.identityAudit.create({
          data: {
            entityType: 'INBOX_REVIEW',
            entityId: v.id,
            actorId: user.id,
            reason: v.reason,
            detail: { from: row.status, to: 'PENDING' },
          },
        });
        return { message: '已恢复至待确认，尚未创建或关联客户' };
      }),
    );
  }
  if (v.action === 'link' && !v.customerId) throw new HttpError(400, '请选择要关联的客户');
  const item = await db.whatsAppUnmatchedMessage.findFirst({
    where: { ...(await allowedUnmatched()), id: v.id, status: 'PENDING' },
  });
  if (!item || !v.expected.some((x) => x.id === v.id)) throw new HttpError(409, '请重新预览当前会话');
  const ref = item.canonicalConversationId ? 'thread:' + item.canonicalConversationId : item.peerPhone || item.conversationId;
  const result = await linkUnmatchedNumber(user, {
    action: v.action,
    key: ref,
    customerId: v.customerId,
    expected: v.expected,
  });
  return { message: v.action === 'ignore' ? '已忽略所选会话，未计入客户' : '已关联 ' + result.linked + ' 条消息' };
}

const diag = z
  .object({ page: z.coerce.number().int().min(1).max(100000).default(1), status: z.string().max(24).default('') })
  .strict();
/** Diagnostics are read-only. Do not call deliver/recompute from a report. */
export async function feedbackDiagnostics(user: Actor, input: unknown) {
  requireAdmin(user);
  const v = diag.parse(input);
  if (v.status && !Object.hasOwn(feedbackStates, v.status)) throw new HttpError(400, '未知回传状态');
  const base = { customer: scope(user) };
  const [counts, rows] = await Promise.all([
    db.advertisingFeedback.groupBy({ by: ['status'], where: base, _count: { _all: true } }),
    db.advertisingFeedback.findMany({
      where: { ...base, ...(v.status ? { status: v.status } : {}) },
      orderBy: [{ eventTime: 'desc' }, { id: 'desc' }],
      take: PAGE,
      skip: (v.page - 1) * PAGE,
      select: {
        id: true,
        eventId: true,
        eventName: true,
        eventTime: true,
        status: true,
        response: true,
        leadKey: true,
        orderId: true,
        customerId: true,
        customer,
        retryCount: true,
        nextAttemptAt: true,
        sentAt: true,
      },
    }),
  ]);
  const summary = Object.fromEntries(counts.map((r) => [r.status, r._count._all]));
  return {
    connected: feedbackConnection(),
    summary,
    page: v.page,
    pageSize: PAGE,
    total: counts.reduce((n, r) => n + r._count._all, 0),
    rows: rows.map((r) => {
      const response = r.response as { error?: string } | null;
      const code = typeof response?.error === 'string' && /^[A-Z0-9_]{2,80}$/.test(response.error) ? response.error : '';
      return {
        id: r.id,
        eventId: r.eventId,
        name: title(r.customer),
        customerId: r.customerId,
        type: r.eventName,
        at: r.eventTime.toISOString(),
        leadKey: r.leadKey,
        orderId: r.orderId,
        status: r.status,
        retries: r.retryCount,
        code,
        sentAt: r.sentAt?.toISOString() || '',
        next: r.nextAttemptAt?.toISOString() || '',
      };
    }),
  };
}
export type FeedbackDiagnostics = Awaited<ReturnType<typeof feedbackDiagnostics>>;
export async function importRuns(user: Actor, input: unknown) {
  requireAdmin(user);
  const { page } = z
    .object({ page: z.coerce.number().int().min(1).max(100000).default(1) })
    .strict()
    .parse(input);
  const [total, runs] = await Promise.all([
    db.metaImportRun.count(),
    db.metaImportRun.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * PAGE, take: PAGE }),
  ]);
  const people = await db.user.findMany({ where: { id: { in: runs.map((t) => t.userId) } }, select: { id: true, name: true } });
  const schema = z.object({ created: z.number(), repeated: z.number(), skipped: z.number() });
  const rows = runs.map((run) => {
    let values = run.resultPayload;
    if (!values)
      try {
        values = JSON.parse(run.result);
      } catch {
        /* older records may lack the JSON detail */
      }
    const parsed = schema.safeParse(values);
    return {
      key: run.id.slice(-10),
      at: run.createdAt.toISOString(),
      by: people.find((p) => p.id === run.userId)?.name || '已停用',
      counts: parsed.success ? parsed.data : null,
    };
  });
  return { total, page, pageSize: PAGE, rows };
}
export type ImportRuns = Awaited<ReturnType<typeof importRuns>>;
