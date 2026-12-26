import { handle, ok } from '@/lib/http';
import { requireUser, HttpError } from '@/lib/auth';
import { adHistoryCoverage, syncAdHistory } from '@/services/meta-ad-history-service';

type Context = { params: Promise<{ accountId: string }> };
export const dynamic = 'force-dynamic';
export function GET(req: Request, { params }: Context) {
  return handle(async () => {
    const user = await requireUser(true);
    return ok(await adHistoryCoverage(Object.fromEntries(new URL(req.url).searchParams), user, (await params).accountId));
  });
}
export function POST(req: Request, { params }: Context) {
  return handle(async () => {
    const user = await requireUser(true);
    const body = await req.json().catch(() => {
      throw new HttpError(400, '请检查补拉日期');
    });
    const result = await syncAdHistory(body, user, (await params).accountId);
    return Response.json(result, { status: result.success ? 200 : 502 });
  });
}
