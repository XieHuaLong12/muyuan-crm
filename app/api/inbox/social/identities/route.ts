import type { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { reviewSocialIdentity } from '@/services/social-identity-service';
export const dynamic = 'force-dynamic';
export async function POST(req: NextRequest) {
  return handle(async()=>ok(await reviewSocialIdentity(await requireUser(),await req.json())));
}
