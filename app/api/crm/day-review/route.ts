import type { NextRequest } from 'next/server';
import { readEndpoint } from '@/lib/read-endpoint';
import { dayReview } from '@/services/crm-day-review-service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return readEndpoint('crm.day-review', user => dayReview(user, Object.fromEntries(req.nextUrl.searchParams)));
}
