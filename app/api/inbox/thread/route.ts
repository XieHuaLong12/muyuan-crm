import type { NextRequest } from 'next/server';
import { readEndpoint } from '@/lib/read-endpoint';
import { inboxThread } from '@/services/inbox-service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return readEndpoint('inbox.thread', user => inboxThread(user, Object.fromEntries(req.nextUrl.searchParams)));
}
