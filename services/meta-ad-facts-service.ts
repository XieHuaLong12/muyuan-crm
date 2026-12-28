import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { adAccountAliases,adAccountKey,latestChecks } from '@/lib/ad-account';
import { closedAdDay,metricKey } from './ad-spend-service';
import { adDayCount, shiftAdDate } from '@/lib/ad-dates';
import {
  accountRow, type AdReadScope, dailyFields, defaultMetaRange, leadCountFromActions, META_AD_ATTRIBUTION, metaInsightParams,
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
export type Grain = keyof typeof breakdowns;
type Batch = { scope?: AdReadScope; accountId: string; runId: string; range: MetaSyncRange; params: ReturnType<typeof metaInsightParams> };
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

type SavedRow={accountId:string;metricDate:Date;adId:string;currency:string;spend:Prisma.Decimal;
  impressions:number;clicks:number;leads:number;syncedAt:Date};
async function retainVerifiedDay(tx:Prisma.TransactionClient,accountId:string,dates:Date[],old:SavedRow[]){
  if(!dates.length)return;
  const aliases=adAccountAliases(accountId);
  const [checks,account]=await Promise.all([
    tx.metaAdCoverage.findMany({where:{accountId:{in:aliases},grain:'AD',metricDate:{in:dates}}}),
    tx.metaAdAccount.findFirst({where:{externalId:{in:aliases}},orderBy:{syncedAt:'desc'},select:{timezone:true}}),
  ]);
  const byDay=new Map<string,Map<string,SavedRow>>();
  for(const row of old){
    const date=metricKey(row.metricDate);
    if(!byDay.has(date))byDay.set(date,new Map());
    const group=byDay.get(date)!;
    const id=JSON.stringify([row.adId,row.currency]);
    const previous=group.get(id);
    if(!previous||previous.syncedAt<row.syncedAt||
      (+previous.syncedAt===+row.syncedAt&&row.accountId===accountId))group.set(id,row);
  }
  for(const check of latestChecks(checks).values()){
    const date=metricKey(check.metricDate);
    if(!['COMPLETE','OK'].includes(check.status)||date>=closedAdDay(account?.timezone,check.syncedAt))continue;
    const rows=[...(byDay.get(date)?.values()||[])];
    if(rows.length!==check.rowCount)continue;
    const facts=rows.map(r=>({adId:r.adId,currency:r.currency,spend:r.spend.toFixed(2),
      impressions:r.impressions,clicks:r.clicks,leads:r.leads}));
    const values={rowCount:check.rowCount,facts,syncedAt:check.syncedAt,runId:check.runId};
    const identity={accountId:adAccountKey(accountId),metricDate:check.metricDate};
    await tx.adVerifiedDay.upsert({where:{accountId_metricDate:identity},create:{...identity,...values},update:values});
  }
}

/** Compare each identity before updating any row on that day. A short page or a substitute
 * set of ad IDs cannot silently overwrite a complete previous observation. */
async function saveBatch(batch: Batch, grain: Grain, rows: AdMetric[], status: 'OK' | 'PARTIAL' | 'FAILED') {
  const { accountId, runId, range: { from, to } } = batch;
  const scope = { accountId:{in:adAccountAliases(accountId)}, metricDate: { gte: new Date(from), lte: new Date(to) } };
  const syncedAt = new Date();
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  const identify=(date:string,adId:string,platform?:string,country?:string,hour?:number)=>
    JSON.stringify([date,adId,platform||'ALL',country||'ALL',hour??null]);
  for (const row of rows) {
    const key=identify(row.date_start,row.ad_id,row.publisher_platform,row.country,
      grain==='HOURLY'?Number(row.hourly_stats_aggregated_by_advertiser_time_zone!.slice(0,2)):undefined);
    if (seen.has(key)) throw new DuplicateMetricError('Meta 返回重复统计行，未覆盖原始数据');
    seen.add(key);
    counts.set(row.date_start, (counts.get(row.date_start) ?? 0) + 1);
  }
  return db.$transaction(async tx => {
    const partial = new Set<string>();
    const existing=grain==='HOURLY'?[]:await tx.adDailyMetric.findMany({where:{...scope,grain},
      select:{accountId:true,metricDate:true,adId:true,platform:true,country:true,currency:true,
        spend:true,impressions:true,clicks:true,leads:true,syncedAt:true}});
    if(status!=='FAILED'){
      for(const item of existing){
        const day=metricKey(item.metricDate);
        if(!seen.has(identify(day,item.adId,item.platform,item.country)))partial.add(day);
      }
      if(grain==='HOURLY'){
        const hourly=await tx.adHourlyMetric.findMany({where:scope,select:{metricDate:true,adId:true,hour:true}});
        for(const item of hourly){
          const day=metricKey(item.metricDate);
          if(!seen.has(identify(day,item.adId,undefined,undefined,item.hour)))partial.add(day);
        }
      }
    }
    if(grain==='AD'&&(status!=='OK'||partial.size)){
      const dates=Array.from({length:adDayCount(from,to)},(_,i)=>shiftAdDate(from,i))
        .filter(d=>status!=='OK'||partial.has(d)).map(d=>new Date(d));
      await retainVerifiedDay(tx,accountId,dates,existing);
    }
    // The legacy purchase-field fallback updates only returned base metrics. Accounting reads
    // the prior verified snapshot, never this incomplete fallback or the other breakdowns.
    if(status!=='FAILED')await upsertMetrics(tx,accountId,grain,status==='PARTIAL'?rows:rows.filter(r=>!partial.has(r.date_start)),syncedAt,grain==='AD'&&status==='OK');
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
  const schema = adMetric.extend({
    account_id: accountRow(batch.scope),
    account_currency: dailyFields.shape.account_currency.refine(value => !batch.scope || batch.scope.currency === value),
  }).refine(row =>
    row.date_start >= range.from && row.date_start <= range.to && (!row.date_stop || row.date_stop === row.date_start)
    && !!row.publisher_platform === (grain === 'PLATFORM') && !!row.country === (grain === 'COUNTRY')
    && !!row.hourly_stats_aggregated_by_advertiser_time_zone === (grain === 'HOURLY')
  );
  const base = 'account_id,ad_id,date_start,date_stop,account_currency,spend,impressions,clicks,actions' + (grain === 'HOURLY' ? '' : ',reach');
  const read = (purchases: boolean) => readMetaRows(grain, `act_${accountId}/insights`, token, {
    level: 'ad', ...batch.params, fields: base + (purchases ? ',action_values,purchase_roas' : ''),
    ...(breakdown ? { breakdowns: breakdown } : {}),
  }, schema, batch.scope);

  let error = '', failed = 1;
  try {
    let result = await read(grain === 'AD');
    // A field/permission error may only affect purchase reporting. Do not retry a token, network or paging failure.
    if (!result.ok && !batch.scope?.blocked && grain === 'AD' && (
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
export async function syncAdFacts(token: string, accountId: string, range?: MetaSyncRange, scope?: AdReadScope, repair?: Grain[]) {
  const account = `act_${accountId}`;
  const requestedRange = range ?? defaultMetaRange((await db.metaAdAccount.findFirst({
    where: { externalId: { in: [account, accountId] } }, select: { timezone: true }, orderBy: { syncedAt: 'desc' },
  }))?.timezone ?? '');
  const params = metaInsightParams(requestedRange);
  const run = await db.syncJob.create({ data: { provider: 'META', jobType: 'AD_FACTS', status: 'RUNNING' } });
  const results = [];
  if (!repair) try {
    results.push(await syncMetaRows('DIRECTORY', `${account}/ads`, token, {
      fields: 'account_id,id,name,adset_id,campaign_id,adset{name},campaign{name},creative{id,name}',
    }, adSchema.extend({ account_id: accountRow(scope) }), async ad => {
      const data = {
        adName: ad.name, adsetId: ad.adset_id, adsetName: ad.adset?.name || '',
        campaignId: ad.campaign_id, campaignName: ad.campaign?.name || '',
        creativeId: ad.creative?.id, creativeName: ad.creative?.name, syncedAt: new Date(),
      };
      await db.adDimension.upsert({ where: { accountId_adId: { accountId, adId: ad.id } },
        create: { accountId, adId: ad.id, ...data }, update: data });
    }, scope));
  } catch {
    results.push({ grain: 'DIRECTORY', succeeded: 0, failed: 1, error: 'DIRECTORY: 广告目录同步失败' });
  }
  const batch = { scope, accountId, runId: run.id, range: requestedRange, params };
  for (const grain of repair ?? Object.keys(breakdowns) as Grain[]) results.push(await syncBreakdown(batch, grain, token));
  const { status, errors } = summarizeMetaRows(results);
  const succeeded = results.reduce((n, r) => n + (r.grain === 'DIRECTORY' ? 0 : r.succeeded), 0);
  const failed = results.reduce((n, r) => n + r.failed, 0);
  await db.syncJob.update({ where: { id: run.id }, data: { status, completedAt: new Date(), processed: succeeded + failed,
    succeeded, failed, error: errors.join('；').slice(0, 2000), detail: { accountId, requestedRange, results } } });
  return { runId: run.id, requestedRange, status, succeeded, failed, errors, results };
}
