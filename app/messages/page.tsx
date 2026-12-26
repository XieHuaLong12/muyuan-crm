import { BOSShell } from '@/components/bos/BOSShell';
import { MessageCenter } from '@/components/messages/MessageCenter';
import {workspacePage} from '@/services/workspace-page';

export const dynamic = 'force-dynamic';

export default async function Page(){
  const {user,boot}=await workspacePage();
  return <BOSShell boot={boot}>
    <MessageCenter key={user.id} actorId={user.id} timezone={boot.settings.timezone} admin={user.role==='ADMIN'}
      isolated={process.env.CRM_BLOCK_EXTERNAL==='1'}/>
  </BOSShell>;
}
