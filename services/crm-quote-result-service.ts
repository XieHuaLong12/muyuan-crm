import { z } from 'zod';
import { db } from '@/lib/db';
import { type Actor, HttpError, scope } from '@/lib/auth';
import { dayKey } from '@/lib/time';
import { identityKey } from '@/lib/contact-identity';
import { retryTransaction } from '@/lib/transaction-retry';
import { lockCustomer } from './contact-identity-service';

const states = {
  DRAFT: '草稿',
  SENT: '已发',
  ACCEPTED: '已接受',
  EXPIRED: '已失效',
  WITHDRAWN: '已撤销',
  RESTORED: '更正为已发',
};
const id = z.string().trim().min(1).max(191);
const change = z
  .object({
    quoteId: id,
    action: z.enum(['ACCEPTED', 'EXPIRED', 'WITHDRAWN', 'RESTORED']),
    reason: z.string().trim().min(2, '请填写依据或更正原因').max(500),
    revision: id,
  })
  .strict();
type Outcome = z.infer<typeof change>['action'];
type Quote = { id: string; status: string; updatedAt: Date; validUntil: Date | null };
type History = { id: string; createdAt: Date; entityId: string; reason: string; detail: unknown };
function entry(row: History) {
  const raw = row.detail as { action?: string } | null;
  const state = change.shape.action.safeParse(raw?.action);
  if (!state.success) return null;
  return { id: row.id, at: row.createdAt.toISOString(), action: state.data, label: states[state.data], reason: row.reason };
}
function describe(row: Quote, events: History[], today: string, zone: string) {
  const history = events.map(entry).filter((e) => e !== null);
  const latest = history[0];
  const validUntil = row.validUntil ? dayKey(row.validUntil, zone) : null;
  const expired = !!validUntil && validUntil < today;
  const state =
    latest && latest.action !== 'RESTORED' ? latest.action : expired ? 'EXPIRED' : row.status === 'SENT' ? 'SENT' : 'DRAFT';
  const revision = identityKey('quote', row.id, row.updatedAt.toISOString(), latest?.id || '', state);
  const allowed: Outcome[] =
    row.status !== 'SENT'
      ? []
      : state === 'SENT'
        ? ['ACCEPTED', 'EXPIRED', 'WITHDRAWN']
        : state === 'ACCEPTED'
          ? ['WITHDRAWN', 'RESTORED']
          : latest && latest.action !== 'RESTORED'
            ? ['RESTORED']
            : [];
  return {
    state,
    label: states[state],
    validUntil,
    revision,
    history,
    actions: allowed.map((action) => ({ action, label: states[action] })),
  };
}

/** Input is already scoped by the quote query. Outcomes overlay immutable delivery facts.
 * A draft is never counted as delivered, and an acceptance never manufactures an order. */
export async function quoteResults(rows: Quote[], zone: string, now = new Date()) {
  const events = rows.length
    ? await db.identityAudit.findMany({
        where: { entityType: 'CRM_QUOTE', entityId: { in: rows.map((q) => q.id) } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, createdAt: true, entityId: true, reason: true, detail: true },
      })
    : [];
  const today = dayKey(now, zone);
  return new Map(
    rows.map((q) => [
      q.id,
      describe(
        q,
        events.filter((e) => e.entityId === q.id),
        today,
        zone,
      ),
    ]),
  );
}
export async function recordQuoteResult(user: Actor, input: unknown) {
  const v = change.parse(input);
  const q = await db.quotation.findFirst({ where: { id: v.quoteId, customer: scope(user) }, select: { customerId: true } });
  if (!q) throw new HttpError(404, '报价不存在或无权查看');
  return retryTransaction(() =>
    db.$transaction(async (tx) => {
      await lockCustomer(tx, q.customerId);
      const quote = await tx.quotation.findFirst({ where: { id: v.quoteId, customerId: q.customerId, customer: scope(user) } });
      if (!quote) throw new HttpError(404, '报价不存在或无权查看');
      if (quote.status !== 'SENT' || !quote.sentAt) throw new HttpError(409, '尚未登记发送，不能登记客户的决定');
      const { timezone } = await tx.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { timezone: true } });
      const events = await tx.identityAudit.findMany({
        where: { entityType: 'CRM_QUOTE', entityId: v.quoteId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      const today = dayKey(new Date(), timezone);
      const before = describe(quote, events, today, timezone);
      const latest = events[0];
      const last = latest?.detail as { revision?: string; action?: string } | null;
      if (last?.revision === v.revision && last.action === v.action && latest.actorId === user.id && latest.reason === v.reason)
        return before;
      if (v.revision !== before.revision) throw new HttpError(409, '报价状态已改变，请刷新核对');
      if (!before.actions.some((vv) => vv.action === v.action)) throw new HttpError(409, '此状态不允许该操作');
      const event = await tx.identityAudit.create({
        data: {
          entityType: 'CRM_QUOTE',
          entityId: v.quoteId,
          actorId: user.id,
          reason: v.reason,
          toCustomerId: q.customerId,
          detail: { action: v.action, from: before.state, revision: v.revision },
        },
      });
      return describe(quote, [event, ...events], today, timezone);
    }),
  );
}
export type QuoteResult = Awaited<ReturnType<typeof recordQuoteResult>>;
