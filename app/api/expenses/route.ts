import { handle, ok } from '@/lib/http';
import { requireUser, HttpError } from '@/lib/auth';
import { expenseCsv, getExpenses, expenseAcquisition } from '@/services/expense-service';
import { createExpense } from '@/services/expense-write-service';

export const dynamic = 'force-dynamic';

export function GET(req: Request) {
  return handle(async () => {
    const user = await requireUser(true);
    const query = Object.fromEntries(new URL(req.url).searchParams);
    if (query.format === 'csv') {
      const file = await expenseCsv(query, user);
      return new Response(file.text, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${file.name}"`,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    const data = query.view === 'cost' ? await expenseAcquisition(query, user) : await getExpenses(query, user);
    return ok(data);
  });
}
export function POST(req: Request) {
  return handle(async () => {
    const user = await requireUser(true);
    return ok(
      await createExpense(
        await req.json().catch(() => {
          throw new HttpError(400, '请核对费用内容');
        }),
        user,
      ),
      201,
    );
  });
}
