import { Prisma, type SocialAsset, type SocialThread, type SocialVisitor } from '@prisma/client';
import { HttpError, scope, type Actor } from '@/lib/auth';
import type { SocialActionKind, SocialCapability, SocialHealth, SocialState } from '@/lib/social-contract';
import { unsafePublicText, templateHoles } from '@/lib/inbox-guard';
import { identityKey } from '@/lib/contact-identity';

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;
export const currentAppId = () => process.env.META_APP_ID?.trim() || '';
export const graphEnabled = () => process.env.CRM_ISOLATED !== '1' && process.env.SOCIAL_GRAPH_ENABLED === 'true';
export const sendsEnabled = () => graphEnabled() && process.env.SOCIAL_SEND_ENABLED === 'true';
export const socialHref = (id: string) => '/messages?social=' + encodeURIComponent(id);
export const resourceKey = (assetId: string, externalId: string, kind: 'DM' | 'COMMENT') =>
  identityKey('social-message', assetId, kind, externalId);
export const threadKey = (assetId: string, kind: 'DM' | 'COMMENT', externalId: string) =>
  identityKey('social-thread', assetId, kind, externalId);
export const visitorKey = (assetId: string, externalId: string) => identityKey('social-visitor', assetId, externalId);
export const receiptKey = (assetId: string, externalId: string) => identityKey('social-receipt', assetId, externalId);
export const masked = (id: string) => (id.length > 4 ? '••••' + id.slice(-4) : '••••');
export const strings = (input: unknown): string[] =>
  Array.isArray(input) ? input.filter((s): s is string => typeof s === 'string') : [];
export const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export const validNode = (value: unknown): value is string =>
  typeof value === 'string' && value !== '.' && value !== '..' && /^[A-Za-z0-9_:.=-]{1,191}$/.test(value);
export const safePostUrl = (input: unknown, platform: string): string | null => {
  if (typeof input !== 'string' || input.length > 1024) return null;
  try {
    const url = new URL(input);
    const hosts =
      platform === 'FACEBOOK' ? ['www.facebook.com', 'facebook.com', 'm.facebook.com'] : ['www.instagram.com', 'instagram.com'];
    if (url.protocol !== 'https:' || !hosts.includes(url.host) || url.username || url.password) return null;
    // Only canonical content routes. Even a first-party redirector, login page or arbitrary profile is not a post.
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.some((p) => !/^[a-zA-Z0-9._-]{1,191}$/.test(p))) return null;
    const path = parts.join('/');
    const clean = new URL(url.origin + url.pathname);
    if (platform === 'INSTAGRAM') {
      if (!/^(?:[\w.]+\/)?(?:p|reel|reels|tv)\/[\w-]+$/.test(path)) return null;
    } else {
      const direct = /^(?:(?:[a-zA-Z0-9_.-]+|groups\/[a-zA-Z0-9_.-]+)\/)?(?:posts|videos|reel|reels|permalink)\/[\w.-]+$/.test(
        path,
      );
      const story = path === 'story.php' || path === 'permalink.php';
      const photo = path === 'photo.php' || path === 'photo';
      const watch = path === 'watch';
      if (!direct && !story && !photo && !watch) return null;
      for (const k of ['story_fbid', 'fbid', 'id', 'v', 'comment_id']) {
        const v = url.searchParams.get(k);
        if (v && /^[a-z0-9_-]{1,128}$/i.test(v)) clean.searchParams.set(k, v);
      }
      if (
        (story && !clean.searchParams.has('story_fbid')) ||
        (photo && !clean.searchParams.has('fbid')) ||
        (watch && !clean.searchParams.has('v'))
      )
        return null;
    }
    return clean.toString();
  } catch {
    return null;
  }
};

