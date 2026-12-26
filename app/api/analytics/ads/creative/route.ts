import { handle, ok } from '@/lib/http';
import { requireUser, HttpError } from '@/lib/auth';
import { refreshCreative } from '@/services/ad-creative-service';

export function POST(req: Request) {
  return handle(async () => {
    const user = await requireUser(true);
    const raw = await req.json().catch(() => {
      throw new HttpError(400, '请核对账户与广告');
    });
    return ok(await refreshCreative(raw, user));
  });
}
