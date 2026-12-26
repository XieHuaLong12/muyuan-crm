import type { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { socialComments } from '@/services/social-inbox-service';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () =>
    ok(await socialComments(await requireUser(), (await params).id, Object.fromEntries(req.nextUrl.searchParams))),
  );
}
