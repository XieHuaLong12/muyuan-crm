import { z } from 'zod';
import type { SocialAsset } from '@prisma/client';
import { identityKey } from '@/lib/contact-identity';
import { asRecord, safePostUrl, validNode } from './social-policy';
import { leadSourceInstant } from './meta-lead-source';

const entries = z.object({ object: z.string().max(40).optional(), entry: z.array(z.unknown()).max(1000).default([]) });
export type SocialChild = { object: string; receiver: string; at: unknown; field: string; value: unknown; history?: boolean };
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
// A private visibility transition can withdraw a public record. Never enqueue its new body,
// attachments or actor profile, even while a later replay is waiting for the provider timestamp.
function visibleChange(field: string, value: unknown) {
  const v = asRecord(value);
  if (!['feed', 'comments', 'live_comments'].includes(field) || v.is_private !== true) return value ?? null;
  const ids = [
    'id',
    'comment_id',
    'post_id',
    'page_id',
    'media_id',
    'item',
    'verb',
    'action',
    'created_time',
    'updated_time',
    'timestamp',
  ];
  const safe = Object.fromEntries(ids.filter((k) => ['string', 'number'].includes(typeof v[k])).map((k) => [k, v[k]]));
  const owner = (source: unknown) => {
    const ref = asRecord(source);
    return { id: node(ref.id), owner: { id: node(asRecord(ref.owner).id) } };
  };
  return { ...safe, is_private: true, post: owner(v.post), media: owner(v.media) };
}
export function socialChildren(body: unknown): SocialChild[] {
  const parsed = entries.safeParse(body);
  if (!parsed.success) return [];
  const object = parsed.data.object || 'page';
  if (!['page', 'instagram'].includes(object)) return [];
  const children: SocialChild[] = [];
  for (const raw of parsed.data.entry) {
    const e = asRecord(raw);
    const base = { object, receiver: validNode(e.id) ? e.id : '', at: e.time };
    for (const change of array(e.changes)) {
      const field = asRecord(change).field;
      if (field === 'leadgen') continue;
      const name = typeof field === 'string' ? field.slice(0, 64) : 'unknown';
      children.push({ ...base, field: name, value: visibleChange(name, asRecord(change).value) });
    }
    for (const message of array(e.messaging)) children.push({ ...base, field: 'messaging', value: message });
    for (const message of array(e.standby)) children.push({ ...base, field: 'standby', value: message });
  }
  return children;
}
export type Decoded = {
  type: 'COMMENT' | 'DM' | 'POST';
  op: 'CREATE' | 'EDIT' | 'DELETE' | 'HIDE' | 'UNHIDE' | 'READ' | 'DELIVERED';
  id: string;
  at: Date;
  sentAt: Date;
  peer: string;
  name: string;
  outbound: boolean;
  text: string;
  mediaKind: string | null;
  mediaUrl: string | null;
  human: boolean | null;
  post: string | null;
  postTitle: string;
  postText: string;
  postAt: Date | null;
  postKind: string;
  postUrl: string | null;
  parent: string | null;
  adId: string | null;
  adName: string | null;
  adCandidates: string[];
  source: string;
  reference: string | null;
  replyTo: string | null;
  trustedNative: boolean;
  metadata: string | null;
  statusIds: string[];
  watermark: Date | null;
  pageAuthor: boolean;
  history: boolean;
};
const word = (v: unknown, max = 191) => (typeof v === 'string' ? v.slice(0, max) : '');
const node = (v: unknown) => (validNode(v) ? v : null);
const mid = (v: unknown) => (typeof v === 'string' && /^[^\s\u0000-\u001f]{1,512}$/u.test(v) ? v : null);
const date = (...values: unknown[]) => values.map(leadSourceInstant).find((d): d is Date => !!d) ?? null;
export class SocialDecodeError extends Error {
  constructor(
    public code: 'UNSUPPORTED' | 'INVALID' | 'MISMATCH',
    message: string,
  ) {
    super(message);
  }
}
const invalid = (reason: string): never => {
  throw new SocialDecodeError('INVALID', reason);
};
const mismatch = (): never => {
  throw new SocialDecodeError('MISMATCH', '事件归属与接收账号不符');
};
const unsupported = (): never => {
  throw new SocialDecodeError('UNSUPPORTED', '暂不支持的事件类型');
};
function mediaKind(raw: unknown) {
  const value = word(raw, 48).toUpperCase();
  return [
    'IMAGE',
    'PHOTO',
    'VIDEO',
    'AUDIO',
    'FILE',
    'STICKER',
    'SHARE',
    'STORY_MENTION',
    'REEL',
    'IG_REEL',
    'FALLBACK',
  ].includes(value)
    ? value
    : 'UNSUPPORTED';
}
export function trustedMedia(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 5000) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.port || url.protocol !== 'https:') return null;
    if (!/^(?:[a-z0-9-]+\.)+(?:fbcdn\.net|cdninstagram\.com)$/.test(url.hostname) && url.hostname !== 'lookaside.fbsbx.com')
      return null;
    return url.href;
  } catch {
    return null;
  }
}
function person(text: string, raw: Record<string, unknown>, payload: Record<string, unknown>): boolean | null {
  if (
    raw.is_automated === true ||
    raw.is_auto_reply === true ||
    payload.is_automated === true ||
    payload.is_bot === true ||
    raw.admin_text ||
    raw.handoff_reason ||
    /^(自动回复|\[自动回复\]|auto[ -]?reply\b|automatic reply\b|out of office\b)/i.test(text.trim())
  )
    return false;
  if (raw.is_unsupported === true || !text.trim()) return null;
  return true;
}
export function socialPostKind(raw: unknown) {
  const k = word(raw, 48).toUpperCase();
  if (['REELS', 'REEL', 'IG_REEL'].includes(k)) return 'REEL';
  if (['LIVE', 'LIVE_VIDEO'].includes(k)) return 'LIVE';
  if (['ADS', 'AD', 'AD_POST'].includes(k)) return 'AD';
  if (['PROMOTED', 'BOOSTED', 'SPONSORED'].includes(k)) return 'PROMOTED';
  if (k === 'STORY') return 'STORY';
  if (['FEED', 'VIDEO', 'POST', 'PHOTO', 'IMAGE', 'CAROUSEL_ALBUM', 'STATUS', 'SHARE'].includes(k)) return 'POST';
  return 'UNKNOWN';
}
function init(type: Decoded['type'], id: string, at: Date, history: boolean): Decoded {
  return {
    type,
    op: 'CREATE',
    id,
    at,
    sentAt: at,
    peer: '',
    name: '',
    outbound: false,
    text: '',
    mediaKind: null,
    mediaUrl: null,
    human: null,
    post: null,
    postTitle: '',
    postText: '',
    postAt: null,
    postKind: 'UNKNOWN',
    postUrl: null,
    parent: null,
    adId: null,
    adName: null,
    adCandidates: [],
    source: 'UNKNOWN',
    reference: null,
    replyTo: null,
    trustedNative: false,
    metadata: null,
    statusIds: [],
    watermark: null,
    pageAuthor: false,
    history,
  };
}
function decodeMessage(asset: SocialAsset, child: SocialChild): Decoded {
  const v = asRecord(child.value),
    sender = asRecord(v.sender),
    recipient = asRecord(v.recipient),
    edit = asRecord(v.message_edit);
  const raw = asRecord(v.message ?? v.message_edit ?? v.message_unsend ?? v.unsend);
  const delivery = asRecord(v.delivery),
    read = asRecord(v.read ?? v.seen);
  const outbound = sender.id === asset.externalId;
  const status = !!(v.read || v.seen || v.delivery);
  if (outbound ? !validNode(recipient.id) : recipient.id !== asset.externalId) return mismatch();
  const peer = node(outbound ? recipient.id : sender.id);
  if (!peer || peer === asset.externalId || (!outbound && raw.is_echo === true)) return mismatch();
  if (!status && !(v.message || v.message_edit || v.message_unsend || v.unsend)) return unsupported();
  const at = date(v.timestamp, edit.timestamp, read.watermark, delivery.watermark, child.at);
  if (!at) return invalid('消息事件缺少可验证时间');
  const ids = array(delivery.mids ?? read.mids)
    .map(mid)
    .filter((x): x is string => !!x);
  const id = mid(raw.mid ?? raw.message_id ?? read.mid) || ids[0] || (status ? identityKey(peer, at.toISOString()) : null);
  if (!id) return invalid('消息编号缺失');
  const m = init('DM', id, at, !!child.history);
  m.peer = peer;
  m.name = word(outbound ? recipient.name : sender.name);
  if (status) {
    m.op = v.delivery ? 'DELIVERED' : 'READ';
    m.statusIds = ids.length ? ids : mid(read.mid) ? [id] : [];
    m.watermark = date(read.watermark, delivery.watermark);
    if (!m.statusIds.length && !m.watermark) return invalid('回执没有可核实的消息范围');
    return m;
  }
  m.outbound = outbound;
  m.op =
    v.message_unsend || v.unsend || raw.is_deleted === true || raw.is_unsent === true
      ? 'DELETE'
      : v.message_edit || raw.is_edited === true
        ? 'EDIT'
        : 'CREATE';
  m.text = word(raw.text, 15000);
  m.human = person(m.text, raw, v);
  m.metadata = raw.app_id && String(raw.app_id) !== asset.appId ? null : word(raw.metadata, 191) || null;
  // The history edge does not prove who generated outbound text or whether it was automated.
  m.trustedNative = !child.history && outbound && raw.is_echo === true && !raw.app_id && !raw.metadata && m.human === true;
  const attachment = asRecord(array(raw.attachments)[0]);
  const payload = asRecord(attachment.payload);
  if (attachment.type || raw.is_unsupported) {
    m.mediaKind = mediaKind(attachment.type);
    m.mediaUrl = trustedMedia(payload.url);
  }
  const reply = asRecord(raw.reply_to);
  m.replyTo = mid(reply.mid);
  m.reference = m.replyTo ? '回复消息' : reply.story ? '回复快拍' : v.is_request ? '消息请求' : null;
  const referral = asRecord(v.referral ?? raw.referral);
  m.adId = node(referral.ad_id);
  m.adName = m.adId ? word(referral.ad_title) || null : null;
  m.source = m.adId ? 'AD' : referral.source ? 'REFERRAL' : v.is_request ? 'REQUEST' : 'UNKNOWN';
  return m;
}
function decodeFeed(asset: SocialAsset, child: SocialChild): Decoded {
  const v = asRecord(child.value),
    ig = asset.platform === 'INSTAGRAM';
  if (ig ? !['comments', 'live_comments'].includes(child.field) : child.field !== 'feed') return unsupported();
  const verb = word(v.verb ?? v.action ?? 'add', 24).toLowerCase();
  const isComment = ig || v.item === 'comment' || (!v.item && !!v.comment_id);
  if (!isComment && !['post', 'status', 'video', 'photo', 'share'].includes(word(v.item))) return unsupported();
  const post = asRecord(v.post),
    media = asRecord(v.media),
    author = asRecord(v.from);
  const postId = node(v.post_id ?? post.id ?? v.media_id ?? media.id);
  const id = isComment ? node(v.comment_id ?? v.id) : postId;
  if (!id) return invalid('评论或原帖编号缺失');
  if (v.page_id && v.page_id !== asset.pageId) return mismatch();
  const owner = node(asRecord(ig ? media.owner : post.owner).id);
  if (owner && owner !== asset.externalId) return mismatch();
  const created = date(v.created_time, v.timestamp);
  const op =
    ['remove', 'delete', 'deleted'].includes(verb) || v.is_deleted === true || v.is_private === true
      ? 'DELETE'
      : ['edit', 'edited', 'update'].includes(verb)
        ? 'EDIT'
        : verb === 'hide'
          ? 'HIDE'
          : verb === 'unhide'
            ? 'UNHIDE'
            : ['add', 'create', 'created', 'publish'].includes(verb)
              ? 'CREATE'
              : null;
  if (!op) return unsupported();
  const at = op === 'CREATE' ? (created ?? date(child.at)) : (date(v.updated_time, child.at) ?? created);
  if (!at) return invalid('评论或原帖事件缺少可验证时间');
  const m = init(isComment ? 'COMMENT' : 'POST', id, at, !!child.history);
  m.op = op;
  m.sentAt = created ?? at;
  m.post = postId;
  m.outbound = author.id === asset.externalId || v.sender_id === asset.externalId;
  m.peer = node(author.id ?? v.sender_id) || '';
  if (isComment && op === 'CREATE' && !m.peer) return invalid('缺少评论者作用域，需从原平台核对');
  m.pageAuthor = word(author.type).toLowerCase() === 'page' || v.is_page === true;
  m.name = word(author.username ?? author.name ?? v.sender_name);
  m.text = word(v.message ?? v.text, 15000);
  m.human = person(m.text, v, author);
  m.parent = node(v.parent_id ?? asRecord(v.parent).id);
  if (m.parent === postId) m.parent = null;
  m.trustedNative = !child.history && m.outbound && !v.app_id && !!m.parent && m.human === true;
  m.postTitle = word(post.title ?? media.caption ?? v.post_title ?? post.message);
  m.postText = word(post.message ?? media.caption, 15000);
  m.postAt = date(post.created_time, media.timestamp);
  m.postKind =
    child.field === 'live_comments'
      ? 'LIVE'
      : socialPostKind(media.media_product_type ?? media.media_type ?? post.type ?? v.post_type ?? (!isComment ? v.item : ''));
  m.postUrl = safePostUrl(post.permalink_url ?? media.permalink ?? v.post_url ?? v.permalink_url, asset.platform);
  // An ad mapped to the post is only a candidate. Only evidence on THIS event establishes attribution.
  // Instagram's signed comment event places its ad evidence under value.media. Conflicting ids remain candidates.
  const direct = [...new Set([node(v.ad_id), ig && !child.history ? node(media.ad_id) : null].filter((s): s is string => !!s))];
  m.adId = direct.length === 1 ? direct[0] : null;
  m.adName = m.adId ? word(v.ad_title ?? v.ad_name ?? media.ad_title) || null : null;
  m.adCandidates = [
    ...new Set(
      [...direct, node(media.ad_id), node(post.ad_id), ...array(post.ad_ids).map(node)].filter((s): s is string => !!s),
    ),
  ].slice(0, 200);
  if (ig && node(media.original_media_id)) m.reference = '原始媒体 ' + media.original_media_id;
  m.source = m.adId
    ? 'AD'
    : m.adCandidates.length
      ? 'UNATTRIBUTED'
      : m.postKind === 'REEL'
        ? 'REEL'
        : m.postKind === 'LIVE'
          ? 'LIVE'
          : v.is_organic === true
            ? 'ORGANIC'
            : 'UNKNOWN';
  if (!isComment) {
    m.postText = m.text;
    m.postTitle = m.text.slice(0, 191);
    m.postAt = created;
  }
  return m;
}
export function decodeSocial(asset: SocialAsset, child: SocialChild) {
  if (child.receiver !== asset.externalId || (child.object === 'instagram' ? 'INSTAGRAM' : 'FACEBOOK') !== asset.platform)
    return mismatch();
  const event = ['messaging', 'messages', 'message_echoes'].includes(child.field)
    ? decodeMessage(asset, child)
    : decodeFeed(asset, child);
  if (child.history && event.human === true) event.human = null;
  if (+event.at > Date.now() + 300_000 || +event.sentAt > Date.now() + 300_000) return invalid('时间晚于当前服务器，请核对');
  return event;
}