export const socialBasePermissions = ['pages_show_list', 'pages_manage_metadata'];
export function requiredPermissions(platform: string, ability: 'DM' | 'COMMENT' | 'WRITE' | 'INVITE') {
  if (platform === 'INSTAGRAM') {
    const list = ['instagram_basic', 'pages_read_engagement'];
    if (ability === 'DM' || ability === 'INVITE') list.push('instagram_manage_messages');
    if (ability !== 'DM') list.push('instagram_manage_comments');
    return list;
  }
  if (ability === 'DM') return ['pages_messaging'];
  const list = ['pages_read_engagement', 'pages_read_user_content'];
  if (ability === 'WRITE') list.push('pages_manage_engagement');
  if (ability === 'INVITE') list.push('pages_messaging');
  return list;
}
export function readAllowed(asset: Pick<SocialAsset, 'platform' | 'permissions'>, kind: 'DM' | 'COMMENT') {
  const granted = strings(asset.permissions);
  return requiredPermissions(asset.platform, kind).every((p) => granted.includes(p));
}
export function appMatches(asset: Pick<SocialAsset, 'workspaceId' | 'appId' | 'loginType'>) {
  return (
    !!currentAppId() && asset.workspaceId === 'system' && asset.appId === currentAppId() && asset.loginType === 'FACEBOOK_LOGIN'
  );
}
export function activeAsset(
  asset: Pick<SocialAsset, 'workspaceId' | 'appId' | 'loginType' | 'enabled' | 'state' | 'tokenExpiresAt' | 'encryptedToken'>,
  now = new Date(),
) {
  return (
    appMatches(asset) &&
    asset.enabled &&
    !!asset.encryptedToken &&
    !['REVOKED', 'PENDING', 'REAUTH'].includes(asset.state) &&
    (!asset.tokenExpiresAt || asset.tokenExpiresAt > now)
  );
}
export function assetScope(user: Actor): Prisma.SocialAssetWhereInput {
  return {
    workspaceId: 'system',
    appId: currentAppId() || '__no_social_application__',
    loginType: 'FACEBOOK_LOGIN',
    ...(user.role === 'ADMIN' ? {} : { grants: { some: { userId: user.id, revokedAt: null } } }),
  };
}
export function socialThreadScope(user: Actor): Prisma.SocialThreadWhereInput {
  const asset: Prisma.SocialAssetWhereInput = {
    ...assetScope(user),
    enabled: true,
    encryptedToken: { not: null },
    state: { notIn: ['REVOKED', 'PENDING', 'REAUTH'] },
    OR: [{ tokenExpiresAt: null }, { tokenExpiresAt: { gt: new Date() } }],
  };
  const viewer: Prisma.SocialThreadWhereInput = {
    OR: [
      { visitor: { customer: { is: scope(user) } } },
      {
        visitor: { customerId: null },
        ...(user.role === 'ADMIN'
          ? {}
          : { asset: { grants: { some: { userId: user.id, canReviewVisitors: true, revokedAt: null } } } }),
      },
    ],
  };
  // Scope before counting, searching, paginating, retrieving related comments or AI evidence.
  const rights: Prisma.SocialThreadWhereInput[] = [];
  for (const platform of ['FACEBOOK', 'INSTAGRAM'])
    for (const kind of ['DM', 'COMMENT'] as const) {
      rights.push({
        kind,
        asset: { platform, AND: requiredPermissions(platform, kind).map((p) => ({ permissions: { array_contains: p } })) },
      });
    }
  return { deletedAt: null, asset, AND: [viewer, { OR: rights }] };
}

export function health(
  asset: Pick<
    SocialAsset,
    'id' | 'name' | 'platform' | 'brand' | 'state' | 'reason' | 'tokenExpiresAt' | 'writeEnabled' | 'lastSyncAt' | 'gapSince'
  >,
  now = new Date(),
): SocialHealth {
  const expired = asset.state !== 'REVOKED' && !!asset.tokenExpiresAt && asset.tokenExpiresAt <= now;
  const state = expired ? 'REAUTH' : (asset.state as SocialState);
  const reason = expired ? '访问凭据已到期，请重新授权' : asset.reason;
  return {
    id: asset.id,
    name: asset.name,
    brand: asset.brand,
    platform: asset.platform === 'INSTAGRAM' ? 'INSTAGRAM' : 'FACEBOOK',
    state: state === 'ACTIVE' && (!asset.writeEnabled || !sendsEnabled()) ? 'READ_ONLY' : state,
    reason: reason || (state === 'ACTIVE' && !sendsEnabled() ? '服务器已关闭社交外发' : ''),
    lastSyncAt: asset.lastSyncAt?.toISOString() ?? null,
    gapSince: asset.gapSince?.toISOString() ?? null,
  };
}
export async function lockAsset(tx: Prisma.TransactionClient, assetId: string) {
  await tx.$queryRaw(Prisma.sql`SELECT id FROM SocialAsset WHERE id = ${assetId} FOR UPDATE`);
}
export function checkThreadVersion(
  thread: { version: number; asset: { authVersion: number } },
  action: { version: number; authVersion: number },
) {
  if (thread.version !== action.version || thread.asset.authVersion !== action.authVersion) {
    throw new HttpError(409, '会话、目标或授权已变化，请刷新核对后重试');
  }
}
export function assertGrant(user: Actor, grants: { userId: string; canWrite: boolean; revokedAt: Date | null }[]) {
  if (user.role !== 'ADMIN' && !grants.some((g) => g.userId === user.id && !g.revokedAt && g.canWrite)) {
    throw new HttpError(403, '你对这个账号只有查看权限');
  }
}

