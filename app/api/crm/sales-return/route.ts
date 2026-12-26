import type { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { approvedReturns } from '@/services/crm-navigation-service';
export async function POST(req: NextRequest) {
  return handle(async () => ok(await approvedReturns(await requireUser(), await req.json())));
}
