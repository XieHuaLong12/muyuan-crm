import { requireAdmin, scope, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import { legacyBinding, reviewStart, summarizeReview } from '@/lib/wa-template-review';
import { deliveryFields, deliveryForPage } from './wa-delivery-service';
import { readableHistoryMessages } from './wa-metric-visibility';

export async function templateReview(user: Actor) {
  requireAdmin(user);
  const allowed = await readableHistoryMessages();
  const rows = [];
  let after = '';
  const until = new Date();
  for (;;) {
    const batch = await db.whatsAppMessage.findMany({
      where: {
        AND: [allowed, { customer: scope(user), source: 'gupshup', messageType: 'TEMPLATE',
          direction: 'OUTBOUND', requestId: { not: null }, sentAt: { gte: reviewStart, lte: until },
          id: { gt: after }, NOT: { raw: { contains: '"parameterBinding":"numbered-v2"' } } }],
      },
      select: { ...deliveryFields, customerId: true, customer: { select: { name: true } },
        raw: true, sendTemplateId: true },
      orderBy: { id: 'asc' }, take: 200,
    });
    const candidates = batch.flatMap(message => {
      const name = legacyBinding(message);
      return name ? [{ message, name }] : [];
    });
    const details = await deliveryForPage(candidates.map(c => c.message), true);
    for (const { message: m, name } of candidates) {
      const d = details.get(m.id);
      rows.push({ id: m.id, customerId: m.customerId, customer: m.customer.name, template: name,
        at: m.sentAt, status: d?.status ?? 'UNKNOWN', label: d?.label ?? '未知', code: d?.failureCode });
    }
    if (batch.length < 200) break;
    after = batch[batch.length - 1].id;
  }
  return { rows: rows.sort((a, b) => +b.at - +a.at), ...summarizeReview(rows) };
}
