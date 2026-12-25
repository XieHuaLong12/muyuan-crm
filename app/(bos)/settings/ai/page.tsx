import { notFound } from 'next/navigation';
import { adminWorkspacePage } from '@/services/workspace-page';
import { BOSShell } from '@/components/bos/BOSShell';
import { ModelManager } from '@/components/ai/model-manager';
import './management.css';

export default async function Page(){
  const {boot}=await adminWorkspacePage();
  if(!boot.aiManagement)notFound();
  return <BOSShell boot={boot}><ModelManager/></BOSShell>;
}
