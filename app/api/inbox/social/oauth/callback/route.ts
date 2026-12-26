import type { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { finishSocialAuthorization } from '@/services/social-oauth-service';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  // Never include a code, token, raw upstream error, or caller-provided redirect URL in the Location header.
  let outcome = 'failed';
  try {
    await finishSocialAuthorization(await requireUser(true), Object.fromEntries(req.nextUrl.searchParams));
    outcome = 'select';
  } catch {
    /* Non-sensitive feedback only; the user can start a new authorization. */
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: '/settings/channels?authorization=' + outcome,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
