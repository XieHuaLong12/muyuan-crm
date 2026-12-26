import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { adminReport, reportDetails } from '@/services/admin-report-service';
import { sameOrigin } from '@/services/assistant/guard-service';

export const dynamic = 'force-dynamic';
async function privateResponse(fn: () => Promise<Response>) {
  const response = await handle(fn);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Vary', 'Cookie');
  return response;
}
export async function GET(request: Request) {
  return privateResponse(async () =>
    ok(await adminReport(await requireUser(true), Object.fromEntries(new URL(request.url).searchParams))),
  );
}
export async function POST(request: Request) {
  return privateResponse(async () => {
    const actor = await requireUser(true);
    sameOrigin(request);
    return ok(await reportDetails(actor, await request.json().catch(() => null)));
  });
}
