import { Prisma } from '@prisma/client';
import { HttpError } from '@/lib/auth';
import { canonicalPhone } from '@/lib/contact-identity';
import { db } from '@/lib/db';
import { gupshupSource } from '@/lib/gupshup';

export const waReviewReasons = {
  WA_CHANGE_INVALID: '编辑或撤回事件缺少可核实的消息、方向、号码或平台时间，未按新消息入账',
  WA_CHANGE_PENDING: '编辑或撤回先于原消息到达，等待原消息后可重新核对',
  WA_CHANGE_CONFLICT: '编辑或撤回的消息证据冲突，请核对原账号、会话、目标、时间和消息类型',
  WA_RECHECK_ERROR: '暂时无法完成本地重核，原始证据已保留，可稍后再试',
  WA_ACCOUNT_MISSING: '回调没有可验证的接收业务号，请核对平台原始接收身份',
  WA_PROVIDER_CHANGED: '接收渠道与原始记录不一致，不能自动改投',
  WA_ACCOUNT_CHANGED: '当前接收号码与到达时不同，请先恢复原号码配置',
  WA_APP_CHANGED: '应用身份已变化，请先恢复原应用与接收号码',
  WA_ACCOUNT_UNKNOWN: '找不到对应业务号的有效授权，请核实授权和订阅',
  WA_ACCOUNT_EXPIRED: '接收号码授权已过期或断开，请重新授权原业务号',
  WA_ACCOUNT_REVOKED: '该业务号已停用，请在账号管理核实',
  WA_NUMBER_CONFLICT: '显示号码和接收业务号不符，请核实平台账号',
  WA_WABA_CONFLICT: '回调的 WhatsApp 商业账户与号码授权不一致',
  WA_ACCOUNT_AMBIGUOUS: '接收号码有多条有效连接，请核对原授权',
} as const;
export type WaReviewCode = keyof typeof waReviewReasons;
export class WaAccountReview extends HttpError {
  constructor(readonly code: WaReviewCode) {
    super(409, waReviewReasons[code]);
  }
}

export type WaArrival = { provider: string; providerAccountId: string | null; app?: string | null };
export type WaAccount = {
  provider: 'cloud_api' | 'gupshup';
  accountId: string;
  wabaId?: string;
  display?: string;
  app?: string;
  appId?: string;
};

/** A retry can use only the business identity on which this callback arrived.
 * Older V3 envelopes contain an explicit display number. V2 sender/source is
 * the customer's number and can never be used to infer a business identity. */
export function gupshupAccount(arrival: WaArrival | undefined, app?: string, appId?: string, display?: string): WaAccount {
  const explicit = canonicalPhone(display, undefined, true);
  const accountId = arrival ? canonicalPhone(arrival.providerAccountId, undefined, true) || explicit : gupshupSource();
  if (!accountId) throw new WaAccountReview('WA_ACCOUNT_MISSING');
  // Losing the original app configuration is as unsafe as switching apps.
  if (arrival?.app && (process.env.GUPSHUP_APP_NAME?.trim() !== arrival.app || (app !== undefined && app !== arrival.app)))
    throw new WaAccountReview('WA_APP_CHANGED');
  if (appId !== undefined && explicit !== accountId) throw new WaAccountReview('WA_NUMBER_CONFLICT');
  return { provider: 'gupshup', accountId, display, app: arrival?.app || app, appId };
}

/** The transaction variant rechecks after waiting on the identity lock. A
 * concurrent reconnect or revocation must not change the route mid-write. */
export async function authorizeWaReceipt(account: WaAccount, tx?: Prisma.TransactionClient) {
  const client = tx || db;
  const { provider, accountId, wabaId, display } = account;
  if (!accountId || accountId.trim() !== accountId || accountId === 'primary') throw new WaAccountReview('WA_ACCOUNT_MISSING');
  if (provider === 'gupshup') {
    if (gupshupSource() !== accountId) throw new WaAccountReview('WA_ACCOUNT_CHANGED');
    const name = process.env.GUPSHUP_APP_NAME?.trim(),
      id = process.env.GUPSHUP_APP_ID?.trim();
    if ((account.app && name && account.app !== name) || (account.appId && id && account.appId !== id))
      throw new WaAccountReview('WA_APP_CHANGED');
  } else {
    if (tx) await tx.$queryRaw(Prisma.sql`SELECT id FROM WhatsAppIntegration WHERE phoneNumberId=${accountId} FOR UPDATE`);
    const rows = await client.whatsAppIntegration.findMany({
      where: { phoneNumberId: accountId },
      select: {
        phoneNumberId: true,
        status: true,
        wabaId: true,
        displayPhoneNumber: true,
        tokenExpiresAt: true,
        encryptedAccessToken: true,
      },
    });
    const exact = rows.filter((r) => r.phoneNumberId === accountId);
    if (!exact.length) throw new WaAccountReview('WA_ACCOUNT_UNKNOWN');
    const active = exact.filter(
      (r) =>
        r.status === 'CONNECTED' && !!r.encryptedAccessToken.trim() && (!r.tokenExpiresAt || +r.tokenExpiresAt > Date.now()),
    );
    if (!active.length) throw new WaAccountReview('WA_ACCOUNT_EXPIRED');
    if (active.length !== 1) throw new WaAccountReview('WA_ACCOUNT_AMBIGUOUS');
    const row = active[0];
    if (wabaId !== undefined && (!wabaId || wabaId.trim() !== wabaId || row.wabaId !== wabaId))
      throw new WaAccountReview('WA_WABA_CONFLICT');
    const registered = canonicalPhone(row.displayPhoneNumber, undefined, true);
    if (display && registered && canonicalPhone(display, undefined, true) !== registered)
      throw new WaAccountReview('WA_NUMBER_CONFLICT');
  }
  if (tx)
    await tx.$queryRaw(
      Prisma.sql`SELECT \`key\` FROM InboxBusinessPolicy WHERE provider=${provider} AND accountId=${accountId} FOR UPDATE`,
    );
  const policy = await client.inboxBusinessPolicy.findUnique({
    where: { provider_accountId: { provider, accountId } },
    select: { mode: true },
  });
  if (policy && policy.mode !== 'NORMAL' && policy.mode !== 'READ_ONLY') throw new WaAccountReview('WA_ACCOUNT_REVOKED');
}
