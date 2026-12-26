import { requireUser } from '@/lib/auth';
import { handle } from '@/lib/http';
import { socialMedia } from '@/services/social-media-service';
export const dynamic = 'force-dynamic';
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const data = await socialMedia(await requireUser(), (await params).id);
    return new Response(data.bytes, {
      headers: {
        'Content-Type': data.type,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'attachment; filename="media.' + data.ext + '"',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  });
}
