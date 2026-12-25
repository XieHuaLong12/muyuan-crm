import { NextRequest } from 'next/server';
import { z } from 'zod';
import { requireUser, requireAdmin, HttpError } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { db } from '@/lib/db';
import { customerFilterForSnapshot } from '@/services/customer-list-service';
const request = z.object({
  filter: z.record(z.string()),
  mode: z.enum(['page', 'selected', 'all']),
  targets: z.array(z.object({ id: z.string(), version: z.string().datetime() })).max(2000),
});
export async function POST(req: NextRequest) {
  return handle(async () => {
    const user = await requireUser();
    requireAdmin(user);
    const { filter, targets, mode } = request.parse(await req.json());
    const base = await customerFilterForSnapshot(user, filter);
    const rows = await db.customer.findMany({
      where: { AND: [base, mode === 'all' ? {} : { id: { in: targets.map((t) => t.id) } }] },
      orderBy: { id: 'asc' },
      take: 10001,
      select: {
        id: true,
        name: true,
        companyName: true,
        country: true,
        phone: true,
        whatsapp: true,
        email: true,
        stage: true,
        updatedAt: true,
      },
    });
    if (rows.length > 10000) throw new HttpError(413, '导出超过 10000 人，请缩小范围');
    const versions = new Map(rows.map((c) => [c.id, +c.updatedAt]));
    if (mode !== 'all' && targets.some((t) => versions.get(t.id) !== Date.parse(t.version)))
      throw new HttpError(409, '名单、权限或版本已变化，请重新选择');
    await db.identityAudit.create({
      data: {
        actorId: user.id,
        entityType: 'CRM_EXPORT',
        entityId: user.id,
        reason: mode,
        detail: { count: rows.length },
      },
    });
    return ok(rows);
  });
}
