import type { NextRequest } from 'next/server';
import { readEndpoint } from '@/lib/read-endpoint';
import { todayDesk } from '@/services/crm-today-service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return readEndpoint('crm.today', user => todayDesk(user, Object.fromEntries(req.nextUrl.searchParams)));
}
