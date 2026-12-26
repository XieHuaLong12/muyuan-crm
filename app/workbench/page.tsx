import { BOSShell } from '@/components/bos/BOSShell';
import { DailyWorkspace } from '@/components/crm-today';
import { workspacePage } from '@/services/workspace-page';

export const dynamic = 'force-dynamic';
export default async function WorkbenchPage() {
  const { boot, user } = await workspacePage();
  return <BOSShell boot={boot}><DailyWorkspace key={user.id} admin={user.role==='ADMIN'} /></BOSShell>;
}
