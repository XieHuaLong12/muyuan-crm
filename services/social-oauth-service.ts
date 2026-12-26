import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { type Actor, HttpError, requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { identityKey } from '@/lib/contact-identity';
import { openSecret, sealSecret } from '@/lib/secret';
import { graphVersion } from '@/lib/meta-graph';
import { retryTransaction } from '@/lib/transaction-retry';
import type { SocialAdminData, SocialAdminResult } from '@/lib/social-admin';
import {
  asRecord,
  currentAppId,
  graphEnabled,
  masked,
  requiredPermissions,
  socialBasePermissions,
  strings,
  validNode,
} from './social-policy';
import { graphCursor, graphItems, requestGraph, requireGraph, SocialGraphError } from './social-graph-service';
import { resumeSocialPurge } from './social-purge-service';

const id = z.string().trim().min(1).max(191);
const platform = z.enum(['FACEBOOK', 'INSTAGRAM']);
const begin = z
  .object({
    action: z.literal('BEGIN'),
    platform,
    purposes: z
      .array(z.enum(['MESSAGES', 'COMMENTS', 'REPLIES', 'INVITES']))
      .min(1)
      .max(4),
  })
  .strict();
const choices = z
  .object({
    action: z.literal('BIND'),
    authorizationId: id,
    selections: z
      .array(
        z
          .object({
            id,
            brand: z.string().trim().min(1).max(64),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
const entry = z.object({
  id,
  externalId: id,
  name: id,
  pageId: id,
  pageName: id,
  platform,
  tasks: z.array(id),
  token: z.string().min(1).max(8192),
});
const selection = z.object({
  appId: id,
  apiVersion: id,
  principal: id,
  permissions: z.array(id),
  expiresAt: z.string().datetime().nullable(),
  assets: z.array(entry).max(500),
});
type Selection = z.infer<typeof selection>;
const callback = z.object({ state: z.string().regex(/^[0-9a-f]{64}$/), code: z.string().trim().min(1).max(4096) });
const epoch = () => new Date(Date.now() + 10 * 60_000);
export function socialConfig() {
  const app = currentAppId(),
    version = graphVersion();
  const redirect = process.env.SOCIAL_OAUTH_REDIRECT_URI?.trim() || '';
  const configId = process.env.SOCIAL_LOGIN_CONFIG_ID?.trim() || '';
  const missing: string[] = [];
  if (!/^\d+$/.test(app)) missing.push('META_APP_ID');
  if (!process.env.META_APP_SECRET?.trim()) missing.push('META_APP_SECRET');
  if (!(process.env.META_LEAD_WEBHOOK_SECRET?.trim() || process.env.META_LEAD_VERIFY_TOKEN?.trim()))
    missing.push('META_LEAD_WEBHOOK_SECRET');
  if (!/^v\d{1,3}\.\d$/.test(version)) missing.push('META_GRAPH_VERSION');
  if (configId && !/^\d+$/.test(configId)) missing.push('SOCIAL_LOGIN_CONFIG_ID');
  let callback = '';
  try {
    const url = new URL(redirect);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/api/inbox/social/oauth/callback'
    ) {
      throw new Error('invalid callback');
    }
    callback = url.origin + '/api/meta/webhook';
  } catch {
    missing.push('SOCIAL_OAUTH_REDIRECT_URI');
  }
  return { app, apiVersion: version, redirect, callback, configId, missing, canConnect: !missing.length && graphEnabled() };
}
function connectedConfig() {
  requireGraph();
  const c = socialConfig();
  if (!c.canConnect) throw new HttpError(409, '请补齐渠道授权配置 ' + c.missing.join('、'));
  return c;
}

export async function beginSocialAuthorization(user: Actor, input: unknown): Promise<SocialAdminResult> {
  requireAdmin(user);
  const v = begin.parse(input),
    config = connectedConfig();
  const permissions = new Set(socialBasePermissions);
  if (v.platform === 'INSTAGRAM') permissions.add('instagram_basic');
  for (const task of v.purposes) {
    const ability = task === 'MESSAGES' ? 'DM' : task === 'COMMENTS' ? 'COMMENT' : task === 'REPLIES' ? 'WRITE' : 'INVITE';
    requiredPermissions(v.platform, ability).forEach((p) => permissions.add(p));
    if (task === 'MESSAGES' || task === 'INVITES') permissions.add('pages_read_engagement');
  }
  const state = randomBytes(32).toString('hex');
  const login = new URL('https://www.facebook.com/' + config.apiVersion + '/dialog/oauth');
  const params = {
    client_id: config.app,
    redirect_uri: config.redirect,
    state,
    response_type: 'code',
    ...(config.configId ? { config_id: config.configId } : { scope: [...permissions].join(','), auth_type: 'rerequest' }),
  };
  for (const [k, value] of Object.entries(params)) login.searchParams.set(k, value);
  await db.$transaction(async (tx) => {
    await tx.socialAuthorization.updateMany({
      where: { encryptedSelection: { not: null }, expiresAt: { lt: new Date() } },
      data: { encryptedSelection: null },
    });
    await tx.socialAuthorization.create({
      data: {
        actorId: user.id,
        platform: v.platform,
        stateHash: identityKey('social-state', state),
        expiresAt: epoch(),
        permissions: [...permissions],
      },
    });
  });
  return { message: '请在 Meta 确认授权范围', loginUrl: login.href };
}

async function fetchCandidates(userToken: string, version: string, selected: string, requested: string[]) {
  const principal = await requestGraph(version, userToken, 'me', { query: { fields: 'id' } });
  if (!validNode(principal.id)) throw new SocialGraphError('RESPONSE', '未核实授权主体');
  const permissions = graphItems(await requestGraph(version, userToken, 'me/permissions', { query: { limit: '200' } }))
    .filter((p) => p.status === 'granted' && typeof p.permission === 'string' && requested.includes(p.permission))
    .map((p) => p.permission as string);
  const assets: Selection['assets'] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 10; page++) {
    const fields =
      'id,name,access_token,tasks' + (selected === 'INSTAGRAM' ? ',instagram_business_account{id,username,name}' : '');
    const data = await requestGraph(version, userToken, 'me/accounts', {
      query: { fields, limit: '50', ...(cursor ? { after: cursor } : {}) },
    });
    for (const raw of graphItems(data)) {
      const asset = selected === 'INSTAGRAM' ? asRecord(raw.instagram_business_account) : raw;
      if (!validNode(raw.id) || !validNode(asset.id) || !raw.access_token || !Array.isArray(raw.tasks) || seen.has(asset.id))
        continue;
      seen.add(asset.id);
      assets.push(
        entry.parse({
          id: randomBytes(18).toString('hex'),
          externalId: asset.id,
          pageId: raw.id,
          pageName: raw.name || masked(raw.id),
          name: asset.username || asset.name || masked(asset.id),
          platform: selected,
          tasks: strings(raw.tasks),
          token: raw.access_token,
        }),
      );
    }
    cursor = graphCursor(data);
    if (!cursor) break;
    if (page === 9) throw new HttpError(409, '可见资产超过本次授权范围，请在平台缩小所选资产后重试');
  }
  if (!assets.length) throw new HttpError(409, '没有可核实的主页或关联的 Instagram 专业账号');
  return { principal: principal.id, permissions, assets };
}

/** The callback is the second half of an explicit, one-time admin authorization, never a data-view side effect. */
export async function finishSocialAuthorization(user: Actor, input: unknown) {
  requireAdmin(user);
  const v = callback.parse(input),
    config = connectedConfig();
  const stateHash = identityKey('social-state', v.state);
  const pending = await db.$transaction(async (tx) => {
    const now = new Date();
    const taken = await tx.socialAuthorization.updateMany({
      where: {
        stateHash,
        actorId: user.id,
        consumedAt: null,
        expiresAt: { gt: now },
      },
      data: { consumedAt: now },
    });
    if (!taken.count) throw new HttpError(409, '授权请求已过期或被使用，请重新开始');
    return tx.socialAuthorization.findUniqueOrThrow({ where: { stateHash } });
  });
  const data = await requestGraph(config.apiVersion, '', 'oauth/access_token', {
    form: {
      client_id: config.app,
      client_secret: process.env.META_APP_SECRET!,
      redirect_uri: config.redirect,
      code: v.code,
    },
  });
  if (typeof data.access_token !== 'string' || !data.access_token) throw new HttpError(409, '平台未返回授权凭据');
  // Resolve short-lived logins on the server before selecting a Page token. Secrets never enter a URL or the browser.
  let activeToken = data.access_token,
    lifetime = Number(data.expires_in);
  if (lifetime > 0 && lifetime < 86400) {
    const upgraded = await requestGraph(config.apiVersion, '', 'oauth/access_token', {
      form: {
        client_id: config.app,
        client_secret: process.env.META_APP_SECRET!,
        grant_type: 'fb_exchange_token',
        fb_exchange_token: activeToken,
      },
    });
    if (typeof upgraded.access_token !== 'string' || !upgraded.access_token)
      throw new HttpError(409, '无法核实授权有效期，请重试');
    activeToken = upgraded.access_token;
    if (Number(upgraded.expires_in) > 0) lifetime = Number(upgraded.expires_in);
  }
  const grants = await fetchCandidates(activeToken, config.apiVersion, pending.platform, strings(pending.permissions));
  // Bound usage by the parent grant's known lifetime. A missing expiry never means an asset is verified forever.
  const group = selection.parse({
    ...grants,
    appId: config.app,
    apiVersion: config.apiVersion,
    expiresAt: lifetime > 0 && Number.isFinite(lifetime) ? new Date(Date.now() + lifetime * 1000).toISOString() : null,
  });
  const saved = await db.socialAuthorization.updateMany({
    where: { id: pending.id, actorId: user.id, expiresAt: { gt: new Date() } },
    data: { encryptedSelection: sealSecret(JSON.stringify(group)), expiresAt: epoch() },
  });
  if (!saved.count) throw new HttpError(409, '授权选择已超时，请重新开始');
  return pending.id;
}
function unseal(group: string | null) {
  if (!group) throw new HttpError(409, '授权选择已过期，请重新开始');
  try {
    const parsed = selection.parse(JSON.parse(openSecret(group)));
    if (
      parsed.appId !== currentAppId() ||
      parsed.apiVersion !== graphVersion() ||
      (parsed.expiresAt && Date.parse(parsed.expiresAt) <= Date.now())
    )
      throw new Error('expired');
    return parsed;
  } catch {
    throw new HttpError(409, '授权凭据已失效，请重新授权');
  }
}
/** A provider cancellation also invalidates outstanding, not-yet-selected assets for the same consenting principal. */
export async function cancelSocialSelections(principal: string, issuedAt: number) {
  const cutoff = new Date((issuedAt + 1) * 1000);
  let cursor: string | undefined;
  for (;;) {
    const records = await db.socialAuthorization.findMany({
      where: { encryptedSelection: { not: null }, createdAt: { lt: cutoff } },
      select: { id: true, encryptedSelection: true },
      orderBy: { id: 'asc' },
      take: 50,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const record of records) {
      let invalidate = false;
      try {
        const group = selection.parse(JSON.parse(openSecret(record.encryptedSelection!)));
        invalidate = group.appId === currentAppId() && group.principal === principal;
      } catch {
        /* Unreadable records remain inaccessible and are cleared when expired. */
      }
      if (invalidate)
        await db.socialAuthorization.updateMany({
          where: { id: record.id, encryptedSelection: { not: null } },
          data: { encryptedSelection: null },
        });
    }
    if (records.length < 50) return;
    cursor = records.at(-1)?.id;
  }
}
export async function pendingSocialAuthorization(user: Actor): Promise<SocialAdminData['authorization']> {
  requireAdmin(user);
  const pending = await db.socialAuthorization.findFirst({
    where: { actorId: user.id, expiresAt: { gt: new Date() }, encryptedSelection: { not: null } },
    orderBy: { createdAt: 'desc' },
  });
  if (!pending) return null;
  let group: Selection;
  try {
    group = unseal(pending.encryptedSelection);
  } catch {
    return null;
  }
  return {
    id: pending.id,
    expiresAt: pending.expiresAt.toISOString(),
    assets: group.assets.map((a) => ({
      id: a.id,
      name: a.name,
      platform: a.platform,
      maskedId: masked(a.externalId),
      page: a.pageName,
      tasks: a.tasks,
    })),
  };
}
export async function bindSocialAssets(user: Actor, input: unknown): Promise<SocialAdminResult> {
  requireAdmin(user);
  connectedConfig();
  const v = choices.parse(input);
  if (new Set(v.selections.map((r) => r.id)).size !== v.selections.length) throw new HttpError(400, '不能重复选择同一资产');
  const oldIds = await retryTransaction(() =>
    db.$transaction(
      async (tx) => {
        const now = new Date();
        const record = await tx.socialAuthorization.findFirst({
          where: {
            actorId: user.id,
            id: v.authorizationId,
            expiresAt: { gt: now },
            consumedAt: { not: null },
          },
        });
        if (!record) throw new HttpError(404, '未找到可用的授权结果');
        const sealed = unseal(record.encryptedSelection);
        const claimed = await tx.socialAuthorization.updateMany({
          where: { id: record.id, encryptedSelection: { not: null } },
          data: { encryptedSelection: null },
        });
        if (!claimed.count) throw new HttpError(409, '此授权已绑定，请刷新');
        const oldIds: string[] = [];
        for (const choice of v.selections) {
          const a = sealed.assets.find((asset) => asset.id === choice.id);
          if (!a) throw new HttpError(400, '当前授权未包含所选账号');
          const scope = { workspaceId: 'system', platform: a.platform, appId: sealed.appId, externalId: a.externalId };
          const key = { workspaceId_appId_platform_externalId: scope };
          const prior = await tx.socialAsset.findUnique({ where: key });
          if (
            prior &&
            record.consumedAt &&
            Date.parse(String(asRecord(prior.evidence).authorizedAt || '')) > +record.consumedAt
          ) {
            throw new HttpError(409, '此账号已在另一个窗口重新授权，请使用最新授权结果');
          }
          if (prior && prior.brand !== choice.brand)
            throw new HttpError(409, '此账号已归属于另一业务身份，不能通过重新授权转移历史资料');
          const nowStamp = now.toISOString();
          const evidence = {
            authorizedAt: nowStamp,
            requested: strings(record.permissions),
            gaps: asRecord(prior?.evidence).gaps || [],
          } as Prisma.InputJsonValue;
          const values = {
            brand: choice.brand,
            pageId: a.pageId,
            name: a.name,
            apiVersion: sealed.apiVersion,
            principal: sealed.principal,
            grantedBy: user.id,
            encryptedToken: sealSecret(a.token),
            tokenExpiresAt: sealed.expiresAt ? new Date(sealed.expiresAt) : null,
            permissions: sealed.permissions,
            tasks: a.tasks,
            subscriptions: [],
            evidence,
            state: 'PENDING',
            accessLevel: 'UNVERIFIED',
            enabled: false,
            writeEnabled: false,
            reason: '已选择资产，请核验身份、权限和回调订阅',
          };
          const saved = await tx.socialAsset.upsert({
            where: key,
            create: { ...scope, ...values },
            update: {
              ...values,
              authVersion: { increment: 1 },
              purgePending: true,
              lastVerifiedAt: null,
              lastCallbackAt: null,
              retryAt: null,
              gapSince: prior?.gapSince || (prior?.enabled ? now : null),
            },
          });
          if (prior && prior.principal !== sealed.principal) {
            await tx.socialGrant.updateMany({ where: { assetId: prior.id, revokedAt: null }, data: { revokedAt: now } });
          }
          if (prior) oldIds.push(prior.id);
          await tx.socialAudit.create({
            data: {
              assetId: saved.id,
              actorId: user.id,
              kind: prior ? 'REAUTHORIZE' : 'BIND',
              reason: '核对授权主体并选择业务身份',
              evidence: { platform: a.platform, version: saved.authVersion },
            },
          });
        }
        return oldIds;
      },
      { timeout: 15_000 },
    ),
  );
  for (const id of oldIds) await resumeSocialPurge(id);
  return { message: '已绑定 ' + v.selections.length + ' 个资产，请逐个核验权限和订阅' };
}
