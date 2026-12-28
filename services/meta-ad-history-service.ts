import { z } from 'zod';
import { accountDay, adAccountAliases, latestChecks } from '@/lib/ad-account';
import { HttpError, requireAdmin, type Actor } from '@/lib/auth';
import { adDate, adDayCount, shiftAdDate } from '@/lib/ad-dates';
import { db } from '@/lib/db';
import { dayKey } from '@/lib/time';
import { Prisma } from '@prisma/client';
import type { Grain } from './meta-ad-facts-service';
import { accountCoverage } from '@/lib/ad-quality';
import { adsEnv, configuredAdIds, accountPath, normalizeAccountId, syncAds } from './meta-ads-service';
import { adAttempt,metricKey,closedAdDay,readMediaFacts } from './ad-spend-service';
import { buildLedger, reconcileHours } from './ad-hour-reconciliation';
import { META_SYNC_DAYS } from './meta-sync-rows';

const grains = ['AD', 'PLATFORM', 'COUNTRY', 'HOURLY'] as const;
const rangeSchema = z.object({ from: adDate, to: adDate }).strict()
  .refine(r => r.from <= r.to, '开始日期不能晚于结束日期')
  .refine(r => adDayCount(r.from, r.to) <= 366, '每次最多核对 366 天');

export async function adHistoryAccount(requestedId?:string) {
  const { accountId } = adsEnv(requestedId===undefined?undefined:accountPath.parse(requestedId));
  if (!accountId) throw new HttpError(409, '请先配置 Meta 广告账户');
  const account = await db.metaAdAccount.findFirst({
    where: { externalId: { in: [accountId, 'act_' + accountId] } }, orderBy: [{ syncedAt: 'desc' }, { updatedAt: 'desc' }],
    select: { timezone: true, currency: true },
  });
  if (!account?.timezone) throw new HttpError(409, '请先在设置中同步广告账户及其时区');
  try {
    return { accountId, currency: account.currency, timezone: account.timezone, today: dayKey(new Date(), account.timezone) };
  } catch {
    throw new HttpError(409, '广告账户时区无效，请在设置中重新同步');
  }
}

async function historyWindow(input: unknown, user: Actor, requestedId?:string) {
  requireAdmin(user);
  const range = rangeSchema.parse(input);
  const account = await adHistoryAccount(requestedId);
  if (range.to >= account.today) throw new HttpError(400, '仅支持广告账户时区下已结束的自然日');
  return { ...range, ...account };
}

