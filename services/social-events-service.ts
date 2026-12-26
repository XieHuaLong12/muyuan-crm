import { Prisma, type SocialAsset } from '@prisma/client';
import { db } from '@/lib/db';
import { identityKey } from '@/lib/contact-identity';
import { openSecret, sealSecret } from '@/lib/secret';
import { retryTransaction } from '@/lib/transaction-retry';
import { decodeSocial, SocialDecodeError, socialChildren, type Decoded, type SocialChild } from './social-decode';
import {
  activeAsset,
  asRecord,
  currentAppId,
  lockAsset,
  readAllowed,
  receiptKey,
  resourceKey,
  strings,
  threadKey,
  visitorKey,
} from './social-policy';
import {
  confirmSocialAction,
  confirmSocialOutbound,
  matchSocialReturn,
  recomputeSocialWaiting,
} from './social-settlement-service';
import { resumeSocialPurge } from './social-purge-service';
import { settleSocialFirstContact } from './social-contact-service';

type Tx = Prisma.TransactionClient;
const resource = (a: SocialAsset, e: Decoded) =>
  e.type === 'POST' ? identityKey('social-post', a.id, e.id) : resourceKey(a.id, e.id, e.type);
const itemId = (e: Decoded) => (e.type === 'DM' ? e.peer : e.id);
const postKey = (assetId: string, externalId: string) => identityKey('social-post', assetId, externalId);
const codeOf = (e: Decoded) => e.type + '_' + e.op;
const serialized = (v: unknown): string =>
  JSON.stringify(v, (_k, t) =>
    t && typeof t === 'object' && !Array.isArray(t)
      ? Object.fromEntries(Object.entries(t).sort(([a], [b]) => a.localeCompare(b)))
      : t,
  );

