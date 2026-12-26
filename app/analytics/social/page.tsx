import Link from 'next/link';
import { ZodError } from 'zod';
import { BOSShell } from '@/components/bos/BOSShell';
import { EmptyState, Header } from '@/components/ui/bos';
import { SocialAnalytics } from '@/components/metrics/social-analytics';
import { adminWorkspacePage } from '@/services/workspace-page';
import { socialAnalytics } from '@/services/social-analytics-service';

export const dynamic = 'force-dynamic';
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { user, boot } = await adminWorkspacePage();
  const params = await searchParams;
  const report = await socialAnalytics(user, params).catch((error) => {
    if (error instanceof ZodError) return error;
    throw error;
  });
  return (
    <BOSShell boot={boot}>
      {report instanceof ZodError ? (
        <>
          <Header title="社交互动" />
          <EmptyState
            title="请调整查询范围"
            description={report.issues[0].message}
            action={<Link href="/analytics/social">恢复近 30 天</Link>}
          />
        </>
      ) : (
        <SocialAnalytics data={report} />
      )}
    </BOSShell>
  );
}