type Count = { metricDate: Date; grain: string; n: bigint };
export async function adHistoryCoverage(input: unknown, user: Actor, requestedId?:string) {
  const request = await historyWindow(input, user, requestedId);
  const { accountId, from, to } = request;
  const aliases = adAccountAliases(accountId);
  const dates = { gte: new Date(from), lte: new Date(to) };
  // Check the same verified AD facts as accounting, and count breakdown
  // identities independently so a missing hourly row is visible and repairable.
  const [media, recordings, counts, hours] = await db.$transaction(async tx => Promise.all([
    readMediaFacts({ adAccountId: accountId, from, to }, tx),
    tx.metaAdCoverage.findMany({
      where: { accountId: { in: aliases }, metricDate: dates, grain: { in: ['PLATFORM', 'COUNTRY', 'HOURLY'] } },
      select: { accountId: true, grain: true, metricDate: true, status: true, rowCount: true, syncedAt: true },
    }),
    tx.$queryRaw<Count[]>`
      SELECT metricDate, grain, COUNT(DISTINCT adId, platform, country) AS n FROM AdDailyMetric
        WHERE accountId IN (${Prisma.join(aliases)}) AND metricDate BETWEEN ${dates.gte} AND ${dates.lte}
        AND grain IN ('PLATFORM','COUNTRY') GROUP BY metricDate, grain
      UNION ALL
      SELECT metricDate, 'HOURLY' AS grain, COUNT(DISTINCT adId, hour) AS n FROM AdHourlyMetric
        WHERE accountId IN (${Prisma.join(aliases)}) AND metricDate BETWEEN ${dates.gte} AND ${dates.lte}
        GROUP BY metricDate`,
    tx.adHourlyMetric.findMany({
      where: { accountId: { in: aliases }, metricDate: dates }, take: 100001,
      select: { accountId:true, metricDate:true, adId:true, hour:true, currency:true, spend:true, syncedAt:true },
    }),
  ]), { timeout: 30_000 });
  if (hours.length > 100000) throw new HttpError(400, '小时明细超过十万条，请缩小核对日期范围');
  const ledger = buildLedger(media.accepted);
  const verifiedHours = reconcileHours(media, ledger, {
    rows: hours, checks: recordings.filter(row => row.grain === 'HOURLY'),
  });
  const actual = new Map(counts.map(r => [metricKey(r.metricDate) + r.grain, Number(r.n)]));
  const byDay = new Map(media.scopedChecks.map(row => [metricKey(row.metricDate) + 'AD', row]));
  for (const grain of grains.slice(1)) {
    for (const row of latestChecks(recordings.filter(r => r.grain === grain)).values()) {
      const key = metricKey(row.metricDate) + grain;
      byDay.set(key, adAttempt(row, request.timezone, request.today, actual.get(key) ?? 0));
    }
  }
  const totals = new Map<string, Map<string, Prisma.Decimal>>();
  for (const fact of media.facts) {
    const amounts = totals.get(fact.date) ?? new Map<string, Prisma.Decimal>();
    amounts.set(fact.currency, (amounts.get(fact.currency) ?? new Prisma.Decimal(0)).plus(fact.amount));
    totals.set(fact.date, amounts);
  }
  const days = Array.from({ length: adDayCount(from, to) }, (_, i) => {
    const date = shiftAdDate(from, i);
    const key = accountDay(accountId, new Date(date));
    const results = grains.map(grain => {
      const row = byDay.get(date + grain);
      const status = row?.status === 'COMPLETE' ? 'OK' : row?.status ?? 'UNKNOWN';
      const unbalanced = grain === 'HOURLY' && status === 'OK' && media.verifiedDays.has(key) &&
        !!ledger.get(key)?.total.gt(0) && !verifiedHours.has(key);
      return { grain, status: unbalanced ? 'PARTIAL' : status, rowCount: row?.rowCount ?? null,
        syncedAt: row?.syncedAt.toISOString() ?? null, unbalanced };
    });
    const old = media.retainedAt.get(key);
    const amounts = totals.get(date);
    const spend = amounts ? [...amounts].map(([currency, value]) => ({ currency, amount: value.toFixed(2) })) :
      (old || results[0].status === 'OK') && request.currency ? [{ currency: request.currency, amount: '0.00' }] : [];
    return { date, complete: results.every(g => g.status === 'OK'), results, spend, retainedAt: old?.toISOString() ?? null };
  });
  return { ...request, days, incompleteDays: days.filter(d => !d.complete).length };
}
export type AdHistoryCoverage = Awaited<ReturnType<typeof adHistoryCoverage>>;

/** A repair never rewrites a successful breakdown. Coalesce adjacent days
 * only when all of their missing dimensions match. */
export function nextAdRepair(days: { date: string; results: { grain: Grain; status: string }[] }[]) {
  const missing = days.map(d => ({ date: d.date, grains: d.results.filter(r => r.status !== 'OK').map(r => r.grain) }))
    .filter(d => d.grains.length);
  if (!missing.length) return null;
  const first = missing[0];
  let count = 1;
  while (count < missing.length && count < META_SYNC_DAYS &&
    missing[count].date === shiftAdDate(first.date, count) &&
    first.grains.join(',') === missing[count].grains.join(',')) count++;
  return { from: first.date, to: missing[count - 1].date, next: missing[count]?.date ?? null, grains: first.grains };
}

