import type { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { todayDesk } from '@/services/crm-today-service';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handle(async () => {
    const response = ok(await todayDesk(await requireUser(), Object.fromEntries(req.nextUrl.searchParams)));
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  });
}
