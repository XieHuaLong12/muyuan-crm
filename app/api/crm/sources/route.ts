import { type NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { saveManualSource } from '@/services/crm-source-service';
export async function POST(req: NextRequest) {
  return handle(async () => ok(await saveManualSource(await requireUser(), await req.json())));
}
