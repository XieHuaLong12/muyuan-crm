import { handle, ok } from '@/lib/http';
import { requireUser, HttpError } from '@/lib/auth';
import { confirmExpensePlan } from '@/services/expense-write-service';

export function POST(req: Request) {
  return handle(async () => {
    const user = await requireUser(true);
    const input = await req.json().catch(() => {
      throw new HttpError(400, '请核对提交内容');
    });
    return ok(await confirmExpensePlan(input, user));
  });
}
