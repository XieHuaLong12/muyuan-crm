import {redirect} from 'next/navigation';
import { BOSShell } from '@/components/bos/BOSShell';
import { MessageCenter } from '@/components/messages/MessageCenter';
import {workspacePage} from '@/services/workspace-page';

export const dynamic = 'force-dynamic';

export default async function Page({searchParams}:{searchParams:Promise<{filter?:string}>}){
  const {user,boot}=await workspacePage();
  if(user.role!=='ADMIN'&&(await searchParams).filter==='unmatched')redirect('/sales?access=restricted');
  return <BOSShell boot={boot}>
    <MessageCenter key={user.id} actorId={user.id} timezone={boot.settings.timezone} admin={user.role==='ADMIN'}
      isolated={process.env.CRM_BLOCK_EXTERNAL==='1'}/>
  </BOSShell>;
}
