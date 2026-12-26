import { Prisma, type SocialAsset } from '@prisma/client';
import { HttpError } from '@/lib/auth';
import { db } from '@/lib/db';
import { openSecret } from '@/lib/secret';
import { retryTransaction } from '@/lib/transaction-retry';
import { resumeSocialPurge } from './social-purge-service';
import { activeAsset, appMatches, asRecord, graphEnabled, lockAsset, validNode } from './social-policy';

export type GraphData = Record<string, unknown>;
export class SocialGraphError extends HttpError {
  constructor(
    public category: 'EXPIRED' | 'PERMISSION' | 'LIMIT' | 'NOT_FOUND' | 'RESPONSE' | 'NETWORK' | 'DISABLED',
    message: string,
    public uncertain = false,
    public retrySeconds = 0,
  ) {
    super(category === 'LIMIT' ? 429 : category === 'NETWORK' ? 503 : category === 'PERMISSION' ? 403 : 409, message);
  }
}
function graphError(response: Response, data: GraphData, mutation: boolean) {
  const code = Number(asRecord(data.error).code);
  if (code === 190 || response.status === 401) return new SocialGraphError('EXPIRED', '该账号授权已失效，请重新授权');
  if (response.status === 429 || [4, 17, 32, 613].includes(code) || (code >= 80000 && code <= 80199)) {
    return new SocialGraphError(
      'LIMIT',
      '该账号操作受平台限流，稍后再试',
      false,
      Math.max(60, Math.min(86400, Number(response.headers.get('retry-after')) || 300)),
    );
  }
  if (response.status === 403 || code === 10 || (code >= 200 && code < 300))
    return new SocialGraphError('PERMISSION', '平台拒绝此操作，请核对账号任务、权限和应用访问级别');
  if (response.status === 404 || code === 100)
    return new SocialGraphError('NOT_FOUND', '未找到目标，或当前接口版本未开放此字段');
  return new SocialGraphError('RESPONSE', '平台响应无效，请核对目标状态', mutation && response.status >= 500);
}
export function requireGraph() {
  if (!graphEnabled()) throw new SocialGraphError('DISABLED', '当前环境已禁用外部社交平台连接');
}
export function assetToken(asset: SocialAsset, forSetup = false) {
  requireGraph();
  if (
    !appMatches(asset) ||
    !asset.encryptedToken ||
    asset.state === 'REVOKED' ||
    (!forSetup && !activeAsset(asset)) ||
    (asset.tokenExpiresAt && asset.tokenExpiresAt <= new Date())
  )
    throw new SocialGraphError('EXPIRED', '账号未授权或已过期');
  try {
    return openSecret(asset.encryptedToken);
  } catch {
    throw new SocialGraphError('EXPIRED', '该账号凭据无法解密，请重新授权');
  }
}
export async function requestGraph(
  version: string,
  token: string,
  path: string,
  options: {
    query?: Record<string, string>;
    body?: GraphData;
    form?: Record<string, string>;
    externalWrite?: boolean;
  } = {},
) {
  requireGraph();
  if (!/^v\d{1,3}\.\d$/.test(version) || !path.split('/').every(validNode))
    throw new SocialGraphError('RESPONSE', '平台接口版本或目标不合法');
  const url = new URL('https://graph.facebook.com/' + version + '/' + path);
  for (const [key, value] of Object.entries(options.query || {})) {
    if (['access_token', 'client_secret', 'code', 'input_token', 'appsecret_proof'].includes(key))
      throw new SocialGraphError('RESPONSE', '凭据不允许出现在请求地址中');
    url.searchParams.set(key, value);
  }
  const body = options.form ? new URLSearchParams(options.form) : options.body ? JSON.stringify(options.body) : undefined;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (options.body) headers['Content-Type'] = 'application/json';
  let response: Response;
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers,
      body,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new SocialGraphError(
      'NETWORK',
      options.externalWrite ? '请求超时或网络中断，平台可能已受理，请核对后再处理' : '无法连接 Meta，请稍后重试',
      !!options.externalWrite,
    );
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new SocialGraphError('RESPONSE', '平台响应无法确认，请核对原平台记录', !!options.externalWrite);
  }
  const data = asRecord(parsed);
  if (!response.ok || data.error) throw graphError(response, data, !!options.externalWrite);
  if (parsed === true) return { success: true } as GraphData;
  if (typeof parsed !== 'object' || !parsed)
    throw new SocialGraphError('RESPONSE', '平台未返回确认凭据', !!options.externalWrite);
  return data;
}
export const socialGet = (a: SocialAsset, path: string, query: Record<string, string>, setup = false) =>
  requestGraph(a.apiVersion, assetToken(a, setup), path, { query });
