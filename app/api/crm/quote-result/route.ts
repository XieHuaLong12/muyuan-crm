import { type NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { recordQuoteResult } from '@/services/crm-quote-result-service';
export async function POST(req: NextRequest) {
  return handle(async () => ok(await recordQuoteResult(await requireUser(), await req.json())));
}