const syncRequest = z.object({ from: adDate, to: adDate, onlyGaps: z.boolean().optional() }).strict();
export async function syncAdHistory(input: unknown, user: Actor, requestedId?:string) {
  requireAdmin(user);
  const { onlyGaps, ...range } = syncRequest.parse(input);
  const request = await historyWindow(range, user, requestedId);
  const { accountId, timezone } = request;
  if (!adsEnv(accountId).token) throw new HttpError(409, '该账户没有独立广告读取授权，不能使用其他账户的凭证');
  const repair = onlyGaps ? nextAdRepair((await adHistoryCoverage(range, user, accountId)).days) : null;
  if (onlyGaps && !repair) throw new HttpError(409,'所选账户日期已完整，无需补拉');
  const from = repair?.from ?? range.from;
  const to = repair?.to ?? (adDayCount(from, range.to) > META_SYNC_DAYS ? shiftAdDate(from, META_SYNC_DAYS - 1) : range.to);
  const next = repair ? repair.next : to < range.to ? shiftAdDate(to, 1) : null;
  const result = await syncAds({ from, to }, accountId, { from, to: range.to, next, timezone, currency: request.currency }, repair?.grains);
  const data = {
    accountId, timezone, from, to, status: result.status, runId: result.runId,
    nextFrom: result.ok ? next : null, retryFrom: result.ok ? null : from,
    grains: repair?.grains ?? grains,
  };
  return result.ok ? { success: true, data } : { success: false, data, error: result.error || '广告历史同步未完成' };
}

