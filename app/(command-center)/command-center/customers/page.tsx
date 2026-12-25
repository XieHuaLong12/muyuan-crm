import {Profiles} from '@/components/crm-analytics';
import {profileStats} from '@/services/crm-report-service';
import { BOSShell } from '@/components/bos/BOSShell';
import { CustomerAnalytics } from '@/components/bos-v2/CustomerAnalytics';
import { adminWorkspacePage } from '@/services/workspace-page';
import { customerAnalytics } from '@/services/customer-analytics-service';

export const dynamic = 'force-dynamic';

/** 客户分析: the period's new leads by grade, the funnel per grade, and where the good ones come from. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { user, boot } = await adminWorkspacePage();
  const params=await searchParams;
  const data = await customerAnalytics(user,params);
  const stats=await profileStats(user,data,params.scope==='ads');
  return <BOSShell boot={boot}><Profiles stats={stats}/><details className="v-advanced" open={params.view==='funnel'}><summary>经营分析 · A / B 有效口径、历史漏斗、归属与更多筛选</summary><CustomerAnalytics data={data} /></details></BOSShell>;
}
