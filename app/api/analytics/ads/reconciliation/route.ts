import { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { adReconciliation } from '@/services/ad-reconciliation-service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handle(async () => {
    const admin = await requireUser(true);
    return ok(await adReconciliation(Object.fromEntries(req.nextUrl.searchParams), admin));
  });
}
