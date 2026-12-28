import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { HttpError, requireAdmin, type Actor } from '@/lib/auth';
import { graphGet } from '@/lib/meta-graph';
import {
  accountRow, type AdReadScope, defaultMetaRange, insightFields, metricDay, leadCountFromActions, metaInsightParams,
  summarizeMetaRows, syncMetaRows, type MetaSyncRange,
} from './meta-sync-rows';
import { withAdLease, type HistoryCursor } from './meta-ad-lease';
import { syncAdFacts, type Grain } from './meta-ad-facts-service';

export { leadCountFromActions };

/**
 * Meta Marketing API 广告数据同步
 *
 * 数据线（与 Lead Ads webhook 那条线独立）：
 *   System User Token（ads_read）
 *     → GET /act_{id}/campaigns     广告系列目录
 *     → GET /act_{id}/insights      指定账户日期按天统计花费/展示/点击/线索
 *     → 写入 CRM 现有表 LeadSource / Campaign / MarketingMetric
 *
 * 写入现有三张表后，Growth Center 的「广告表现」与「渠道分析」无需改前端
 * 即展示真实数据（campaign 的 externalId 存 Meta campaign_id 作为幂等键）。
 *
 * token 生命周期：System User Token 长期有效，但仍建议在 Settings 页
 * 手动触发同步时留意失败信息；任何 Graph API 错误都会落到 MetaSyncRun.error。
 */

/** act_123456 或裸数字都可，统一成裸数字（路径拼 /act_{id}）。 */
export function normalizeAccountId(raw: string) {
  return raw.trim().replace(/^act_/i, '');
}

// ── 结构与纯函数（供测试直接调用） ────────────────────────────

const insightSchema = insightFields.extend({
  campaign_id: z.string().min(1).max(191),
  campaign_name: z.string().default(''),
  date_stop: metricDay,
  ctr: z.string().default('0'),
});

export type InsightRow = z.infer<typeof insightSchema>;

export type MetricRow = {
  campaignId: string;
  campaignName: string;
  metricDate: Date;
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  currency: string;
};

/** insights 行 → MarketingMetric 行。metricDate 取 Meta 的 date_start（账户时区的自然日）。 */
const metricSchema = (range?: MetaSyncRange, scope?: AdReadScope) => insightSchema.extend({
  account_id: accountRow(scope),
  account_currency: insightFields.shape.account_currency.refine(value => !scope || scope.currency === value),
}).refine(row =>
  row.date_start === row.date_stop && (!range || row.date_start >= range.from && row.date_start <= range.to)
).transform((row): MetricRow => ({
  campaignId: row.campaign_id,
  campaignName: row.campaign_name,
  metricDate: new Date(`${row.date_start}T00:00:00.000Z`),
  spend: Number(row.spend),
  impressions: Number(row.impressions),
  clicks: Number(row.clicks),
  leads: leadCountFromActions(row.actions),
  currency: row.account_currency,
}));

