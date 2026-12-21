import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { adDayCount, shiftAdDate } from '@/lib/ad-dates';
import {
  dailyFields, defaultMetaRange, leadCountFromActions, META_AD_ATTRIBUTION, metaInsightParams,
  metricDay, readMetaRows, summarizeMetaRows, syncMetaRows, type MetaSyncRange,
} from './meta-sync-rows';

const adId = z.string().min(1).max(191);
const adSchema = z.object({
  id: adId, name: z.string(), adset_id: adId, campaign_id: adId,
  adset: z.object({ name: z.string().default('') }).optional(),
  campaign: z.object({ name: z.string().default('') }).optional(),
  creative: z.object({ id: adId, name: z.string().optional() }).optional(),
});
const breakdowns = {
  AD: '', PLATFORM: 'publisher_platform', COUNTRY: 'country', HOURLY: 'hourly_stats_aggregated_by_advertiser_time_zone',
} as const;
type Grain = keyof typeof breakdowns;
type Batch = { accountId: string; runId: string; range: MetaSyncRange; params: ReturnType<typeof metaInsightParams> };
class DuplicateMetricError extends Error {}

const amounts = (limit: number) => z.array(z.object({
  action_type: z.string().min(1),
  value: z.string().regex(/^\d+(?:\.\d+)?$/).refine(v => Number(v) < limit),
})).nullish();

const adMetric = dailyFields.extend({
  ad_id: adId, date_stop: metricDay.optional(),
  publisher_platform: z.string().min(1).max(24).optional(),
  country: z.string().min(1).max(16).optional(),
  hourly_stats_aggregated_by_advertiser_time_zone: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d/).optional(),
  action_values: amounts(1e16),
  purchase_roas: amounts(1e14),
});
type AdMetric = z.infer<typeof adMetric>;

/** Prefer Meta's cross-channel total. Never add a purchase to its pixel or app aliases. */
function purchaseMetric(values: AdMetric['action_values']) {
  for (const type of ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase', 'onsite_conversion.purchase', 'app_custom_event.fb_mobile_purchase']) {
    const metric = values?.find(action => action.action_type === type);
    if (metric) return new Prisma.Decimal(metric.value);
  }
  return null;
}

// Bind every Graph value. Bulk upserts preserve IDs, and avoid a round trip for every hourly ad.
async function upsertMetrics(tx: Prisma.TransactionClient, accountId: string, grain: Grain, rows: AdMetric[], syncedAt: Date, purchases: boolean) {
  const commonUpdate = Prisma.sql`currency = VALUES(currency), spend = VALUES(spend), impressions = VALUES(impressions),
    clicks = VALUES(clicks), leads = VALUES(leads), syncedAt = VALUES(syncedAt)`;
  const purchaseUpdate = purchases ? Prisma.sql`, metaPurchases = VALUES(metaPurchases), metaPurchaseValue = VALUES(metaPurchaseValue),
    metaPurchaseRoas = VALUES(metaPurchaseRoas), metaAttribution = VALUES(metaAttribution)` : Prisma.empty;
  for (let i = 0; i < rows.length; i += 500) {
    const values = rows.slice(i, i + 500).map(row => {
      const common = Prisma.sql`UUID(), ${accountId}, ${row.ad_id}, ${row.date_start}, ${row.account_currency}, ${row.spend},
        ${row.impressions}, ${row.clicks}, ${leadCountFromActions(row.actions)}, ${syncedAt}`;
      if (grain === 'HOURLY') {
        const hour = Number(row.hourly_stats_aggregated_by_advertiser_time_zone!.slice(0, 2));
        return Prisma.sql`(${common}, ${hour})`;
      }
      const reported = purchases ? Prisma.sql`${purchaseMetric(row.actions)}, ${purchaseMetric(row.action_values)},
        ${purchaseMetric(row.purchase_roas)}, ${META_AD_ATTRIBUTION}` : Prisma.sql`NULL, NULL, NULL, NULL`;
      return Prisma.sql`(${common}, ${grain}, ${row.publisher_platform || 'ALL'}, ${row.country || 'ALL'}, ${row.reach ?? null}, ${reported})`;
    });
    if (grain === 'HOURLY') {
      await tx.$executeRaw`INSERT INTO AdHourlyMetric
        (id, accountId, adId, metricDate, currency, spend, impressions, clicks, leads, syncedAt, hour)
        VALUES ${Prisma.join(values)} ON DUPLICATE KEY UPDATE ${commonUpdate}`;
    } else {
      await tx.$executeRaw`INSERT INTO AdDailyMetric
        (id, accountId, adId, metricDate, currency, spend, impressions, clicks, leads, syncedAt, grain, platform, country, reach,
         metaPurchases, metaPurchaseValue, metaPurchaseRoas, metaAttribution)
        VALUES ${Prisma.join(values)} ON DUPLICATE KEY UPDATE ${commonUpdate}, reach = VALUES(reach) ${purchaseUpdate}`;
    }
  }
}

