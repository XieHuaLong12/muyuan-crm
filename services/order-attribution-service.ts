import { Prisma } from '@prisma/client';
import { adSource, resolveLeadOwners } from './ad-owner-service';

export type DealTimeSource = 'EXACT' | 'RECORDED_AT' | 'DATE_ONLY';

/** Called in the Deal/Order transaction. Historical reconciliation never rewrites a locked snapshot. */
export async function freezeOrderAttribution(tx: Prisma.TransactionClient, orderId: string, customerId: string, orderDate: Date, timeSource?: DealTimeSource) {
  const existing = await tx.orderAttribution.findUnique({ where: { orderId } });
  if (existing) return existing;
  const where = { customerId, status: 'MATCHED', occurredAt: { lte: orderDate }, adId: { not: null } };
  const [first, original] = await Promise.all([
    tx.customerLeadAttribution.findFirst({ where, orderBy: [{ occurredAt: 'asc' }, { leadKey: 'asc' }] }),
    tx.customerLeadAttribution.findFirst({ where, orderBy: [{ occurredAt: 'desc' }, { leadKey: 'desc' }] }),
  ]);
  const [last] = await resolveLeadOwners(tx, original ? [original] : []);
  const { accountId, dimension } = last?.accountId
    ? await adSource(tx, last.adId, last.accountId) : { accountId: null, dimension: null };
  const verifiedAdAccount = accountId && !original?.accountId && !dimension
    ? { adId: last?.adId, accountId, source: 'UNIQUE_AD_METRIC' } : undefined;
  const snapshot = JSON.parse(JSON.stringify({ at: orderDate, timeSource, firstTouch: first, lastTouch: last ?? null, originalAccountId: original?.accountId, ad: dimension, verifiedAdAccount,
    rule: 'LAST_META_TOUCH_BEFORE_ORDER', missingSource: !last, phoneAtOrder: (await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { phoneE164: true } })).phoneE164 })) as Prisma.InputJsonValue;
  return tx.orderAttribution.create({ data: { orderId, status: last ? 'ATTRIBUTED' : 'UNATTRIBUTED',
    firstLeadKey: first?.leadKey, lastLeadKey: last?.leadKey, campaignId: last?.campaignId || dimension?.campaignId,
    adsetId: last?.adsetId || dimension?.adsetId, adId: last?.adId, creativeId: last?.creativeId, snapshot } });
}
