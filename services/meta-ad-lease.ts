import { randomUUID } from 'node:crypto';
import { HttpError } from '@/lib/auth';
import { db } from '@/lib/db';
import { adRateLimited } from './meta-sync-rows';

export type HistoryCursor = { from: string; to: string; next: string | null; timezone: string; currency: string };
type Run = { ok: boolean; status: string; runId: string; error?: string };

function warning(message = '') {
  if (adRateLimited(message)) return '平台限流，15 分钟后可重试';
  if (message.includes('TOKEN_EXPIRED')) return '授权已过期，请重新配置凭据';
  if (/账户 ID|账户身份|时区|币种/.test(message)) return '请核对账户 ID、时区和币种';
  return '本批同步未全部完成，请查看各维度覆盖情况';
}

/** Scheduled runs and manual backfills share one lock. A rolling refresh must
 * leave the operator's historical cursor intact, including after a failure. */
export async function withAdLease<T extends Run>(accountId: string, execute: () => Promise<T>, history?: HistoryCursor) {
  const now = new Date(), leaseId = randomUUID();
  await db.adSyncCheckpoint.upsert({ where: { accountId }, create: { accountId, status: 'NEW' }, update: {} });
  const acquired = await db.adSyncCheckpoint.updateMany({
    where: { accountId, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
    data: {
      status: 'RUNNING', leaseId, leaseUntil: new Date(+now + 30 * 60_000),
      ...(history && { requestedFrom: new Date(history.from), requestedTo: new Date(history.to), nextFrom: new Date(history.from) }),
    },
  });
  if (!acquired.count) {
    const current = await db.adSyncCheckpoint.findUnique({ where: { accountId }, select: { status: true } });
    throw new HttpError(409, current?.status === 'THROTTLED' ? '平台限流，请稍后重试' : '此账户已有补拉任务或定时同步，请完成后再核对');
  }
  try {
    const result = await execute();
    const throttled = adRateLimited(result.error);
    const saved = await db.adSyncCheckpoint.updateMany({
      where: { accountId, leaseId },
      data: {
        status: throttled ? 'THROTTLED' : result.status, lastRunId: result.runId,
        lastSuccessAt: result.ok ? new Date() : undefined,
        leaseId: null, leaseUntil: throttled ? new Date(Date.now() + 15 * 60_000) : null,
        ...(history && result.ok && { nextFrom: history.next ? new Date(history.next) : null }),
        error: result.ok ? null : warning(result.error),
      },
    });
    if (!saved.count) throw new HttpError(409, '同步锁已过期，请重新核对账户日期');
    return result;
  } catch (cause) {
    await db.adSyncCheckpoint.updateMany({ where: { accountId, leaseId },
      data: { status: 'FAILED', leaseId: null, leaseUntil: null, error: '同步中断，请复核账户日期' } });
    throw cause;
  }
}
