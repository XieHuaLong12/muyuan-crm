import type { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { dayReview } from '@/services/crm-day-review-service';

export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  return handle(async () => ok(await dayReview(await requireUser(), Object.fromEntries(req.nextUrl.searchParams))));
}
