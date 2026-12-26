import { type NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { readProfile } from '@/services/crm-work-service';
// The company lookup is read-only. Send names in the body to keep them out of URLs.
export async function POST(req: NextRequest) {
  return handle(async () => ok(await readProfile(await requireUser(), await req.json())));
}
