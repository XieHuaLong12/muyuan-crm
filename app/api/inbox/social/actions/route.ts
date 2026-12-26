import type { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { runSocialAction } from '@/services/social-actions-service';
export const dynamic = 'force-dynamic';
export async function POST(req: NextRequest) {
  return handle(async()=>ok(await runSocialAction(await requireUser(),await req.json())));
}
