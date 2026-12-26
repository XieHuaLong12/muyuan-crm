import { handle, ok } from '@/lib/http';
import { requireUser, HttpError } from '@/lib/auth';
import { expenseReferences } from '@/services/expense-service';

export function POST(req: Request) {
  return handle(async () => {
    const user = await requireUser(true);
    const input = await req.json().catch(() => {
      throw new HttpError(400, '请核对查询内容');
    });
    return ok(await expenseReferences(input, user));
  });
}