/** Called after raw-body verification only. Keep each asset's encrypted child separate; never persist an unowned payload. */
export async function enqueueSocialWebhook(body: unknown) {
  return enqueueSocialChildren(socialChildren(body));
}
export async function enqueueSocialChildren(children: SocialChild[], expected?: { id: string; authVersion: number }) {
  if (!children.length) return { accepted: 0, ignored: 0, ids: [] as string[] };
  const receivers = [...new Set(children.map((c) => c.receiver).filter(Boolean))];
  const appId = currentAppId();
  const assets =
    appId && receivers.length
      ? await db.socialAsset.findMany({
          where: { workspaceId: 'system', appId, externalId: { in: receivers }, ...expected },
        })
      : [];
  const map = new Map(assets.map((a) => [a.platform + '|' + a.externalId, a]));
  const rows: Prisma.SocialEventCreateManyInput[] = [];
  for (const child of children) {
    const platform = child.object === 'instagram' ? 'INSTAGRAM' : 'FACEBOOK';
    const asset = map.get(platform + '|' + child.receiver);
    const raw = serialized(child);
    const diagnostic = {
      fingerprint: identityKey('social-diagnostic', appId, platform, raw),
      kind: 'UNKNOWN',
      status: 'IGNORED',
      processedAt: new Date(),
    };
    if (!asset || !activeAsset(asset)) {
      rows.push({ ...diagnostic, reason: '无已启用且有效的接收账号' });
      continue;
    }
    const owned = { assetId: asset.id, authVersion: asset.authVersion };
    let event: Decoded;
    try {
      event = decodeSocial(asset, child);
    } catch (error) {
      if (!(error instanceof SocialDecodeError)) throw error;
      const channel = ['messaging', 'messages', 'message_echoes'].includes(child.field) ? 'DM' : 'COMMENT';
      const canRetry = error.code === 'INVALID' && raw.length < 1_000_000 && readAllowed(asset, channel);
      rows.push({
        ...diagnostic,
        ...owned,
        kind: channel + '_' + error.code,
        reason: error.message,
        ...(canRetry ? { encryptedPayload: sealSecret(raw), status: 'FAILED', processedAt: null } : {}),
      });
      continue;
    }
    if (!readAllowed(asset, event.type === 'DM' ? 'DM' : 'COMMENT')) {
      rows.push({ ...diagnostic, ...owned, reason: '当前授权不包含该事件所需的读取权限' });
      continue;
    }
    const kind = codeOf(event),
      key = resource(asset, event);
    // Dedupe provider retries independently from history. A signed callback may supply evidence
    // the limited history API omitted, but both refer to one underlying message key.
    const version = event.op === 'CREATE' ? '' : identityKey(event.at.toISOString(), event.text, ...event.statusIds);
    const fingerprint = identityKey(event.history ? 'social-history' : 'social-event', asset.id, kind, key, version);
    rows.push({ fingerprint, resourceKey: key, ...owned, kind, occurredAt: event.at, encryptedPayload: sealSecret(raw) });
  }
  const pending = rows.filter((i) => !i.status).map((i) => i.fingerprint);
  const ids: string[] = [];
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    await retryTransaction(() =>
      db.$transaction(async (tx) => {
        // Keep the insert on the same side of an authorization change as its permission check.
        // A stale signed callback is retried by the provider against the fresh account snapshot.
        const protectedRows = part.filter((item) => item.encryptedPayload && item.assetId);
        const assets = [...new Set(protectedRows.map((item) => item.assetId!))].sort();
        if (assets.length) {
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM SocialAsset WHERE id IN (${Prisma.join(assets)}) ORDER BY id FOR UPDATE`,
          );
          const current = await tx.socialAsset.findMany({
            where: { id: { in: assets } },
            select: {
              id: true,
              authVersion: true,
              appId: true,
              workspaceId: true,
              loginType: true,
              enabled: true,
              encryptedToken: true,
              state: true,
              tokenExpiresAt: true,
              permissions: true,
              platform: true,
            },
          });
          const byId = new Map(current.map((row) => [row.id, row]));
          for (const row of protectedRows) {
            const account = byId.get(row.assetId!);
            if (
              !account ||
              account.authVersion !== row.authVersion ||
              !activeAsset(account) ||
              !readAllowed(account, row.kind.startsWith('DM_') ? 'DM' : 'COMMENT')
            ) {
              throw new SocialDecodeError('MISMATCH', '入队期间授权发生变化，待重新核验');
            }
          }
        }
        await tx.socialEvent.createMany({ data: part, skipDuplicates: true });
      }),
    );
  }
  for (let i = 0; i < pending.length; i += 500) {
    const queued = await db.socialEvent.findMany({
      where: { fingerprint: { in: pending.slice(i, i + 500) }, status: { in: ['PENDING', 'RETRY'] } },
      select: { id: true },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    ids.push(...queued.map((i) => i.id));
  }
  return { accepted: pending.length, ignored: rows.length - pending.length, ids };
}

async function postFor(tx: Tx, a: SocialAsset, e: Decoded) {
  if (!e.post) return null;
  const key = postKey(a.id, e.post),
    prior = await tx.socialPost.findUnique({ where: { key } });
  if (prior?.deletedAt) return prior;
  const removed = e.type === 'POST' && e.op === 'DELETE';
  // A comment may carry an old snapshot of a post. Treat it as a hint only.
  const stale = !!prior?.verifiedAt && prior.verifiedAt > e.at;
  const incidental = e.type !== 'POST';
  const specific = prior && !['UNKNOWN', 'POST'].includes(prior.kind);
  const kind =
    prior && (stale || e.postKind === 'UNKNOWN' || (specific && (incidental || e.postKind === 'POST')))
      ? prior.kind
      : e.postKind;
  const changed = e.type === 'POST' && e.op === 'EDIT' && !stale;
  const candidateSet = [...new Set([...strings(prior?.adCandidates), ...e.adCandidates])].slice(0, 500);
  function select<T>(saved: T | undefined, incoming: T, empty: T) {
    if (stale) return saved ?? empty;
    return incidental ? saved || incoming || empty : incoming || saved || empty;
  }
  const visible = {
    title: removed ? '' : changed ? e.postTitle : select(prior?.title, e.postTitle, ''),
    text: removed ? '' : changed ? e.postText : select(prior?.text, e.postText, ''),
    url: removed ? null : select(prior?.url, e.postUrl, null),
    kind,
    adCandidates: candidateSet,
    publishedAt: select(prior?.publishedAt, e.postAt, null),
    deletedAt: removed ? e.at : null,
    ...(e.type === 'POST' && !stale ? { verifiedAt: e.at } : {}),
  };
  const post = await tx.socialPost.upsert({
    where: { key },
    create: { key, assetId: a.id, externalId: e.post, ...visible },
    update: visible,
  });
  if (removed) {
    await tx.socialThread.updateMany({
      where: { postId: post.id },
      data: { deletedAt: e.at, pendingSince: null, version: { increment: 1 }, purgePending: true },
    });
    await tx.socialMessage.updateMany({
      where: { thread: { postId: post.id } },
      data: { deletedAt: e.at, text: '', reference: null, sealedMedia: null, version: { increment: 1 } },
    });
    await tx.socialAction.updateMany({ where: { thread: { postId: post.id } }, data: { text: null } });
  }
  if (changed) {
    await tx.socialThread.updateMany({ where: { postId: post.id }, data: { version: { increment: 1 }, purgePending: true } });
  }
  return post;
}
const declined = (e: Decoded) =>
  e.type === 'DM' &&
  /^(stop|unsubscribe|cancel subscription|opt[ -]?out|do not contact(?: me)?|退订|不要再联系我)[.!。！ ]*$/i.test(
    e.text.trim(),
  );

// A signed callback can follow a sparse history record. Complete the same message without
// minting a second visitor, inquiry, notification or reply. Never restore a removed or edited body.
async function completeHistory(tx: Tx, a: SocialAsset, e: Decoded, id: string) {
  const prior = await tx.socialMessage.findUniqueOrThrow({
    where: { id },
    include: {
      thread: {
        include: { visitor: { select: { externalId: true } }, post: { select: { externalId: true, deletedAt: true } } },
      },
    },
  });
  const t = prior.thread;
  if (e.history || prior.origin !== 'HISTORY' || prior.deletedAt || t.deletedAt || t.post?.deletedAt) return;
  if (
    prior.direction !== 'INBOUND' ||
    t.kind !== e.type ||
    t.assetId !== a.id ||
    t.externalId !== itemId(e) ||
    t.visitor.externalId !== e.peer ||
    (e.post && t.post && t.post.externalId !== e.post) ||
    (e.parent && t.parentId && e.parent !== t.parentId)
  ) {
    throw new SocialDecodeError('MISMATCH', '签名回调与已补拉消息的账号、对方或楼层不一致');
  }
  const post = await postFor(tx, a, e);
  if (post?.deletedAt) return;
  const untouched = prior.version === 1;
  const text = untouched && !prior.text ? e.text : prior.text;
  const inconsistent = !!(prior.adId && e.adId && prior.adId !== e.adId);
  const adId = inconsistent ? null : e.adId || prior.adId;
  const adName = adId ? e.adName || prior.adName : null;
  const source = inconsistent ? 'UNATTRIBUTED' : adId ? 'AD' : e.source !== 'UNKNOWN' ? e.source : prior.source || 'UNKNOWN';
  const media = untouched && e.mediaUrl && !prior.sealedMedia ? sealSecret(e.mediaUrl) : prior.sealedMedia;
  const changed = text !== prior.text || media !== prior.sealedMedia;
  const received = await tx.socialMessage.update({
    where: { id },
    data: {
      origin: 'WEBHOOK',
      source,
      adId,
      adName,
      text,
      replyTo: e.replyTo || prior.replyTo,
      reference: e.reference || prior.reference,
      human: e.human ?? prior.human,
      sealedMedia: media,
      mediaKind: untouched ? e.mediaKind || prior.mediaKind : prior.mediaKind,
      ...(changed ? { version: { increment: 1 } } : {}),
    },
  });
  if (e.name || declined(e))
    await tx.socialVisitor.update({
      where: { id: t.visitorId },
      data: {
        ...(e.name ? { name: e.name } : {}),
        ...(declined(e) ? { blocked: true } : {}),
        version: { increment: 1 },
      },
    });
  const current = t.kind === 'COMMENT' || (t.lastInboundAt && +prior.sentAt >= +t.lastInboundAt);
  await tx.socialThread.update({
    where: { id: t.id },
    data: {
      version: { increment: 1 },
      ...(changed ? { purgePending: true } : {}),
      ...(current ? { adId, adName, source: t.source === 'INVITE' ? t.source : source, reference: received.reference } : {}),
      ...(post && !t.postId ? { postId: post.id } : {}),
      ...(e.parent && !t.parentId ? { parentId: e.parent, rootId: e.parent } : {}),
    },
  });
  await matchSocialReturn(tx, a, t, received);
  await recomputeSocialWaiting(tx, t.id);
}

async function receiveIn(tx: Tx, a: SocialAsset, e: Decoded) {
  if (e.type === 'POST') return;
  const key = resource(a, e);
  const existing = await tx.socialMessage.findUnique({ where: { key }, select: { id: true, origin: true } });
  if (existing) {
    if (!e.history && existing.origin === 'HISTORY') await completeHistory(tx, a, e, existing.id);
    return;
  }
  const post = await postFor(tx, a, e);
  if (post?.deletedAt) return;
  const blocked = declined(e);
  const visitor = await tx.socialVisitor.upsert({
    where: { key: visitorKey(a.id, e.peer) },
    create: { assetId: a.id, key: visitorKey(a.id, e.peer), externalId: e.peer, name: e.name, blocked },
    update: { ...(blocked ? { blocked: true } : {}), ...(e.name ? { name: e.name } : {}), version: { increment: 1 } },
  });
  const id = itemId(e),
    tKey = threadKey(a.id, e.type, id);
  const prior = await tx.socialThread.findUnique({ where: { key: tKey } });
  if (prior && (prior.visitorId !== visitor.id || prior.deletedAt || prior.assetId !== a.id)) {
    throw new SocialDecodeError('MISMATCH', '互动已撤回或存在身份冲突');
  }
  const parent = e.parent ? await tx.socialThread.findUnique({ where: { key: threadKey(a.id, 'COMMENT', e.parent) } }) : null;
  const later = !prior || prior.lastAt <= e.sentAt;
  const fresh = !e.history && e.human !== false;
  const t = await tx.socialThread.upsert({
    where: { key: tKey },
    create: {
      key: tKey,
      assetId: a.id,
      visitorId: visitor.id,
      kind: e.type,
      externalId: id,
      postId: post?.id,
      parentId: e.parent,
      rootId: parent?.rootId || e.parent || e.id,
      lastAt: e.sentAt,
      adId: e.adId,
      adName: e.adName,
      source: e.source,
      reference: e.reference,
      ...(e.pageAuthor ? { invitationEligible: false, inviteReason: '不能私邀其他主页' } : {}),
    },
    update: {
      version: { increment: 1 },
      ...(later && fresh ? { ignoredAt: null } : {}),
      ...(e.adId && later ? { adId: e.adId, adName: e.adName, source: e.source } : {}),
    },
    include: { visitor: true },
  });
  if (fresh && later && visitor.status === 'IGNORED')
    await tx.socialVisitor.update({ where: { id: visitor.id }, data: { status: visitor.customerId ? 'LINKED' : 'UNMATCHED' } });
  // Out-of-order history can be covered only by a proven later native reply to this exact conversation.
  const covered = e.history
    ? await tx.socialMessage.findFirst({
        where: { threadId: t.id, direction: 'OUTBOUND', countsReply: true, sentAt: { gt: e.sentAt }, deletedAt: null },
        orderBy: { sentAt: 'asc' },
        select: { id: true },
      })
    : null;
  const m = await tx.socialMessage.create({
    data: {
      key,
      threadId: t.id,
      externalId: e.id,
      direction: 'INBOUND',
      origin: e.history ? 'HISTORY' : 'WEBHOOK',
      text: e.text,
      human: e.human,
      source: e.source,
      adId: e.adId,
      adName: e.adName,
      mediaKind: e.mediaKind,
      sealedMedia: e.mediaUrl ? sealSecret(e.mediaUrl) : null,
      reference: e.reference,
      replyTo: e.replyTo,
      sentAt: e.sentAt,
      changedAt: e.at,
      status: 'RECEIVED',
      answeredBy: covered?.id,
    },
  });
  if (fresh || !covered) await tx.socialReadState.updateMany({ where: { threadId: t.id }, data: { version: 0 } });
  await matchSocialReturn(tx, a, t, m);
  const updated = await recomputeSocialWaiting(tx, t.id);
  if (visitor.customerId && updated.pendingSince && t.kind === 'DM')
    await settleSocialFirstContact(tx, {
      assetId: t.assetId,
      threadId: t.id,
      customerId: visitor.customerId,
      visitorId: t.visitorId,
      actorId: 'SOCIAL_INBOUND',
    });
}
async function changeMessage(tx: Tx, a: SocialAsset, e: Decoded) {
  const key = resource(a, e),
    m = await tx.socialMessage.findUnique({ where: { key }, include: { thread: { include: { visitor: true } } } });
  if (!m || m.deletedAt) return e.op === 'DELETE' || !!m ? 'DONE' : 'RETRY';
  if (m.thread.assetId !== a.id || (e.type === 'DM' && m.thread.visitor.externalId !== e.peer)) {
    throw new SocialDecodeError('MISMATCH', '编辑目标无法核对');
  }
  const t = m.thread;
  if (e.op === 'HIDE' || e.op === 'UNHIDE') {
    await tx.socialThread.update({ where: { id: t.id }, data: { hidden: e.op === 'HIDE', version: { increment: 1 } } });
    return 'DONE';
  }
  const removed = e.op === 'DELETE';
  if (!removed && (e.at < m.changedAt || m.text === e.text)) return 'DONE';
  await tx.socialMessage.update({
    where: { id: m.id },
    data: {
      text: removed ? '' : e.text,
      changedAt: e.at,
      version: { increment: 1 },
      ...(removed ? { deletedAt: e.at, reference: null, sealedMedia: null, mediaKind: null } : {}),
    },
  });
  if (removed) {
    await tx.socialAction.updateMany({ where: { assetId: a.id, externalId: m.externalId }, data: { text: null } });
    await tx.socialAction.updateMany({
      where: { returnMessageId: m.id },
      data: { returnAt: null, returnThreadId: null, returnMessageId: null },
    });
    await tx.socialEvent.updateMany({
      where: { assetId: a.id, resourceKey: key, encryptedPayload: { not: null } },
      data: { encryptedPayload: null },
    });
  }
  await tx.socialThread.update({
    where: { id: t.id },
    data: {
      version: { increment: 1 },
      purgePending: true,
      invitationEligible: null,
      inviteCheckedAt: null,
      ...(removed && t.kind === 'COMMENT' && m.direction === 'INBOUND' ? { deletedAt: e.at } : {}),
    },
  });
  await tx.socialReadState.updateMany({ where: { threadId: t.id }, data: { version: 0 } });
  await recomputeSocialWaiting(tx, t.id);
  return 'DONE';
}
async function settleReceipt(tx: Tx, a: SocialAsset, e: Decoded) {
  const t = await tx.socialThread.findUnique({ where: { key: threadKey(a.id, 'DM', e.peer) } });
  if (!t || t.deletedAt) return 'RETRY';
  const exact = e.statusIds.length
    ? { key: { in: e.statusIds.map((mid) => resourceKey(a.id, mid, 'DM')) } }
    : { sentAt: { lte: e.watermark! } };
  const target = { threadId: t.id, direction: 'OUTBOUND', deletedAt: null, ...exact };
  const count = await tx.socialMessage.count({ where: target });
  if (!count || count < new Set(e.statusIds).size) return 'RETRY';
  await tx.socialMessage.updateMany({
    where: { ...target, status: { in: e.op === 'READ' ? ['SENT', 'DELIVERED'] : ['SENT'] } },
    data: { status: e.op },
  });
  return 'DONE';
}
async function receiveOut(tx: Tx, a: SocialAsset, e: Decoded) {
  const exact = await tx.socialAction.findUnique({ where: { receiptKey: receiptKey(a.id, e.id) } });
  if (exact && exact.assetId === a.id) return 'DONE';
  const thread =
    e.type === 'DM'
      ? await tx.socialThread.findUnique({ where: { key: threadKey(a.id, 'DM', e.peer) } })
      : e.parent
        ? await tx.socialThread.findUnique({ where: { key: threadKey(a.id, 'COMMENT', e.parent) } })
        : null;
  if (
    !thread ||
    thread.deletedAt ||
    (e.post &&
      thread.postId &&
      !(await tx.socialPost.count({ where: { id: thread.postId, assetId: a.id, externalId: e.post } })))
  )
    return 'RETRY';
  // A transport timeout is resolved only with an exact provider reference, never by text similarity alone.
  if (e.metadata?.startsWith('muyuan:')) {
    const action = await tx.socialAction.findFirst({
      where: { id: e.metadata.slice(7), assetId: a.id, threadId: thread.id, status: { in: ['PENDING', 'UNKNOWN'] } },
    });
    if (action && action.text === e.text && action.kind === 'DM') {
      await confirmSocialAction(tx, action, a, e.id, e.at);
      return 'DONE';
    }
  }
  const open = await tx.socialAction.findFirst({
    where: { threadId: thread.id, kind: e.type === 'COMMENT' ? 'PUBLIC' : 'DM', status: { in: ['PENDING', 'UNKNOWN'] } },
  });
  if (open) return 'RETRY';
  const confirmed = await confirmSocialOutbound(tx, thread, a, {
    externalId: e.id,
    at: e.sentAt,
    text: e.text,
    origin: e.history ? 'HISTORY' : 'NATIVE',
    trusted: e.trustedNative,
    replyTo: e.parent || e.replyTo,
    human: e.trustedNative ? true : null,
  });
  if (confirmed?.origin === 'NATIVE' && e.trustedNative) {
    await tx.socialEvent.updateMany({
      where: { assetId: a.id, resourceKey: resource(a, e), status: 'REVIEW' },
      data: { status: 'DONE', reason: '已按后到的原生回调核对' },
    });
    return 'DONE';
  }
  return confirmed && confirmed.origin !== 'HISTORY' && e.history ? 'DONE' : 'REVIEW';
}
async function processChild(tx: Tx, a: SocialAsset, e: Decoded) {
  const resourceKey = resource(a, e);
  if (
    e.op !== 'DELETE' &&
    (await tx.socialEvent.findFirst({ where: { assetId: a.id, resourceKey, kind: e.type + '_DELETE' }, select: { id: true } }))
  )
    return 'DONE';
  if (e.type === 'POST') {
    await postFor(tx, a, e);
    return 'DONE';
  }
  if (e.op === 'READ' || e.op === 'DELIVERED') return settleReceipt(tx, a, e);
  if (e.op !== 'CREATE') return changeMessage(tx, a, e);
  if (e.outbound) return receiveOut(tx, a, e);
  await receiveIn(tx, a, e);
  return 'DONE';
}
const terminal = ['DONE', 'IGNORED', 'REVIEW', 'CANCELLED'];
async function processOne(id: string, assetId: string) {
  return retryTransaction(() =>
    db.$transaction(
      async (tx) => {
        await lockAsset(tx, assetId);
        const item = await tx.socialEvent.findUniqueOrThrow({ where: { id }, include: { asset: true } });
        if (!item.asset || !item.encryptedPayload || terminal.includes(item.status)) return;
        const a = item.asset,
          now = new Date();
        const cancel = () =>
          tx.socialEvent.update({
            where: { id },
            data: { status: 'CANCELLED', encryptedPayload: null, reason: '账号已停用、授权或读权限变化', processedAt: now },
          });
        const evidence = asRecord(a.evidence);
        const authorizationTime = Date.parse(String(evidence.authorizedAt || ''));
        if (
          !activeAsset(a) ||
          (item.authVersion !== a.authVersion && (!Number.isFinite(authorizationTime) || +item.receivedAt < authorizationTime))
        ) {
          await cancel();
          return;
        }
        const child = JSON.parse(openSecret(item.encryptedPayload)) as SocialChild;
        const e = decodeSocial(a, child);
        if (!readAllowed(a, e.type === 'DM' ? 'DM' : 'COMMENT')) {
          await cancel();
          return;
        }
        const status = await processChild(tx, a, e);
        const retry = status === 'RETRY';
        const exhausted = retry && item.attempts >= 5;
        await tx.socialEvent.update({
          where: { id },
          data: {
            attempts: { increment: 1 },
            status: exhausted ? 'FAILED' : status,
            retryAt: retry && !exhausted ? new Date(+now + Math.min(300_000, 5_000 * 2 ** item.attempts)) : null,
            reason: retry
              ? '缺少可匹配的原消息或目标，需补拉后核对'
              : status === 'REVIEW'
                ? '无法核实原生发件人，未清除待办'
                : '',
            ...(retry ? {} : { encryptedPayload: null, processedAt: now }),
          },
        });
        const inbound = !e.history && !e.outbound && e.op === 'CREATE' && e.type !== 'POST' && status === 'DONE';
        await tx.socialAsset.update({
          where: { id: a.id },
          data: {
            ...(inbound
              ? {
                  lastCallbackAt: now,
                  evidence: {
                    ...evidence,
                    callbacks: { ...asRecord(evidence.callbacks), [e.type]: now.toISOString() },
                  } as Prisma.InputJsonValue,
                }
              : {}),
            ...(!retry ? { lastSyncAt: now } : {}),
          },
        });
      },
      { timeout: 15_000 },
    ),
  );
}

export async function processSocialEvents(ids: string[]) {
  if (!ids.length) return { processed: 0, failed: 0 };
  const assets = new Set<string>();
  let processed = 0,
    failed = 0;
  for (let offset = 0; offset < ids.length; offset += 250) {
    const items = await db.socialEvent.findMany({
      where: { id: { in: ids.slice(offset, offset + 250) }, status: { in: ['PENDING', 'RETRY', 'FAILED'] } },
      select: { assetId: true, id: true, kind: true },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    for (const item of items) {
      if (!item.assetId) continue;
      try {
        await processOne(item.id, item.assetId);
        if (item.kind.endsWith('_DELETE') || item.kind.endsWith('_EDIT') || item.kind.endsWith('_CREATE'))
          assets.add(item.assetId);
        processed++;
      } catch (error) {
        failed++;
        const diagnostic = error instanceof SocialDecodeError ? error.message : '处理未完成，保留事件以便重放';
        await db.socialEvent.updateMany({
          where: { id: item.id, status: { in: ['PENDING', 'RETRY', 'FAILED'] } },
          data: {
            status: 'FAILED',
            reason: diagnostic,
            attempts: { increment: 1 },
            retryAt: null,
          },
        });
      }
    }
  }
  for (const assetId of assets) await resumeSocialPurge(assetId);
  return { processed, failed };
}
export async function replaySocialEvents(assetId: string, includeFailed = false) {
  const ids = await db.socialEvent.findMany({
    where: {
      assetId,
      OR: [
        { status: 'PENDING' },
        { status: 'RETRY', ...(includeFailed ? {} : { retryAt: { lte: new Date() } }) },
        ...(includeFailed ? [{ status: 'FAILED' }] : []),
      ],
    },
    select: { id: true },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    take: 100,
  });
  const result = await processSocialEvents(ids.map((r) => r.id));
  await resumeSocialPurge(assetId);
  return result;
}

/** Recover durable work if the host stopped before afterResponse ran. This worker never sends or fetches a provider message. */
export async function recoverSocialEvents() {
  const now = new Date(),
    appId = currentAppId();
  if (!appId) return { processed: 0, failed: 0, purgeChecks: 0, expiredAuthorizations: 0, unknown: 0 };
  const scope = { workspaceId: 'system', appId, loginType: 'FACEBOOK_LOGIN' };
  const overdue = new Date(+now - 15 * 60_000);
  const [rows, cleanup, expired, unknown] = await Promise.all([
    db.socialEvent.findMany({
      where: {
        asset: scope,
        encryptedPayload: { not: null },
        OR: [{ status: 'PENDING' }, { status: 'RETRY', retryAt: { lte: now } }],
      },
      select: { id: true },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
      take: 100,
    }),
    db.socialAsset.findMany({
      where: { ...scope, OR: [{ purgePending: true }, { threads: { some: { purgePending: true } } }] },
      select: { id: true },
      orderBy: { updatedAt: 'asc' },
      take: 10,
    }),
    db.socialAuthorization.updateMany({
      where: { encryptedSelection: { not: null }, expiresAt: { lte: now } },
      data: { encryptedSelection: null },
    }),
    db.socialAction.updateMany({
      where: { asset: scope, status: 'PENDING', kind: { not: 'VERIFY' }, createdAt: { lte: overdue } },
      data: { status: 'UNKNOWN', reason: '处理超时，需核对原平台回执，不会自动重发' },
    }),
  ]);
  await db.socialAction.updateMany({
    where: { asset: scope, status: 'PENDING', kind: 'VERIFY', createdAt: { lte: overdue } },
    data: { status: 'FAILED', lockKey: null, reason: '资格核验超时，请重新核对' },
  });
  const result = await processSocialEvents(rows.map((row) => row.id));
  for (const asset of cleanup) await resumeSocialPurge(asset.id);
  return { ...result, purgeChecks: cleanup.length, expiredAuthorizations: expired.count, unknown: unknown.count };
}
