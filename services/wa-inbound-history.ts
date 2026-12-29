import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { type Actor, HttpError, requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { identityKey } from '@/lib/contact-identity';
import { gupshupSource, singleGupshupApp } from '@/lib/gupshup';
import { retryTransaction } from '@/lib/transaction-retry';
import { lockIdentity } from './contact-identity-service';
import { authorizeWaReceipt, gupshupAccount } from './wa-receipt-account';
import { waChangeKey } from './wa-message-events';
import { allowedWaMessages } from './wa-visibility';
import { cloudIncoming } from './whatsapp-webhook-service';
import { completeInbound, fillPlaceholder, matchesPlaceholder, recoveryKey, unavailable, type Incoming } from './wa-content-recovery';

const message = z.object({ type: z.string().max(40), id: z.string().min(1).max(191),
  from: z.string().max(32), timestamp: z.string().regex(/^\d{9,10}$/) }).passthrough();
const saved = z.object({
  kind: z.literal('WHATSAPP'), providerAccountId: z.string(), app: z.string().nullish(),
  payload: z.object({ object: z.literal('whatsapp_business_account'), gs_app_id: z.string().min(1),
    entry: z.array(z.object({ changes: z.array(z.object({ field: z.string(), value: z.unknown() })) })) }),
});
const envelope = z.object({ metadata: z.object({ display_phone_number: z.string() }), messages: z.array(z.unknown()) });
function decode(raw: unknown) {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw) as unknown; } catch { return null; }
}

// Inspect only inbound messages in authenticated v3 receipts. Never resubmit a
// batch, translate an ad into a customer reply or send anything to the provider.
export function savedInbound(detail: unknown): Incoming[] {
  const parsed = saved.safeParse(decode(detail));
  if (!parsed.success) return [];
  const { app, providerAccountId, payload } = parsed.data;
  if (providerAccountId !== gupshupSource() || payload.gs_app_id !== singleGupshupApp()) return [];
  const candidates: Incoming[] = [];
  for (const entry of payload.entry) for (const change of entry.changes) {
    if (change.field !== 'messages') continue;
    const value = envelope.safeParse(change.value);
    if (!value.success) continue;
    let account;
    try {
      account = gupshupAccount({ provider: 'GUPSHUP', providerAccountId, app }, undefined,
        payload.gs_app_id, value.data.metadata.display_phone_number);
    } catch { continue; }
    for (const m of value.data.messages) {
      const parsedMessage = message.safeParse(m);
      if (!parsedMessage.success) continue;
      const input = cloudIncoming(parsedMessage.data, account, parsedMessage.data.from, '');
      if (completeInbound(input)) candidates.push(input);
    }
  }
  return candidates;
}

type Match = { targetId: string; receiptId: string; digest: string; input: Incoming };
// Prisma and MariaDB can return identical JSON objects with different key order.
const digest = (i: Incoming) => identityKey(recoveryKey(i), JSON.stringify(i.raw, (_key, value) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value));
async function plan(user: Actor) {
  requireAdmin(user);
  const accountId = gupshupSource();
  if (!accountId || !singleGupshupApp()) throw new HttpError(409, '请先核实 Gupshup 业务号与应用。');
  await authorizeWaReceipt({ provider: 'gupshup', accountId });
  const rows = await db.whatsAppMessage.findMany({
    where: { source: 'gupshup', providerAccountId: accountId, direction: 'INBOUND', status: 'RECEIVED',
      customer: { deletedAt: null }, messageType: 'UNSUPPORTED', content: '[UNSUPPORTED]', ...await allowedWaMessages() },
    include: { conversation: { select: { contact: { select: { provider: true, accountId: true } } } } },
    orderBy: { id: 'asc' },
  });
  const temporary = rows.filter(row => unavailable(decode(row.raw)));
  const eligible = temporary.filter(row => !!row.sourceKey && !!row.sourceMessageId);
  const items: Match[] = [];
  for (let start = 0; start < eligible.length && items.length < 25; start += 50) {
    const slice = eligible.slice(start, start + 50);
    // LOCATE is only a prefilter. Recheck the exact case-sensitive ID, peer, account,
    // original envelope and any conflicting copies before offering a repair.
    const jobs = await db.$queryRaw<{ id: string; detail: unknown }[]>(Prisma.sql`
      SELECT id,detail FROM SyncJob WHERE provider='GUPSHUP' AND jobType='WEBHOOK_INBOX' AND status='OK'
      AND (${Prisma.join(slice.map(row => Prisma.sql`LOCATE(${JSON.stringify(row.sourceMessageId)},CAST(detail AS CHAR))>0`),' OR ')})
      ORDER BY startedAt ASC,id ASC LIMIT 501`);
    if (jobs.length > 500) throw new HttpError(409, '同一批次的回调过多，请单独核对。');
    const candidates = jobs.flatMap(job => savedInbound(job.detail).map(input => ({ input, receiptId: job.id })));
    for (const row of slice) {
      const copies = candidates.filter(c => matchesPlaceholder(row, c.input));
      if (!copies.length || new Set(copies.map(c => digest(c.input))).size !== 1) continue;
      const { input, receiptId } = copies[0];
      if (await db.syncJob.findUnique({ where: { id: waChangeKey(input) }, select: { id: true } })) continue;
      items.push({ targetId: row.id, receiptId, input, digest: digest(input) });
      if (items.length === 25) break;
    }
  }
  const proof = identityKey('wa.restore.v1', user.id, accountId,
    ...items.map(i => identityKey(i.targetId, i.receiptId, i.digest)));
  const restored = await db.syncJob.count({ where: { provider: 'WA_RECOVERY', jobType: 'INBOUND_BACKUP',
    status: 'OK', detail: { path: '$.accountId', equals: accountId } } });
  return { items, summary: { proof, restored, total: rows.length, temporary: temporary.length,
    unsupported: rows.length - temporary.length, available: items.length } };
}

export async function inboundPreview(user: Actor) {
  return (await plan(user)).summary;
}

export async function applyInboundHistory(user: Actor, token: unknown) {
  requireAdmin(user);
  const proof = z.string().regex(/^[a-f0-9]{64}$/).safeParse(token);
  if (!proof.success) throw new HttpError(400, '请先重新核对。');
  const { items, summary } = await plan(user);
  if (proof.data !== summary.proof) throw new HttpError(409, '记录已变化，请重新核对。');
  let restored = 0;
  for (const item of items) {
    const updated = await retryTransaction(() => db.$transaction(async tx => {
      await lockIdentity(tx);
      const receipt = await tx.syncJob.findFirst({ where: { id: item.receiptId, provider: 'GUPSHUP',
        jobType: 'WEBHOOK_INBOX', status: 'OK' }, select: { detail: true } });
      const next = savedInbound(receipt?.detail).find(i => digest(i) === item.digest);
      if (!next) return null;
      await authorizeWaReceipt(next.account, tx);
      return fillPlaceholder(tx, next, { actorId: user.id, receiptId: item.receiptId, targetId: item.targetId });
    }, { maxWait: 10000, timeout: 20000 }));
    if (updated) restored++;
  }
  return { restored, skipped: items.length - restored };
}
