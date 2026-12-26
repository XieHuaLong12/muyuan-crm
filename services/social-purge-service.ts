import { db } from '@/lib/db';

/** The authorization barrier is synchronous. Cache erasure is retried even if storage was temporarily offline. */
export async function purgeSocialPrivate(assetId: string, threadId?: string) {
  try {
    const { purgeInboxPrivate } = await import('./inbox-private-service');
    await purgeInboxPrivate({ assetId, threadId });
    if (threadId)
      await db.socialThread.updateMany({ where: { id: threadId, assetId, purgePending: true }, data: { purgePending: false } });
    else await db.socialAsset.updateMany({ where: { id: assetId, purgePending: true }, data: { purgePending: false } });
    return true;
  } catch {
    return false;
  }
}
export async function resumeSocialPurge(assetId: string) {
  const asset = await db.socialAsset.findUnique({ where: { id: assetId }, select: { purgePending: true } });
  if (asset?.purgePending) await purgeSocialPrivate(assetId);
  const threads = await db.socialThread.findMany({ where: { assetId, purgePending: true }, select: { id: true }, take: 50 });
  for (const t of threads) await purgeSocialPrivate(assetId, t.id);
}
