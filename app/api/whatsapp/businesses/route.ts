import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { changeWaBusiness, waBusinesses, waProjection } from '@/services/wa-business-service';

export const dynamic = 'force-dynamic';
export async function GET() {
  return handle(async () => ok(waProjection(await waBusinesses(await requireUser()))));
}
export async function PATCH(req: Request) {
  return handle(async () => ok(await changeWaBusiness(await requireUser(true), await req.json())));
}
