import { type NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { customerWorkspace } from '@/services/customer-list-service';
export async function POST(req: NextRequest) {
  return handle(async () => ok(await customerWorkspace(await requireUser(), await req.json())));
}