/** Keep historical rows on incomplete responses. A previously known ad missing from a day makes that day partial. */
async function saveBatch(batch: Batch, grain: Grain, rows: AdMetric[], status: 'OK' | 'PARTIAL' | 'FAILED') {
  const { accountId, runId, range: { from, to } } = batch;
  const scope = { accountId, metricDate: { gte: new Date(from), lte: new Date(to) } };
  const syncedAt = new Date();
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  for (const row of rows) {
    const key = JSON.stringify([row.date_start, row.ad_id, row.publisher_platform, row.country, row.hourly_stats_aggregated_by_advertiser_time_zone?.slice(0, 2)]);
    if (seen.has(key)) throw new DuplicateMetricError('Meta 返回重复统计行，未覆盖原始数据');
    seen.add(key);
    counts.set(row.date_start, (counts.get(row.date_start) ?? 0) + 1);
  }
  return db.$transaction(async tx => {
    const partial = new Set<string>();
    if (status !== 'FAILED') {
      await upsertMetrics(tx, accountId, grain, rows, syncedAt, grain === 'AD' && status === 'OK');
      const stored = grain === 'HOURLY'
        ? await tx.adHourlyMetric.groupBy({ by: ['metricDate'], where: scope, _count: { _all: true } })
        : await tx.adDailyMetric.groupBy({ by: ['metricDate'], where: { ...scope, grain }, _count: { _all: true } });
      for (const day of stored) {
        const date = day.metricDate.toISOString().slice(0, 10);
        if (day._count._all !== (counts.get(date) ?? 0)) partial.add(date);
      }
    }
    const coverage = Array.from({ length: adDayCount(from, to) }, (_, index) => {
      const date = shiftAdDate(from, index);
      const state = partial.has(date) ? 'PARTIAL' : status;
      return Prisma.sql`(UUID(), ${accountId}, ${date}, ${grain}, ${state}, ${counts.get(date) ?? 0}, ${runId}, ${syncedAt})`;
    });
    await tx.$executeRaw`INSERT INTO MetaAdCoverage (id, accountId, metricDate, grain, status, rowCount, runId, syncedAt)
      VALUES ${Prisma.join(coverage)} ON DUPLICATE KEY UPDATE status = VALUES(status), rowCount = VALUES(rowCount),
      runId = VALUES(runId), syncedAt = VALUES(syncedAt)`;
    return [...partial];
  }, { timeout: 60000 });
}

async function syncBreakdown(batch: Batch, grain: Grain, token: string) {
  const { accountId, range } = batch;
  const breakdown = breakdowns[grain];
  const schema = adMetric.refine(row =>
    row.date_start >= range.from && row.date_start <= range.to && (!row.date_stop || row.date_stop === row.date_start)
    && !!row.publisher_platform === (grain === 'PLATFORM') && !!row.country === (grain === 'COUNTRY')
    && !!row.hourly_stats_aggregated_by_advertiser_time_zone === (grain === 'HOURLY')
  );
  const base = 'ad_id,date_start,account_currency,spend,impressions,clicks,actions' + (grain === 'HOURLY' ? '' : ',reach');
  const read = (purchases: boolean) => readMetaRows(grain, `act_${accountId}/insights`, token, {
    level: 'ad', ...batch.params, fields: base + (purchases ? ',action_values,purchase_roas' : ''),
    ...(breakdown ? { breakdowns: breakdown } : {}),
  }, schema);

  let error = '', failed = 1;
  try {
    let result = await read(grain === 'AD');
    // A field/permission error may only affect purchase reporting. Do not retry a token, network or paging failure.
    if (!result.ok && grain === 'AD' && (
      /GRAPH_ERROR HTTP 4\d\d code (?:100|10|2\d\d)\b/.test(result.error)
      || /^(?:action_values|purchase_roas)\b/.test(result.field ?? '')
    )) {
      error = `AD: 购买指标不可用，已重试基础指标（${result.error}）`;
      result = await read(false);
    }
    if (result.ok) {
      const partial = await saveBatch(batch, grain, result.rows, error ? 'PARTIAL' : 'OK');
      const warnings = error ? [error] : [];
      if (partial.length) warnings.push(`${grain}: ${partial.join('、')} 返回行数与存量不一致，已保留历史数据`);
      return { grain, succeeded: result.rows.length, failed: warnings.length, error: warnings.join('；') };
    }
    error = [error, result.error].filter(Boolean).join('；');
    failed = result.failed;
  } catch (cause) {
    error = `${grain}: ${cause instanceof DuplicateMetricError ? cause.message : '指标或覆盖记录写入失败'}`;
  }
  try { await saveBatch(batch, grain, [], 'FAILED'); }
  catch { error += '；无法记录同步失败日期'; }
  return { grain, succeeded: 0, failed, error };
}

/** Each breakdown is a separate Graph query. Never mix its counts with another grain. */
export async function syncAdFacts(token: string, accountId: string, range?: MetaSyncRange) {
  const account = `act_${accountId}`;
  const requestedRange = range ?? defaultMetaRange((await db.metaAdAccount.findFirst({
    where: { externalId: { in: [account, accountId] } }, select: { timezone: true }, orderBy: { syncedAt: 'desc' },
  }))?.timezone ?? '');
  const params = metaInsightParams(requestedRange);
  const run = await db.syncJob.create({ data: { provider: 'META', jobType: 'AD_FACTS', status: 'RUNNING' } });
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
  } catch {
    results.push({ grain: 'DIRECTORY', succeeded: 0, failed: 1, error: 'DIRECTORY: 广告目录同步失败' });
  }
  const batch = { accountId, runId: run.id, range: requestedRange, params };
  for (const grain of Object.keys(breakdowns) as Grain[]) results.push(await syncBreakdown(batch, grain, token));
  const { status, errors } = summarizeMetaRows(results);
  const succeeded = results.reduce((n, r) => n + (r.grain === 'DIRECTORY' ? 0 : r.succeeded), 0);
  const failed = results.reduce((n, r) => n + r.failed, 0);
  await db.syncJob.update({ where: { id: run.id }, data: { status, completedAt: new Date(), processed: succeeded + failed,
    succeeded, failed, error: errors.join('；').slice(0, 2000), detail: { requestedRange, results } } });
  return { runId: run.id, requestedRange, status, succeeded, failed, errors, results };
}
