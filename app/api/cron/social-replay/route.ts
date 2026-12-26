import { cronSecretValid } from '@/lib/secret';

export const dynamic = 'force-dynamic';
export async function POST(req: Request) {
  if (!cronSecretValid(req.headers.get('x-cron-secret')))
    return Response.json({ success: false, error: '未授权' }, { status: 401 });
  const [{ recoverSocialEvents }, { handle, ok }] = await Promise.all([
    import('@/services/social-events-service'),
    import('@/lib/http'),
  ]);
  return handle(async () => ok(await recoverSocialEvents()));
}
