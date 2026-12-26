import { createHmac } from 'node:crypto';
import { Prisma, type SocialAsset } from '@prisma/client';
import { z } from 'zod';
import { type Actor, HttpError, requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { safeEqual } from '@/lib/secret';
import { retryTransaction } from '@/lib/transaction-retry';
import type { SocialAdminData, SocialAccount, SocialAdminResult } from '@/lib/social-admin';
import {
  beginSocialAuthorization,
  bindSocialAssets,
  cancelSocialSelections,
  pendingSocialAuthorization,
  socialConfig,
} from './social-oauth-service';
import {
  activeAsset,
  asRecord,
  assetScope,
  DAY,
  currentAppId,
  graphEnabled,
  health,
  lockAsset,
  masked,
  readAllowed,
  requiredPermissions,
  sendsEnabled,
  socialBasePermissions,
  socialHref,
  strings,
} from './social-policy';
import { assetToken, captureGraph, graphItems, requestGraph, socialGet, SocialGraphError } from './social-graph-service';
import { replaySocialEvents } from './social-events-service';
import { historyStatus, syncSocialHistory } from './social-history-service';
import { resumeSocialPurge } from './social-purge-service';
import { reconcileSocialAction } from './social-reconcile-service';

const id = z.string().trim().min(1).max(191);
const selected = z.object({ assetId: id, version: z.number().int().positive() });
const inputSchema = z.discriminatedUnion('action', [
  selected.extend({ action: z.literal('PROBE') }).strict(),
  selected
    .extend({
      action: z.literal('REVIEW'),
      level: z.enum(['DEVELOPER', 'STANDARD', 'ADVANCED']),
      published: z.boolean(),
      reference: z
        .string()
        .trim()
        .min(3)
        .max(48)
        .regex(/^[a-zA-Z0-9_.-]+$/),
      confirmed: z.literal(true),
    })
    .strict(),
  selected.extend({ action: z.literal('SUBSCRIBE'), confirmed: z.literal(true) }).strict(),
  selected.extend({ action: z.literal('ACTIVATE'), confirmed: z.literal(true) }).strict(),
  selected.extend({ action: z.literal('WRITE'), enabled: z.boolean(), confirmed: z.literal(true) }).strict(),
  selected
    .extend({
      action: z.literal('GRANT'),
      userId: id,
      access: z.enum(['NONE', 'READ', 'WRITE']),
      visitors: z.boolean(),
      confirmed: z.literal(true),
    })
    .strict(),
  selected.extend({ action: z.literal('REVOKE'), confirmed: z.literal(true) }).strict(),
  selected.extend({ action: z.literal('REPLAY') }).strict(),
  selected.extend({ action: z.literal('HISTORY'), kind: z.enum(['DM', 'COMMENT']), restart: z.boolean().optional() }).strict(),
  selected
    .extend({ action: z.literal('RESOLVE_GAP'), reason: z.string().trim().min(3).max(400), confirmed: z.literal(true) })
    .strict(),
  selected
    .extend({
      action: z.literal('RECONCILE'),
      operationId: id,
      externalId: z.string().trim().min(1).max(512),
      confirmed: z.literal(true),
    })
    .strict(),
]);
type Tx = Prisma.TransactionClient;
type Managed = Prisma.SocialAssetGetPayload<{
  include: {
    grants: true;
    events: true;
    actions: true;
  };
}>;
const readable = (a: SocialAsset) => ({
  dm: readAllowed(a, 'DM'),
  comments: readAllowed(a, 'COMMENT'),
});
const commentField = (a: SocialAsset) => (a.platform === 'INSTAGRAM' ? 'comments' : 'feed');
export function desiredFields(a: SocialAsset) {
  const r = readable(a);
  return [
    ...(r.comments ? [commentField(a)] : []),
    ...(r.dm
      ? ['messages', ...(a.platform === 'FACEBOOK' ? ['message_echoes', 'message_deliveries', 'message_reads'] : [])]
      : []),
  ];
}
function probeOk(a: SocialAsset) {
  const checked = asRecord(asRecord(a.evidence).probe);
  const subscriptions = strings(a.subscriptions);
  return (
    !!a.lastVerifiedAt &&
    Date.now() - a.lastVerifiedAt.getTime() < DAY &&
    checked.identity === true &&
    ((checked.dm === true && subscriptions.includes('messages')) ||
      (checked.comments === true && subscriptions.includes(commentField(a))))
  );
}
function accountView(a: Managed): SocialAccount {
  const grants = strings(a.permissions),
    evidence = asRecord(a.evidence),
    probe = asRecord(evidence.probe),
    callbacks = asRecord(evidence.callbacks);
  const receipt = asRecord(evidence.sent),
    review = asRecord(evidence.review);
  const time = (v: unknown) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);
  const restrictions = Object.entries(asRecord(evidence.restrictions)).flatMap(([action, raw]) => {
    const restriction = asRecord(raw),
      until = time(restriction.until);
    if (typeof restriction.reason !== 'string' || (until && Date.parse(until) <= Date.now())) return [];
    return [{ action, reason: restriction.reason, until }];
  });
  const gaps = Array.isArray(evidence.gaps)
    ? evidence.gaps.flatMap((raw) => {
        const gap = asRecord(raw),
          from = time(gap.from),
          to = time(gap.to);
        return from && to ? [{ from, to }] : [];
      })
    : [];
  const required = [
    ...new Set([
      ...socialBasePermissions,
      ...requiredPermissions(a.platform, 'INVITE'),
      ...requiredPermissions(a.platform, 'WRITE'),
    ]),
  ];
  const checks = [
    { label: '资产归属', key: 'identity' },
    { label: '会话历史', key: 'dm' },
    { label: '帖子列表', key: 'comments' },
    { label: '回调订阅', key: 'subscription' },
  ].map(({ label, key }) => ({
    label,
    state: probe[key] === true ? '已核对' : typeof probe[key] === 'string' ? String(probe[key]) : '未检查',
    time: a.lastVerifiedAt?.toISOString() || null,
  }));
  const capabilities = [
    { label: '接收私信', purpose: 'DM', action: 'RECEIVE', at: callbacks.DM },
    { label: '发送私信', purpose: 'DM', action: 'DM', at: receipt.DM },
    { label: '读取评论', purpose: 'COMMENT', action: 'RECEIVE', at: callbacks.COMMENT },
    { label: '公开回复', purpose: 'WRITE', action: 'PUBLIC', at: receipt.PUBLIC },
    { label: '评论私下邀请', purpose: 'INVITE', action: 'INVITE', at: receipt.INVITE },
    { label: '隐藏评论', purpose: 'WRITE', action: 'HIDE', at: receipt.HIDE },
    { label: '恢复评论', purpose: 'WRITE', action: 'UNHIDE', at: receipt.UNHIDE },
    ...(a.platform === 'FACEBOOK' ? [{ label: '点赞', purpose: 'WRITE' as const, action: 'LIKE', at: receipt.LIKE }] : []),
  ] as const;
  const tasks = strings(a.tasks),
    fields = strings(a.subscriptions);
  const restriction = (c: (typeof capabilities)[number]) => {
    if (!activeAsset(a)) return '账号未启用或需重授权';
    if (!fields.includes(c.purpose === 'DM' ? 'messages' : commentField(a))) return '缺少回调订阅';
    if (c.purpose === 'INVITE' && !fields.includes('messages')) return '缺少私信订阅';
    if (c.action === 'RECEIVE') return '';
    if (a.gapSince || a.state === 'INTERRUPTED') return '存在同步缺口';
    if (!a.writeEnabled || !sendsEnabled() || a.state === 'READ_ONLY') return '外发已关闭';
    if (c.purpose === 'WRITE' && !tasks.some((t) => ['MODERATE', 'MANAGE'].includes(t))) return '缺少管理任务';
    if (c.purpose !== 'WRITE' && !tasks.includes('MESSAGING')) return '缺少消息任务';
    return restrictions.find((item) => item.action === c.action)?.reason || '';
  };
  return {
    ...health(a),
    enabled: a.enabled,
    writeEnabled: a.writeEnabled,
    version: a.authVersion,
    external: masked(a.externalId),
    page: masked(a.pageId),
    app: masked(a.appId),
    principal: masked(a.principal),
    apiVersion: a.apiVersion,
    level: a.accessLevel,
    restrictions,
    gaps,
    review:
      time(review.time) && typeof review.reference === 'string'
        ? { time: String(review.time), published: review.published === true, reference: review.reference }
        : null,
    permissions: grants,
    required,
    tasks: strings(a.tasks),
    subscriptions: strings(a.subscriptions),
    checkedAt: a.lastVerifiedAt?.toISOString() ?? null,
    callbackAt: a.lastCallbackAt?.toISOString() ?? null,
    expiresAt: a.tokenExpiresAt?.toISOString() ?? null,
    eligible: probeOk(a),
    permissionsByAction: capabilities.map((c) => ({
      label: c.label,
      missing: requiredPermissions(a.platform, c.purpose).filter((p) => !grants.includes(p)),
      evidence: time(c.at) || '',
      restriction: restriction(c),
    })),
    members: a.grants
      .filter((g) => !g.revokedAt)
      .map((g) => ({ userId: g.userId, canWrite: g.canWrite, canReviewVisitors: g.canReviewVisitors })),
    checks,
    issues: a.events.map((e) => ({
      id: e.id,
      kind: e.kind,
      status: e.status,
      time: e.receivedAt.toISOString(),
      reason: e.reason,
    })),
    cursors: [historyStatus(a, 'DM'), historyStatus(a, 'COMMENT')],
    unresolved: a.actions
      .filter(
        (x) =>
          activeAsset(a) && readAllowed(a, x.kind === 'DM' ? 'DM' : 'COMMENT') && (x.kind !== 'INVITE' || readAllowed(a, 'DM')),
      )
      .map((x) => ({
        id: x.id,
        kind: x.kind,
        status: x.status,
        href: socialHref(x.threadId),
        time: x.createdAt.toISOString(),
        reason: x.reason,
      })),
  };
}
export async function socialAdmin(user: Actor): Promise<SocialAdminData> {
  requireAdmin(user);
  const conf = socialConfig();
  const [members, assets, authorization] = await Promise.all([
    db.user.findMany({ where: { role: 'SALES', isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    db.socialAsset.findMany({
      where: assetScope(user),
      orderBy: [{ brand: 'asc' }, { name: 'asc' }],
      include: {
        grants: true,
        events: {
          where: { status: { in: ['FAILED', 'REVIEW', 'RETRY', 'IGNORED', 'PENDING'] } },
          take: 10,
          orderBy: { receivedAt: 'desc' },
        },
        actions: { where: { status: { in: ['PENDING', 'UNKNOWN'] } }, take: 10, orderBy: { createdAt: 'desc' } },
      },
    }),
    pendingSocialAuthorization(user),
  ]);
  return {
    members,
    accounts: assets.map(accountView),
    authorization,
    isolated: process.env.CRM_ISOLATED === '1',
    canConnect: conf.canConnect,
    graph: graphEnabled(),
    send: sendsEnabled(),
    missing: conf.missing,
    apiVersion: conf.apiVersion,
    callback: conf.callback,
  };
}
async function checkedAsset(tx: Tx, id: string, version: number) {
  await lockAsset(tx, id);
  const a = await tx.socialAsset.findFirst({ where: { id, appId: currentAppId(), workspaceId: 'system' } });
  if (!a || a.state === 'REVOKED') throw new HttpError(404, '账号不存在或已撤权');
  if (a.authVersion !== version) throw new HttpError(409, '授权已变更，请刷新设置后再处理');
  return a;
}
async function verifyAccount(a: SocialAsset) {
  const me = await socialGet(
    a,
    'me',
    { fields: 'id' + (a.platform === 'INSTAGRAM' ? ',instagram_business_account{id}' : '') },
    true,
  );
  if (
    me.id !== a.pageId ||
    (a.platform === 'INSTAGRAM' ? asRecord(me.instagram_business_account).id !== a.externalId : me.id !== a.externalId)
  ) {
    throw new SocialGraphError('EXPIRED', '凭据与目标主页或专业账号不匹配，请重新授权');
  }
}
async function subscriptions(a: SocialAsset) {
  const apps = await socialGet(a, a.pageId + '/subscribed_apps', { fields: 'id,subscribed_fields', limit: '100' }, true);
  const mine = graphItems(apps).find((app) => app.id === a.appId);
  if ((mine && !Array.isArray(mine.subscribed_fields)) || (!mine && asRecord(apps.paging).next)) {
    throw new SocialGraphError('RESPONSE', '无法核实既有订阅，已停止变更以保护原有线索回调');
  }
  return strings(mine?.subscribed_fields);
}
async function subscribe(a: SocialAsset) {
  if (!socialBasePermissions.every((p) => strings(a.permissions).includes(p)))
    throw new HttpError(409, '缺少主页列表或回调管理权限');
  const existing = await subscriptions(a),
    required = desiredFields(a);
  if (!required.length) throw new HttpError(409, '该账号尚无可订阅的读取权限');
  const merged = Array.from(new Set([...existing, ...required]));
  if (merged.length !== existing.length) {
    const response = await requestGraph(a.apiVersion, assetToken(a, true), a.pageId + '/subscribed_apps', {
      form: { subscribed_fields: merged.join(',') },
    });
    if (response.success !== true) throw new SocialGraphError('RESPONSE', '平台未确认订阅，请重新核验');
  }
  const verified = await subscriptions(a);
  if (!merged.every((f) => verified.includes(f)))
    throw new SocialGraphError('RESPONSE', '平台返回的订阅字段不完整，请核查原有及新增字段');
  return verified;
}
async function probe(user: Actor, a: SocialAsset, writeSubscription: boolean): Promise<SocialAdminResult> {
  return captureGraph(a, writeSubscription ? 'SUBSCRIBE' : 'PROBE', async () => {
    await verifyAccount(a);
    // Keep the OAuth grant snapshot separate from current effective grants. A failed read
    // suspends only its own permission. Only a successful probe of that edge can restore it.
    const readKey =
      a.platform === 'INSTAGRAM'
        ? { DM: 'instagram_manage_messages', COMMENT: 'instagram_manage_comments' }
        : { DM: 'pages_messaging', COMMENT: 'pages_read_user_content' };
    const kinds = ['DM', 'COMMENT'] as const;
    const previouslyHeld = strings(asRecord(a.evidence).suspendedPermissions).filter((p) => Object.values(readKey).includes(p));
    const granted = [...new Set([...strings(a.permissions), ...previouslyHeld])];
    const r = readable({ ...a, permissions: granted });
    const fields = writeSubscription ? await subscribe(a) : await subscriptions(a);
    const quickRead = async (authorized: boolean, exec: () => Promise<unknown>) => {
      if (!authorized) return '无权限';
      try {
        await exec();
        return true;
      } catch (error) {
        if (error instanceof SocialGraphError && ['PERMISSION', 'NOT_FOUND'].includes(error.category)) return error.message;
        throw error;
      }
    };
    const dm = await quickRead(r.dm, async () =>
      graphItems(
        await socialGet(
          a,
          a.pageId + '/conversations',
          {
            platform: a.platform === 'INSTAGRAM' ? 'instagram' : 'messenger',
            fields: 'id',
            limit: '1',
          },
          true,
        ),
      ),
    );
    const comments = await quickRead(r.comments, async () =>
      graphItems(
        await socialGet(
          a,
          a.externalId + (a.platform === 'INSTAGRAM' ? '/media' : '/feed'),
          { fields: 'id', limit: '1' },
          true,
        ),
      ),
    );
    const suspended = kinds.filter((kind) => (kind === 'DM' ? r.dm && dm !== true : r.comments && comments !== true));
    const suspendedPermissions = suspended.map((kind) => readKey[kind]);
    const permissions = granted.filter((p) => !suspendedPermissions.includes(p));
    const changed = kinds.some((kind) => suspended.includes(kind) !== previouslyHeld.includes(readKey[kind]));
    const subscribed = (dm === true && fields.includes('messages')) || (comments === true && fields.includes(commentField(a)));
    const partial =
      (r.dm && !(fields.includes('messages') && dm === true)) ||
      (r.comments && !(fields.includes(commentField(a)) && comments === true));
    const evidence = { identity: true, subscription: subscribed ? true : '缺少匹配订阅', dm, comments };
    const reason = !subscribed ? '未核实可读取且已订阅的消息或评论，请核对授权' : partial ? '只有部分权限和订阅通过核验' : '';
    await retryTransaction(() =>
      db.$transaction(async (tx) => {
        const current = await checkedAsset(tx, a.id, a.authVersion),
          now = new Date();
        const before = asRecord(current.evidence);
        const oldFields = strings(current.subscriptions);
        const interrupted =
          (oldFields.includes('messages') && !fields.includes('messages')) ||
          (oldFields.includes(commentField(a)) && !fields.includes(commentField(a)));
        const restrictions = { ...asRecord(before.restrictions) };
        delete restrictions.PROBE;
        if (writeSubscription) delete restrictions.SUBSCRIBE;
        const readGaps = { ...asRecord(before.readGaps) },
          gaps = Array.isArray(before.gaps) ? [...before.gaps] : [];
        for (const kind of kinds) {
          const start = readGaps[kind];
          if (suspended.includes(kind)) readGaps[kind] = typeof start === 'string' ? start : now.toISOString();
          else if (typeof start === 'string') {
            gaps.push({ from: start, to: now.toISOString(), kind });
            delete readGaps[kind];
          }
        }
        const stopped = suspended.filter((kind) => !previouslyHeld.includes(readKey[kind]));
        if (stopped.length) {
          await tx.socialThread.updateMany({
            where: { assetId: a.id, kind: { in: stopped } },
            data: { purgePending: true, version: { increment: 1 }, invitationEligible: null, inviteCheckedAt: null },
          });
          await tx.socialMessage.updateMany({
            where: { thread: { assetId: a.id, kind: { in: stopped } }, sealedMedia: { not: null } },
            data: { sealedMedia: null },
          });
          // A private invitation uses the DM grant even though its source is a public comment.
          if (stopped.includes('DM')) {
            await tx.inboxDraft.deleteMany({ where: { assetId: a.id, audience: 'INVITE' } });
          }
          if (stopped.includes('DM') && !stopped.includes('COMMENT')) {
            await tx.socialThread.updateMany({
              where: { assetId: a.id, kind: 'COMMENT', inviteCheckedAt: { not: null } },
              data: { invitationEligible: null, inviteCheckedAt: null, version: { increment: 1 } },
            });
          }
          await tx.socialEvent.updateMany({
            where: {
              assetId: a.id,
              encryptedPayload: { not: null },
              OR: stopped
                .map((kind) => ({ kind: { startsWith: kind + '_' } }))
                .concat(stopped.includes('COMMENT') ? [{ kind: { startsWith: 'POST_' } }] : []),
            },
            data: { status: 'CANCELLED', encryptedPayload: null, processedAt: now, reason: '该项读取权限已停用' },
          });
        }
        await tx.socialAsset.update({
          where: { id: a.id },
          data: {
            subscriptions: fields,
            lastVerifiedAt: now,
            retryAt: null,
            permissions,
            ...(changed ? { authVersion: { increment: 1 } } : {}),
            evidence: {
              ...before,
              probe: evidence,
              restrictions,
              suspendedPermissions,
              readGaps,
              gaps,
            } as Prisma.InputJsonValue,
            state: !current.enabled
              ? 'PENDING'
              : !subscribed
                ? 'INTERRUPTED'
                : partial
                  ? 'LIMITED'
                  : current.writeEnabled
                    ? 'ACTIVE'
                    : 'READ_ONLY',
            reason: reason || (!current.enabled ? '身份与读取已核实，可以启用接收' : ''),
            ...(current.enabled && interrupted ? { gapSince: current.gapSince || current.lastSyncAt || now } : {}),
          },
        });
        await tx.socialAudit.create({
          data: {
            actorId: user.id,
            assetId: a.id,
            kind: writeSubscription ? 'SUBSCRIBE' : 'PROBE',
            reason: reason || '核对身份与读取接口',
            evidence,
          },
        });
      }),
    );
    if (changed) await resumeSocialPurge(a.id);
    return { message: reason || '身份、可读接口和订阅已核对，实际回调与发件按动作单独验收' };
  });
}
async function revokeAsset(tx: Tx, a: SocialAsset, actorId: string) {
  const now = new Date();
  await tx.socialAsset.update({
    where: { id: a.id },
    data: {
      state: 'REVOKED',
      enabled: false,
      writeEnabled: false,
      authVersion: { increment: 1 },
      encryptedToken: null,
      permissions: [],
      tasks: [],
      subscriptions: [],
      purgePending: true,
      reason: '已停止接收和发送，请重新授权',
      gapSince: a.gapSince || now,
    },
  });
  await tx.socialGrant.updateMany({ where: { assetId: a.id, revokedAt: null }, data: { revokedAt: now } });
  await tx.socialEvent.updateMany({
    where: { assetId: a.id, encryptedPayload: { not: null } },
    data: { status: 'CANCELLED', encryptedPayload: null, reason: '账号已撤权' },
  });
  await tx.socialAction.updateMany({
    where: { assetId: a.id, status: 'PENDING' },
    data: { status: 'UNKNOWN', reason: '撤权时仍在处理，请在原平台核对' },
  });
  await tx.socialMessage.updateMany({
    where: { thread: { assetId: a.id }, sealedMedia: { not: null } },
    data: { sealedMedia: null },
  });
  await tx.socialAudit.create({ data: { assetId: a.id, actorId, kind: 'REVOKE', reason: '停止授权及消费，保留业务记录' } });
}
export async function deauthorizeSocial(raw: unknown) {
  const secret = process.env.META_APP_SECRET;
  const parsed = z
    .string()
    .trim()
    .max(8192)
    .regex(/^[\w-]+\.[\w-]+$/)
    .safeParse(raw);
  if (!secret || !currentAppId() || !parsed.success) throw new HttpError(401, '请求无法核实');
  const [signature, payload] = parsed.data.split('.');
  if (!safeEqual(signature, createHmac('sha256', secret).update(payload).digest('base64url')))
    throw new HttpError(401, '签名不匹配');
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new HttpError(400, '回调格式无效');
  }
  const data = z
    .object({ algorithm: z.literal('HMAC-SHA256'), user_id: id, issued_at: z.number().int().positive() })
    .parse(body);
  if (data.issued_at > Math.floor(Date.now() / 1000) + 300) throw new HttpError(400, '撤权通知时间不可核实');
  await cancelSocialSelections(data.user_id, data.issued_at);
  const assets = await db.socialAsset.findMany({
    where: { workspaceId: 'system', appId: currentAppId(), principal: data.user_id, state: { not: 'REVOKED' } },
  });
  for (const target of assets) {
    await retryTransaction(() =>
      db.$transaction(async (tx) => {
        await lockAsset(tx, target.id);
        const a = await tx.socialAsset.findUniqueOrThrow({ where: { id: target.id } });
        const issuedAt = Math.floor(
          new Date(String(asRecord(a.evidence).authorizedAt || a.createdAt.toISOString())).getTime() / 1000,
        );
        if (a.principal === data.user_id && a.state !== 'REVOKED' && issuedAt <= data.issued_at)
          await revokeAsset(tx, a, 'META_DEAUTHORIZE');
      }),
    );
    await resumeSocialPurge(target.id);
  }
}
export async function manageSocialAccount(user: Actor, raw: unknown): Promise<SocialAdminResult> {
  requireAdmin(user);
  const action = asRecord(raw).action;
  if (action === 'BEGIN') return beginSocialAuthorization(user, raw);
  if (action === 'BIND') return bindSocialAssets(user, raw);
  const v = inputSchema.parse(raw);
  const a = await db.socialAsset.findFirst({ where: { AND: [assetScope(user), { id: v.assetId }] } });
  if (!a) throw new HttpError(404, '找不到这个账号');
  if (a.authVersion !== v.version) throw new HttpError(409, '此账号已变化，请刷新后再处理');
  if (v.action === 'REPLAY') {
    const result = await replaySocialEvents(a.id, true);
    return { message: '本轮检查 ' + (result.processed + result.failed) + ' 项，尚未确认的记录请查看事件核对' };
  }
  if (a.state === 'REVOKED') throw new HttpError(409, '账号已撤权，请重新授权');
  if (v.action === 'HISTORY') return syncSocialHistory(user, a, v.kind, v.restart);
  if (v.action === 'RECONCILE') return reconcileSocialAction(user, a, v.operationId, v.externalId);
  if (v.action === 'PROBE' || v.action === 'SUBSCRIBE') return probe(user, a, v.action === 'SUBSCRIBE');
  const message = await retryTransaction(() =>
    db.$transaction(async (tx) => {
      const current = await checkedAsset(tx, v.assetId, v.version),
        now = new Date();
      if (v.action === 'REVOKE') {
        await revokeAsset(tx, current, user.id);
        return '已停用此账号并撤销本地令牌及成员权限';
      }
      let reason = '';
      if (v.action === 'REVIEW') {
        const review = { time: now.toISOString(), reference: v.reference, published: v.published };
        await tx.socialAsset.update({
          where: { id: a.id },
          data: {
            accessLevel: v.level,
            evidence: { ...asRecord(current.evidence), review } as Prisma.InputJsonValue,
          },
        });
        reason = '已登记后台审核依据，仍需按动作核对实际收发情况';
      } else if (v.action === 'GRANT') {
        if (!(await tx.user.count({ where: { id: v.userId, role: 'SALES', isActive: true } })))
          throw new HttpError(404, '未找到有效销售人员');
        const prior = await tx.socialGrant.findUnique({ where: { assetId_userId: { assetId: a.id, userId: v.userId } } });
        const values = {
          canWrite: v.access === 'WRITE',
          canReviewVisitors: v.visitors && v.access !== 'NONE',
          revokedAt: v.access === 'NONE' ? now : null,
        };
        await tx.socialGrant.upsert({
          where: { assetId_userId: { assetId: a.id, userId: v.userId } },
          create: { assetId: a.id, userId: v.userId, ...values },
          update: values,
        });
        if (v.access === 'NONE' || (prior?.canReviewVisitors && !v.visitors)) {
          const unlinked =
            v.access === 'NONE'
              ? null
              : await tx.socialThread.findMany({
                  where: { assetId: a.id, visitor: { customerId: null } },
                  select: { id: true },
                });
          const where = {
            assetId: a.id,
            userId: v.userId,
            ...(unlinked ? { threadId: { in: unlinked.map((r) => r.id) } } : {}),
          };
          await tx.inboxDraft.deleteMany({ where });
          await tx.inboxPreference.deleteMany({ where });
          await tx.inboxAnnotation.deleteMany({ where });
        }
        reason = '已更新该成员对本账号的授权';
      } else if (v.action === 'RESOLVE_GAP') {
        if (!current.gapSince || !probeOk(current) || !current.enabled)
          throw new HttpError(409, '请先恢复账号并重新核验读取权限与订阅');
        const evidence = asRecord(current.evidence),
          gaps = Array.isArray(evidence.gaps) ? evidence.gaps : [];
        await tx.socialAsset.update({
          where: { id: a.id },
          data: {
            gapSince: null,
            evidence: {
              ...evidence,
              gaps: [...gaps, { from: current.gapSince.toISOString(), to: now.toISOString() }],
            } as Prisma.InputJsonValue,
          },
        });
        reason = '已人工核对，历史缺口仍在保守统计中保留';
      } else if (v.action === 'ACTIVATE') {
        if (
          !probeOk(current) ||
          !current.encryptedToken ||
          !graphEnabled() ||
          (current.tokenExpiresAt && current.tokenExpiresAt <= now)
        )
          throw new HttpError(409, '需先核验账号、有效凭据及读取订阅');
        await tx.socialAsset.update({
          where: { id: a.id },
          data: {
            enabled: true,
            writeEnabled: false,
            state: 'READ_ONLY',
            reason: '已启用读取，实际投递按回调记录核对',
            evidence: { ...asRecord(current.evidence), receiveEnabledAt: now.toISOString() } as Prisma.InputJsonValue,
          },
        });
        reason = '已启用本账号读取，外发仍保持关闭';
      } else if (v.action === 'WRITE') {
        if (
          v.enabled &&
          (!activeAsset(current) || !sendsEnabled() || !probeOk(current) || current.gapSince || !current.lastCallbackAt)
        ) {
          throw new HttpError(409, '需要有效读权限、实际回调、外发许可和已核对的同步范围');
        }
        await tx.socialAsset.update({
          where: { id: a.id },
          data: {
            writeEnabled: v.enabled,
            state: v.enabled ? 'ACTIVE' : 'READ_ONLY',
            reason: v.enabled ? '' : '本地外发开关已关闭',
          },
        });
        reason = v.enabled ? '已允许人工确认后发件，仍逐条核验资格' : '已关闭该账号外发';
      }
      await tx.socialAsset.update({ where: { id: a.id }, data: { authVersion: { increment: 1 } } });
      const evidence: Prisma.InputJsonObject =
        v.action === 'GRANT'
          ? { userId: v.userId, access: v.access, visitors: v.visitors }
          : v.action === 'REVIEW'
            ? { level: v.level, reference: v.reference, published: v.published }
            : {};
      await tx.socialAudit.create({
        data: {
          assetId: a.id,
          actorId: user.id,
          kind: v.action,
          reason: v.action === 'RESOLVE_GAP' ? v.reason : reason,
          evidence,
        },
      });
      return reason;
    }),
  );
  if (v.action === 'REVOKE') await resumeSocialPurge(a.id);
  return { message };
}
