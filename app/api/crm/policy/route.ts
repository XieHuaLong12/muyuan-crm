import { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { policySettings } from '@/services/crm-work-service';
export const dynamic = 'force-dynamic';
export async function GET() {
  return handle(async () => ok(await policySettings(await requireUser(true))));
}
export async function POST(req: NextRequest) {
  return handle(async () => ok(await policySettings(await requireUser(true), await req.json())));
}
