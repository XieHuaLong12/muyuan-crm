import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { translateInRoom } from '@/services/inbox-translation-service';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handle(async () => ok(await translateInRoom(await requireUser(), await request.json())));
}
