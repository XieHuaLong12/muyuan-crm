import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { searchWorkspace } from '@/services/workspace-search-service';

// Keep keywords out of browser history, URLs and access logs. Never forward search exceptions containing SQL.
export async function POST(req: Request) {
  return handle(async () => {
    const actor = await requireUser();
    try {
      const response = ok(await searchWorkspace(actor, await req.json().catch(() => null)));
      response.headers.set('Cache-Control', 'private, no-store');
      return response;
    } catch (error) {
      if (error instanceof Error && error.name === 'ZodError') throw error;
      return Response.json({ success: false, error: '暂时无法搜索，请重试' }, { status: 503 });
    }
  });
}
