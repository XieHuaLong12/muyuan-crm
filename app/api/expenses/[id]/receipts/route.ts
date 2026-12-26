import { handle, ok } from '@/lib/http';
import { requireUser, HttpError } from '@/lib/auth';
import { expenseReceiptSize } from '@/lib/expense';
import { uploadExpenseReceipt } from '@/services/expense-write-service';

export function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const user = await requireUser(true);
    const bytes = Number(req.headers.get('content-length'));
    if (!bytes || bytes > expenseReceiptSize + 32768) throw new HttpError(413, '请上传一份 4 MB 以内的凭证');
    const form = await req.formData().catch(() => {
      throw new HttpError(400, '请核对上传格式');
    });
    return ok(await uploadExpenseReceipt((await params).id, form, user), 201);
  });
}
