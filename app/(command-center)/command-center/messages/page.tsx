import Link from 'next/link';
import { ZodError } from 'zod';
import { BOSShell } from '@/components/bos/BOSShell';
import { Header, EmptyState } from '@/components/ui/bos';
import { ContactWindows } from '@/components/metrics/contact-windows';
import { adminWorkspacePage } from '@/services/workspace-page';
import { contactWindowReport } from '@/services/contact-window-service';

export const dynamic = 'force-dynamic';
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { user, boot } = await adminWorkspacePage();
  const params = await searchParams;
  const data = await contactWindowReport(user, params).catch((error) => {
    if (error instanceof ZodError) return error;
    throw error;
  });
  return (
    <BOSShell boot={boot}>
      {data instanceof ZodError ? (
        <>
          <Header title="消息与时段" />
          <EmptyState
            title="请调整查询范围"
            description={data.issues[0].message}
            action={<Link href="/command-center/messages">恢复近 30 天</Link>}
          />
        </>
      ) : (
        <ContactWindows data={data} />
      )}
    </BOSShell>
  );
}
