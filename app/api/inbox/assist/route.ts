import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { inboxHealth, inboxAssist, confirmHandover } from '@/services/inbox-assist-service';

export const dynamic = 'force-dynamic';
export async function GET() {
  return handle(async () => ok(await inboxHealth(await requireUser())));
}
export async function POST(request: Request) {
  return handle(async () => ok(await inboxAssist(await requireUser(), await request.json())));
}
export async function PATCH(request: Request) {
  return handle(async () => ok(await confirmHandover(await requireUser(), await request.json())));
}
