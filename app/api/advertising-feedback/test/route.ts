import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { testAdFeedback } from '@/services/ad-feedback-diagnostics';

export function POST(req: Request) {
  return handle(async () => {
    const user = await requireUser(true);
    const result = await testAdFeedback(await req.json().catch(() => null), user);
    return ok(result);
  });
}