/** 本机配置和账户核对记录。绝不随页面请求访问 Graph；从未验证的凭据只显示「待核验」。 */
export async function advertisingAccounts(user:Actor, now=new Date()) {
  requireAdmin(user);
  const [stored,checkpoints,owners]=await Promise.all([
    db.metaAdAccount.findMany({orderBy:[{syncedAt:'asc'},{updatedAt:'asc'}]}),
    db.adSyncCheckpoint.findMany({select:{accountId:true,status:true,lastRunId:true,lastSuccessAt:true,nextFrom:true,requestedTo:true,error:true,leaseUntil:true}}),
    db.adDimension.findMany({distinct:['accountId'],select:{accountId:true}}),
  ]);
  const keys=configuredAdIds();
  const accountMap=new Map(stored.map(row=>[normalizeAccountId(row.externalId),row]));
  const checkpointMap=new Map(checkpoints.map(row=>[row.accountId,row]));
  const since = new Date(shiftAdDate(metricKey(now), -31));
  const [checks,retained,hourly,counts]=await Promise.all([
    db.metaAdCoverage.findMany({
      where:{grain:'AD'},select:{accountId:true,metricDate:true,syncedAt:true,status:true,rowCount:true},
    }),
    db.adVerifiedDay.findMany({select:{accountId:true,metricDate:true,syncedAt:true}}),
    db.metaAdCoverage.findMany({ where: { grain: 'HOURLY', metricDate: { gte: since } },
      select:{accountId:true,metricDate:true,syncedAt:true,status:true,rowCount:true} }),
    db.$queryRaw<(Count & {canonical: string})[]>`
      SELECT IF(accountId REGEXP '^act_[0-9]+$', SUBSTRING(accountId,5), accountId) AS canonical,
        metricDate, 'AD' AS grain, COUNT(DISTINCT adId,currency) AS n FROM AdDailyMetric
        WHERE metricDate >= ${since} AND grain='AD' AND platform='ALL' AND country='ALL'
        GROUP BY canonical,metricDate
      UNION ALL
      SELECT IF(accountId REGEXP '^act_[0-9]+$', SUBSTRING(accountId,5), accountId) AS canonical,
        metricDate, 'HOURLY', COUNT(DISTINCT adId,hour) AS n FROM AdHourlyMetric
        WHERE metricDate >= ${since} GROUP BY canonical,metricDate`,
  ]);
  const actual = new Map(counts.map(r => [accountDay(r.canonical, r.metricDate) + r.grain, Number(r.n)]));
  const ids = [...new Set([...keys,...accountMap.keys(),...owners.map(row=>normalizeAccountId(row.accountId)),
    ...checks.map(row=>normalizeAccountId(row.accountId))])];
  const byAccount=new Map<string,typeof checks>();
  const retainedByAccount=new Map<string,typeof retained>();
  for(const check of latestChecks(checks).values()){
    const accountId=normalizeAccountId(check.accountId);
    const list=byAccount.get(accountId)??[];
    list.push({...check,accountId});byAccount.set(accountId,list);
  }
  for(const row of retained){
    const accountId=normalizeAccountId(row.accountId);
    const list=retainedByAccount.get(accountId)??[];
    list.push(row);retainedByAccount.set(accountId,list);
  }
  return ids.map(accountId=>{
    const a=accountMap.get(accountId),cp=checkpointMap.get(accountId);
    const configured=!!adsEnv(accountId).token;
    let today='';
    if(a?.timezone)try{today=dayKey(now,a.timezone);}catch{today='';}
    const bound=today||closedAdDay(undefined,now);
    const inspect = (row: typeof checks[number], grain: string) => adAttempt(row, a?.timezone, bound,
      row.metricDate >= since ? actual.get(accountDay(accountId,row.metricDate) + grain) ?? 0 : undefined);
    const history=(byAccount.get(accountId)??[]).map(row=>inspect(row,'AD'));
    const hourlyHistory=hourly.filter(row=>normalizeAccountId(row.accountId)===accountId).map(row=>inspect(row,'HOURLY'));
    const hourlyCoverage=today?accountCoverage([accountId],hourlyHistory,shiftAdDate(today,-30),30)[0]:null;
    const coverage=today?accountCoverage([accountId],history,shiftAdDate(today,-30),30)[0]:null;
    const attempts=new Map(history.map(row=>[metricKey(row.metricDate),row]));
    const prior=(retainedByAccount.get(accountId)||[]).filter(row=>{
      const current=attempts.get(metricKey(row.metricDate));
      return current&&['FAILED','PARTIAL'].includes(current.status)&&row.syncedAt<=current.syncedAt
        &&metricKey(row.metricDate)<closedAdDay(a?.timezone,row.syncedAt);
    });
    const trusted=[...history.filter(v=>v.status==='COMPLETE'||v.status==='OK'),...prior];
    const lastSuccess=trusted.map(v=>v.syncedAt).sort((a,b)=>+b-+a)[0];
    const trustedThrough=trusted.map(v=>metricKey(v.metricDate)).sort().at(-1);
    const failed=history.filter(row=>['FAILED','PARTIAL'].includes(row.status)).sort((a,b)=>+b.syncedAt-+a.syncedAt)[0];
    const expiredLease=cp?.status==='RUNNING'&&cp.leaseUntil&&cp.leaseUntil<now;
    const listed=keys.includes(accountId);
    const throttled=cp?.status==='THROTTLED'&&cp.leaseUntil&&cp.leaseUntil>now;
    const recoverAt=throttled?cp.leaseUntil?.toISOString():null;
    return {accountId,listed,hourlyCoverage,recoverAt,name:a?.name||'',currency:a?.currency||'',timezone:a?.timezone||'',today,configured,
      authorizedAt:a?.syncedAt?.toISOString()??null,accountStatus:a?.status??null,
      lastSuccessAt:lastSuccess?.toISOString()??null,trustedThrough:trustedThrough??null,coverage,
      failureAt:failed?.syncedAt.toISOString()??null,failureDay:failed?metricKey(failed.metricDate):null,
      state:!listed?'未加入同步':!configured?'未配置凭据':expiredLease?'已中断':cp?.status==='RUNNING'?'同步中':
        throttled?'平台限流':cp?.status==='THROTTLED'?'限流后待重试':
        cp?.status==='FAILED'||cp?.status==='PARTIAL'?cp.error||'需重试':!a?.syncedAt?'待核验':!today?'需核对时区':
        !lastSuccess?'已核实账户，未核实消耗':coverage?.gaps.length?'日消耗待补齐':'日消耗已核实',
      resumeFrom:cp?.nextFrom?.toISOString().slice(0,10)||'',resumeTo:cp?.requestedTo?.toISOString().slice(0,10)||'',
    };
  });
}
export type AdvertisingAccounts=Awaited<ReturnType<typeof advertisingAccounts>>;
