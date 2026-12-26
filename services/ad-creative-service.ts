import { z } from 'zod';
import { db } from '@/lib/db';
import { requireAdmin, HttpError, type Actor } from '@/lib/auth';
import { adAccountKey, adAccountAliases } from '@/lib/ad-account';
import { graphGet } from '@/lib/meta-graph';
import { adsEnv } from './meta-ads-service';

const id = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_.-]{1,191}$/);
const lookup = z.object({ adId: id, accountId: id.optional().transform((v) => (v ? adAccountKey(v) : '')) }).strict();
const action = lookup.extend({ accountId: id.transform(adAccountKey) });
const linkData = z.object({
  message: z.string().optional(),
  name: z.string().optional(),
  call_to_action: z.object({ value: z.object({ lead_gen_form_id: z.string().optional() }).optional() }).optional(),
});
const graphAd = z.object({
  id,
  account_id: id,
  creative: z.object({
    id,
    title: z.string().optional(),
    body: z.string().optional(),
    thumbnail_url: z.string().optional(),
    object_story_spec: z.object({ link_data: linkData.optional(), video_data: linkData.optional() }).optional(),
  }),
  adset: z
    .object({
      targeting: z
        .object({
          geo_locations: z
            .object({
              countries: z.array(z.string().max(80)).optional(),
              regions: z
                .array(z.object({ name: z.string().max(100).optional(), key: z.string().max(100).optional() }))
                .optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

export function trustedCreativePreview(value: string | undefined | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.href.length > 4096)
      return null;
    if (!/(^|\.)(fbcdn\.net|cdninstagram\.com)$/i.test(url.hostname)) return null;
    if ([...url.searchParams.keys()].some((k) => /access_token|appsecret_proof|authorization|password/i.test(k))) return null;
    return url.href;
  } catch {
    return null;
  }
}

export async function creativeOverview(input: unknown, user: Actor) {
  requireAdmin(user);
  const q = lookup.parse(input);
  const rows = await db.adDimension.findMany({
    where: { adId: q.adId, ...(q.accountId ? { accountId: { in: adAccountAliases(q.accountId) } } : {}) },
    select: { accountId: true, creativeId: true, creativeName: true, adName: true, campaignName: true, adsetName: true },
    orderBy: [{ syncedAt: 'asc' }, { id: 'asc' }],
  });
  const unique = [...new Map(rows.map((row) => [adAccountKey(row.accountId), row])).values()];
  if (unique.length !== 1)
    return {
      status: 'UNKNOWN',
      reason: unique.length ? '该广告存在多个账户记录，请先选定账户。' : '尚未同步该广告的目录，保留原始广告及素材编号。',
    } as const;
  const row = unique[0],
    accountId = adAccountKey(row.accountId);
  const snapshot = await db.adCreativeSnapshot.findUnique({ where: { accountId_adId: { accountId, adId: q.adId } } });
  const enabled = !!adsEnv(accountId).token;
  const current = snapshot && snapshot.creativeId === row.creativeId && snapshot.status === 'AVAILABLE' && enabled;
  return {
    status: 'KNOWN',
    adId: q.adId,
    accountId,
    enabled,
    creativeId: row.creativeId,
    creativeName: row.creativeName,
    title: row.adName,
    adset: row.adsetName,
    campaign: row.campaignName,
    reason: !enabled
      ? '此广告账户未配置独立读取授权，暂不可预览素材。'
      : !snapshot
        ? '尚未读取素材，可按需核对账户当前版本。'
        : !current
          ? snapshot.error || '广告目录已变化，请重新核对素材。'
          : '',
    preview: current
      ? {
          title: snapshot.title,
          copy: snapshot.copy,
          url: trustedCreativePreview(snapshot.previewUrl),
          regions: Array.isArray(snapshot.regions) ? snapshot.regions.filter((v) => typeof v === 'string').map(String) : [],
          formId: snapshot.formId,
          syncedAt: snapshot.syncedAt.toISOString(),
        }
      : null,
  } as const;
}

export async function refreshCreative(input: unknown, user: Actor) {
  requireAdmin(user);
  const { adId, accountId } = action.parse(input);
  const directory = await creativeOverview({ adId, accountId }, user);
  const { token } = adsEnv(accountId);
  if (directory.status !== 'KNOWN' || !token) throw new HttpError(409, '请先同步该账户的广告目录并确认有素材读取权限');
  const response = await graphGet<unknown>(encodeURIComponent(adId), token, {
    fields: 'id,account_id,creative{id,title,body,thumbnail_url,object_story_spec},adset{targeting}',
  });
  const parsed = response.ok ? graphAd.safeParse(response.data) : null;
  const data =
    parsed?.success && parsed.data.id === adId && adAccountKey(parsed.data.account_id) === accountId ? parsed.data : null;
  const creative = data?.creative;
  const current = !!creative && (!directory.creativeId || directory.creativeId === creative.id);
  const source = creative?.object_story_spec?.link_data || creative?.object_story_spec?.video_data;
  const targeting = data?.adset?.targeting?.geo_locations;
  const error = current
    ? null
    : !response.ok
      ? '素材读取被拒绝或平台暂不可用，请核对 ads_read 权限。'
      : '素材或账户身份与当前目录不一致，请先重新同步目录。';
  const info = {
    creativeId: creative?.id || directory.creativeId,
    status: current ? 'AVAILABLE' : 'RESTRICTED',
    error,
    title: current ? creative.title || source?.name || null : null,
    copy: current ? creative.body || source?.message || null : null,
    formId: current ? source?.call_to_action?.value?.lead_gen_form_id || null : null,
    previewUrl: current ? trustedCreativePreview(creative.thumbnail_url) : null,
    regions: current
      ? [...(targeting?.countries || []), ...(targeting?.regions || []).map((r) => r.name || r.key || '').filter(Boolean)]
      : [],
    syncedAt: new Date(),
  };
  await db.$transaction(async (tx) => {
    if (current && !directory.creativeId)
      await tx.adDimension.updateMany({
        where: { accountId: { in: adAccountAliases(accountId) }, adId, creativeId: null },
        data: { creativeId: creative.id },
      });
    await tx.adCreativeSnapshot.upsert({
      where: { accountId_adId: { accountId, adId } },
      create: { accountId, adId, ...info },
      update: info,
    });
  });
  if (error) throw new HttpError(502, error);
  return creativeOverview({ adId, accountId }, user);
}
export type AdCreativeOverview = Awaited<ReturnType<typeof creativeOverview>>;
