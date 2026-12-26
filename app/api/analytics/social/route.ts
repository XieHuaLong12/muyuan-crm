import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { socialAnalytics } from '@/services/social-analytics-service';

export function GET(req: Request) {
  return handle(async () =>
    ok(await socialAnalytics(await requireUser(true), Object.fromEntries(new URL(req.url).searchParams))),
  );
}
