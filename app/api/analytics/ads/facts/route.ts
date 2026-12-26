import { HttpError, requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { adFactDetail } from '@/services/identity-analytics-service';

export function POST(req: Request) {
  return handle(async () => {
    const user = await requireUser(true);
    const input = await req.json().catch(() => {
      throw new HttpError(400, '请核对广告查询范围');
    });
    return ok(await adFactDetail(input, user));
  });
}
