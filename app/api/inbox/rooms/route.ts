import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { unifiedRooms } from '@/services/inbox-rooms-service';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handle(async () => ok(await unifiedRooms(await requireUser(), await request.json())));
}
