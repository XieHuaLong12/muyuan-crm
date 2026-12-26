import { handle, ok } from '@/lib/http';
import { requireUser } from '@/lib/auth';
import { adReconciliation } from '@/services/ad-reconciliation-service';

export const dynamic = 'force-dynamic';
export function GET(req: Request, { params }: { params: Promise<{ accountId: string }> }) {
  return handle(async () => {
    const user = await requireUser(true);
    return ok(await adReconciliation(Object.fromEntries(new URL(req.url).searchParams), user, (await params).accountId));
  });
}
