import type { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { promisePreview, savePromise } from '@/services/crm-promise-service';

export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  return handle(async () => ok(await promisePreview(await requireUser(), Object.fromEntries(req.nextUrl.searchParams))));
}
export async function POST(req: NextRequest) {
  return handle(async () => ok(await savePromise(await requireUser(), await req.json())));
}
