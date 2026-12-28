import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { templateAnalytics } from '@/services/template-analytics-service';

export const dynamic = 'force-dynamic';
const query = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);
export function GET(req: Request) {
  return handle(async () => ok(await templateAnalytics(await requireUser(), query(req))));
}
export function PUT(req: Request) {
  return handle(async () => {
    const user = await requireUser();
    const { keys } = z.object({ keys: z.unknown() }).strict().parse(await req.json().catch(() => null));
    return ok(await templateAnalytics(user, query(req), { action: 'save', keys }));
  });
}
export function POST(req: Request) {
  return handle(async () => ok(await templateAnalytics(await requireUser(true), query(req), { action: 'sync' })));
}