export function metricRowsFromInsights(rows: unknown[]): MetricRow[] {
  const schema = metricSchema();
  return rows.flatMap(raw => {
    const parsed = schema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
}

const accountSchema = z.object({
  id: z.string().min(1), name: z.string(), currency: insightFields.shape.account_currency, timezone_name: z.string().trim().default(''),
  account_status: z.number().int().default(0), disable_reason: z.number().int().default(0),
});

const campaignSchema = z.object({
  id: z.string().min(1).max(191),
  name: z.string(),
  status: z.string().default(''),
  effective_status: z.string().optional(),
  objective: z.string().optional(),
});

// ── 同步执行记录 ──────────────────────────────────────────────

/** Persist partial runs too. A resolved promise does not guarantee that every Graph query succeeded. */
export async function withSyncRun<T extends { ok: boolean; status?: 'OK' | 'PARTIAL' | 'FAILED'; error?: string }>(
  kind: 'ADS' | 'FORMS' | 'ALL', fn: () => Promise<T>,
) {
  const run = await db.metaSyncRun.create({ data: { kind, status: 'RUNNING', error: '' } });
  try {
    const result = await fn();
    const status = result.ok ? 'OK' : result.status === 'PARTIAL' ? 'PARTIAL' : 'FAILED';
    const error = (result.error ?? '').slice(0, 2000);
    await db.metaSyncRun.update({ where: { id: run.id }, data: {
      status, error, detail: result as Prisma.InputJsonValue, finishedAt: new Date(),
    } });
    return { ...result, status, runId: run.id };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 2000) : 'Meta 同步失败';
    await db.metaSyncRun.update({ where: { id: run.id }, data: {
      status: 'FAILED', error: message, finishedAt: new Date(),
    } });
    return { ok: false as const, status: 'FAILED' as const, error: message, runId: run.id };
  }
}

// ── 同步主体 ──────────────────────────────────────────────────

// 旧单账户凭据不能回退给第二个账户。额外账户在服务器显式登记，只允许数字 ID。
function adConfiguration() {
  const legacy = normalizeAccountId(process.env.META_AD_ACCOUNT_ID || '');
  const extra = (process.env.META_AD_ACCOUNTS || '').split(',').map(normalizeAccountId).filter(Boolean);
  const ids = extra.filter(v => /^\d{1,40}$/.test(v));
  const invalid: string[] = [];
  if (ids.length !== extra.length) invalid.push('META_AD_ACCOUNTS');
  if (legacy && /^[a-zA-Z0-9_-]{1,128}$/.test(legacy)) ids.unshift(legacy);
  else if (legacy) invalid.push('META_AD_ACCOUNT_ID');
  return { ids: [...new Set(ids)], invalid };
}
export function configuredAdIds() {
  return adConfiguration().ids;
}

export function adsEnv(requestedId?:string) {
  const legacy=normalizeAccountId(process.env.META_AD_ACCOUNT_ID || '');
  const ids=configuredAdIds();
  const accountId=requestedId===undefined?ids[0]||'':normalizeAccountId(requestedId);
  const allowed=ids.includes(accountId);
  const tokenName=accountId&&accountId!==legacy?'META_ADS_ACCESS_TOKEN_'+accountId:'META_ADS_ACCESS_TOKEN';
  const token=allowed ? process.env[tokenName]?.trim() || '' : '';
  const missing:string[]=[];
  if(!token)missing.push(tokenName);
  if(!accountId||!allowed)missing.push('META_AD_ACCOUNT_ID');
  return { token, accountId, missing };
}

export const accountPath=z.string().trim().regex(/^(?:act_)?[a-zA-Z0-9_-]{1,128}$/).transform(normalizeAccountId);

export async function verifyAdvertisingAccount(id:unknown,user:Actor) {
  requireAdmin(user);
  const requested=accountPath.parse(id);
  const {accountId,token}=adsEnv(requested);
  if(!token||!accountId)throw new HttpError(409,'此账户没有独立配置授权，请先完成服务器配置');
  const result=await graphGet<unknown>('act_'+accountId,token,{fields:'id,name,currency,timezone_name,account_status,disable_reason'});
  if(!result.ok)throw new HttpError(502,result.error.includes('TOKEN_EXPIRED')?'此账户令牌已过期，请重新授权':'无法核验此账户，请检查广告读取权限和网络');
  const parsed=accountSchema.safeParse(result.data);
  if(!parsed.success||normalizeAccountId(parsed.data.id)!==accountId)throw new HttpError(409,'广告账户身份不一致，未写入资料');
  const a=parsed.data;
  if(!a.timezone_name)throw new HttpError(409,'平台未返回有效时区，请核实该账户');
  try{new Intl.DateTimeFormat('en',{timeZone:a.timezone_name});}
  catch{throw new HttpError(409,'平台时区无效，请核实该账户');}
  const values={name:a.name,currency:a.currency,timezone:a.timezone_name,status:a.account_status,disableReason:a.disable_reason,syncedAt:new Date()};
  await db.$transaction(tx=>tx.metaAdAccount.upsert({where:{externalId:a.id},create:{externalId:a.id,...values},update:values}));
  return {accountId,...values};
}

async function adminId(): Promise<string> {
  const owner = await db.user.findFirstOrThrow({ where: { role: 'ADMIN' }, select: { id: true }, orderBy: { createdAt: 'asc' } });
  return owner.id;
}

/** 同步广告账户、目录和指定时间的日指标。默认使用账户时区最近 30 个完整自然日。 */
export async function syncAds(range?: MetaSyncRange, requestedId?: string, history?: HistoryCursor, repair?: Grain[]) {
  const { token, accountId, missing } = adsEnv(requestedId);
  const execute = () => withSyncRun('ADS', async () => {
    if (!token || !accountId) {
      throw new Error(`Meta 广告同步未配置：缺少 ${missing.join('、')}`);
    }

    // 1. 广告账户
    const accountResult = await graphGet<unknown>(`act_${accountId}`, token, {
      fields: 'id,name,currency,timezone_name,account_status,disable_reason',
    });
    if (!accountResult.ok) throw new Error(accountResult.error);
    const parsed = accountSchema.safeParse(accountResult.data);
    if (!parsed.success || normalizeAccountId(parsed.data.id) !== accountId) throw new Error('Meta 广告账户 ID 不一致或返回格式错误');
    const account = parsed.data;
    // A legacy manual range may carry no zone in the Graph response. In that
    // case we only accept the verified zone of this same account.
    if (!account.timezone_name && range) {
      const stored = await db.metaAdAccount.findFirst({ where: { externalId: { in: [accountId, 'act_' + accountId] }, syncedAt: { not: null } },
        select: { timezone: true }, orderBy: { syncedAt: 'desc' } });
      account.timezone_name = stored?.timezone || '';
    }
    const rolling = defaultMetaRange(account.timezone_name);
    if (history && (history.timezone !== account.timezone_name || history.currency !== account.currency)) {
      throw new Error('广告账户时区或币种与预检不一致，请先核验账户并重新选择日期');
    }
    if (range && range.to > rolling.to) throw new Error('平台返回时区已变化，日期尚未结束，请重新检查日期范围');
    const scope: AdReadScope = { accountId, currency: account.currency };
    const requestedRange = range ?? rolling;
    const params = metaInsightParams(requestedRange);
    await db.metaAdAccount.upsert({
      where: { externalId: account.id },
      create: { externalId: account.id, name: account.name, currency: account.currency, timezone: account.timezone_name, status: account.account_status || 0, disableReason: account.disable_reason || 0, syncedAt: new Date() },
      update: { name: account.name, currency: account.currency, timezone: account.timezone_name, status: account.account_status || 0, disableReason: account.disable_reason || 0, syncedAt: new Date() },
    });

    const metadata = { id: account.id, name: account.name, currency: account.currency, timezone: account.timezone_name, status: account.account_status };
    if (repair?.length) {
      const adFacts = await syncAdFacts(token, accountId, requestedRange, scope, repair);
      return {
        ok: adFacts.status === 'OK', status: adFacts.status, error: adFacts.errors.join('；').slice(0, 2000),
        account: metadata, adFacts, requestedRange, repair,
      };
    }
    const admin = await adminId();
    // 2. 线索来源（channel=FACEBOOK 的幂等入口，供 Campaign.sourceId 关联）
    const source = await db.leadSource.findFirst({ where: { channel: 'FACEBOOK', createdBy: admin, externalId: {in:[accountId, 'act_'+accountId]} } })
      ?? await db.leadSource.create({ data: { name: 'Meta Ads', channel: 'FACEBOOK', externalId: account.id, createdBy: admin } });

    // 3. 广告系列目录与日指标分开校验，失败的维度不覆盖已有数据。
    const campaignFor = (externalId: string) => db.campaign.findFirst({
      where: { channel: 'FACEBOOK', externalId, source: { channel: 'FACEBOOK', externalId: { in: [accountId, 'act_' + accountId] } } },
      select: { id: true },
    });
    const campaignIds = new Map<string, string>(); // meta campaign_id → CRM id
    let created = 0;
    let updated = 0;
    const campaigns = await syncMetaRows('CAMPAIGNS', `act_${accountId}/campaigns`, token, {
      fields: 'account_id,id,name,status,effective_status,objective',
    }, campaignSchema.extend({ account_id: accountRow(scope) }), async c => {
      const existing = await campaignFor(c.id);
      const status = c.effective_status || c.status || 'ACTIVE';
      if (existing) {
        await db.campaign.update({ where: { id: existing.id }, data: { name: c.name, status, currency: account.currency } });
        campaignIds.set(c.id, existing.id);
        updated++;
      } else {
        const row = await db.campaign.create({ data: { name: c.name, channel: 'FACEBOOK', externalId: c.id, sourceId: source.id, status, currency: account.currency, createdBy: admin } });
        campaignIds.set(c.id, row.id);
        created++;
      }
    }, scope);

    const dates: number[] = [];
    const metrics = await syncMetaRows('CAMPAIGN_INSIGHTS', `act_${accountId}/insights`, token, {
      fields: 'account_id,campaign_id,campaign_name,date_start,date_stop,spend,impressions,clicks,ctr,account_currency,actions',
      level: 'campaign', ...params,
    }, metricSchema(requestedRange, scope), async m => {
      // insights 里可能出现目录请求之后才新建的系列：懒创建，避免丢指标
      let campaignRowId = campaignIds.get(m.campaignId);
      if (!campaignRowId) {
        const existing = await campaignFor(m.campaignId);
        if (existing) {
          campaignRowId = existing.id;
        } else {
          const row = await db.campaign.create({ data: { name: m.campaignName || m.campaignId, channel: 'FACEBOOK', externalId: m.campaignId, sourceId: source.id, status: 'ACTIVE', currency: m.currency, createdBy: admin } });
          campaignRowId = row.id;
          created++;
        }
        campaignIds.set(m.campaignId, campaignRowId);
      }
      await db.marketingMetric.upsert({
        where: { campaignId_metricDate: { campaignId: campaignRowId, metricDate: m.metricDate } },
        create: { campaignId: campaignRowId, metricDate: m.metricDate, spend: new Prisma.Decimal(m.spend.toFixed(2)), impressions: m.impressions, clicks: m.clicks, leads: m.leads },
        update: { spend: new Prisma.Decimal(m.spend.toFixed(2)), impressions: m.impressions, clicks: m.clicks, leads: m.leads },
      });
      dates.push(m.metricDate.getTime());
    }, scope);

    const adFacts = await syncAdFacts(token, accountId, requestedRange, scope);
    const { status, errors } = summarizeMetaRows([campaigns, metrics, ...adFacts.results]);
    dates.sort((a, b) => a - b);
    return {
      ok: status === 'OK', status, error: errors.join('；').slice(0, 2000),
      account: metadata,
      adFacts, requestedRange,
      campaigns: { created, updated, total: campaigns.succeeded, failed: campaigns.failed },
      metrics: { upserted: metrics.succeeded, failed: metrics.failed },
      window: dates.length ? { from: new Date(dates[0]).toISOString().slice(0, 10), to: new Date(dates[dates.length - 1]).toISOString().slice(0, 10) } : null,
    };
  });
  return token && accountId ? withAdLease(accountId, execute, history) : execute();
}

/** Only explicitly listed IDs may initiate Graph reads. Each account has a
 * separate token, lease, time window and run. Keep the legacy single result. */
export async function syncConfiguredAds() {
  const { ids, invalid } = adConfiguration();
  if (ids.length <= 1 && !invalid.length) {
    try { return await syncAds(undefined, ids[0]); }
    catch (cause) {
      if (!(cause instanceof HttpError)) throw cause;
      return withSyncRun('ADS', async () => ({ ok: false, error: cause.message }));
    }
  }
  type AccountResult = Awaited<ReturnType<typeof syncAds>> | { ok: false; status: 'FAILED'; error: string };
  const accounts: (AccountResult & { accountId: string })[] = [];
  for (const accountId of ids) {
    try { accounts.push({ accountId, ...await syncAds(undefined, accountId) }); }
    catch (cause) {
      accounts.push({ accountId, ok: false, status: 'FAILED' as const,
        error: cause instanceof HttpError ? cause.message : '该账户同步中断，请检查同步记录' });
    }
  }
  const errors = accounts.filter(r => !r.ok).map(r => '账户 ' + r.accountId + ' · ' + r.error);
  if (invalid.length) errors.push('请检查账户 ID 格式 ' + invalid.join('、'));
  const partial = accounts.some(r => r.ok || r.status === 'PARTIAL');
  // Record the batch last, so the final account cannot mask an earlier failure.
  return withSyncRun('ADS', async () => ({
    ok: !errors.length, status: !errors.length ? 'OK' as const : partial ? 'PARTIAL' as const : 'FAILED' as const,
    error: errors.join('；').slice(0, 2000), accounts,
  }));
}

/** 供状态页读取：最近的同步记录与账户摘要。 */
export async function metaAdsStatus() {
  const { ids, invalid } = adConfiguration();
  const [account, lastRun, campaignCount, metricCount] = await Promise.all([
    db.metaAdAccount.findFirst({ where: { externalId: { in: ids.length ? [ids[0], 'act_' + ids[0]] : [] } }, orderBy: { syncedAt: 'desc' } }),
    db.metaSyncRun.findFirst({ where: { kind: 'ADS' }, orderBy: { startedAt: 'desc' } }),
    db.campaign.count({ where: { channel: 'FACEBOOK' } }),
    db.marketingMetric.count({ where: { campaign: { channel: 'FACEBOOK' } } }),
  ]);
  const missing = [...new Set([...invalid, ...(ids.length ? ids.flatMap(id => adsEnv(id).missing) : adsEnv().missing)])];
  return {
    configured: missing.length === 0, listedCount: ids.length, configuredCount: ids.filter(id => adsEnv(id).token).length,
    missing,
    account: account ? { externalId: account.externalId, name: account.name, currency: account.currency, timezone: account.timezone, status: account.status, syncedAt: account.syncedAt?.toISOString() ?? null } : null,
    campaigns: campaignCount,
    metrics: metricCount,
    lastRun: lastRun ? { status: lastRun.status, error: lastRun.error, startedAt: lastRun.startedAt.toISOString(), finishedAt: lastRun.finishedAt?.toISOString() ?? null } : null,
  };
}
