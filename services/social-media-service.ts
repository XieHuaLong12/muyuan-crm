import { z } from 'zod';
import { type Actor, HttpError } from '@/lib/auth';
import { db } from '@/lib/db';
import { sourceInstant } from '@/lib/contact-identity';
import { openSecret } from '@/lib/secret';
import type { SocialPostPreview } from '@/lib/social-contract';
import { asRecord, checkThreadVersion, safePostUrl, socialThreadScope, validNode } from './social-policy';
import { captureGraph, requireGraph, socialGet } from './social-graph-service';
import { socialPostKind, trustedMedia } from './social-decode';
import { scopedSocialThread } from './social-inbox-service';

const allowed = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
  ['application/pdf', 'pdf'],
  ['audio/mpeg', 'mp3'],
  ['audio/ogg', 'ogg'],
  ['video/mp4', 'mp4'],
]);
const maxBytes = 12 * 1024 * 1024;
const coverLimit = 2 * 1024 * 1024;

async function privateMedia(rawUrl: unknown, cover = false) {
  const url = trustedMedia(rawUrl);
  if (!url) throw new HttpError(404, '媒体链接已失效或来源不可核实，请前往原平台查看');
  const limit = cover ? coverLimit : maxBytes;
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok || !response.body) throw new HttpError(410, '媒体已失效或平台不允许读取');
    const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const ext = allowed.get(type);
    if (!ext || (cover && !['png', 'jpg', 'webp'].includes(ext)) || Number(response.headers.get('content-length')) > limit) {
      await response.body.cancel();
      throw new HttpError(
        415,
        cover ? '封面格式不支持或大于 2 MB，请到原平台查看' : '暂不支持该媒体格式或文件超过 12 MB，请在原平台查看',
      );
    }
    const reader = response.body.getReader(),
      chunks: Uint8Array[] = [];
    let count = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      count += chunk.value.byteLength;
      if (count > limit) {
        await reader.cancel();
        throw new HttpError(413, '媒体过大，请在原平台查看');
      }
      chunks.push(chunk.value);
    }
    if (!count) throw new HttpError(410, '媒体内容不可用');
    const bytes = Buffer.concat(chunks);
    if (cover) {
      const valid =
        ext === 'jpg'
          ? bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
          : ext === 'png'
            ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
            : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
      if (!valid) throw new HttpError(415, '封面内容无法验证，请前往原平台查看');
    }
    return { type, ext, bytes };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, '读取超时或媒体已失效，请在原平台查看');
  }
}

/** A user-initiated download only. Never expose signed CDN URLs to a client, nor follow redirects. */
export async function socialMedia(user: Actor, rawId: unknown) {
  const id = z.string().trim().min(1).max(191).parse(rawId);
  const visible = { id, deletedAt: null, thread: socialThreadScope(user) };
  const m = await db.socialMessage.findFirst({ where: visible, select: { version: true, sealedMedia: true } });
  if (!m?.sealedMedia) throw new HttpError(404, '没有可用媒体或无访问权限');
  requireGraph();
  let url: string | null;
  try {
    url = trustedMedia(openSecret(m.sealedMedia));
  } catch {
    url = null;
  }
  const result = await privateMedia(url);
  if (!(await db.socialMessage.count({ where: { ...visible, version: m.version } })))
    throw new HttpError(404, '媒体已撤回或无权访问');
  return { ...result, bytes: new Uint8Array(result.bytes) };
}

const request = z
  .object({
    threadId: z.string().trim().min(1).max(191),
    version: z.number().int().positive(),
    authVersion: z.number().int().positive(),
  })
  .strict();

/** Fetch an original post only after an explicit click. Do not persist the picture or embed a third-party request in the UI. */
export async function socialPostPreview(user: Actor, input: unknown): Promise<SocialPostPreview> {
  const v = request.parse(input);
  const t = await scopedSocialThread(db, user, v.threadId);
  checkThreadVersion(t, v);
  const p = t.post;
  if (t.kind !== 'COMMENT' || !p || p.deletedAt || p.kind === 'LIVE' || p.assetId !== t.assetId || !validNode(p.externalId)) {
    throw new HttpError(404, '原帖不可用或未开放此类内容预览');
  }
  requireGraph();
  const ig = t.asset.platform === 'INSTAGRAM';
  const node = await captureGraph(t.asset, 'POST_PREVIEW', () =>
    socialGet(t.asset, p.externalId, {
      fields: ig
        ? 'id,owner,caption,media_type,media_product_type,media_url,thumbnail_url,timestamp,permalink'
        : 'id,from,message,created_time,permalink_url,full_picture,is_hidden',
    }),
  );
  if (node.id !== p.externalId || asRecord(ig ? node.owner : node.from).id !== t.asset.externalId || node.is_hidden === true) {
    throw new HttpError(403, '平台未返回本账号有权查看的原帖');
  }
  const picture = ig
    ? node.media_type === 'VIDEO'
      ? node.thumbnail_url
      : ['IMAGE', 'CAROUSEL_ALBUM'].includes(String(node.media_type))
        ? node.media_url
        : null
    : node.full_picture;
  let image: string | null = null,
    reason = '';
  if (picture) {
    try {
      const media = await privateMedia(picture, true);
      image = 'data:' + media.type + ';base64,' + media.bytes.toString('base64');
    } catch (error) {
      reason = error instanceof HttpError ? error.message : '封面暂时不可用';
    }
  } else reason = '平台未提供允许预览的封面';
  const latest = await scopedSocialThread(db, user, v.threadId);
  checkThreadVersion(latest, v);
  if (latest.post?.id !== p.id || latest.post.deletedAt || latest.assetId !== t.assetId)
    throw new HttpError(409, '原帖或授权已变化，请重新打开');
  const content = ig ? node.caption : node.message;
  const text = typeof content === 'string' ? content.slice(0, 15000) : p.text;
  const kind = ig ? socialPostKind(node.media_product_type) : p.kind;
  const published = sourceInstant(String(ig ? node.timestamp : node.created_time));
  return {
    kind: kind === 'UNKNOWN' || (kind === 'POST' && ['AD', 'PROMOTED'].includes(p.kind)) ? p.kind : kind,
    title: text.slice(0, 191) || p.title,
    text,
    url: safePostUrl(ig ? node.permalink : node.permalink_url, t.asset.platform) || safePostUrl(p.url, t.asset.platform),
    publishedAt: (published || p.publishedAt)?.toISOString() ?? null,
    image,
    reason,
    changed: !!p.text && p.text !== text,
  };
}
