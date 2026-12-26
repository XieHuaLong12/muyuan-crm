import { z } from 'zod';
import { adAccountAliases, latestChecks } from '@/lib/ad-account';
import { HttpError, requireAdmin, type Actor } from '@/lib/auth';
import { adDate, adDayCount, shiftAdDate } from '@/lib/ad-dates';
import { db } from '@/lib/db';
import { dayKey } from '@/lib/time';
import { randomUUID } from 'node:crypto';
import { accountCoverage } from '@/lib/ad-quality';
import { adsEnv, configuredAdIds, accountPath, normalizeAccountId, syncAds } from './meta-ads-service';
import { adAttempt,metricKey,closedAdDay } from './ad-spend-service';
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
    select: { timezone: true },
  });
  if (!account?.timezone) throw new HttpError(409, '请先在设置中同步广告账户及其时区');
  try {
    return { accountId, timezone: account.timezone, today: dayKey(new Date(), account.timezone) };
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

export async function adHistoryCoverage(input: unknown, user: Actor, requestedId?:string) {
  const request = await historyWindow(input, user, requestedId);
  const { accountId, from, to } = request;
  const recordings = await db.metaAdCoverage.findMany({
    where: { accountId: { in: adAccountAliases(accountId) }, metricDate: { gte: new Date(from), lte: new Date(to) }, grain: { in: [...grains] } },
    select: { accountId: true, grain: true, metricDate: true, status: true, rowCount: true, syncedAt: true },
  });
  const byDay = new Map(grains.flatMap(grain =>
    [...latestChecks(recordings.filter(r => r.grain === grain)).values()]
      .map(row => [metricKey(row.metricDate) + grain, adAttempt(row,request.timezone,request.today)] as const)));
  const days = Array.from({ length: adDayCount(from, to) }, (_, i) => {
    const date = shiftAdDate(from, i);
    const results = grains.map(grain => {
      const row = byDay.get(date + grain);
      return { grain, status: row?.status === 'COMPLETE' ? 'OK' : row?.status ?? 'UNKNOWN', rowCount: row?.rowCount ?? null, syncedAt: row?.syncedAt.toISOString() ?? null };
    });
    return { date, complete: results.every(g => g.status === 'OK'), results };
  });
  return { ...request, days, incompleteDays: days.filter(d => !d.complete).length };
}
export type AdHistoryCoverage = Awaited<ReturnType<typeof adHistoryCoverage>>;

// A request completes one bounded slice. The caller resumes at nextFrom and can retry a failed slice independently.
export async function syncAdHistory(input: unknown, user: Actor, requestedId?:string) {
  const { from, to, accountId, timezone } = await historyWindow(input, user, requestedId);
  const last = adDayCount(from, to) > META_SYNC_DAYS ? shiftAdDate(from, META_SYNC_DAYS - 1) : to;
  if(!adsEnv(accountId).token)throw new HttpError(409,'该账户没有独立广告读取授权，不能使用其他账户的凭证');
  const now=new Date();
  const leaseId=randomUUID();
  await db.$transaction(async tx=>{
    await tx.adSyncCheckpoint.upsert({where:{accountId},create:{accountId,status:'NEW'},update:{}});
    const lease=await tx.adSyncCheckpoint.updateMany({where:{accountId,OR:[{leaseUntil:null},{leaseUntil:{lt:now}}]},
      data:{status:'RUNNING',leaseId,leaseUntil:new Date(+now+30*60_000),requestedFrom:new Date(from),requestedTo:new Date(to),nextFrom:new Date(from)}});
    if(lease.count!==1)throw new HttpError(409,'此账户已有补拉任务，请完成后再核对');
  });
  const result = await syncAds({ from, to: last },accountId).catch(async cause=>{
    await db.adSyncCheckpoint.updateMany({where:{accountId,leaseId},data:{status:'FAILED',leaseId:null,leaseUntil:null,error:'同步中断，请从断点复核'}});
    throw cause;
  });
  const data = {
    accountId, timezone, from, to: last, status: result.status, runId: result.runId,
    nextFrom: result.ok && last < to ? shiftAdDate(last, 1) : null,
    retryFrom: result.ok ? null : from,
  };
  await db.adSyncCheckpoint.updateMany({where:{accountId,leaseId},data:{
    status:result.status,lastRunId:result.runId,lastSuccessAt:result.ok?new Date():undefined,
    leaseId:null,leaseUntil:null,nextFrom:data.nextFrom?new Date(data.nextFrom):data.retryFrom?new Date(data.retryFrom):null,
    error:result.ok?null:result.error?.includes('TOKEN_EXPIRED')?'授权已过期，请重新配置凭据':'本批同步未全部完成，请查看各维度覆盖情况',
  }});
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
  const ids=[...new Set([...keys,...stored.map(a=>normalizeAccountId(a.externalId)),...owners.map(row=>normalizeAccountId(row.accountId))])];
  const accountMap=new Map(stored.map(row=>[normalizeAccountId(row.externalId),row]));
  const checkpointMap=new Map(checkpoints.map(row=>[row.accountId,row]));
  const [checks,retained]=await Promise.all([
    db.metaAdCoverage.findMany({
      where:{grain:'AD'},select:{accountId:true,metricDate:true,syncedAt:true,status:true},
    }),
    db.adVerifiedDay.findMany({select:{accountId:true,metricDate:true,syncedAt:true}}),
  ]);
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
    const history=(byAccount.get(accountId)??[]).map(row=>adAttempt(row,a?.timezone,bound));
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
    return {accountId,name:a?.name||'',currency:a?.currency||'',timezone:a?.timezone||'',today,configured,
      authorizedAt:a?.syncedAt?.toISOString()??null,accountStatus:a?.status??null,
      lastSuccessAt:lastSuccess?.toISOString()??null,trustedThrough:trustedThrough??null,coverage,
      failureAt:failed?.syncedAt.toISOString()??null,failureDay:failed?metricKey(failed.metricDate):null,
      state:!configured?'未配置凭据':!a?.syncedAt?'待核验':!today?'需核对时区':expiredLease?'已中断':cp?.status==='RUNNING'?'补拉中':
        cp?.status==='FAILED'||cp?.status==='PARTIAL'?cp.error||'需重试':lastSuccess?'已核实过消耗':'已核实账户，未核实消耗',
      resumeFrom:cp?.nextFrom?.toISOString().slice(0,10)||'',resumeTo:cp?.requestedTo?.toISOString().slice(0,10)||'',
    };
  });
}
export type AdvertisingAccounts=Awaited<ReturnType<typeof advertisingAccounts>>;
