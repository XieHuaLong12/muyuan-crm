import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { morningReport } from '@/services/admin-report-service';
export const dynamic = 'force-dynamic';
export async function GET() {
  const response = await handle(async () => ok(await morningReport(await requireUser(true))));
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