export const platformActions = new Set<SocialActionKind>(['PUBLIC', 'INVITE', 'DM', 'HIDE', 'UNHIDE', 'LIKE']);
export function actionCapabilities(
  thread: SocialThread & { asset: SocialAsset; visitor: SocialVisitor; post: { kind: string; deletedAt: Date | null } | null },
  { canWrite, blocked, unsettled, now = new Date() }: { canWrite: boolean; blocked: boolean; unsettled: string[]; now?: Date },
) {
  const a = thread.asset;
  const grants = strings(a.permissions),
    tasks = strings(a.tasks);
  const comment = thread.kind === 'COMMENT';
  const privateDeadline = thread.lastInboundAt ? new Date(+thread.lastInboundAt + DAY) : null;
  const inviteDeadline = comment && thread.lastInboundAt ? new Date(+thread.lastInboundAt + 7 * DAY) : null;
  const deleted = thread.deletedAt || thread.post?.deletedAt;
  const permission = (purpose: 'DM' | 'COMMENT' | 'INVITE' | 'WRITE') => {
    const missing = requiredPermissions(a.platform, purpose).filter((p) => !grants.includes(p));
    if (missing.length) return '缺少授权 ' + missing.join('、');
    if (purpose === 'DM' || purpose === 'INVITE') return tasks.includes('MESSAGING') ? '' : '主页未授予消息任务';
    if (purpose === 'WRITE' && !tasks.some((t) => ['MODERATE', 'MANAGE'].includes(t))) return '主页未授予评论管理任务';
    return '';
  };
  const restriction = (kind: SocialActionKind) => {
    if (deleted) return '原内容已撤回或删除';
    if (!activeAsset(a, now)) return '账号已停用、过期或撤权';
    if (kind === 'READ') return '';
    if (!canWrite) return '此账号仅可查看，请联系管理员';
    if (kind === 'SKIP') return thread.pendingSince ? '' : '当前已处理';
    if (kind === 'RESTORE') return thread.ignoredAt ? '' : '没有可撤销的内部忽略';
    if (kind === 'CATEGORIZE') return '';
    if ((kind === 'DM') === comment) return comment ? '评论不提供普通私信入口' : '该操作仅适用于评论';
    if (!graphEnabled()) return '服务器已停用社交平台连接';
    if (a.state === 'INTERRUPTED' || a.gapSince) return '存在同步缺口，需先核对原平台记录';
    if (a.retryAt && a.retryAt > now) return '平台限流中，请稍后核验';
    const limit = asRecord(asRecord(asRecord(a.evidence).restrictions)[kind]);
    if (typeof limit.reason === 'string' && (!limit.until || Date.parse(String(limit.until)) > +now)) return limit.reason;
    const expectedField = comment ? (a.platform === 'INSTAGRAM' ? 'comments' : 'feed') : 'messages';
    if (!strings(a.subscriptions).includes(expectedField)) return '该账号缺少 ' + expectedField + ' 回调订阅';
    if (kind === 'INVITE' && !strings(a.subscriptions).includes('messages')) return '缺少回流私信订阅';
    if (kind === 'VERIFY') return permission('COMMENT');
    if (!sendsEnabled()) return '服务器已关闭社交外发';
    if (!a.writeEnabled || a.state === 'READ_ONLY') return '此账号仅可读取，未启用外发';
    if (unsettled.includes(kind)) return '已有相同操作待核实，禁止重复执行';
    if (['INVITE', 'DM', 'PUBLIC'].includes(kind) && (blocked || thread.visitor.blocked)) return '此联系渠道已禁联或已失效';
    if (kind === 'DM') {
      if (thread.lastInboundAt && thread.lastInboundAt > now) return '来信时间尚未核实，暂时不能回复';
      if (!privateDeadline || now >= privateDeadline) return '24 小时私信窗口已结束，需等待对方再次来信';
      if (thread.visitor.externalId.startsWith('unknown:')) return '未核实收件人';
      return permission('DM');
    }
    if (kind === 'INVITE') {
      if (thread.invitedAt) return '此评论已使用一次私下邀请';
      if (!inviteDeadline || now >= inviteDeadline) return '评论的 7 天私邀期限已过';
      if (thread.post?.kind === 'LIVE') return '未核实直播仍在进行，不能私邀';
      if (thread.hidden || !thread.post) return '原帖或目标评论不可用';
      if (thread.invitationEligible !== true) return thread.inviteReason || '请先核验评论者与私邀资格';
      if (!thread.inviteCheckedAt || +now - +thread.inviteCheckedAt >= 5 * 60_000) return '资格核验已过期，请重新核验';
      return permission('INVITE');
    }
    if (kind === 'LIKE' && a.platform !== 'FACEBOOK') return '该平台未开放此动作';
    if (kind === 'HIDE' && thread.hidden) return '该评论已隐藏';
    if (kind === 'UNHIDE' && !thread.hidden) return '当前评论未隐藏';
    if (kind === 'PUBLIC' && thread.hidden) return '该评论已隐藏，需先核对可见性';
    if (kind === 'PUBLIC' && thread.handledAt && !thread.pendingSince) return '此评论已有公开回复';
    return permission('WRITE');
  };
  const out = {} as Record<SocialActionKind, SocialCapability>;
  for (const k of [
    'READ',
    'SKIP',
    'RESTORE',
    'CATEGORIZE',
    'VERIFY',
    'PUBLIC',
    'DM',
    'INVITE',
    'LIKE',
    'HIDE',
    'UNHIDE',
  ] as const) {
    const reason = restriction(k);
    out[k] = {
      allowed: !reason,
      reason,
      expiresAt: (k === 'INVITE' ? inviteDeadline : k === 'DM' ? privateDeadline : null)?.toISOString() ?? null,
    };
  }
  return out;
}

