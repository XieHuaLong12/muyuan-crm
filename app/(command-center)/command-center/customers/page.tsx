import { Profiles } from '@/components/crm-analytics';
import { profileStats } from '@/services/crm-report-service';
import { BOSShell } from '@/components/bos/BOSShell';
import { adminWorkspacePage } from '@/services/workspace-page';

export const dynamic='force-dynamic';
export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|undefined>>}){
  const {user,boot}=await adminWorkspacePage();
  const stats=await profileStats(user,await searchParams);
  return <BOSShell boot={boot}><Profiles stats={stats}/></BOSShell>;
}
