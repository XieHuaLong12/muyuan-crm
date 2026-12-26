import { handle, ok } from '@/lib/http';
import { requireUser, HttpError } from '@/lib/auth';
import { editExpense, expenseDetail } from '@/services/expense-write-service';

export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ id: string }> };

export function GET(_: Request, { params }: Context) {
  return handle(async () => ok(await expenseDetail((await params).id, await requireUser(true))));
}
export function PATCH(req: Request, { params }: Context) {
  return handle(async () => {
    const user = await requireUser(true);
    const value = await req.json().catch(() => {
      throw new HttpError(400, '请核对费用内容');
    });
    return ok(await editExpense((await params).id, value, user));
  });
}
