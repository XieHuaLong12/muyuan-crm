import { BOSShell } from '@/components/bos/BOSShell';
import { TemplateAnalyticsPage } from '@/components/outreach/TemplateAnalyticsPage';
import { templateFilter } from '@/lib/template-analytics';
import { templateAnalytics } from '@/services/template-analytics-service';
import { workspacePage } from '@/services/workspace-page';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { user, boot } = await workspacePage();
  const query = templateFilter.safeParse(await searchParams);
  const data = await templateAnalytics(user, query.success ? query.data : {});
  const initialError = query.success ? '' : '链接中的筛选条件无效，已显示近 30 天全部等级的数据。';
  return <BOSShell boot={boot}><TemplateAnalyticsPage data={data} initialError={initialError} /></BOSShell>;
}
