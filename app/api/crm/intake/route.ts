import { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { intakeOptions, reconcileIntake, decideReview } from '@/services/crm-intake-service';
export const dynamic = 'force-dynamic';
export async function GET() {
  return handle(async () => ok(await intakeOptions(await requireUser(true))));
}
export async function POST(req: NextRequest) {
  return handle(async () => ok(await reconcileIntake(await requireUser(true), await req.json())));
}
export async function PATCH(req: NextRequest) {
  return handle(async () => ok(await decideReview(await requireUser(true), await req.json())));
}
