import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { socialPostPreview } from '@/services/social-media-service';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  return handle(async () => {
    const preview = await socialPostPreview(await requireUser(), await req.json());
    const response = ok(preview);
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('X-Content-Type-Options', 'nosniff');
    return response;
  });
}
