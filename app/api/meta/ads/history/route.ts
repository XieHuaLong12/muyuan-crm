import { requireUser, HttpError } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { adHistoryCoverage, syncAdHistory } from '@/services/meta-ad-history-service';

export const dynamic = 'force-dynamic';

export function GET(req: Request) {
  return handle(async () => {
    const user = await requireUser(true);
    return ok(await adHistoryCoverage(Object.fromEntries(new URL(req.url).searchParams), user));
  });
}

export function POST(req: Request) {
  return handle(async () => {
    const user = await requireUser(true);
    const body = await req.json().catch(() => { throw new HttpError(400, '请输入补拉日期范围'); });
    const result = await syncAdHistory(body, user);
    return Response.json(result, { status: result.success ? 200 : 502 });
  });
}
