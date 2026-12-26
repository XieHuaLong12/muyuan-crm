import { allowedWaMessages, revokedWaMessages, withdrawnWa } from './wa-visibility';
export { revokedWaMessages } from './wa-visibility';
import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { db } from '@/lib/db';
import { requireAdmin, scope, HttpError, type Actor } from '@/lib/auth';
import { gupshupSource } from '@/lib/gupshup';
import { webAccountForms } from '@/lib/whatsapp-web-sync';
import { retryTransaction } from '@/lib/transaction-retry';
import { lockIdentity } from './contact-identity-service';

export const businessKey = (provider: string, account: string) =>
  createHash('sha256')
    .update(JSON.stringify([provider, account]))
    .digest('hex');
export const maskAccount = (id: string) => (id ? (/^[a-zA-Z]{1,5}$/.test(id) ? id : '•••• ' + id.slice(-4)) : '历史号码待核对');
export const gupshupUsable = () =>
  !!(process.env.GUPSHUP_API_KEY?.trim() && gupshupSource() && process.env.GUPSHUP_APP_NAME?.trim());
export type WaBusiness = {
  key: string;
  brand: string;
  alias: string;
  provider: string;
  accountId: string;
  display: string;
  mode: string;
  version: number;
  reason: string;
  connected: boolean;
  canSend: boolean;
  templates: boolean;
  lastVerifiedAt: string | null;
  lastEventAt: string | null;
};

/** Only already-authorized customer histories are visible. Policies can restrict a number to reading,
 * or revoke it. A disconnected historical room can never borrow a token from another account. */
export async function waBusinesses(
  user: Actor,
  tx: Prisma.TransactionClient = db,
  lookupOnly: boolean | { source: string; providerAccountId: string | null } = false,
): Promise<WaBusiness[]> {
  // A single archive lookup comes only from the permission-checked archiveSelector.
  // Show the same alias as the list without enumerating every old peer on each poll.
  const knownArchive = typeof lookupOnly === 'object' && ['gupshup', 'cloud_api'].includes(lookupOnly.source)
    ? [lookupOnly]
    : [];
  const allowed = lookupOnly ? {} : await allowedWaMessages(tx);
  const [policies, allCloud, histories, archives, webDevices] = await Promise.all([
    tx.inboxBusinessPolicy.findMany(),
    tx.whatsAppIntegration.findMany({
      select: {
        id: true,
        status: true,
        phoneNumberId: true,
        verifiedName: true,
        displayPhoneNumber: true,
        tokenExpiresAt: true,
        lastVerifiedAt: true,
        encryptedAccessToken: true,
      },
    }),
    tx.whatsAppContact.findMany({
      where: { customer: scope(user), status: { in: ['MANUAL', 'MATCHED'] } },
      distinct: ['provider', 'accountId'],
      select: { provider: true, accountId: true },
    }),
    lookupOnly
      ? knownArchive
      : tx.whatsAppMessage.groupBy({
          by: ['source', 'providerAccountId'],
          where: {
            ...allowed,
            customer: scope(user),
            conversationId: null,
            providerAccountId: { not: null },
            source: { in: ['gupshup', 'cloud_api'] },
          },
        }),
    // A bridge with pending records only still needs an administrator's stop control.
    user.role !== 'ADMIN' || lookupOnly
      ? []
      : tx.whatsAppSyncToken.findMany({
          where: { revokedAt: null, expiresAt: { gt: new Date() } },
          distinct: ['accountPhone'],
          select: { accountPhone: true },
        }),
  ]);
  const numbers = new Map<string, { provider: string; accountId: string }>();
  function add(provider: string, accountId: string) {
    if (accountId) numbers.set(businessKey(provider, accountId), { provider, accountId });
  }
  webDevices.forEach((r) => add('whatsapp_web', r.accountPhone));
  histories.forEach((r) => add(r.provider, r.accountId));
  archives.forEach((r) => add(r.source, r.providerAccountId || ''));
  if (user.role === 'ADMIN') policies.forEach((p) => add(p.provider, p.accountId));
  const gs = gupshupSource();
  if (gs) add('gupshup', gs);
  for (const c of allCloud)
    if (c.phoneNumberId && (user.role === 'ADMIN' || c.status === 'CONNECTED')) add('cloud_api', c.phoneNumberId);
  const activity = lookupOnly
    ? []
    : await tx.whatsAppMessage.groupBy({
        by: ['source', 'providerAccountId'],
        where: { ...allowed, customer: scope(user), direction: 'INBOUND' },
        _max: { sentAt: true },
      });
  return [...numbers]
    .map(([key, { provider, accountId }]) => {
      const policy = policies.find((p) => p.key === key);
      const cloud = provider === 'cloud_api' ? allCloud.find((c) => c.phoneNumberId === accountId) : null;
      const isGs = provider === 'gupshup' && accountId === gs;
      const expired = !!cloud?.tokenExpiresAt && cloud.tokenExpiresAt.getTime() <= Date.now();
      const connected = isGs ? gupshupUsable() : !!(cloud?.status === 'CONNECTED' && cloud.encryptedAccessToken && !expired);
      const mode = policy?.mode ?? 'NORMAL';
      const reason =
        mode === 'REVOKED'
          ? '此号码已在本机停用'
          : mode === 'READ_ONLY'
            ? '当前业务号仅可读'
            : expired
              ? '授权已过期，请重新连接'
              : !connected
                ? '历史会话，仅可读取，尚无有效发件配置'
                : process.env.CRM_BLOCK_EXTERNAL === '1'
                  ? '隔离体验版已禁止外发'
                  : '';
      const display = maskAccount(cloud?.displayPhoneNumber.replace(/\D/g, '') || accountId);
      return {
        key,
        brand: policy?.brand || cloud?.verifiedName || '',
        alias: policy?.alias || (isGs ? 'Gupshup' : provider === 'cloud_api' ? 'WhatsApp' : '历史同步') + ' ' + display,
        provider,
        accountId,
        display,
        mode,
        version: policy?.version ?? 0,
        reason,
        connected,
        canSend: !reason,
        templates: !reason && isGs && !!process.env.GUPSHUP_APP_ID?.trim(),
        lastVerifiedAt: cloud?.lastVerifiedAt?.toISOString() || null,
        lastEventAt:
          activity.find((a) => a.source === provider && a.providerAccountId === accountId)?._max.sentAt?.toISOString() || null,
      };
    })
    .filter((a) => user.role === 'ADMIN' || a.mode !== 'REVOKED');
}
export const waProjection = (data: WaBusiness[]) =>
  data.map(({ accountId, ...rest }) => {
    void accountId;
    return rest;
  });

