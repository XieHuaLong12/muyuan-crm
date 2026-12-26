import type { Prisma } from '@prisma/client';
import { scope, type Actor } from './auth';

/**
 * Customer tasks belong to the customer's current owner. Tasks without a customer belong to their
 * assignee, or to their creator when nobody was assigned.
 */
export function taskScope(user: Actor): Prisma.TaskWhereInput {
  return user.role === 'ADMIN'
    ? { deletedAt: null, OR: [{ customerId: null }, { customer: { deletedAt: null } }] }
    : {
        deletedAt: null,
        OR: [
          { customerId: null, assigneeId: user.id },
          { customerId: null, assigneeId: null, createdBy: user.id },
          { customer: scope(user) },
        ],
      };
}
