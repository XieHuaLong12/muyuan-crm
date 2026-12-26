import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHmac, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import type { SocialAsset } from '@prisma/client';
import { POST } from '../app/api/leads/webhook/route';
import { POST as compatibility } from '../app/api/whatsapp/webhook/route';
import { extractLeadgenEvents } from '../services/meta-lead-source';
import { socialChildren } from '../services/social-decode';
import { roomContext } from '../services/inbox-context-service';
import { POST as recover } from '../app/api/cron/social-replay/route';
import { db } from '../lib/db';
import { sealSecret } from '../lib/secret';
import { identityKey } from '../lib/contact-identity';
import type { Actor } from '../lib/auth';
import type { SocialActionKind, SocialIdentityInput } from '../lib/social-contract';
import { deauthorizeSocial, manageSocialAccount, socialAdmin } from '../services/social-accounts-service';
import { runSocialAction } from '../services/social-actions-service';
import {
  enqueueSocialChildren,
  enqueueSocialWebhook,
  processSocialEvents,
  replaySocialEvents,
} from '../services/social-events-service';
import { reviewSocialIdentity } from '../services/social-identity-service';
import { finishSocialAuthorization } from '../services/social-oauth-service';
import {
  listSocialThreads,
  scopedSocialThread,
  socialComments,
  socialPending,
  socialPromiseSource,
  socialThread,
  socialTimeline,
} from '../services/social-inbox-service';
import { socialMedia, socialPostPreview } from '../services/social-media-service';
import {
  actionCapabilities,
  asRecord,
  DAY,
  outboundRisk,
  requiredPermissions,
  safePostUrl,
  socialBasePermissions,
  threadKey,
} from '../services/social-policy';
import { deleteTestCustomers } from './identity-test-cleanup';

const identifier = randomUUID().slice(0, 8);
const appId = String(Date.now()) + '41';
const secret = 'test-signature-' + identifier;
const origin = Date.now() - 3600_000;
const iso = (at: number) => new Date(at).toISOString();
const token = 'local-test-page-token';
const userToken = 'local-test-authorizing-user';
const pageToken = 'local-test-owned-page';
const leadToken = 'local-test-lead-page';
const leadKey = 'crm41-social-lead-' + identifier;
const customerIds = new Set<string>();
const tagIds = new Set<string>();
const authorizationIds = new Set<string>();
const actorIds = new Set<string>();
const perms = (platform: string) => [
  ...new Set([...socialBasePermissions, ...requiredPermissions(platform, 'INVITE'), ...requiredPermissions(platform, 'WRITE')]),
];
const creds = () => ({
  CRM_ISOLATED: '1',
  SOCIAL_GRAPH_ENABLED: 'false',
  SOCIAL_SEND_ENABLED: 'false',
  META_APP_ID: appId,
  META_APP_SECRET: secret,
  META_PAGE_ACCESS_TOKEN: leadToken,
  META_GRAPH_VERSION: 'v26.0',
  META_LEAD_WEBHOOK_SECRET: 'test-verifier',
  META_SYNC_SECRET: 'local-retry-' + identifier,
  SOCIAL_OAUTH_REDIRECT_URI: 'https://crm.example.test/api/inbox/social/oauth/callback',
  SOCIAL_LOGIN_CONFIG_ID: '',
});

type RequestRecord = { path: string; method: string; query: URLSearchParams; body: Record<string, unknown>; auth: string };
type Adapter = (request: RequestRecord) => Response | Promise<Response>;
const calls: RequestRecord[] = [];
const blocked: Adapter = () => {
  throw new Error('Unexpected Graph operation');
};
let adapter: Adapter = blocked;
const unexpected: string[] = [];
/** Every outbound path, including the existing lead importer, is intercepted before any send switch can be toggled. */
const intercept: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname === 'scontent.test.fbcdn.net') {
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.credentials, 'omit');
    return new Response(new Uint8Array(readFileSync(new URL('../app/icon.png', import.meta.url))), {
      headers: { 'content-type': 'image/png' },
    });
  }
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, '');
  if (
    url.origin !== 'https://graph.facebook.com' ||
    /[?&](?:access_token|client_secret|code)=/.test(url.search) ||
    [token, pageToken, leadToken, userToken, secret].some((t) => url.href.includes(t)) ||
    adapter === blocked
  ) {
    unexpected.push(path);
    throw new Error('Real network and unplanned calls are disabled');
  }
  const body =
    init?.body instanceof URLSearchParams
      ? Object.fromEntries(init.body)
      : typeof init?.body === 'string'
        ? JSON.parse(init.body)
        : {};
  const req = {
    path,
    method: init?.method || 'GET',
    query: url.searchParams,
    body,
    auth: new Headers(init?.headers).get('Authorization') || '',
  };
  calls.push(req);
  return adapter(req);
};
function enableLocalAdapter(next: Adapter) {
  assert.equal(globalThis.fetch, intercept);
  adapter = next;
  calls.length = 0;
  process.env.CRM_ISOLATED = '0';
  process.env.SOCIAL_GRAPH_ENABLED = 'true';
  process.env.SOCIAL_SEND_ENABLED = 'true';
}
function closeAdapter() {
  process.env.CRM_ISOLATED = '1';
  process.env.SOCIAL_GRAPH_ENABLED = 'false';
  process.env.SOCIAL_SEND_ENABLED = 'false';
  adapter = blocked;
  calls.length = 0;
}
const ok = (payload: unknown) => Response.json(payload);
const matchPath = (path: string): never => {
  unexpected.push(path);
  throw new Error('Unplanned local adapter route');
};
async function createAsset(admin: Actor, externalId: string, platform = 'FACEBOOK', readOnly = false) {
  return db.socialAsset.create({
    data: {
      externalId,
      platform,
      brand: 'test-' + identifier,
      name: '账号 ' + externalId,
      appId,
      apiVersion: 'v26.0',
      pageId: platform === 'FACEBOOK' ? externalId : 'page-' + externalId,
      principal: 'principal-' + externalId,
      grantedBy: admin.id,
      enabled: true,
      writeEnabled: !readOnly,
      state: readOnly ? 'READ_ONLY' : 'ACTIVE',
      permissions: perms(platform),
      tasks: ['MODERATE', 'MESSAGING'],
      subscriptions: [platform === 'FACEBOOK' ? 'feed' : 'comments', 'messages'],
      encryptedToken: sealSecret(token),
      evidence: { authorizedAt: iso(origin - 60 * DAY) },
    },
  });
}
const reload = (a: SocialAsset) => db.socialAsset.findUniqueOrThrow({ where: { id: a.id } });
async function manage(admin: Actor, a: SocialAsset, options: Record<string, unknown>) {
  const current = await reload(a);
  return manageSocialAccount(admin, { assetId: a.id, version: current.authVersion, ...options });
}
const entry = (a: SocialAsset, messaging: unknown[] = [], changes: unknown[] = [], time = Date.now()) => ({
  object: a.platform === 'FACEBOOK' ? 'page' : 'instagram',
  entry: [{ id: a.externalId, time, messaging, changes }],
});
const dm = (a: SocialAsset, peer: string, mid: string, text: string, at = origin, meta: Record<string, unknown> = {}) => ({
  timestamp: at,
  sender: { id: peer, name: 'Alex' },
  recipient: { id: a.externalId },
  message: { mid, text, ...meta },
});
const echo = (a: SocialAsset, peer: string, mid: string, text: string, at: number, meta: Record<string, unknown> = {}) => ({
  timestamp: at,
  sender: { id: a.externalId },
  recipient: { id: peer },
  message: { mid, text, is_echo: true, ...meta },
});
const rootComment = (peer: string, id: string, patch: Record<string, unknown> = {}) => ({
  field: 'feed',
  value: {
    item: 'comment',
    verb: 'add',
    comment_id: id,
    post_id: 'post-1',
    from: { id: peer, name: 'Alex' },
    created_time: origin,
    message: 'How much?',
    post: { message: 'Roll packed mattress', type: 'POST' },
    ...patch,
  },
});
const igComment = (peer: string, id: string, patch: Record<string, unknown> = {}) => ({
  field: 'comments',
  value: {
    id,
    from: { id: peer, username: 'alex' },
    media: { id: 'reel-1', media_product_type: 'REELS', caption: 'Unboxing' },
    timestamp: iso(origin),
    text: 'How much?',
    ...patch,
  },
});
async function deliver(payload: unknown) {
  const batch = await enqueueSocialWebhook(payload);
  const result = await processSocialEvents(batch.ids);
  assert.equal(result.failed, 0);
  return batch;
}
const getThread = (asset: SocialAsset, id: string, kind: 'COMMENT' | 'DM' = 'COMMENT') =>
  db.socialThread.findUniqueOrThrow({ where: { key: threadKey(asset.id, kind, id) } });
async function request(user: Actor, threadId: string, kind: SocialActionKind, options: Record<string, unknown> = {}) {
  const info = await socialThread(user, threadId);
  return { threadId, version: info.version, authVersion: info.authVersion, kind, requestId: randomUUID(), ...options };
}
async function perform(user: Actor, threadId: string, kind: SocialActionKind, options: Record<string, unknown> = {}) {
  return runSocialAction(user, await request(user, threadId, kind, options));
}
async function preview(
  user: Actor,
  threadId: string,
  kind: SocialIdentityInput['kind'],
  options: Record<string, unknown> = {},
) {
  const info = await socialThread(user, threadId);
  const body = { threadId, version: info.version, authVersion: info.authVersion, kind, ...options };
  const result = await reviewSocialIdentity(user, body);
  assert.equal(result.confirmed, false);
  return { ...body, proof: result.proof };
}
async function identify(
  user: Actor,
  threadId: string,
  kind: SocialIdentityInput['kind'],
  options: Record<string, unknown> = {},
) {
  const result = await reviewSocialIdentity(user, await preview(user, threadId, kind, options));
  if (kind === 'CREATE' && result.customerId) customerIds.add(result.customerId);
  assert.equal(result.confirmed, true);
  return result;
}
function signed(body: unknown, valid = true, path = '/api/meta/webhook') {
  const raw = JSON.stringify(body);
  const signature = createHmac('sha256', valid ? secret : 'invalid-signature')
    .update(raw)
    .digest('hex');
  return new NextRequest('https://crm.example.test' + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': 'sha256=' + signature,
    },
    body: raw,
  });
}
async function clean() {
  const assets = await db.socialAsset.findMany({ where: { appId }, select: { id: true } });
  const inScope = { assetId: { in: assets.map((a) => a.id) } };
  const ids = await db.socialAudit.findMany({ where: inScope, select: { evidence: true } });
  const generated = ids.flatMap((row) => {
    const touch = asRecord(row.evidence).createdTouch;
    return typeof touch === 'string' ? [touch] : [];
  });
  await db.customerLeadAttribution.deleteMany({ where: { id: { in: generated }, source: 'SOCIAL' } });
  await db.socialAudit.deleteMany({ where: inScope });
  await db.socialEvent.deleteMany({ where: inScope });
  await db.socialGrant.deleteMany({ where: inScope });
  await db.socialAction.deleteMany({ where: inScope });
  await db.socialMessage.deleteMany({ where: { thread: inScope } });
  await db.socialReadState.deleteMany({ where: { thread: inScope } });
  await db.socialThread.deleteMany({ where: inScope });
  await db.socialVisitor.deleteMany({ where: inScope });
  await db.socialPost.deleteMany({ where: inScope });
  await db.inboxDraft.deleteMany({ where: inScope });
  await db.inboxTranslation.deleteMany({ where: inScope });
  await db.socialAsset.deleteMany({ where: { appId } });
  await db.socialAuthorization.deleteMany({
    where: { OR: [{ id: { in: [...authorizationIds] } }, { actorId: { in: [...actorIds] } }] },
  });
  const lead = await db.metaLeadEvent.findUnique({ where: { leadgenId: leadKey } });
  if (lead?.customerId) customerIds.add(lead.customerId);
  await db.metaLeadEvent.deleteMany({ where: { leadgenId: leadKey } });
  await db.customerTagLink.deleteMany({ where: { tagId: { in: [...tagIds] } } });
  await db.customerTag.deleteMany({ where: { id: { in: [...tagIds] } } });
  await deleteTestCustomers({ where: { id: { in: [...customerIds] } } });
  await db.user.deleteMany({ where: { id: { in: [...actorIds] } } });
}

