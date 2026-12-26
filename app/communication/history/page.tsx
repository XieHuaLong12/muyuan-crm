import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BOSShell } from '@/components/bos/BOSShell';
import { Header } from '@/components/ui/bos';
import { CommunicationHistory } from '@/components/bos-v2/CommunicationHistory';
import { adminWorkspacePage } from '@/services/workspace-page';
import { communicationHistory } from '@/services/communication-history-service';

export const dynamic = 'force-dynamic';
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { user, boot } = await adminWorkspacePage();
  const query = await searchParams;
  const data = await communicationHistory(user, query);
  if (query.customer && !data.selected) notFound();
  return (
    <BOSShell boot={boot}>
      <div className="bos-v2-page">
        <Header
          title="历史沟通"
          description="按负责人和客户核对已保存的 WhatsApp 记录。"
          actions={
            <Link href="/messages" className="bos-button">
              返回收件箱
            </Link>
          }
        />
        <CommunicationHistory data={data} timezone={boot.settings.timezone} />
      </div>
    </BOSShell>
  );
}
