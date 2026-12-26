import { handle } from '@/lib/http';
import { requireUser } from '@/lib/auth';
import { getExpenseReceipt } from '@/services/expense-write-service';

export const dynamic = 'force-dynamic';
export function GET(_: Request, { params }: { params: Promise<{ id: string; receiptId: string }> }) {
  return handle(async () => {
    const user = await requireUser(true);
    const { id, receiptId } = await params;
    const file = await getExpenseReceipt(id, receiptId, user);
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        'Content-Type': file.mime,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  });
}
