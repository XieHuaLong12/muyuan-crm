import { Dashboard } from '@/components/bos-v2/Dashboard';
import { adminWorkspacePage } from '@/services/workspace-page';
export const dynamic = 'force-dynamic';

export default async function Page() {
  const { boot } = await adminWorkspacePage();
  return <Dashboard boot={boot} />;
}
