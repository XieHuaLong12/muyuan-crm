import { allowedWaContacts, allowedWaMessages } from './wa-visibility';
import { z } from 'zod';
import { scope, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import { adAccountKey } from '@/lib/ad-account';
import { resolveLeadOwners } from './ad-owner-service';
import { validatedLocation, type SalesLocation } from '@/lib/sales-navigation';
import { socialThreadScope } from './social-policy';
import { socialEvidence } from './crm-touch-service';

const id = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,190}$/);
const request = z
  .object({
    customerId: id,
    items: z
      .array(
        z.object({
          kind: z.enum(['ad', 'chat', 'analytics']),
          path: z.string().max(4096),
          at: z.number().int(),
          top: z.number().int(),
        }),
      )
      .max(3),
  })
  .strict();

/** A saved path is a hint only. Never use it to grant access after an owner,
 * conversation, identity or account changed. No message or ad content is returned. */
export async function approvedReturns(user: Actor, input: unknown) {
  const { customerId, items } = request.parse(input);
  const customer = { ...scope(user), id: customerId };
  if (!(await db.customer.findFirst({ where: customer, select: { id: true } }))) return [];
  const [contacts, messages] = await Promise.all([allowedWaContacts(), allowedWaMessages()]);
  const approved: SalesLocation[] = [];
  for (const item of items) {
    const row = validatedLocation(item);
    if (!row) continue;
    const url = new URL(row.path, 'https://crm.invalid'),
      q = url.searchParams;
    if (row.kind === 'ad' && user.role === 'ADMIN') {
      const adId = url.pathname.split('/').at(-1)!;
      const account = q.get('accountId');
      const access = await socialEvidence(user, [customerId]);
      const touches = await db.customerLeadAttribution.findMany({
        where: { customerId, customer, adId, status: 'MATCHED', AND: [access.leads] },
        select: { accountId: true, adId: true, source: true, answers: true },
      });
      if (touches.length && (!account || (await resolveLeadOwners(db, touches)).some(t => t.accountId === adAccountKey(account))))
        approved.push(row);
    } else if (row.kind === 'analytics' && user.role === 'ADMIN') approved.push(row);
    else if (row.kind === 'chat') {
      const social = q.get('social'),
        room = q.get('conversation'),
        archive = q.get('archive'),
        message = q.get('message');
      if (social) {
        if (room || archive || q.has('customer')) continue;
        const thread = { AND: [socialThreadScope(user), { id: social, visitor: { customerId } }] };
        if (!(await db.socialThread.findFirst({ where: thread, select: { id: true } }))) continue;
        if (
          message &&
          !(await db.socialMessage.findFirst({ where: { thread, id: message, deletedAt: null }, select: { id: true } }))
        )
          continue;
      } else {
        if (q.get('customer') !== customerId || (room && archive)) continue;
        if (
          room &&
          !(await db.whatsAppConversation.findFirst({
            where: { id: room, contact: { ...contacts, customerId, status: { in: ['MATCHED', 'MANUAL'] } } },
            select: { id: true },
          }))
        )
          continue;
        if (
          archive &&
          !(await db.whatsAppMessage.findFirst({
            where: { ...messages, id: archive, customerId, conversationId: null },
            select: { id: true },
          }))
        )
          continue;
        if (
          message &&
          !(await db.whatsAppMessage.findFirst({
            where: { ...messages, id: message, customerId, ...(room ? { conversationId: room } : {}) },
            select: { id: true },
          }))
        )
          continue;
      }
      approved.push(row);
    }
  }
  return approved;
}
