import type { Prisma } from '@prisma/client';
import { adAccountAliases, adAccountKey } from '@/lib/ad-account';

type Evidence = { accountId?: unknown; adId?: unknown };
type Lock = { lastTouch?: Evidence; ad?: Evidence; verifiedAdAccount?: Evidence };

// null means missing, '' means conflicting. Never reassign an inconsistent lock using live catalogue data.
export function frozenAdOwner(
  snapshot: Prisma.JsonValue | undefined,
  adId: string | null,
  normalize = adAccountKey,
) {
  const source = snapshot as Lock | null;
  let owner: string | null = null;
  for (const touch of [source?.lastTouch, source?.ad, source?.verifiedAdAccount]) {
    if (touch?.adId && touch.adId !== adId) return '';
    if (touch?.accountId == null || touch.accountId === '') continue;
    if (typeof touch.accountId !== 'string') return '';
    const key = normalize(touch.accountId);
    if (!key || (owner && owner !== key)) return '';
    owner = key;
  }
  return owner;
}

// Use the complete local catalogue and AD facts. A filter on the selected account
// would remove conflicting evidence, and the configured default is not evidence.
export async function inferredOwners(tx: Prisma.TransactionClient, adIds: string[], normalize = adAccountKey) {
  const owners = new Map<string, string | null>();
  if (!adIds.length) return owners;
  const where = { adId: { in: adIds } };
  const [directory, facts] = await Promise.all([
    tx.adDimension.findMany({ where, select: { adId: true, accountId: true } }),
    tx.adDailyMetric.groupBy({ by: ['accountId', 'adId'], where: { ...where, grain: 'AD' } }),
  ]);
  for (const entry of [...directory, ...facts]) {
    const owner = normalize(entry.accountId);
    if (owner) owners.set(entry.adId, owners.has(entry.adId) && owners.get(entry.adId) !== owner ? null : owner);
  }
  return owners;
}

export async function adSource(
  tx: Prisma.TransactionClient,
  adId?: string | null,
  explicitAccount?: string | null,
) {
  if (!adId) return { accountId: null, dimension: null };
  const accountId = adAccountKey(explicitAccount || '') || (await inferredOwners(tx, [adId])).get(adId) || null;
  const dimension = accountId
    ? await tx.adDimension.findFirst({
        where: { adId, accountId: { in: adAccountAliases(accountId) } },
        orderBy: [{ syncedAt: 'desc' }, { id: 'desc' }],
      })
    : null;
  return { accountId, dimension };
}
