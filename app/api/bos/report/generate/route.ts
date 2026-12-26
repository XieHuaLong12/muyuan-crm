import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { sameOrigin } from '@/services/assistant/guard-service';
import { generateReportAi } from '@/services/report-ai';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const response = await handle(async () => {
    const user = await requireUser(true);
    sameOrigin(request);
    return ok(await generateReportAi(user, await request.json().catch(() => null)));
  });
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
