import { choiceText } from '@/lib/lead-presentation';
import { adAccountKey } from '@/lib/ad-account';
import { adHistoryAccount } from './meta-ad-history-service';
import { adsEnv } from './meta-ads-service';
import { db } from '@/lib/db';
import { requireAdmin, scope, type Actor } from '@/lib/auth';
import { inquiryIn } from '@/lib/metrics';
import { localDate } from '@/lib/time';
import { workRows } from './crm-work-service';
import type { customerAnalytics } from './customer-analytics-service';
export async function adOptions(user: Actor) {
  requireAdmin(user);
  const [accounts, series, history] = await Promise.all([
    db.metaAdAccount.findMany({ orderBy:{syncedAt:'asc'}, select: { externalId: true, name: true, timezone: true } }),
    db.adDimension.findMany({
      select: { accountId: true, campaignId: true, campaignName: true },
      distinct: ['accountId', 'campaignId'],
      orderBy: { campaignName: 'asc' },
    }),
    // Configuration and timezone only. Never serialize the provider credentials or fetch from Meta on a page view.
    adsEnv().missing.length ? null : adHistoryAccount().catch(() => null),
  ]);
  return {
    history,
    accounts: [...new Map(accounts.map(a=>[adAccountKey(a.externalId),{...a,externalId:adAccountKey(a.externalId)}])).values()],
    series: [...new Map(series.map(s=>[JSON.stringify([adAccountKey(s.accountId),s.campaignId]),{...s,accountId:adAccountKey(s.accountId)}])).values()],
  };
}
export async function profileStats(
  user: Actor,
  report: Awaited<ReturnType<typeof customerAnalytics>>,
  onlyAds: boolean,
) {
  requireAdmin(user);
  const { filters: f, selected: s, timezone } = report;
  const endKey = new Date(Date.parse(s.endKey) + 86400000).toISOString().slice(0, 10);
  const base = scope(user);
  const where = {
    AND: [
      base,
      inquiryIn({
        start: localDate(s.startKey + 'T00:00', timezone),
        end: localDate(endKey + 'T00:00', timezone),
      }),
    ],
    ownerId: f.owner || undefined,
    source: f.source || undefined,
    country: f.country || undefined,
    ...(onlyAds ? { leadAttributions: { some: { status: 'MATCHED', adId: { not: null } } } } : {}),
  };
  const data = await db.customer.findMany({
    where,
    orderBy: { id: 'asc' },
    take: 10001,
    select: {
      id: true,
      stage: true,
      name: true,
      country: true,
      companyName: true,
      productInterest: true,
      quantity: true,
      source: true,
      manualContactAt: true,
      firstContactAt: true,
      contactedAt: true,
      demandFields: {
        where: {
          status: 'CONFIRMED',
          confirmedById: { not: null },
          confirmedAt: { not: null },
          value: { not: '' },
        },
        select: { value: true },
        take: 1,
      },
      leadAttributions: {
        where: { status: 'MATCHED' },
        orderBy: [{ occurredAt: 'asc' }, { leadKey: 'asc' }],
        take: 1,
        select: { adName: true, platform: true, source: true },
      },
      deals: {
        where: { OR: [{ order: null }, { order: { status: { not: 'CANCELLED' } } }] },
        take: 1,
        select: { id: true },
      },
    },
  });
  const overflow = data.length > 10000;
  const rows = overflow ? [] : data;
  const work = await workRows(
    base,
    rows.map((c) => c.id),
  );
  return {
    overflow,
    onlyAds,
    start: s.startKey,
    end: s.endKey,
    rows: rows.map((c) => {
      const first = c.leadAttributions[0],
        w = work.get(c.id);
      return {
        id: c.id,
        name: c.name,
        country: c.country || '未知',
        product: choiceText(c.productInterest) || '未填写',
        stage: c.stage,
        need: [choiceText(c.productInterest), c.quantity].filter(Boolean).join(' · '),
        source: first?.adName || first?.platform || first?.source || c.source,
        contacted: !!(c.manualContactAt || c.firstContactAt || c.contactedAt),
        won: !!c.deals.length,
        verified: !!c.demandFields.length,
        work: w ? { ...w, since: w.since?.toISOString() } : undefined,
      };
    }),
  };
}
