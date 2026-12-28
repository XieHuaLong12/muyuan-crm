import type { Prisma } from '@prisma/client';
import { adAccountAliases, adAccountKey } from '@/lib/ad-account';
import { verifiedAdBatch } from './ad-spend-service';

type Evidence = { accountId?: unknown; adId?: unknown; ownerStatus?: unknown };
type Lock = { lastTouch?: Evidence; ad?: Evidence; verifiedAdAccount?: Evidence };

// null means missing, '' means conflicting. Never reassign an inconsistent lock using live catalogue data.
export function frozenAdOwner(
  snapshot: Prisma.JsonValue | undefined,
  adId: string | null,
  normalize = adAccountKey,
) {
  const source = snapshot as Lock | null;
  if (source?.lastTouch?.ownerStatus === 'CONFLICT') return '';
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
  const { candidates } = await loadCatalogue(tx, adIds, normalize);
  for (const [id, accounts] of candidates) owners.set(id, accounts.size === 1 ? [...accounts][0] : null);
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

export type OwnerStatus = 'EXPLICIT' | 'INFERRED' | 'CORRECTED' | 'CONFLICT' | 'MISSING';
type Lead = { accountId: string | null; adId: string | null; source: string; answers: Prisma.JsonValue | null };
type Owner = { accountId: string | null; ownerStatus: OwnerStatus };
type Catalogue = { candidates: Map<string, Set<string>>; confirmed: Set<string> };
const object = (v: Prisma.JsonValue | undefined) =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;

// Before efdd17c every CTWA without a matching dimension received the configured
// default account. The referral only attests to the ad ID. New metric-based
// snapshots carry a separate marker, so they will not be mistaken for that fallback.
function legacyFallback(lead: Lead) {
  const data = object(lead.answers);
  return lead.source === 'CTWA' && data?.availability === 'DATA_UNAVAILABLE'
    && !data.dimensionSyncedAt && !data.ownerEvidence;
}

export function resolveLeadOwner(lead: Lead, catalogue: Catalogue, normalize = adAccountKey): Owner {
  const original = normalize(lead.accountId || '');
  const missing: Owner = { accountId: null, ownerStatus: 'MISSING' };
  const conflict: Owner = { accountId: null, ownerStatus: 'CONFLICT' };
  const ad = lead.adId;
  if (lead.source === 'CTWA') {
    if (!ad) return missing; // A post referral is not an ad.
    const referral = object(object(lead.answers)?.referral);
    if ((referral?.sourceId && referral.sourceId !== ad) || (referral?.sourceType && referral.sourceType !== 'ad'))
      return conflict;
  }
  const owners = ad ? catalogue.candidates.get(ad) : undefined;
  if (original && !legacyFallback(lead)) {
    // A form, CSV or saved ad snapshot may explicitly identify one of several copies.
    if (owners?.size && !owners.has(original)) return conflict;
    return { accountId: original, ownerStatus: 'EXPLICIT' };
  }
  if (!ad || !owners?.size) return missing;
  if (owners.size !== 1) return conflict;
  const [accountId] = owners;
  if (original && original !== accountId) {
    if (!catalogue.confirmed.has(ad)) return conflict;
    return { accountId, ownerStatus: 'CORRECTED' };
  }
  return { accountId, ownerStatus: 'INFERRED' };
}

// Only an unfiltered, completed AD day may overturn an existing account when
// the synced directory is absent. Check the entire day, not just the selected ads.
async function confirmCorrections(tx: Prisma.TransactionClient, ads: string[], catalogue: Catalogue, normalize: typeof adAccountKey) {
  if (!ads.length) return;
  const dates = await tx.adDailyMetric.groupBy({
    by: ['accountId', 'metricDate'],
    where: { adId: { in: ads }, grain: 'AD', country: 'ALL', platform: 'ALL' },
    orderBy: { metricDate: 'desc' },
  });

  const accounts = new Map<string, { days: Set<number>; aliases: Set<string> }>();
  for (const row of dates) {
    const id = normalize(row.accountId);
    if (!accounts.has(id)) accounts.set(id, { days: new Set(), aliases: new Set(adAccountAliases(id)) });
    accounts.get(id)!.days.add(+row.metricDate);
    accounts.get(id)!.aliases.add(row.accountId);
  }
  for (const [id, values] of accounts) {
    const pending = new Set(ads.filter(ad => catalogue.candidates.get(ad)?.has(id)));
    const aliases = [...values.aliases];
    const catalog = await tx.metaAdAccount.findMany({
      where: { externalId: { in: aliases } }, orderBy: [{ syncedAt: 'asc' }, { updatedAt: 'asc' }],
      select: { externalId: true, timezone: true, currency: true, name: true },
    });
    const days = Array.from(values.days, ms => new Date(ms));
    for (let start = 0; start < days.length && pending.size; start += 31) {
      const where = { accountId: { in: aliases }, metricDate: { in: days.slice(start, start + 31) }, grain: 'AD' };
      const checks = await tx.metaAdCoverage.findMany({ where });
      if (!checks.some(c => c.rowCount > 0 && ['OK', 'COMPLETE'].includes(c.status))) continue;
      const facts = await tx.adDailyMetric.groupBy({
        by: ['accountId', 'metricDate', 'currency', 'adId'], where: { ...where, platform: 'ALL', country: 'ALL' },
        _max: { syncedAt: true }, _sum: { spend: true, impressions: true, clicks: true, leads: true },
      });
      const batch = verifiedAdBatch(facts, checks, catalog);
      for (const row of batch.accepted) {
        const currency = batch.byAccount.get(adAccountKey(row.accountId))?.currency;
        if (pending.has(row.adId) && (!currency || currency === row.currency)) {
          catalogue.confirmed.add(row.adId);
          pending.delete(row.adId);
        }
      }
    }
  }
}

async function loadCatalogue(tx: Prisma.TransactionClient, ids: string[], normalize: typeof adAccountKey) {
  const catalogue: Catalogue = { candidates: new Map(), confirmed: new Set() };
  for (let start = 0; start < ids.length; start += 1000) {
    const where = { adId: { in: ids.slice(start, start + 1000) } };
    const [directory, facts] = await Promise.all([
      tx.adDimension.findMany({ where, select: { adId: true, accountId: true, syncedAt: true } }),
      tx.adDailyMetric.groupBy({ by: ['accountId', 'adId'], where: { ...where, grain: 'AD', platform: 'ALL', country: 'ALL' } }),
    ]);
    for (const row of [...directory, ...facts]) {
      const owner = normalize(row.accountId);
      if (!owner) continue;
      if (!catalogue.candidates.has(row.adId)) catalogue.candidates.set(row.adId, new Set());
      catalogue.candidates.get(row.adId)!.add(owner);
      if ('syncedAt' in row && row.syncedAt) catalogue.confirmed.add(row.adId);
    }
  }
  return catalogue;
}

export async function resolveLeadOwners<T extends Lead>(tx: Prisma.TransactionClient, leads: T[], normalize = adAccountKey) {
  const ids = [...new Set(leads.flatMap(l => l.adId ? [l.adId] : []))];
  const catalogue = await loadCatalogue(tx, ids, normalize);
  const corrections = new Set<string>();
  for (const lead of leads) {
    if (!lead.adId || !lead.accountId || !legacyFallback(lead) || catalogue.confirmed.has(lead.adId)) continue;
    const owners = catalogue.candidates.get(lead.adId);
    if (owners?.size === 1 && !owners.has(normalize(lead.accountId))) corrections.add(lead.adId);
  }
  await confirmCorrections(tx, [...corrections], catalogue, normalize);
  return leads.map(lead => ({ ...lead, ...resolveLeadOwner(lead, catalogue, normalize) }));
}
