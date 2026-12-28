import { loginHref } from '@/lib/workspace-return';
import { headers } from 'next/headers';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { retryDbRead } from '@/lib/db-runtime';
import { currentUser } from '@/lib/auth';
import { workspaceBootstrap } from './sales-workspace-service';

function loadPage(admin: boolean) {
  return retryDbRead('workspace.page', async () => {
    const user = await currentUser();
    if (!user) redirect(loginHref((await headers()).get('x-muyuan-return') || ''));
    if (admin && user.role !== 'ADMIN') redirect('/sales?access=restricted');
    return { user, boot: await workspaceBootstrap(user) };
  });
}
export const workspacePage = cache(() => loadPage(false));
export const adminWorkspacePage = cache(() => loadPage(true));
export function jsonForClient<T>(value:unknown):T{return JSON.parse(JSON.stringify(value));}
