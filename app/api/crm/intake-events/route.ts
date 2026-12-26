import { type NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { growthLedger, handleIntake, intakePreview } from '@/services/crm-growth-service';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  return handle(async () => ok(await growthLedger(await requireUser(true), Object.fromEntries(req.nextUrl.searchParams))));
}
export async function POST(req: NextRequest) {
  return handle(async () => ok(await intakePreview(await requireUser(true), await req.json())));
}
export async function PATCH(req: NextRequest) {
  return handle(async () => ok(await handleIntake(await requireUser(true), await req.json())));
}
