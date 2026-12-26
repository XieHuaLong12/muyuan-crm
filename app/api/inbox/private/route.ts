import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { inboxPrivate } from '@/services/inbox-private-service';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handle(async () => ok(await inboxPrivate(await requireUser(), await request.json())));
}
