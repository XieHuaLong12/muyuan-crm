import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { dailyFields, insightFields, leadCountFromActions, summarizeMetaRows, syncMetaRows } from './meta-sync-rows';

const adId = z.string().min(1).max(191);
const adSchema = z.object({
  id: adId, name: z.string(), adset_id: adId, campaign_id: adId,
  adset: z.object({ name: z.string().default('') }).optional(),
  campaign: z.object({ name: z.string().default('') }).optional(),
  creative: z.object({ id: adId, name: z.string().optional() }).optional(),
});
const hourlySchema = insightFields.extend({
  ad_id: adId,
  hourly_stats_aggregated_by_advertiser_time_zone: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d/),
});

function metricData(row: z.infer<typeof insightFields>) {
  return {
    currency: row.account_currency, spend: new Prisma.Decimal(row.spend), impressions: Number(row.impressions),
    clicks: Number(row.clicks), leads: leadCountFromActions(row.actions), syncedAt: new Date(),
  };
}

/** Each breakdown is a separate Graph query. Never mix its counts with another grain. */
export async function syncAdFacts(token: string, accountId: string) {
  const run = await db.syncJob.create({ data: { provider: 'META', jobType: 'AD_FACTS', status: 'RUNNING' } });
  const account = `act_${accountId}`;
  const insights = { level: 'ad', date_preset: 'last_30d', time_increment: '1' };
  const results = [];
  try {
    results.push(await syncMetaRows('DIRECTORY', `${account}/ads`, token, {
      fields: 'id,name,adset_id,campaign_id,adset{name},campaign{name},creative{id,name}',
    }, adSchema, async ad => {
      const data = {
        adName: ad.name, adsetId: ad.adset_id, adsetName: ad.adset?.name || '',
        campaignId: ad.campaign_id, campaignName: ad.campaign?.name || '',
        creativeId: ad.creative?.id, creativeName: ad.creative?.name, syncedAt: new Date(),
      };
      await db.adDimension.upsert({ where: { accountId_adId: { accountId, adId: ad.id } },
        create: { accountId, adId: ad.id, ...data }, update: data });
    }));

    for (const [grain, breakdown] of [['AD', ''], ['PLATFORM', 'publisher_platform'], ['COUNTRY', 'country']] as const) {
      const schema = dailyFields.extend({
        ad_id: adId,
        publisher_platform: grain === 'PLATFORM' ? z.string().min(1).max(24) : z.undefined(),
        country: grain === 'COUNTRY' ? z.string().min(1).max(16) : z.undefined(),
      });
      results.push(await syncMetaRows(grain, `${account}/insights`, token, {
        ...insights, fields: 'ad_id,date_start,account_currency,spend,impressions,reach,clicks,actions',
        ...(breakdown ? { breakdowns: breakdown } : {}),
      }, schema, async m => {
        const key = { accountId, adId: m.ad_id, metricDate: new Date(`${m.date_start}T00:00:00Z`), grain,
          platform: m.publisher_platform || 'ALL', country: m.country || 'ALL' };
        const data = { ...metricData(m), reach: m.reach === undefined ? null : Number(m.reach) };
        await db.adDailyMetric.upsert({ where: { accountId_adId_metricDate_grain_platform_country: key },
          create: { ...key, ...data }, update: data });
      }));
    }

    results.push(await syncMetaRows('HOURLY', `${account}/insights`, token, {
      ...insights, fields: 'ad_id,date_start,account_currency,spend,impressions,clicks,actions',
      breakdowns: 'hourly_stats_aggregated_by_advertiser_time_zone',
    }, hourlySchema, async m => {
      const key = { accountId, adId: m.ad_id, metricDate: new Date(`${m.date_start}T00:00:00Z`),
        hour: Number(m.hourly_stats_aggregated_by_advertiser_time_zone.slice(0, 2)) };
      const data = metricData(m);
      await db.adHourlyMetric.upsert({ where: { accountId_adId_metricDate_hour: key }, create: { ...key, ...data }, update: data });
    }));
  } catch {
    results.push({ grain: 'AD_FACTS', succeeded: 0, failed: 1, error: 'AD_FACTS_FAILED' });
  }
  const { status, errors } = summarizeMetaRows(results);
  const succeeded = results.reduce((n, r) => n + (r.grain === 'DIRECTORY' ? 0 : r.succeeded), 0);
  const failed = results.reduce((n, r) => n + r.failed, 0);
  await db.syncJob.update({ where: { id: run.id }, data: { status, completedAt: new Date(), processed: succeeded + failed,
    succeeded, failed, error: errors.join('；').slice(0, 2000), detail: { results } } });
  return { runId: run.id, status, succeeded, failed, errors, results };
}
