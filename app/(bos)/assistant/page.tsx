import { notFound } from 'next/navigation';
import { BOSShell } from '@/components/bos/BOSShell';
import { workspacePage } from '@/services/workspace-page';
import { assistantFlags } from '@/services/assistant/guard-service';
export const dynamic='force-dynamic';
export default async function Page(){
  const {boot}=await workspacePage();
  if(!assistantFlags().enabled)notFound();
  return <BOSShell boot={boot}><span className="bos-sr-only">木远智能工作助手</span></BOSShell>;
}
