import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { retryAdFeedback } from '@/services/ad-feedback-diagnostics';

export function POST(req: Request) {
  return handle(async () => {
    const user = await requireUser(true);
    const result = await retryAdFeedback(await req.json().catch(() => null), user);
    if (result.failed) return Response.json({ success: false, error: '重试未被平台接收，请核对回传诊断', data: result }, { status: 502 });
    return ok(result);
  });
}