test('V4.1 社交收件箱 · 隔离 MySQL 与本地适配器，不触达 Meta', async (t) => {
  const url = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  assert.equal(url.protocol, 'mysql:');
  assert.ok(['127.0.0.1', 'localhost', 'mysql'].includes(url.hostname) && url.pathname.endsWith('_test'));
  const previous = { ...process.env },
    network = globalThis.fetch;
  globalThis.fetch = intercept;
  Object.assign(process.env, creds());
  t.after(async () => {
    closeAdapter();
    try {
      await clean();
      assert.deepEqual(unexpected, []);
    } finally {
      for (const k of Object.keys(creds())) {
        if (previous[k] === undefined) delete process.env[k];
        else process.env[k] = previous[k];
      }
      globalThis.fetch = network;
    }
  });
  const person = async (role: string, key: string) => {
    const actor = await db.user.create({
      data: { email: identifier + key + '@example.test', passwordHash: 'disabled', role, name: 'Social test ' + key },
    });
    actorIds.add(actor.id);
    return actor;
  };
  const admin = await person('ADMIN', 'admin'),
    sales = await person('SALES', 'sales'),
    other = await person('SALES', 'other');
  const accountManager = async (a: SocialAsset, access: 'NONE' | 'WRITE' | 'READ', visitors = true) =>
    manage(admin, a, { action: 'GRANT', userId: sales.id, access, visitors, confirmed: true });
  const a = await createAsset(admin, 'page1'),
    b = await createAsset(admin, 'page2', 'FACEBOOK', true);
  const ig = await createAsset(admin, 'ig1', 'INSTAGRAM'),
    ig2 = await createAsset(admin, 'ig2', 'INSTAGRAM', true);
  const peer = 'client1';
  await t.test('X22 · 账号、同名身份、成员、范围、游标与媒体访问独立', async () => {
    await accountManager(a, 'WRITE');
    await accountManager(b, 'READ');
    await accountManager(ig, 'WRITE');
    for (const asset of [a, b, ig, ig2]) {
      await deliver(
        entry(asset, [
          dm(asset, peer, 'same-mid', 'Welcome', origin, {
            attachments: [{ type: 'image', payload: { url: 'https://scontent.test.fbcdn.net/attachment?sig=secret-file' } }],
          }),
        ]),
      );
    }
    const all = await listSocialThreads(admin, {}),
      mine = await listSocialThreads(sales, {});
    assert.equal(all.counts.dm, 4);
    assert.equal(mine.counts.dm, 3);
    assert.equal(new Set(all.items.map((r) => r.visitorId)).size, 4);
    assert.equal((await listSocialThreads(other, {})).counts.total, 0);
    assert.equal((await listSocialThreads(sales, { platform: 'INSTAGRAM' })).counts.dm, 1);
    const first = await listSocialThreads(sales, { limit: 1, status: 'VISITOR,UNREAD,PENDING' });
    const next = await listSocialThreads(sales, { cursor: first.nextCursor, limit: 1 });
    assert.ok(first.nextCursor && next.items[0].id !== first.items[0].id);
    const hidden = await getThread(ig2, peer, 'DM');
    const detail = await socialThread(admin, hidden.id);
    assert.equal(detail.messages[0].media?.available, false);
    assert.ok(!JSON.stringify(detail).includes('secret-file'));
    await assert.rejects(socialThread(sales, hidden.id), /不可用/);
    await assert.rejects(socialMedia(sales, detail.messages[0].id), /无访问权限/);
    await assert.rejects(
      runSocialAction(sales, { threadId: hidden.id, version: 1, authVersion: 1, requestId: randomUUID(), kind: 'READ' }),
      /不存在/,
    );
    await assert.rejects(socialAdmin(sales), /管理员/);
    const readOnly = await getThread(b, peer, 'DM');
    await assert.rejects(perform(sales, readOnly.id, 'SKIP', { reason: 'test' }), /仅可查看/);
    assert.equal((await socialThread(admin, readOnly.id)).capabilities.DM.allowed, false);
    enableLocalAdapter(blocked);
    const media = await socialMedia(admin, detail.messages[0].id);
    assert.equal(media.ext, 'png');
    assert.equal(calls.length, 0);
    await assert.rejects(perform(admin, readOnly.id, 'DM', { text: 'Hi', confirmed: true }), /仅可读取/);
    closeAdapter();
    const count = await db.socialAction.count({ where: { assetId: a.id } });
    await listSocialThreads(admin, { assetId: a.id });
    await socialThread(admin, (await getThread(a, peer, 'DM')).id);
    assert.equal(await db.socialAction.count({ where: { assetId: a.id } }), count);
  });

  await t.test('X23 · 签名混合表单、私信、评论与未识别字段，支持独立重放', async () => {
    const mixed = await createAsset(admin, 'mixed');
    const body = entry(
      mixed,
      [dm(mixed, 'buyer', 'mixed1', 'Ping')],
      [
        {
          field: 'leadgen',
          value: {
            leadgen_id: leadKey,
            page_id: mixed.pageId,
            form_id: 'form-social',
            created_time: Math.floor(origin / 1000),
          },
        },
        rootComment('buyer', 'mixed-comment'),
        { field: 'unsupported_new_field', value: { text: 'not recorded' } },
        { field: 'feed', value: { item: 'comment', message: 'missing a comment ID' } },
      ],
    );
    enableLocalAdapter((req) => {
      if (req.path !== leadKey || req.auth !== 'Bearer ' + leadToken) return matchPath(req.path);
      return ok({
        id: leadKey,
        form_id: 'form-social',
        field_data: [
          { name: 'full_name', values: ['Social mixed test'] },
          { name: 'email', values: [identifier + 'mixed@example.test'] },
          { name: 'country', values: ['Sweden'] },
        ],
      });
    });
    assert.equal((await POST(signed(body, false))).status, 401);
    assert.equal(await db.socialEvent.count({ where: { assetId: mixed.id } }), 0);
    assert.equal((await POST(signed(body))).status, 200);
    assert.equal((await POST(signed(body))).status, 200);
    const lead = await db.metaLeadEvent.findUniqueOrThrow({ where: { leadgenId: leadKey } });
    assert.equal(lead.status, 'CREATED');
    assert.ok(lead.customerId);
    assert.equal(await db.customer.count({ where: { email: identifier + 'mixed@example.test' } }), 1);
    const events = await db.socialEvent.findMany({ where: { assetId: mixed.id } });
    assert.equal(events.length, 4);
    const invalid = events.find((r) => r.status === 'FAILED');
    assert.ok(invalid?.encryptedPayload && !invalid.encryptedPayload.includes('missing a comment ID'));
    assert.ok(events.some((x) => x.status === 'IGNORED' && !x.encryptedPayload));
    // A Next after() work queue has no request context in node:test. Replay the already persisted children explicitly.
    await replaySocialEvents(mixed.id, true);
    await replaySocialEvents(mixed.id, true);
    const rows = await listSocialThreads(admin, { assetId: mixed.id });
    assert.equal(rows.counts.pendingComments, 1);
    assert.equal(rows.counts.pendingDm, 1);
    assert.equal(await db.socialVisitor.count({ where: { assetId: mixed.id, customerId: { not: null } } }), 0);
    const failed = await db.socialEvent.findUniqueOrThrow({ where: { id: invalid.id } });
    assert.ok(failed.attempts >= 2 && failed.encryptedPayload);
    const tombstone = rootComment('buyer', 'delete-first', { verb: 'remove', updated_time: origin + 1000 });
    await deliver(entry(mixed, [], [tombstone]));
    await deliver(entry(mixed, [], [rootComment('buyer', 'delete-first')]));
    assert.equal(await db.socialThread.count({ where: { assetId: mixed.id, externalId: 'delete-first' } }), 0);
    await deliver(entry(mixed, [dm(ig, 'wrong-recipient', 'cross', 'bad')]));
    assert.equal(await db.socialThread.count({ where: { assetId: mixed.id, externalId: 'wrong-recipient' } }), 0);
    closeAdapter();
  });

  await t.test('X24 · 原帖与楼中楼、Reel、付费候选和已核实广告证据各自保留', async () => {
    const shared = {
      message: 'Shared creative',
      type: 'PROMOTED',
      ad_ids: ['adA', 'adB'],
      permalink_url: 'https://www.facebook.com/page/posts/1?secret=never-expose',
    };
    await deliver(
      entry(
        ig,
        [],
        [
          igComment('ig-person', 'reel-comment', {
            media: {
              id: 'reel-1',
              media_product_type: 'REELS',
              ad_id: 'adA',
              ad_title: 'Reel Campaign',
              original_media_id: 'original-media',
            },
          }),
          igComment('another', 'conflict', { ad_id: 'adA', media: { id: 'different-post', ad_id: 'adB' } }),
        ],
      ),
    );
    const promoted = await createAsset(admin, 'promoted');
    await deliver(
      entry(
        promoted,
        [],
        [
          rootComment('p1', 'shared1', { post: shared }),
          rootComment('p2', 'shared2', { post: shared, parent_id: 'shared1', ad_id: 'adB', ad_name: 'B' }),
          rootComment('p3', 'natural', { post_id: 'post-2', is_organic: true }),
          rootComment('p4', 'advert', { post_id: 'post-3', ad_id: 'adC', post: { type: 'AD' } }),
        ],
      ),
    );
    const first = await socialThread(admin, (await getThread(promoted, 'shared1')).id);
    assert.equal(first.adId, null);
    assert.equal(first.post?.kind, 'PROMOTED');
    assert.equal(first.source, 'UNATTRIBUTED');
    assert.deepEqual(first.post?.adCandidates, ['adA', 'adB']);
    assert.equal(first.post?.url, 'https://www.facebook.com/page/posts/1');
    assert.equal(first.replies.length, 1);
    const nested = await socialThread(admin, first.replies[0].id);
    assert.equal(nested.parent?.id, first.id);
    assert.equal(nested.adId, 'adB');
    assert.equal(nested.source, 'AD');
    const reel = await socialThread(admin, (await getThread(ig, 'reel-comment')).id);
    assert.equal(reel.post?.kind, 'REEL');
    assert.equal(reel.adId, 'adA');
    assert.equal(reel.messages[0].reference, '原始媒体 original-media');
    assert.equal((await getThread(ig, 'conflict')).adId, null);
    assert.equal((await getThread(promoted, 'natural')).source, 'ORGANIC');
    assert.equal((await getThread(promoted, 'advert')).source, 'AD');
    const grouped = await listSocialThreads(admin, { kind: 'COMMENT', group: 'POST', assetId: promoted.id });
    assert.equal(grouped.items.length, 3);
    assert.equal(grouped.counts.comments, 4);
    assert.equal(grouped.items.find((x) => x.postId === first.postId)?.postCount, 2);
    assert.equal((await listSocialThreads(admin, { kind: 'COMMENT', postId: first.postId })).items.length, 2);
    assert.equal(safePostUrl('https://www.facebook.com/l.php?u=example.test', 'FACEBOOK'), null);
    assert.equal(safePostUrl('https://www.facebook.com.evil.test/example', 'FACEBOOK'), null);
  });

  let linked = '';
  const commentResponder = (req: RequestRecord) => {
    if (req.auth !== 'Bearer ' + token) return matchPath(req.path);
    if (req.method === 'GET' && req.path === 'post-1')
      return ok({
        id: req.path,
        from: { id: a.externalId },
        message: 'Roll packed mattress',
        created_time: iso(origin - 60_000),
        permalink_url: 'https://facebook.com/p/1',
      });
    if (req.method === 'GET' && req.path.startsWith('quote-'))
      return ok({
        id: req.path,
        from: { id: peer },
        message: 'How much?',
        created_time: iso(origin),
        is_private: false,
        can_reply_privately: true,
        can_comment: true,
        user_likes: false,
      });
    if (req.method === 'POST' && req.path === 'quote-1/comments') return ok({ id: 'public-reply-1' });
    if (
      req.method === 'POST' &&
      req.path === a.externalId + '/messages' &&
      asRecord(req.body.recipient).comment_id === 'quote-2'
    ) {
      return ok({ message_id: 'invitation-1', recipient_id: peer });
    }
    return matchPath(req.path);
  };
  await t.test('X25 · 三个评论待办与一个双消息私信，正确关联同一客户并独立结算', async () => {
    await deliver(
      entry(
        a,
        [dm(a, peer, 'second', 'More details', origin + 1000)],
        [rootComment(peer, 'quote-1'), rootComment(peer, 'quote-2'), rootComment(peer, 'quote-3')],
      ),
    );
    const item = await getThread(a, 'quote-1');
    const customer = await db.customer.create({
      data: { ownerId: sales.id, name: 'Social customer ' + identifier, leadGrade: 'A', stage: 'QUALIFIED' },
    });
    linked = customer.id;
    customerIds.add(linked);
    const before = await db.customer.findUniqueOrThrow({ where: { id: linked } });
    const tag = await db.customerTag.create({
      data: {
        name: 'social-' + identifier,
        createdBy: sales.id,
        customers: { create: { customerId: linked, createdBy: sales.id } },
      },
    });
    tagIds.add(tag.id);
    await db.task.create({
      data: {
        customerId: linked,
        title: 'Existing follow up',
        type: 'FOLLOW_UP',
        description: 'Preserve this task',
        createdBy: sales.id,
        dueDate: new Date(),
      },
    });
    const link = await identify(sales, item.id, 'LINK', { customerId: linked });
    assert.equal(link.threads, 4);
    const overview = await listSocialThreads(sales, { assetId: a.id, status: 'PENDING' });
    assert.equal(overview.counts.pendingComments, 3);
    assert.equal(overview.counts.pendingDm, 1);
    assert.equal(overview.counts.customers, 1);
    assert.equal(overview.counts.visitors, 0);
    const filters = { assetId: a.id, ownerId: 'mine', grades: 'A,B,none', follow: '1', tagId: tag.id };
    assert.equal((await listSocialThreads(sales, filters)).counts.total, 4);
    assert.equal((await listSocialThreads(sales, { ...filters, grades: 'none' })).counts.total, 0);
    assert.equal((await listSocialThreads(sales, { ...filters, ownerId: other.id })).counts.total, 0);
    assert.equal((await listSocialThreads(admin, { ...filters, ownerId: 'mine' })).counts.total, 0);
    assert.equal((await listSocialThreads(sales, { assetId: a.id, q: tag.name })).counts.total, 4);
    const read = await perform(sales, item.id, 'READ');
    assert.equal(read.status, 'DONE');
    assert.equal((await socialThread(sales, item.id)).unread, false);
    assert.equal((await socialThread(admin, item.id)).unread, true);
    assert.equal((await socialPending(sales, [linked], false)).length, 4);
    const body = await request(sales, item.id, 'PUBLIC', { text: 'Thank you. Please send us a message.', confirmed: true });
    enableLocalAdapter(commentResponder);
    const success = await runSocialAction(sales, body);
    assert.equal(success.status, 'SENT', success.reason);
    assert.deepEqual(await runSocialAction(sales, body), success);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 1);
    assert.equal(calls.at(-1)?.path, 'quote-1/comments');
    const after = await listSocialThreads(sales, { assetId: a.id, status: 'PENDING' });
    assert.equal(after.counts.comments, 2);
    assert.equal(after.counts.dm, 1);
    const latest = await db.customer.findUniqueOrThrow({ where: { id: linked } });
    assert.equal(latest.stage, before.stage);
    assert.equal(latest.firstContactAt, null);
    assert.equal(await db.task.count({ where: { customerId: linked, status: 'TODO' } }), 1);
    assert.equal((await socialTimeline(sales, linked)).length, 6);
    const original = (await socialThread(sales, item.id)).messages[0];
    assert.equal((await socialPromiseSource(sales, linked, original.id)).text, original.text);
    await assert.rejects(socialPromiseSource(other, linked, original.id), /不可访问/);
    closeAdapter();
  });

  await t.test('X26 · 公开敏感内容拦截、评论更新、撤回和授权版本使旧稿失效', async () => {
    for (const text of [
      '报价 $13.50',
      '内部报价',
      '1 2 3 4 5 6 7 8',
      '＋１ ９０８ ５５５ １２３４',
      'sales@example.com',
      '22 Church Street',
      'Shipping 20 dollars',
      'delivery in 5 days',
      'Free shipping',
      '{customerName}',
      '12\u200b34567890',
    ]) {
      assert.ok(outboundRisk('PUBLIC', text), text);
    }
    assert.equal(outboundRisk('PUBLIC', 'Thanks for asking! Please send us a message.'), null);
    assert.equal(outboundRisk('DM', 'Send it to sales@example.com'), null);
    const thread = await getThread(a, 'quote-3');
    const detail = await socialThread(sales, thread.id);
    const stale = await request(sales, thread.id, 'PUBLIC', { text: 'Please send us a message.', confirmed: true });
    await assert.rejects(
      perform(sales, thread.id, 'PUBLIC', { text: 'My number is 13333333333', confirmed: true }),
      /公开|隐私/,
    );
    await assert.rejects(perform(sales, thread.id, 'PUBLIC', { text: 'Hello' }), /确认/);
    const key = identityKey('social-translation-test', identifier);
    await db.inboxTranslation.create({
      data: {
        key,
        assetId: a.id,
        threadId: thread.id,
        messageId: detail.messages[0].id,
        revision: key,
        target: 'zh',
        state: 'READY',
        requestId: key,
        provider: 'local',
        model: 'test-only',
        failure: '',
        ciphertext: sealSecret('isolated translation'),
      },
    });
    await deliver(
      entry(
        a,
        [],
        [rootComment(peer, 'quote-3', { verb: 'edited', updated_time: origin + 2000, message: 'Updated question?' })],
      ),
    );
    assert.equal((await socialThread(sales, thread.id)).messages[0].text, 'Updated question?');
    assert.equal(await db.inboxTranslation.count({ where: { key } }), 0);
    await assert.rejects(runSocialAction(sales, stale), /已变化/);
    const revised = await request(sales, thread.id, 'SKIP', { reason: 'Not applicable' });
    await accountManager(a, 'WRITE');
    await assert.rejects(runSocialAction(sales, revised), /已变化/);
    await deliver(
      entry(a, [], [rootComment(peer, 'quote-3', { verb: 'edited', updated_time: origin + 1000, message: 'old' })]),
    );
    assert.equal((await socialThread(sales, thread.id)).messages[0].text, 'Updated question?');
    await deliver(entry(a, [], [rootComment(peer, 'quote-3', { verb: 'remove', updated_time: origin + 3000 })]));
    await assert.rejects(socialThread(sales, thread.id), /不可用/);
    await assert.rejects(socialPromiseSource(sales, linked, detail.messages[0].id), /不可访问/);
    assert.equal((await db.socialMessage.findUniqueOrThrow({ where: { id: detail.messages[0].id } })).text, '');
  });

  await t.test('X27 · 7 天一次邀请、24 小时窗口、直播限制与并发锁', async () => {
    const t2 = await getThread(a, 'quote-2');
    enableLocalAdapter(commentResponder);
    await assert.rejects(perform(sales, t2.id, 'INVITE', { text: 'Please message us.', confirmed: true }), /核验/);
    assert.equal((await perform(sales, t2.id, 'VERIFY')).status, 'DONE');
    const window = await scopedSocialThread(db, sales, t2.id);
    assert.equal(window.invitationEligible, true);
    const beforeExpiry = new Date(origin + 7 * DAY - 1),
      atExpiry = new Date(origin + 7 * DAY);
    const eligibility = (at: Date) =>
      actionCapabilities(
        { ...window, inviteCheckedAt: new Date(+at - 1200) },
        {
          now: at,
          blocked: false,
          canWrite: true,
          unsettled: [],
        },
      ).INVITE;
    assert.equal(eligibility(beforeExpiry).allowed, true);
    assert.match(eligibility(atExpiry).reason, /已过/);
    assert.match(eligibility(new Date(+atExpiry + 1000)).reason, /已过/);
    assert.match(
      actionCapabilities(
        { ...window, post: { kind: 'LIVE', deletedAt: null } },
        {
          blocked: false,
          canWrite: true,
          unsettled: [],
        },
      ).INVITE.reason,
      /直播/,
    );
    assert.match(actionCapabilities(window, { blocked: true, canWrite: true, unsettled: [] }).INVITE.reason, /禁联/);
    const dmThread = await scopedSocialThread(db, sales, (await getThread(a, peer, 'DM')).id);
    const at = +dmThread.lastInboundAt! + DAY;
    assert.equal(
      actionCapabilities(dmThread, { blocked: false, canWrite: true, unsettled: [], now: new Date(at - 1) }).DM.allowed,
      true,
    );
    assert.match(
      actionCapabilities(dmThread, { blocked: false, canWrite: true, unsettled: [], now: new Date(at) }).DM.reason,
      /24 小时/,
    );
    const payload = await request(sales, t2.id, 'INVITE', { text: 'Please share your preferred size.', confirmed: true });
    const results = await Promise.allSettled([
      runSocialAction(sales, payload),
      runSocialAction(sales, { ...payload, requestId: randomUUID() }),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled' && r.value.status === 'SENT').length, 1);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 1);
    const updated = await socialThread(sales, t2.id);
    assert.equal(updated.invited, true);
    assert.ok(updated.pendingSince);
    assert.equal(updated.related, null);
    assert.equal(updated.capabilities.PUBLIC.allowed, true);
    assert.equal(updated.capabilities.INVITE.allowed, false);
    await assert.rejects(perform(sales, t2.id, 'INVITE', { text: 'Again?', confirmed: true }), /已使用/);
    assert.equal((await db.customer.findUniqueOrThrow({ where: { id: linked } })).firstContactAt, null);
    const igItem = await getThread(ig, 'reel-comment');
    await assert.rejects(perform(sales, igItem.id, 'VERIFY'), /原平台/);
    enableLocalAdapter((req) => {
      if (req.path === 'reel-comment')
        return ok({
          id: req.path,
          from: { id: 'ig-person' },
          text: 'How much?',
          media: { id: 'reel-1' },
          timestamp: iso(origin),
        });
      if (req.path === 'reel-1')
        return ok({ id: req.path, owner: { id: ig.externalId }, media_product_type: 'LIVE', is_comment_enabled: true });
      return matchPath(req.path);
    });
    const live = await perform(sales, igItem.id, 'VERIFY', { confirmed: true });
    assert.equal(live.status, 'DONE');
    assert.match(live.reason, /直播/);
    assert.equal((await socialThread(sales, igItem.id)).capabilities.INVITE.allowed, false);
    closeAdapter();
  });

  await t.test('X28 · 同名隔离、确认预览、防错绑、按原消息归因与回滚首联', async () => {
    const c = await createAsset(admin, 'identity');
    await accountManager(c, 'WRITE');
    const h1 = 'participant-one',
      h2 = 'participant-two';
    await deliver(
      entry(c, [
        { ...dm(c, h1, 'a-source', 'Large quantity quote'), referral: { ad_id: 'original-ad', ad_title: 'Ad 1' } },
        { ...dm(c, h1, 'b-source', 'More details', origin + 2000), referral: { ad_id: 'later-ad', ad_title: 'Ad 2' } },
        dm(c, h2, 'peer2', 'Large quantity quote'),
      ]),
    );
    const one = await getThread(c, h1, 'DM'),
      two = await getThread(c, h2, 'DM');
    assert.notEqual(one.visitorId, two.visitorId);
    assert.equal((await socialThread(sales, two.id)).customerId, null);
    const old = (await socialThread(sales, one.id)).messages[0];
    assert.equal(old.adId, 'original-ad');
    const name = 'Verified customer ' + identifier,
      phone = '+14155550' + String(parseInt(identifier, 16) % 1000).padStart(3, '0');
    const confirm = await preview(sales, one.id, 'CREATE', { name, phone, inquiry: true, messageId: old.id });
    await assert.rejects(reviewSocialIdentity(sales, { ...confirm, name: 'Changed after review' }), /预览已过期/);
    await assert.rejects(reviewSocialIdentity(admin, confirm), /预览已过期/);
    const verified = await reviewSocialIdentity(sales, confirm);
    assert.ok(verified.customerId);
    const id = verified.customerId;
    customerIds.add(id);
    const source = await db.customerLeadAttribution.findFirstOrThrow({ where: { customerId: id, source: 'SOCIAL' } });
    assert.equal(source.adId, 'original-ad');
    const created = await db.customer.findUniqueOrThrow({ where: { id } });
    assert.equal(created.sourceDetail, 'Facebook · 私信');
    const audit = await db.socialAudit.findFirstOrThrow({ where: { customerId: id, kind: 'CREATE', assetId: c.id } });
    assert.deepEqual(asRecord(audit.evidence).origin, { platform: c.platform, kind: 'DM', brand: c.brand, account: c.name });
    assert.equal(await db.leadSubmission.count({ where: { customerId: id } }), 0);
    await identify(sales, one.id, 'INQUIRY', { messageId: old.id });
    assert.equal(await db.customerLeadAttribution.count({ where: { customerId: id, source: 'SOCIAL' } }), 1);
    assert.equal(
      await db.task.count({ where: { customerId: id, status: 'TODO', automationKey: { startsWith: 'first-contact:' } } }),
      0,
    );
    await assert.rejects(preview(sales, two.id, 'CREATE', { name, phone }), /冲突|号码/);
    await identify(sales, two.id, 'DEFER');
    assert.equal((await socialThread(sales, two.id)).visitorStatus, 'DEFERRED');
    await identify(sales, two.id, 'IGNORE', { reason: 'Spam' });
    assert.equal((await socialThread(sales, two.id)).pendingSince, null);
    await identify(sales, two.id, 'RESTORE');
    assert.ok((await socialThread(sales, two.id)).pendingSince);
    enableLocalAdapter((req) => {
      if (req.path === c.pageId + '/conversations' && req.query.get('user_id') === h1)
        return ok({ data: [{ id: 'conv', is_owner: true }] });
      if (req.path === c.pageId + '/messages' && asRecord(req.body.recipient).id === h1)
        return ok({ recipient_id: h1, message_id: 'confirmed-out' });
      return matchPath(req.path);
    });
    const sent = await perform(sales, one.id, 'DM', { text: 'Which size would you like?', confirmed: true });
    assert.equal(sent.status, 'SENT', sent.reason);
    assert.ok((await db.customer.findUniqueOrThrow({ where: { id } })).firstContactAt);
    await identify(sales, one.id, 'UNLINK', { reason: 'Identity correction' });
    assert.equal((await socialThread(sales, one.id)).customerId, null);
    assert.equal((await socialThread(sales, one.id)).inquiryId, null);
    const undone = await db.customerLeadAttribution.findUniqueOrThrow({ where: { id: source.id } });
    assert.equal(undone.status, 'UNLINKED');
    assert.equal(undone.customerId, null);
    assert.equal((await db.customer.findUniqueOrThrow({ where: { id } })).firstContactAt, null);
    assert.equal(
      await db.task.count({ where: { customerId: id, status: 'TODO', automationKey: { startsWith: 'first-contact:' } } }),
      1,
    );
    assert.equal((await socialTimeline(sales, id)).length, 0);
    const originalCustomer = await db.customer.create({ data: { name: 'Outside ownership', ownerId: other.id } });
    customerIds.add(originalCustomer.id);
    await assert.rejects(preview(sales, one.id, 'LINK', { customerId: originalCustomer.id }), /不可用/);
    await identify(admin, one.id, 'LINK', { customerId: originalCustomer.id });
    await assert.rejects(socialThread(sales, one.id), /不可用/);
    await deliver(entry(c, [dm(c, h2, 'optout', 'STOP', Date.now())]));
    assert.match((await socialThread(sales, two.id)).capabilities.DM.reason, /禁联/);
    closeAdapter();
  });

  await t.test('X29 · 平台原生回复、回声、超时待核实、后到来信和送达回执', async () => {
    const c = await createAsset(admin, 'settlement');
    const uid = 'outbound-check';
    await deliver(entry(c, [dm(c, uid, 'first', 'Hello?')]));
    const t1 = await getThread(c, uid, 'DM');
    const native = entry(c, [echo(c, uid, 'native', 'Hello', origin + 1000)]);
    await deliver(native);
    await deliver(native);
    assert.equal((await socialThread(admin, t1.id)).pendingSince, null);
    assert.equal(await db.socialMessage.count({ where: { threadId: t1.id, externalId: 'native' } }), 1);
    await deliver(entry(c, [dm(c, uid, 'second', 'What about stock?', origin + 2000)]));
    await deliver(entry(c, [echo(c, uid, 'auto', 'Automated greeting', origin + 3000, { app_id: 'unknown-app' })]));
    assert.ok((await socialThread(admin, t1.id)).pendingSince);
    const text = 'I will check the details.';
    let metadata = '';
    enableLocalAdapter((req) => {
      if (req.path === c.pageId + '/conversations') return ok({ data: [{ id: 'conversation', is_owner: true }] });
      if (req.path === c.pageId + '/messages') {
        metadata = String(asRecord(req.body.message).metadata);
        throw new Error('local network timeout');
      }
      return matchPath(req.path);
    });
    const requestBody = await request(admin, t1.id, 'DM', { text, confirmed: true });
    const pending = await runSocialAction(admin, requestBody);
    assert.equal(pending.status, 'UNKNOWN');
    assert.equal(metadata, 'muyuan:' + pending.id);
    assert.deepEqual(await runSocialAction(admin, requestBody), pending);
    await assert.rejects(perform(admin, t1.id, 'DM', { text, confirmed: true }), /核实|核对|网络/);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 1);
    await deliver(entry(c, [dm(c, uid, 'newer', 'Can you send photos?', origin + 4000)]));
    await deliver(entry(c, [echo(c, uid, 'known-timeout', text, origin + 5000, { metadata, app_id: appId })]));
    const resolved = await db.socialAction.findUniqueOrThrow({ where: { id: pending.id } });
    assert.equal(resolved.status, 'SENT');
    assert.equal(
      (await db.socialMessage.findFirstOrThrow({ where: { threadId: t1.id, externalId: 'newer' } })).answeredBy,
      null,
    );
    assert.equal((await socialThread(admin, t1.id)).pendingSince, iso(origin + 4000));
    const status = { timestamp: origin + 6000, sender: { id: uid }, recipient: { id: c.externalId } };
    await deliver(entry(c, [{ ...status, read: { mid: 'known-timeout' } }]));
    await deliver(entry(c, [{ ...status, delivery: { mids: ['known-timeout'] } }]));
    const confirmed = await db.socialMessage.findFirstOrThrow({ where: { threadId: t1.id, externalId: 'known-timeout' } });
    assert.equal(confirmed.status, 'READ', 'late delivery must not downgrade a read receipt');
    await deliver(entry(c, [{ ...status, message_edit: { mid: 'newer', text: 'Edited question' } }]));
    const fresh = await socialThread(admin, t1.id);
    assert.ok(fresh.messages.some((m) => m.text === 'Edited question'));
    await deliver(entry(c, [{ ...status, message_unsend: { mid: 'newer' } }]));
    await deliver(entry(c, [dm(c, uid, 'newer', 'Old message', origin + 2000)]));
    const after = await socialThread(admin, t1.id);
    assert.ok(after.messages.some((m) => m.deleted && !m.text));
    assert.equal(after.pendingSince, null);
    assert.equal(JSON.stringify(after).includes('Edited question'), false);
    closeAdapter();
  });

  await t.test('X30 · 单账号授权过期、限流退避、历史游标、能力缺口和重放范围', async () => {
    const c = await createAsset(admin, 'history');
    const contact = 'history-user';
    const history = [
      {
        id: 'historical',
        messages: {
          data: [
            {
              id: 'history-mid',
              from: { id: contact },
              to: { data: [{ id: c.externalId }] },
              message: 'A past inquiry',
              created_time: iso(origin - DAY),
            },
          ],
          paging: { next: 'ignored' },
        },
      },
    ];
    let limited = true;
    enableLocalAdapter((req) => {
      if (req.path !== c.pageId + '/conversations') return matchPath(req.path);
      if (limited) return Response.json({ error: { code: 4 } }, { status: 429, headers: { 'retry-after': '60' } });
      if (req.query.get('after') === 'cursor2') return ok({ data: history });
      return ok({ data: history, paging: { next: 'https://example.invalid/do-not-follow', cursors: { after: 'cursor2' } } });
    });
    await assert.rejects(manage(admin, c, { action: 'HISTORY', kind: 'DM' }), /限流/);
    await assert.rejects(manage(admin, c, { action: 'HISTORY', kind: 'DM' }), /退避/);
    assert.equal(calls.length, 1);
    assert.equal((await reload(c)).state, 'LIMITED');
    assert.equal((await reload(ig)).state, 'ACTIVE');
    limited = false;
    // Simulate end of a retry interval, touching only the temporary asset created above.
    await db.socialAsset.update({
      where: { id: c.id },
      data: {
        evidence: {
          authorizedAt: iso(origin - 7 * DAY),
          restrictions: { SYNC_DM: { until: iso(origin) } },
        },
      },
    });
    const page = await manage(admin, c, { action: 'HISTORY', kind: 'DM' });
    assert.match(page.message, /仍有历史页/);
    const done = await manage(admin, c, { action: 'HISTORY', kind: 'DM' });
    assert.match(done.message, /平台不可读内容/);
    const status = (await socialAdmin(admin)).accounts.find((acc) => acc.id === c.id)!;
    assert.equal(status.cursors[0].more, false);
    assert.equal(status.callbackAt, null);
    assert.equal((await listSocialThreads(admin, { assetId: c.id })).counts.visitors, 1);
    assert.equal(await db.socialMessage.count({ where: { thread: { assetId: c.id } } }), 1);
    assert.equal(await db.socialAction.count({ where: { assetId: c.id } }), 0);
    assert.equal((await socialThread(admin, (await getThread(c, contact, 'DM')).id)).capabilities.DM.allowed, false);
    enableLocalAdapter(() => Response.json({ error: { code: 190 } }, { status: 401 }));
    await assert.rejects(manage(admin, c, { action: 'HISTORY', kind: 'DM' }), /失效/);
    assert.equal((await reload(c)).state, 'REAUTH');
    assert.equal((await listSocialThreads(admin, { assetId: c.id })).counts.total, 0);
    assert.ok((await listSocialThreads(admin, { assetId: ig.id })).counts.total > 0);
    const limitedIg = await createAsset(admin, 'ig-limited', 'INSTAGRAM');
    await db.socialAsset.update({
      where: { id: limitedIg.id },
      data: { permissions: ['instagram_basic', 'pages_read_engagement', 'instagram_manage_comments'] },
    });
    const batch = await deliver(
      entry(limitedIg, [dm(limitedIg, peer, 'no-permission', 'Hidden')], [igComment(peer, 'visible')]),
    );
    assert.equal(batch.accepted, 1);
    assert.equal(batch.ignored, 1);
    const visible = await socialThread(admin, (await getThread(limitedIg, 'visible')).id);
    assert.equal(visible.capabilities.PUBLIC.allowed, true);
    assert.equal(visible.capabilities.LIKE.allowed, false);
    assert.equal((await listSocialThreads(admin, { assetId: limitedIg.id })).counts.dm, 0);
    closeAdapter();
  });
  await t.test('X31 · 只把有明确同资产邀请回执的真人入站归入一次回流', async () => {
    const id = (await getThread(a, 'quote-2')).id;
    const invite = await db.socialAction.findFirstOrThrow({ where: { threadId: id, kind: 'INVITE', status: 'SENT' } });
    const at = +invite.sentAt! + 100;
    const reply_to = { mid: invite.externalId };
    await deliver(
      entry(a, [
        dm(a, peer, 'guess', 'New topic', at),
        dm(a, peer, 'automatic', 'Auto reply', at + 100, { reply_to, is_automated: true }),
        dm(a, 'different', 'mismatch', 'Yes', at + 200, { reply_to }),
      ]),
    );
    await deliver(entry(b, [dm(b, peer, 'cross-asset', 'Yes', at + 300, { reply_to })]));
    assert.equal((await db.socialAction.findUniqueOrThrow({ where: { id: invite.id } })).returnMessageId, null);
    const confirmed = entry(a, [dm(a, peer, 'confirmed', 'My postcode is 2000.', at + 400, { reply_to })]);
    await deliver(confirmed);
    await deliver(confirmed);
    await deliver(entry(a, [dm(a, peer, 'another', 'Correction', at + 600, { reply_to })]));
    const ret = await db.socialAction.findUniqueOrThrow({ where: { id: invite.id } });
    const expected = await db.socialMessage.findFirstOrThrow({ where: { thread: { assetId: a.id }, externalId: 'confirmed' } });
    assert.equal(ret.returnMessageId, expected.id);
    assert.equal(ret.returnThreadId, expected.threadId);
    assert.equal((await socialThread(sales, id)).related?.id, expected.threadId);
    assert.equal((await socialThread(sales, expected.threadId)).related?.id, id);
    assert.ok((await socialThread(sales, id)).pendingSince);
    assert.equal((await db.customer.findUniqueOrThrow({ where: { id: linked } })).firstContactAt, null);
    assert.equal(await db.socialAction.count({ where: { returnMessageId: expected.id } }), 1);
  });
  await t.test('M21 · 内部分类、忽略复原、敏感动作再次确认、平台拒绝单独限权', async () => {
    const c = await createAsset(admin, 'moderation');
    await deliver(entry(c, [], [rootComment('p1', 'moderation-c')]));
    const thread = (await getThread(c, 'moderation-c')).id;
    await perform(admin, thread, 'CATEGORIZE', { category: 'SPAM' });
    assert.equal(
      (await listSocialThreads(admin, { assetId: c.id, category: 'SPAM', status: 'UNREAD,PENDING' })).counts.comments,
      1,
    );
    await assert.rejects(perform(admin, thread, 'SKIP'), /原因/);
    await perform(admin, thread, 'SKIP', { reason: '无需公开回复' });
    assert.equal((await socialThread(admin, thread)).pendingSince, null);
    await perform(admin, thread, 'RESTORE', { reason: '重新核实' });
    assert.ok((await socialThread(admin, thread)).pendingSince);
    await assert.rejects(perform(admin, thread, 'HIDE'), /确认/);
    await assert.rejects(perform(admin, thread, 'LIKE'), /确认/);
    enableLocalAdapter((r) => {
      if (r.method === 'GET' && r.path === 'moderation-c')
        return ok({
          id: r.path,
          from: { id: 'p1' },
          message: 'How much?',
          created_time: iso(origin),
          is_private: false,
          user_likes: false,
          can_comment: true,
          can_reply_privately: false,
        });
      if (r.method === 'GET' && r.path === 'post-1') return ok({ id: r.path, from: { id: c.externalId } });
      if (r.method === 'POST' && r.path === 'moderation-c') return ok({ success: true });
      if (r.path === 'moderation-c/likes') return Response.json({ error: { code: 200 } }, { status: 403 });
      return matchPath(r.path);
    });
    assert.equal((await perform(admin, thread, 'HIDE', { confirmed: true })).status, 'DONE');
    assert.equal((await socialThread(admin, thread)).hidden, true);
    assert.equal((await perform(admin, thread, 'UNHIDE', { confirmed: true })).status, 'DONE');
    assert.equal((await socialThread(admin, thread)).hidden, false);
    assert.equal((await perform(admin, thread, 'LIKE', { confirmed: true })).status, 'FAILED');
    const detail = await socialThread(admin, thread);
    assert.equal(detail.capabilities.LIKE.allowed, false);
    assert.equal(detail.capabilities.PUBLIC.allowed, true);
    assert.ok(detail.pendingSince);
    const privateCheck = await perform(admin, thread, 'VERIFY');
    assert.match(privateCheck.reason, /未取得/);
    assert.equal((await socialThread(admin, thread)).capabilities.INVITE.allowed, false);
    closeAdapter();
  });

  await t.test('G10 / X32 本地边界 · OAuth 单次 state、逐主页确认、保留 leadgen、撤权缓存清理', async () => {
    const begin = { action: 'BEGIN', platform: 'FACEBOOK', purposes: ['MESSAGES', 'COMMENTS', 'REPLIES', 'INVITES'] };
    await assert.rejects(manageSocialAccount(admin, begin), /禁用/);
    const page = 'owned1',
      principal = 'authorized-user';
    let subscriptions = ['leadgen'];
    enableLocalAdapter((r) => {
      if (r.path === 'oauth/access_token' && r.method === 'POST' && r.body.client_secret === secret) {
        if (r.body.grant_type === 'fb_exchange_token' && r.body.fb_exchange_token === 'short-authorization') {
          return ok({ access_token: userToken, expires_in: 86400 * 60 });
        }
        return ok({ access_token: 'short-authorization', expires_in: 3600 });
      }
      if (r.auth === 'Bearer ' + userToken) {
        if (r.path === 'me') return ok({ id: principal });
        if (r.path === 'me/permissions')
          return ok({ data: perms('FACEBOOK').map((permission) => ({ status: 'granted', permission })) });
        if (r.path === 'me/accounts')
          return ok({
            data: [page, 'owned2'].map((id) => ({
              id,
              name: 'Page ' + id,
              access_token: pageToken,
              tasks: ['MODERATE', 'MESSAGING'],
            })),
          });
      }
      if (r.auth === 'Bearer ' + pageToken) {
        if (r.path === 'me') return ok({ id: page });
        if (r.path === page + '/subscribed_apps' && r.method === 'GET')
          return ok({ data: [{ id: appId, subscribed_fields: subscriptions }] });
        if (r.path === page + '/subscribed_apps' && r.method === 'POST') {
          subscriptions = String(r.body.subscribed_fields).split(',');
          return ok({ success: true });
        }
        if (r.path === page + '/conversations' || r.path === page + '/feed') return ok({ data: [] });
      }
      return matchPath(r.path);
    });
    const grant = async () => {
      const start = await manageSocialAccount(admin, begin);
      const login = new URL(start.loginUrl!);
      assert.equal(login.origin, 'https://www.facebook.com');
      assert.equal(login.searchParams.get('client_id'), appId);
      assert.equal(login.href.includes(secret), false);
      const callback = { state: login.searchParams.get('state'), code: 'test-code' };
      await assert.rejects(finishSocialAuthorization(sales, callback), /管理员/);
      const id = await finishSocialAuthorization(admin, callback);
      authorizationIds.add(id);
      await assert.rejects(finishSocialAuthorization(admin, callback), /过期|使用/);
      const pending = (await socialAdmin(admin)).authorization!;
      assert.equal(pending.id, id);
      assert.equal(pending.assets.length, 2);
      assert.equal(JSON.stringify(pending).includes(pageToken), false);
      return pending;
    };
    const auth = await grant();
    await assert.rejects(
      manageSocialAccount(admin, {
        action: 'BIND',
        authorizationId: auth.id,
        selections: [{ id: 'not-in-grant', brand: 'Team' }],
      }),
      /未包含/,
    );
    await manageSocialAccount(admin, {
      action: 'BIND',
      authorizationId: auth.id,
      selections: [{ id: auth.assets[0].id, brand: 'Team' }],
    });
    const current = await db.socialAsset.findFirstOrThrow({ where: { appId, externalId: page } });
    assert.ok(current.tokenExpiresAt && +current.tokenExpiresAt > Date.now() + DAY);
    assert.equal(current.enabled, false);
    assert.equal(current.state, 'PENDING');
    assert.notEqual(current.encryptedToken, pageToken);
    assert.equal(await db.socialAsset.count({ where: { appId, externalId: 'owned2' } }), 0);
    await assert.rejects(manage(admin, current, { action: 'ACTIVATE', confirmed: true }), /核验/);
    await manage(admin, current, { action: 'PROBE' });
    await assert.rejects(manage(admin, current, { action: 'ACTIVATE', confirmed: true }), /核验/);
    await manage(admin, current, { action: 'SUBSCRIBE', confirmed: true });
    for (const key of ['leadgen', 'messages', 'feed', 'message_echoes']) assert.ok(subscriptions.includes(key));
    await manage(admin, current, { action: 'ACTIVATE', confirmed: true });
    assert.equal((await reload(current)).state, 'READ_ONLY');
    await assert.rejects(manage(admin, current, { action: 'WRITE', enabled: true, confirmed: true }), /回调/);
    await manage(admin, current, {
      action: 'REVIEW',
      confirmed: true,
      level: 'DEVELOPER',
      reference: 'LOCAL-CHECK',
      published: false,
    });
    assert.equal((await reload(current)).writeEnabled, false);
    await deliver(entry(current, [dm(current, 'local-user', 'oauth-entry', 'Hi')]));
    const thread = await getThread(current, 'local-user', 'DM');
    await manage(admin, current, { action: 'WRITE', enabled: true, confirmed: true });
    assert.equal((await reload(current)).writeEnabled, true);
    subscriptions = ['leadgen'];
    await manage(admin, current, { action: 'PROBE' });
    const paused = await reload(current);
    assert.ok(paused.gapSince);
    assert.equal(paused.state, 'INTERRUPTED');
    assert.equal((await socialThread(admin, thread.id)).capabilities.DM.allowed, false);
    await manage(admin, current, { action: 'SUBSCRIBE', confirmed: true });
    await manage(admin, current, {
      action: 'RESOLVE_GAP',
      confirmed: true,
      reason: 'Qualified reviewer checked original account',
    });
    const restored = await reload(current);
    assert.equal(restored.gapSince, null);
    assert.equal((await socialAdmin(admin)).accounts.find((x) => x.id === current.id)?.gaps.length, 1);
    const key = identityKey(identifier, 'draft-before-revoke');
    await db.inboxDraft.create({
      data: {
        key,
        userId: admin.id,
        threadId: thread.id,
        assetId: current.id,
        audience: 'DM',
        snapshot: key,
        ciphertext: sealSecret('test draft'),
      },
    });
    const queued = await enqueueSocialWebhook(
      entry(current, [dm(current, 'late', 'pending-activity', 'Blocked by cancellation')]),
    );
    const second = await grant();
    const payload = Buffer.from(
      JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: principal, issued_at: Math.floor(Date.now() / 1000) }),
    ).toString('base64url');
    const sig = createHmac('sha256', secret).update(payload).digest('base64url');
    await assert.rejects(deauthorizeSocial('invalid.' + payload), /签名/);
    await deauthorizeSocial(sig + '.' + payload);
    await deauthorizeSocial(sig + '.' + payload);
    const revoked = await reload(current);
    assert.equal(revoked.encryptedToken, null);
    assert.equal(revoked.state, 'REVOKED');
    assert.equal((await db.socialAuthorization.findUniqueOrThrow({ where: { id: second.id } })).encryptedSelection, null);
    await processSocialEvents(queued.ids);
    assert.equal(await db.socialThread.count({ where: { assetId: current.id, externalId: 'late' } }), 0);
    assert.equal(await db.inboxDraft.count({ where: { key } }), 0);
    await assert.rejects(socialThread(admin, thread.id), /不可用/);
    assert.equal((await reload(ig)).state, 'ACTIVE');
    closeAdapter();
  });
  await t.test('M20 · 签名事件本地恢复任务有独立认证，清草稿与过时授权，未决外发绝不重发', async () => {
    closeAdapter();
    const c = await createAsset(admin, 'recover');
    const userId = 'recover-client';
    const batch = await enqueueSocialWebhook(entry(c, [dm(c, userId, 'missing-after', 'Retry me')]));
    const before = await db.socialEvent.findUniqueOrThrow({ where: { id: batch.ids[0] } });
    assert.equal(before.status, 'PENDING');
    const invoke = (signed: boolean) =>
      recover(
        new Request('https://crm.example.test/api/cron/social-replay', {
          method: 'POST',
          headers: signed ? { 'x-cron-secret': process.env.META_SYNC_SECRET! } : {},
        }),
      );
    assert.equal((await invoke(false)).status, 401);
    assert.equal(await db.socialThread.count({ where: { assetId: c.id } }), 0);
    assert.equal((await invoke(true)).status, 200);
    const target = await getThread(c, userId, 'DM');
    const key = identityKey('stale-op', identifier);
    const record = await db.socialAction.create({
      data: {
        assetId: c.id,
        threadId: target.id,
        actorId: admin.id,
        kind: 'DM',
        status: 'PENDING',
        requestKey: key,
        inputHash: key,
        version: target.version,
        authVersion: c.authVersion,
        createdAt: new Date(origin),
      },
    });
    await db.inboxDraft.create({
      data: {
        key,
        assetId: c.id,
        threadId: target.id,
        userId: admin.id,
        audience: 'DM',
        snapshot: key,
        ciphertext: sealSecret('retry cleanup'),
      },
    });
    await db.socialThread.update({ where: { id: target.id }, data: { purgePending: true } });
    const auth = await db.socialAuthorization.create({
      data: {
        stateHash: key,
        actorId: admin.id,
        platform: 'FACEBOOK',
        expiresAt: new Date(origin),
        permissions: [],
        encryptedSelection: sealSecret('expired material'),
      },
    });
    const response = await invoke(true);
    assert.equal(response.status, 200);
    const summary = await response.json();
    assert.equal(summary.data.unknown, 1);
    assert.equal((await db.socialAction.findUniqueOrThrow({ where: { id: record.id } })).status, 'UNKNOWN');
    assert.equal((await db.socialAuthorization.findUniqueOrThrow({ where: { id: auth.id } })).encryptedSelection, null);
    assert.equal(await db.inboxDraft.count({ where: { key } }), 0);
    assert.equal(await db.socialMessage.count({ where: { threadId: target.id } }), 1);
    assert.equal((await invoke(true)).status, 200);
    assert.equal(await db.socialMessage.count({ where: { threadId: target.id } }), 1);
    assert.equal(calls.length, 0);
  });
  await t.test('M16 / M18 · 专业账号私信与评论私邀使用独立目标，公开回复与待核对回执互不覆盖', async () => {
    const c = await createAsset(admin, 'ig-actions', 'INSTAGRAM');
    const from = 'ig-buyer';
    const received = entry(
      c,
      [dm(c, from, 'ig-direct', 'Do you have samples?')],
      [igComment(from, 'ig-private'), igComment(from, 'ig-public')],
    );
    assert.equal((await POST(signed(received))).status, 200);
    await replaySocialEvents(c.id);
    const thread = (await getThread(c, from, 'DM')).id;
    const publicThread = (await getThread(c, 'ig-public')).id;
    const inviteThread = (await getThread(c, 'ig-private')).id;
    let approved = false;
    enableLocalAdapter((r) => {
      if (r.method === 'GET' && ['ig-private', 'ig-public'].includes(r.path)) {
        return ok({
          id: r.path,
          from: { id: from },
          timestamp: iso(origin),
          text: 'How much?',
          media: { id: 'reel-1' },
          hidden: false,
        });
      }
      if (r.path === 'reel-1')
        return ok({ id: r.path, owner: { id: c.externalId }, is_comment_enabled: true, media_product_type: 'REELS' });
      if (
        r.path === c.pageId + '/conversations' &&
        r.query.get('platform') === 'instagram' &&
        r.query.get('user_id') === from
      ) {
        return ok({ data: [{ id: 'ig-action-thread', is_owner: true }] });
      }
      if (
        r.path === c.externalId + '/messages' &&
        r.method === 'POST' &&
        asRecord(r.body.recipient).comment_id === 'ig-private'
      ) {
        return ok({ recipient_id: from, message_id: 'ig-invite-id' });
      }
      if (r.path === 'ig-public/replies' && r.method === 'POST') return ok({ id: 'ig-reply-id' });
      if (r.path === c.pageId + '/messages' && r.method === 'POST' && asRecord(r.body.recipient).id === from) {
        return ok({ recipient_id: 'unexpected-recipient', message_id: 'unconfirmed-id' });
      }
      if (r.path === 'original-ig-receipt')
        return ok({
          id: r.path,
          from: { id: c.externalId },
          to: { data: [{ id: approved ? from : 'different-user' }] },
          message: 'We can help with samples.',
          created_time: iso(Date.now()),
        });
      return matchPath(r.path);
    });
    assert.equal((await perform(admin, inviteThread, 'VERIFY', { confirmed: true })).status, 'DONE');
    const sent = await perform(admin, inviteThread, 'INVITE', { confirmed: true, text: 'Please tell us your preferred size.' });
    assert.equal(sent.status, 'SENT', sent.reason);
    assert.equal(
      (await perform(admin, publicThread, 'PUBLIC', { confirmed: true, text: 'Thank you for asking.' })).status,
      'SENT',
    );
    assert.ok((await socialThread(admin, inviteThread)).pendingSince);
    assert.equal((await socialThread(admin, publicThread)).pendingSince, null);
    const unknown = await perform(admin, thread, 'DM', { text: 'We can help with samples.', confirmed: true });
    assert.equal(unknown.status, 'UNKNOWN');
    assert.ok((await socialThread(admin, thread)).pendingSince);
    const verify = { action: 'RECONCILE', operationId: unknown.id, externalId: 'original-ig-receipt', confirmed: true };
    await assert.rejects(manage(admin, c, verify), /不一致/);
    approved = true;
    await manage(admin, c, verify);
    assert.equal((await socialThread(admin, thread)).pendingSince, null);
    assert.equal(calls.filter((r) => r.method === 'POST').length, 3);
    await db.socialAsset.update({
      where: { id: c.id },
      data: { permissions: ['instagram_basic', 'pages_read_engagement', 'instagram_manage_comments'] },
    });
    const restricted = await socialThread(admin, inviteThread);
    assert.equal(restricted.actions.find((x) => x.kind === 'INVITE')?.text, null);
    await assert.rejects(socialThread(admin, thread), /不可用/);
    closeAdapter();
  });

  await t.test('M17 / X24 · 同帖父层、分页及原帖预览需要同一授权，删除后不再返回内容', async () => {
    const c = await createAsset(admin, 'post-context');
    const original = {
      type: 'POST',
      message: 'Original',
      created_time: origin - DAY,
      permalink_url: 'https://www.facebook.com/page/posts/abc?access_token=redacted',
    };
    await deliver(
      entry(
        c,
        [],
        [
          rootComment('author', 'post-anchor', { post: original }),
          ...Array.from({ length: 7 }, (_, i) =>
            rootComment('child-' + i, 'child-' + i, {
              parent_id: 'post-anchor',
              created_time: origin + i + 1,
              post: {},
              message: 'Reply ' + i,
            }),
          ),
          ...Array.from({ length: 6 }, (_, i) =>
            rootComment('peer-' + i, 'peer-' + i, {
              created_time: origin + i + 100,
              post: {},
              message: 'Other ' + i,
            }),
          ),
          rootComment('foreign', 'wrong-post', { post_id: 'post-2', parent_id: 'post-anchor', post: { type: 'AD' } }),
          rootComment('missing', 'no-post', { post_id: null, post: {} }),
        ],
      ),
    );
    const t = await socialThread(admin, (await getThread(c, 'post-anchor')).id);
    assert.equal(t.post?.kind, 'POST');
    assert.equal(t.post?.text, 'Original');
    assert.equal(t.post?.publishedAt, iso(origin - DAY));
    assert.equal(t.post?.url, 'https://www.facebook.com/page/posts/abc');
    assert.equal(t.replyCount, 7);
    assert.equal(t.replies.length, 5);
    assert.ok(t.repliesNextCursor);
    assert.equal(t.otherCount, 6);
    const versions = { version: t.version, authVersion: t.authVersion };
    const rest = await socialComments(admin, t.id, { ...versions, group: 'REPLIES', cursor: t.repliesNextCursor, limit: 3 });
    assert.equal(rest.count, 7);
    assert.equal(rest.items.length, 2);
    assert.equal(rest.nextCursor, null);
    assert.equal(new Set([...t.replies, ...rest.items].map((i) => i.id)).size, 7);
    const child = await socialThread(admin, rest.items[1].id);
    assert.equal(child.parent?.id, t.id);
    assert.ok(child.hasParent);
    const neighbors = await socialComments(admin, t.id, { ...versions, group: 'OTHER', limit: 3 });
    assert.equal(neighbors.count, 6);
    assert.ok(neighbors.nextCursor);
    const more = await socialComments(admin, t.id, { ...versions, group: 'OTHER', limit: 3, cursor: neighbors.nextCursor });
    assert.equal(more.nextCursor, null);
    assert.equal(new Set([...neighbors.items, ...more.items].map((i) => i.id)).size, 6);
    await assert.rejects(
      socialComments(admin, t.id, { ...versions, group: 'REPLIES', cursor: neighbors.nextCursor }),
      /楼层已变化/,
    );
    await assert.rejects(socialComments(sales, t.id, { ...versions, group: 'OTHER' }), /不可用/);
    const misplaced = await socialThread(admin, (await getThread(c, 'wrong-post')).id);
    assert.equal(misplaced.parent, null);
    assert.equal(misplaced.post?.kind, 'AD');
    const missing = await socialThread(admin, (await getThread(c, 'no-post')).id);
    assert.equal(missing.post, null);
    assert.ok(missing.currentComment);
    assert.equal(missing.hasParent, false);
    await assert.rejects(
      socialComments(admin, missing.id, { group: 'OTHER', version: missing.version, authVersion: missing.authVersion }),
      /未取得/,
    );
    for (const sort of ['OLDEST', 'LATEST', 'EXPIRING']) {
      const query = { kind: 'COMMENT', group: 'POST', assetId: c.id, limit: 1, sort };
      const first = await listSocialThreads(admin, query);
      const second = await listSocialThreads(admin, { ...query, cursor: first.nextCursor });
      const third = await listSocialThreads(admin, { ...query, cursor: second.nextCursor });
      const items = [...first.items, ...second.items, ...third.items];
      assert.ok(first.nextCursor && second.nextCursor);
      assert.equal(third.nextCursor, null);
      assert.equal(first.counts.comments, 16);
      assert.equal(new Set(items.map((i) => i.postId)).size, 3);
      assert.equal(items.find((i) => i.postId === t.postId)?.postCount, 14);
      assert.equal(items.find((i) => i.postId === t.postId)?.pendingCount, 14);
      await assert.rejects(listSocialThreads(admin, { ...query, cursor: 'foreign' }), /列表已更新/);
    }
    const run = { ...versions, threadId: t.id };
    await assert.rejects(socialPostPreview(admin, run), /禁用/);
    let owner = c.externalId,
      picture = 'https://scontent.test.fbcdn.net/file?private=secret';
    enableLocalAdapter((r) => {
      if (r.path === 'post-1' && r.method === 'GET')
        return ok({
          id: r.path,
          from: { id: owner },
          message: 'Original changed',
          created_time: iso(origin - DAY),
          permalink_url: 'https://www.facebook.com/page/posts/abc?bad=url',
          full_picture: picture,
        });
      return matchPath(r.path);
    });
    await assert.rejects(socialPostPreview(sales, run), /不可用/);
    await assert.rejects(socialPostPreview(admin, { ...run, authVersion: t.authVersion + 1 }), /已变化/);
    assert.equal(calls.length, 0);
    const cover = await socialPostPreview(admin, run);
    assert.ok(cover.changed);
    assert.ok(cover.image?.startsWith('data:image/png;base64,'));
    assert.equal(cover.url, t.post?.url);
    assert.doesNotMatch(JSON.stringify(cover), /secret|bad=url|redacted|scontent/);
    assert.equal((await socialThread(admin, t.id)).post?.text, 'Original');
    picture = 'https://www.facebook.com.evil.test/file';
    const invalid = await socialPostPreview(admin, run);
    assert.equal(invalid.image, null);
    assert.match(invalid.reason, /来源不可核实/);
    owner = 'another-page';
    await assert.rejects(socialPostPreview(admin, run), /有权查看的原帖/);
    closeAdapter();
    await deliver(
      entry(c, [], [{ field: 'feed', value: { item: 'post', post_id: 'post-1', verb: 'remove', updated_time: Date.now() } }]),
    );
    await assert.rejects(socialThread(admin, t.id), /原帖已删除/);
    await assert.rejects(socialThread(sales, t.id), /不可用/);
    await assert.rejects(socialComments(admin, t.id, { ...versions, group: 'REPLIES' }), /原帖已删除/);
    assert.equal(
      await db.socialMessage.count({
        where: { thread: { postId: t.postId }, OR: [{ deletedAt: null }, { text: { not: '' } }] },
      }),
      0,
    );
    await deliver(entry(c, [], [rootComment('late', 'late-after-removal', { post: original })]));
    assert.equal((await listSocialThreads(admin, { assetId: c.id, kind: 'COMMENT' })).counts.comments, 2);
    assert.equal((await listSocialThreads(admin, { assetId: c.id, q: 'Original' })).items.length, 0);
  });

  await t.test('M17 · Instagram 封面按原帖所属专业账号核对，未给出原文或封面时保持未知', async () => {
    const c = await createAsset(admin, 'ig-cover', 'INSTAGRAM');
    await deliver(entry(c, [], [igComment('viewer', 'preview', { media: { id: 'reel-1', media_product_type: 'REELS' } })]));
    const t = await socialThread(admin, (await getThread(c, 'preview')).id);
    assert.equal(t.post?.publishedAt, null);
    const input = { threadId: t.id, version: t.version, authVersion: t.authVersion };
    enableLocalAdapter((r) => {
      if (r.path === 'reel-1' && r.method === 'GET')
        return ok({
          id: r.path,
          owner: { id: c.externalId },
          media_type: 'VIDEO',
          media_product_type: 'REELS',
          timestamp: iso(origin - DAY),
          permalink: 'https://www.instagram.com/reel/abc/?token=omit',
          media_url: 'https://scontent.test.fbcdn.net/not-a-cover',
        });
      return matchPath(r.path);
    });
    const preview = await socialPostPreview(admin, input);
    assert.equal(preview.image, null);
    assert.match(preview.reason, /未提供/);
    assert.equal(preview.kind, 'REEL');
    assert.equal(preview.publishedAt, iso(origin - DAY));
    assert.equal(preview.url, 'https://www.instagram.com/reel/abc/');
    assert.equal(safePostUrl('https://www.instagram.com/accounts/login/', 'INSTAGRAM'), null);
    assert.equal(safePostUrl('https://www.instagram.com/reel/abc/', 'FACEBOOK'), null);
    closeAdapter();
  });

  await t.test('X29 · 私信发送途中入站原文被编辑，回执只覆盖发送时看过的版本', async () => {
    const c = await createAsset(admin, 'edited-during-reply');
    const uid = 'edited-visitor';
    await deliver(entry(c, [dm(c, uid, 'original', 'Question?')]));
    const thread = await getThread(c, uid, 'DM');
    let n = 0;
    enableLocalAdapter(async (r) => {
      if (r.path === c.pageId + '/conversations' && r.method === 'GET')
        return ok({ data: [{ id: 'conversation', is_owner: true }] });
      if (r.path === c.pageId + '/messages' && r.method === 'POST') {
        n++;
        if (n === 1)
          await deliver(
            entry(c, [
              {
                sender: { id: uid },
                recipient: { id: c.externalId },
                timestamp: origin + 5000,
                message_edit: { mid: 'original', text: 'Edited question?' },
              },
            ]),
          );
        return ok({ recipient_id: uid, message_id: 'edit-dispatch-' + n });
      }
      return matchPath(r.path);
    });
    const first = await perform(admin, thread.id, 'DM', { text: 'Checking the first question.', confirmed: true });
    assert.equal(first.status, 'SENT', first.reason);
    const edited = await socialThread(admin, thread.id);
    assert.equal(edited.messages[0].text, 'Edited question?');
    assert.ok(edited.pendingSince);
    const second = await perform(admin, thread.id, 'DM', { text: 'Thank you for updating the question.', confirmed: true });
    assert.equal(second.status, 'SENT', second.reason);
    assert.equal(n, 2);
    assert.equal((await socialThread(admin, thread.id)).pendingSince, null);
    closeAdapter();
  });

  await t.test('M17 · 同帖超出读取批次仍只占一行，后续聚合游标与排序不漏帖', async () => {
    const c = await createAsset(admin, 'busy-post');
    await deliver(
      entry(
        c,
        [],
        Array.from({ length: 71 }, (_, i) =>
          rootComment('person-' + i, 'busy-' + i, {
            post_id: i === 0 ? 'after' : i === 70 ? 'before' : 'busy',
            created_time: origin + i,
          }),
        ),
      ),
    );
    const query = { assetId: c.id, kind: 'COMMENT', group: 'POST', limit: 1 };
    for (const sort of ['LATEST', 'OLDEST', 'EXPIRING']) {
      const p1 = await listSocialThreads(admin, { ...query, sort });
      const p2 = await listSocialThreads(admin, { ...query, sort, cursor: p1.nextCursor });
      const p3 = await listSocialThreads(admin, { ...query, sort, cursor: p2.nextCursor });
      assert.ok(p1.nextCursor && p2.nextCursor);
      assert.equal(p3.nextCursor, null);
      const grouped = [...p1.items, ...p2.items, ...p3.items];
      assert.equal(new Set(grouped.map((r) => r.postId)).size, 3);
      assert.deepEqual(
        grouped.map((r) => r.pendingCount),
        [1, 69, 1],
      );
      assert.equal(p1.counts.comments, 71);
    }
    const invalidCursor = await getThread(c, 'busy-30');
    await assert.rejects(listSocialThreads(admin, { ...query, cursor: invalidCursor.id }), /列表已更新/);
  });

  await t.test('M17 / M18 · 原帖已编辑时旧快照不覆盖，父层或公开性不明确禁止外发', async () => {
    const c = await createAsset(admin, 'post-privacy');
    await deliver(
      entry(
        c,
        [],
        [
          rootComment('author', 'first', { post: { type: 'PROMOTED', message: 'Initial', created_time: origin - DAY } }),
          rootComment('replier', 'reply', { parent_id: 'first', post: { type: 'POST', message: 'Other snapshot' } }),
          rootComment('seller', 'private', { is_private: true }),
        ],
      ),
    );
    const thread = await getThread(c, 'reply');
    const before = await socialThread(admin, thread.id);
    assert.equal(before.post?.kind, 'PROMOTED');
    assert.equal(before.post?.text, 'Initial');
    assert.equal((await listSocialThreads(admin, { assetId: c.id })).counts.comments, 2);
    await deliver(
      entry(
        c,
        [],
        [
          {
            field: 'feed',
            value: {
              item: 'post',
              post_id: 'post-1',
              verb: 'edited',
              updated_time: origin + 2000,
              message: 'Latest',
              permalink_url: 'https://www.facebook.com/shop/posts/original',
            },
          },
        ],
      ),
    );
    await deliver(
      entry(
        c,
        [],
        [
          rootComment('late', 'late', {
            created_time: origin + 10,
            post: {
              type: 'POST',
              message: 'Stale',
              created_time: origin - 3 * DAY,
              permalink_url: 'https://www.facebook.com/shop/posts/stale',
            },
          }),
        ],
      ),
    );
    const current = await socialThread(admin, thread.id);
    assert.equal(current.post?.kind, 'PROMOTED');
    assert.equal(current.post?.text, 'Latest');
    assert.equal(current.post?.publishedAt, iso(origin - DAY));
    assert.equal(current.post?.url, 'https://www.facebook.com/shop/posts/original');
    assert.ok(current.version > before.version);
    let parent: string | undefined = 'first',
      isPrivate: boolean | undefined = true;
    enableLocalAdapter((r) => {
      if (r.method === 'GET' && r.path === 'reply')
        return ok({
          id: r.path,
          from: { id: 'replier' },
          message: 'How much?',
          parent: parent ? { id: parent } : undefined,
          created_time: iso(origin),
          is_private: isPrivate,
          can_comment: true,
        });
      return matchPath(r.path);
    });
    const attempt = () => perform(admin, thread.id, 'PUBLIC', { text: 'Thank you for asking.', confirmed: true });
    for (const visibility of [true, undefined]) {
      isPrivate = visibility;
      const rejected = await attempt();
      assert.equal(rejected.status, 'FAILED');
      assert.match(rejected.reason, /公开评论/);
    }
    isPrivate = false;
    for (const target of ['another', 'post-1', undefined]) {
      parent = target;
      const rejected = await attempt();
      assert.equal(rejected.status, 'FAILED');
      assert.match(rejected.reason, /不一致/);
    }
    assert.equal(calls.filter((r) => r.method === 'POST').length, 0);
    assert.ok((await socialThread(admin, thread.id)).pendingSince);
    closeAdapter();
    const privateUpdate = entry(
      c,
      [],
      [
        rootComment('replier', 'reply', {
          verb: 'edited',
          is_private: true,
          updated_time: origin + 3100,
          message: 'Private body',
          post: { message: 'Private excerpt' },
        }),
      ],
    );
    assert.doesNotMatch(JSON.stringify(socialChildren(privateUpdate)), /Private body|Private excerpt|replier/);
    await deliver(privateUpdate);
    await deliver(
      entry(
        c,
        [],
        [rootComment('replier', 'reply', { verb: 'edited', message: 'Late old edit', updated_time: origin + 2400 })],
      ),
    );
    await assert.rejects(socialThread(admin, thread.id), /不可用/);
    const hidden = await db.socialMessage.findFirstOrThrow({ where: { threadId: thread.id } });
    assert.equal(hidden.text, '');
    assert.ok(hidden.deletedAt);
    const first = await getThread(c, 'first');
    assert.equal((await socialThread(admin, first.id)).replyCount, 0);
  });
  await t.test('X23 · 兼容地址先校验完整签名，混合批次中仅表单必要字段进入旧队列', async () => {
    const c = await createAsset(admin, 'legacy-split');
    const key = 'compat-' + identifier;
    const legacy = (payload: unknown, valid = true) => compatibility(signed(payload, valid, '/api/whatsapp/webhook'));
    const marker = 'Private content never in SyncJob';
    const message = dm(c, 'peer', 'legacy-mid', marker);
    const comment = rootComment('writer', 'legacy-cid', { message: 'Another private marker' });
    const lead = {
      field: 'leadgen',
      value: {
        leadgen_id: key,
        form_id: 'testform',
        page_id: c.externalId,
        created_time: Math.floor(origin / 1000),
        unused: 'should not persist',
      },
    };
    const batch = entry(c, [message], [lead, comment]);
    const where = { jobType: 'WEBHOOK_INBOX', detail: { path: '$.payload.entry[0].changes[0].value.leadgen_id', equals: key } };
    try {
      assert.equal((await legacy(batch, false)).status, 401);
      assert.equal((await legacy(entry(c, [message]), false)).status, 401);
      assert.equal(await db.socialEvent.count({ where: { assetId: c.id } }), 0);
      assert.equal(await db.syncJob.count({ where }), 0);
      const response = await legacy(batch);
      assert.equal(response.status, 200);
      assert.equal(await response.text(), '');
      const job = await db.syncJob.findFirstOrThrow({ where });
      assert.equal(job.status, 'PENDING');
      assert.equal(job.provider, 'META');
      const detail = JSON.stringify(job.detail);
      for (const text of [marker, 'Another private marker', 'should not persist', 'legacy-mid', 'legacy-cid']) {
        assert.equal(detail.includes(text), false);
      }
      assert.deepEqual(extractLeadgenEvents(asRecord(job.detail).payload), [
        { leadgenId: key, pageId: c.externalId, formId: 'testform', createdTime: Math.floor(origin / 1000) },
      ]);
      const stored = await db.socialEvent.findMany({ where: { assetId: c.id } });
      assert.equal(stored.length, 2);
      assert.ok(stored.every((e) => e.status === 'PENDING' && e.encryptedPayload && !e.encryptedPayload.includes(marker)));
      await replaySocialEvents(c.id, true);
      assert.equal((await legacy(entry(c, [message], [comment]))).status, 200);
      assert.equal(await db.syncJob.count({ where }), 1);
      await replaySocialEvents(c.id, true);
      assert.equal(await db.socialEvent.count({ where: { assetId: c.id } }), 2);
      assert.equal(await db.socialMessage.count({ where: { thread: { assetId: c.id } } }), 2);
      assert.ok((await getThread(c, 'peer', 'DM')).pendingSince);
      assert.ok((await getThread(c, 'legacy-cid')).pendingSince);
    } finally {
      await db.syncJob.deleteMany({ where });
    }
  });
  await t.test('X29/X31 · 历史记录不充当人工凭证，签名回调随后补齐同一条私信及评论', async () => {
    const c = await createAsset(admin, 'history-proof');
    const uid = 'client-proof';
    const history = async () => {
      enableLocalAdapter((r) =>
        r.path === c.pageId + '/conversations'
          ? ok({
              data: [
                {
                  id: 'h',
                  messages: {
                    data: [
                      {
                        id: 'hist-in',
                        from: { id: uid },
                        to: { data: [{ id: c.externalId }] },
                        created_time: iso(origin),
                        message: 'Need price',
                      },
                      {
                        id: 'hist-out',
                        from: { id: c.externalId },
                        to: { data: [{ id: uid }] },
                        created_time: iso(origin + 1000),
                        message: 'We are checking',
                      },
                    ],
                  },
                },
              ],
            })
          : matchPath(r.path),
      );
      try {
        await manage(admin, c, { action: 'HISTORY', kind: 'DM' });
      } finally {
        closeAdapter();
      }
    };
    await history();
    const thread = await getThread(c, uid, 'DM');
    const messages = () => db.socialMessage.findMany({ where: { threadId: thread.id }, orderBy: { sentAt: 'asc' } });
    const reviews = () => db.socialEvent.count({ where: { assetId: c.id, status: 'REVIEW' } });
    const before = await messages();
    assert.equal(before.length, 2);
    assert.ok(before.every((m) => m.origin === 'HISTORY' && m.human === null && !m.countsReply && !m.countsContact));
    assert.ok(thread.pendingSince);
    assert.equal((await reload(c)).lastCallbackAt, null);
    assert.equal(await reviews(), 1);
    const signedInbound = {
      ...dm(c, uid, 'hist-in', 'Need price', origin, {
        attachments: [{ type: 'image', payload: { url: 'https://scontent.test.fbcdn.net/proof?sig=secret' } }],
        reply_to: { mid: 'reply-proof' },
      }),
      referral: { ad_id: 'campaign-source', ad_title: 'New entry' },
    };
    await deliver(entry(c, [signedInbound]));
    const enriched = (await messages())[0];
    assert.equal(enriched.id, before[0].id);
    assert.equal(enriched.origin, 'WEBHOOK');
    assert.equal(enriched.human, true);
    assert.ok(enriched.sealedMedia && !enriched.sealedMedia.includes('sig=secret'));
    assert.equal(enriched.adId, 'campaign-source');
    assert.equal(enriched.replyTo, 'reply-proof');
    assert.ok((await reload(c)).lastCallbackAt);
    assert.ok((await getThread(c, uid, 'DM')).pendingSince);
    const signedOutgoing = echo(c, uid, 'hist-out', 'We are checking', origin + 1000);
    for (let i = 0; i < 2; i++) await deliver(entry(c, [signedOutgoing]));
    await history();
    const after = await messages();
    assert.equal(after.length, 2);
    assert.equal(after[1].id, before[1].id);
    assert.equal(after[1].origin, 'NATIVE');
    assert.equal(after[1].countsReply, true);
    assert.equal((await getThread(c, uid, 'DM')).pendingSince, null);
    assert.equal(await reviews(), 0);
    const ask = rootComment('guest', 'public-ask');
    const answer = rootComment(c.externalId, 'public-response', {
      parent_id: 'public-ask',
      message: 'Official words',
      created_time: origin + 2000,
    });
    const historical = socialChildren(entry(c, [], [ask, answer])).map((raw) => ({ ...raw, history: true }));
    await processSocialEvents((await enqueueSocialChildren(historical)).ids);
    const comment = await getThread(c, 'public-ask');
    assert.ok(comment.pendingSince);
    assert.equal(await reviews(), 1);
    await deliver(entry(c, [], [answer]));
    assert.equal((await getThread(c, 'public-ask')).pendingSince, null);
    assert.equal(await db.socialMessage.count({ where: { threadId: comment.id } }), 2);
    assert.equal(await reviews(), 0);
    const original = dm(c, uid, 'edited-proof', 'Earlier wording', origin + 3000);
    const old = socialChildren(entry(c, [original])).map((raw) => ({ ...raw, history: true }));
    await processSocialEvents((await enqueueSocialChildren(old)).ids);
    await deliver(entry(c, [dm(c, uid, 'edited-proof', 'Corrected wording', origin + 4000, { is_edited: true })]));
    await deliver(entry(c, [original]));
    const last = (await messages()).find((m) => m.externalId === 'edited-proof');
    assert.equal(last?.text, 'Corrected wording');
    assert.equal(last?.origin, 'WEBHOOK');
    assert.ok((await getThread(c, uid, 'DM')).pendingSince);
    const partial = dm(c, uid, 'missing-content', '', origin + 5000, { is_unsupported: true });
    const missing = socialChildren(entry(c, [partial])).map((raw) => ({ ...raw, history: true }));
    await processSocialEvents((await enqueueSocialChildren(missing)).ids);
    await deliver(entry(c, [dm(c, uid, 'missing-content', 'STOP', origin + 5000)]));
    const supplemented = await socialThread(admin, thread.id);
    assert.equal(supplemented.messages.filter((m) => m.text === 'STOP').length, 1);
    assert.equal((await db.socialVisitor.findUniqueOrThrow({ where: { id: thread.visitorId } })).blocked, true);
  });
  await t.test('X30 · 单项授权撤回即隔离对应读取、附件、草稿、队列和核账，另一项继续使用', async () => {
    for (const platform of ['FACEBOOK', 'INSTAGRAM']) {
      const c = await createAsset(admin, 'partial-' + platform, platform);
      await accountManager(c, 'WRITE');
      const uid = 'partial-reader';
      const comment = platform === 'FACEBOOK' ? rootComment(uid, 'partial-public') : igComment(uid, 'partial-public');
      await deliver(
        entry(
          c,
          [
            dm(c, uid, 'partial-private', 'New message', origin, {
              attachments: [{ type: 'image', payload: { url: 'https://scontent.test.fbcdn.net/partial?sig=private' } }],
            }),
          ],
          [comment],
        ),
      );
      const thread = await getThread(c, uid, 'DM'),
        publicThread = await getThread(c, 'partial-public');
      const msg = await db.socialMessage.findFirstOrThrow({ where: { threadId: thread.id } });
      const key = identityKey(identifier, 'draft-before-revocation', c.id);
      await db.inboxDraft.createMany({
        data: ['DM', 'INVITE', 'PUBLIC'].map((audience) => ({
          key: audience === 'DM' ? key : identityKey(key, audience),
          userId: admin.id,
          threadId: audience === 'DM' ? thread.id : publicThread.id,
          assetId: c.id,
          audience,
          snapshot: key,
          ciphertext: sealSecret('draft for ' + audience),
        })),
      });
      await db.socialAsset.update({
        where: { id: c.id },
        data: {
          evidence: {
            authorizedAt: iso(origin - DAY),
            restrictions: { LIKE: { reason: '平台拒绝点赞', until: null, category: 'PERMISSION' } },
          },
        },
      });
      const unknown = await db.socialAction.create({
        data: {
          assetId: c.id,
          threadId: thread.id,
          actorId: admin.id,
          kind: 'DM',
          status: 'UNKNOWN',
          requestKey: key,
          text: 'Pending confirmation',
          inputHash: key,
          version: thread.version,
          authVersion: c.authVersion,
          createdAt: new Date(origin),
        },
      });
      const outstanding = async () => (await socialAdmin(admin)).accounts.find((x) => x.id === c.id)!.unresolved;
      assert.equal((await outstanding()).length, 1);
      const queued = await enqueueSocialWebhook(entry(c, [dm(c, uid, 'pending-private', 'Not processed')]));
      await enqueueSocialWebhook(entry(c, [dm(c, uid, '', 'Invalid private')]));
      let blockDm = true,
        blockComments = false;
      const denied = () => Response.json({ error: { code: 200 } }, { status: 403 });
      enableLocalAdapter((r) => {
        if (r.path === 'me') return ok({ id: c.pageId, instagram_business_account: { id: c.externalId } });
        if (r.path === c.pageId + '/subscribed_apps') return ok({ data: [{ id: appId, subscribed_fields: c.subscriptions }] });
        if (r.path === c.pageId + '/conversations') return blockDm ? denied() : ok({ data: [] });
        if (r.path === c.externalId + (platform === 'FACEBOOK' ? '/feed' : '/media'))
          return blockComments ? denied() : ok({ data: [] });
        return matchPath(r.path);
      });
      try {
        const before = await reload(c);
        await manage(admin, c, { action: 'PROBE' });
        const partial = await reload(c);
        assert.ok(partial.authVersion > before.authVersion);
        assert.equal(partial.state, 'LIMITED');
        const list = () => listSocialThreads(sales, { assetId: c.id });
        assert.equal((await list()).counts.dm, 0);
        assert.equal((await list()).counts.comments, 1);
        await assert.rejects(socialThread(admin, thread.id), /不可用/);
        await assert.rejects(socialThread(sales, thread.id), /不可用/);
        assert.ok(msg.sealedMedia);
        await assert.rejects(socialMedia(admin, msg.id));
        assert.equal((await db.socialMessage.findUniqueOrThrow({ where: { id: msg.id } })).sealedMedia, null);
        assert.equal((await outstanding()).length, 0);
        await assert.rejects(
          manage(admin, c, { action: 'RECONCILE', operationId: unknown.id, externalId: 'pending-remote', confirmed: true }),
          /读取权限已停用/,
        );
        await assert.rejects(manage(admin, c, { action: 'HISTORY', kind: 'DM' }), /不可读取/);
        assert.deepEqual(await db.inboxDraft.findMany({ where: { assetId: c.id }, select: { audience: true } }), [
          { audience: 'PUBLIC' },
        ]);
        await assert.rejects(
          preview(admin, publicThread.id, 'IGNORE', { reason: 'Verify the complete scope' }),
          /不可查看的互动/,
        );
        const scope = { platform: 'SOCIAL' as const, assetId: c.id, threadId: publicThread.id };
        await assert.rejects(roomContext(admin, { ...scope, audience: 'INVITE' }), /无私信读取权限/);
        assert.equal((await roomContext(admin, { ...scope, audience: 'PUBLIC' })).party, null);
        assert.equal(await db.socialEvent.count({ where: { assetId: c.id, encryptedPayload: { not: null } } }), 0);
        assert.equal(await db.socialEvent.count({ where: { id: { in: queued.ids }, status: 'CANCELLED' } }), 1);
        assert.equal((await enqueueSocialWebhook(entry(c, [dm(c, uid, 'suspended', 'Never store')]))).ids.length, 0);
        assert.equal((await socialThread(admin, publicThread.id)).capabilities.LIKE.reason, '平台拒绝点赞');
        blockDm = false;
        blockComments = true;
        await manage(admin, c, { action: 'PROBE' });
        assert.equal((await list()).counts.dm, 1);
        assert.equal((await list()).counts.comments, 0);
        await assert.rejects(socialThread(admin, publicThread.id), /不可用/);
        assert.equal((await socialThread(admin, thread.id)).messages.length, 1);
        assert.equal((await outstanding())[0].id, unknown.id);
        assert.equal(await db.inboxDraft.count({ where: { assetId: c.id } }), 0);
        blockComments = false;
        await manage(admin, c, { action: 'PROBE' });
        assert.equal((await list()).counts.total, 2);
        assert.equal((await socialThread(admin, publicThread.id)).capabilities.LIKE.reason, '平台拒绝点赞');
        const evidence = asRecord((await reload(c)).evidence);
        assert.deepEqual(evidence.suspendedPermissions, []);
        assert.deepEqual(evidence.readGaps, {});
        assert.equal(Array.isArray(evidence.gaps) && evidence.gaps.length, 2);
        assert.equal(calls.filter((r) => r.method !== 'GET').length, 0);
      } finally {
        closeAdapter();
      }
    }
  });
});
