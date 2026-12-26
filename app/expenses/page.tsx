import Link from 'next/link';
import { ZodError } from 'zod';
import { BOSShell } from '@/components/bos/BOSShell';
import { EmptyState } from '@/components/ui/bos';
import { ExpenseWorkbench } from '@/components/expenses/workbench';
import { adminWorkspacePage, jsonForClient } from '@/services/workspace-page';
import { getExpenses, type ExpenseReport } from '@/services/expense-service';
import { HttpError } from '@/lib/auth';
import './expenses.css';

export const dynamic = 'force-dynamic';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { boot, user } = await adminWorkspacePage();
  const params = await searchParams;
  try {
    const data = await getExpenses(params, user);
    return (
      <BOSShell boot={boot}>
        {/* Opening an editor does not change the report. Keep it mounted on close and refresh. */}
        <ExpenseWorkbench
          key={JSON.stringify({ ...params, new: undefined })}
          data={jsonForClient<ExpenseReport>(data)}
        />
      </BOSShell>
    );
  } catch (e) {
    const message =
      e instanceof HttpError
        ? e.message
        : e instanceof ZodError
          ? '请检查月份、币种及筛选内容'
          : '暂时无法读取月账，请稍后重试。';
    return (
      <BOSShell boot={boot}>
        <EmptyState
          title="记账"
          description={message}
          action={
            <Link className="bos-button" href="/expenses">
              重新加载本月
            </Link>
          }
        />
      </BOSShell>
    );
  }
}