export function graphItems(data: GraphData) {
  if (!Array.isArray(data.data)) throw new SocialGraphError('RESPONSE', '平台未返回可核实的列表');
  return data.data.map(asRecord);
}
export function graphCursor(data: GraphData) {
  const paging = asRecord(data.paging),
    after = asRecord(paging.cursors).after;
  if (!paging.next) return null;
  if (typeof after !== 'string' || after.length > 4096)
    throw new SocialGraphError('RESPONSE', '平台未提供安全分页游标，请缩小核查范围');
  return after;
}
export async function recordGraphFailure(asset: SocialAsset, err: SocialGraphError, operation: string) {
  if (err.category === 'DISABLED') return;
  await retryTransaction(() =>
    db.$transaction(async (tx) => {
      await lockAsset(tx, asset.id);
      const current = await tx.socialAsset.findFirst({
        where: { id: asset.id, authVersion: asset.authVersion, state: { not: 'REVOKED' } },
      });
      if (!current) return;
      const now = new Date(),
        evidence = asRecord(current.evidence),
        restrictions = asRecord(evidence.restrictions);
      const throttle = err.category === 'LIMIT';
      const previous = asRecord(restrictions[operation]);
      const failures = Math.min(6, (Number(previous.failures) || 0) + 1);
      const delay = throttle ? err.retrySeconds : Math.min(3600, 30 * 2 ** (failures - 1));
      const until = err.category === 'PERMISSION' ? null : new Date(+now + delay * 1000).toISOString();
      if (err.category === 'PERMISSION' || throttle || err.category === 'NETWORK' || err.category === 'RESPONSE') {
        restrictions[operation] = { reason: err.message, failures, until, at: now.toISOString(), category: err.category };
      }
      const expired = err.category === 'EXPIRED';
      await tx.socialAsset.update({
        where: { id: asset.id },
        data: {
          reason: err.message,
          ...(expired
            ? {
                state: 'REAUTH',
                authVersion: { increment: 1 },
                writeEnabled: false,
                gapSince: current.gapSince || now,
                purgePending: true,
              }
            : current.state === 'PENDING'
              ? {}
              : { state: 'LIMITED' }),
          evidence: { ...evidence, restrictions } as Prisma.InputJsonValue,
        },
      });
      await tx.socialAudit.create({
        data: {
          assetId: asset.id,
          actorId: 'SYSTEM',
          kind: 'GRAPH_' + err.category,
          reason: err.message,
          evidence: { operation },
        },
      });
    }),
  );
  if (err.category === 'EXPIRED') await resumeSocialPurge(asset.id);
}
export async function captureGraph<T>(a: SocialAsset, op: string, exec: () => Promise<T>): Promise<T> {
  const prior = asRecord(asRecord(asRecord(a.evidence).restrictions)[op]);
  if (typeof prior.until === 'string' && Date.parse(prior.until) > Date.now()) {
    throw new HttpError(429, '该操作正在退避，请在提示的时间后再核对');
  }
  try {
    return await exec();
  } catch (error) {
    if (error instanceof SocialGraphError) await recordGraphFailure(a, error, op);
    throw error;
  }
}
