import type { NextRequest } from 'next/server';
import { readEndpoint, inboxSearch } from '@/lib/read-endpoint';
import { inboxConversations } from '@/services/inbox-service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return readEndpoint('inbox.conversations', user => inboxConversations(user, Object.fromEntries(req.nextUrl.searchParams)));
}

export async function POST(request: Request) {
  return inboxSearch('inbox.conversations', request, inboxConversations);
}