const update = z
  .object({
    key: z.string().length(64),
    version: z.number().int().nonnegative(),
    alias: z.string().trim().max(80),
    brand: z.string().trim().max(80),
    mode: z.enum(['NORMAL', 'READ_ONLY', 'REVOKED']),
    confirmed: z.boolean().optional(),
  })
  .strict();
export async function changeWaBusiness(user: Actor, raw: unknown) {
  requireAdmin(user);
  const input = update.parse(raw);
  const account = (await waBusinesses(user)).find((n) => n.key === input.key);
  if (!account) throw new HttpError(404, '业务号不可用');
  if (input.mode !== account.mode && !input.confirmed) throw new HttpError(409, '请核对后确认业务号的读写权限');
  if (account.mode === 'REVOKED' && input.mode !== 'REVOKED' && account.provider === 'cloud_api' && !account.connected)
    throw new HttpError(409, '请先通过官方授权恢复连接');
  const { key, provider, accountId } = account;
  const values = { alias: input.alias, brand: input.brand, mode: input.mode, updatedBy: user.id };
  const stale = () => new HttpError(409, '业务号配置已变化，请重新载入');
  if (account.version !== input.version) throw stale();
  await retryTransaction(() =>
    db.$transaction(async (tx) => {
      if (provider === 'whatsapp_web') await lockIdentity(tx);
      if (input.version === 0) await tx.inboxBusinessPolicy.create({ data: { key, provider, accountId, ...values } });
      else if (
        !(
          await tx.inboxBusinessPolicy.updateMany({
            where: { key, version: input.version },
            data: { ...values, version: { increment: 1 } },
          })
        ).count
      )
        throw stale();
      if (provider === 'whatsapp_web' && (input.mode === 'REVOKED' || account.mode === 'REVOKED')) {
        // Also seal pre-upgrade tokens when restoring a previously disabled bridge.
        await tx.whatsAppSyncToken.updateMany({
          where: { accountPhone: { in: webAccountForms(accountId) }, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      if (input.mode === 'REVOKED') {
        if (provider === 'cloud_api')
          await tx.whatsAppIntegration.updateMany({
            where: { phoneNumberId: accountId },
            data: { encryptedAccessToken: '', status: 'DISCONNECTED', tokenExpiresAt: null, subscribedAt: null },
          });
        const where = { assetId: key };
        await tx.inboxDraft.deleteMany({ where });
        await tx.inboxAnnotation.deleteMany({ where });
        await tx.inboxTranslation.deleteMany({ where });
        await tx.inboxPreference.deleteMany({ where });
      }
      await tx.inboxOperation.create({
        data: {
          key: businessKey(key, String(input.version + 1)),
          assetId: key,
          userId: user.id,
          threadId: key,
          audience: 'INTERNAL',
          action: 'ACCOUNT_POLICY',
          reference: account.mode + ' → ' + input.mode,
          snapshot: key,
        },
      });
    }),
  ).catch((e) => {
    if (e?.code === 'P2002') throw stale();
    throw e;
  });
  return waProjection(await waBusinesses(user));
}

export async function assertWaSend(provider: string, accountId: string, version?: number) {
  if (process.env.CRM_BLOCK_EXTERNAL === '1') throw new HttpError(409, '隔离体验版禁止对外发送');
  const policy = await db.inboxBusinessPolicy.findUnique({ where: { key: businessKey(provider, accountId) } });
  if (policy && policy.mode !== 'NORMAL') throw new HttpError(403, '当前业务号仅可读或已停用，请核对权限');
  if (version !== undefined && (policy?.version ?? 0) !== version) throw new HttpError(409, '业务号权限已更新，请核对发送身份');
}
export async function waAccountForRoom(
  user: Actor,
  customerId: string,
  conversationId?: string,
  requestedKey?: string,
  tx: Prisma.TransactionClient = db,
) {
  const room = conversationId
    ? await tx.whatsAppConversation.findFirst({
        where: {
          id: conversationId,
          contact: {
            customerId,
            customer: scope(user),
            status: { in: ['MATCHED', 'MANUAL'] },
          },
        },
        include: { contact: true },
      })
    : null;
  if (conversationId && !room) throw new HttpError(404, '该会话不可访问');
  const account = room ? businessKey(room.contact.provider, room.contact.accountId) : requestedKey;
  if (requestedKey && requestedKey !== account) throw new HttpError(409, '会话与指定业务号不匹配，请重新选择');
  if (!account) return null;
  const selected = (await waBusinesses(user, tx, true)).find((a) => a.key === account);
  if (!selected || selected.mode === 'REVOKED') throw new HttpError(403, '业务号未授权或已停用');
  return selected;
}

export async function assertWaMediaReadable(id: string, by: 'asset' | 'message' = 'asset') {
  const revoked = await revokedWaMessages();
  if (
    await db.whatsAppMessage.findFirst({
      where: {
        ...(by === 'asset' ? { mediaUrl: '/api/whatsapp/media/' + id } : { id }),
        OR: [withdrawnWa, ...(revoked ? [revoked] : [])],
      },
      select: { id: true },
    })
  )
    throw new HttpError(403, '业务号已停用或消息已撤回，不能访问媒体');
}
export async function assertExplicitBusiness(
  customerId: string,
  provider: string,
  accountId: string,
  selected?: string,
  roomId?: string,
) {
  if (selected || roomId) return;
  const choices = await db.whatsAppConversation.findMany({
    where: { contact: { customerId, status: { in: ['MATCHED', 'MANUAL'] } } },
    take: 2,
    select: { contact: { select: { provider: true, accountId: true } } },
  });
  if (choices.length > 1 || choices.some(({ contact: c }) => c.provider !== provider || c.accountId !== accountId))
    throw new HttpError(409, '当前客户的会话与默认号码不唯一或不匹配，请明确选择收件人和业务号');
}