/** Normalize compatibility forms, soft separators and bidi controls before checking copied text too. */
export function outboundRisk(audience: 'PUBLIC' | 'INVITE' | 'DM', value: string): string | null {
  const text = value
    .normalize('NFKC')
    .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .toLowerCase();
  if (
    !text.trim() ||
    templateHoles(text) ||
    /\{[^}]*\}|\[\[[^\]]*\]\]|<[^\n>]+>|【待[^】]*】|\b(?:todo|tbd|xxx+)\b/i.test(text)
  )
    return '请先填写文案中的待确认内容';
  if (
    /采购底价|内部(?:价|报价|成本|备注)|进货价|供应商成本|毛利率|\b(?:internal (?:notes?|price|cost)|cost price|supplier cost|profit margin)\b/i.test(
      text,
    )
  )
    return '含内部资料，请删除后再发送';
  if (audience !== 'PUBLIC') return null;
  const commonRisk = unsafePublicText(text);
  if (commonRisk) return commonRisk;
  const normalized = text.replace(/[\s,._()-]/g, '');
  if (
    /(?:\d[\s()\.\-+_*]*){7,}|[\w.+-]+\s*@\s*[\w.-]+\.[a-z]{2,}|(?:https?:\/\/|www\.|wa\.me\/|t\.me\/)|(?:电话|手机号|微信号|邮箱|护照|身份证|银行卡)/i.test(
      text,
    ) ||
    /[0-9]{7,}/.test(normalized)
  )
    return '公开内容疑似包含联系方式或个人资料，请转私下处理';
  if (
    /\b(?:order|invoice|tracking|postcode|postal code|zip(?: code)?)\s*[:#-]?\s*[a-z-]*\d+|\b\d{1,6}\s+[\p{L} .'-]+(?:street|st\.?|road|rd\.?|ave(?:nue)?|lane|drive|boulevard|blvd|unit)\b|(?:地址|邮编|订单号|订单编号|单号|门牌)|[街道巷路]\s*\d+\s*[号栋室]/iu.test(
      text,
    )
  )
    return '公开内容疑似包含地址或订单资料';
  if (
    /[￥¥€£$₹₽]|\b(?:usd|eur|cny|rmb|gbp|aud|cad|hkd|fob|cif|exw|ddp|ddu|cost price)\b|\d+\s*(?:元|美金|美元|折)|\b(?:in stock|free (?:shipping|freight)|guarantee(?:d)?|discount(?:ed)?|deliver(?:y|ed)? (?:by|in)|ships? in)\b|(?:保证|包邮|现货|库存充足|折扣|免费配送)|(?:运费|交期|报价|售价|库存|货期|freight|shipping|price|delivery|stock)[^。!?\n]{0,35}\d/i.test(
      text,
    )
  )
    return '公开区不发送报价、运费、库存或交期承诺，请转私下核实';
  return null;
}
