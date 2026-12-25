import { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { preferences, savePreferences } from '@/services/crm-work-service';
export const dynamic = 'force-dynamic';
export async function GET() {
  return handle(async () => ok(await preferences(await requireUser())));
}
export async function POST(req: NextRequest) {
  return handle(async () => ok(await savePreferences(await requireUser(), await req.json())));
}
