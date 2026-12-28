import {loginHref} from '@/lib/workspace-return';
import {headers} from 'next/headers';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { retryDbRead } from '@/lib/db-runtime';
import { currentUser } from '@/lib/auth';
import { workspaceBootstrap } from './sales-workspace-service';
export const workspacePage=cache(async()=>{const user=await retryDbRead('workspace.session', currentUser);if(!user)redirect(loginHref((await headers()).get('x-muyuan-return')||''));return {user,boot:await workspaceBootstrap(user)};});
export const adminWorkspacePage=cache(async()=>{const user=await retryDbRead('workspace.session', currentUser);if(!user)redirect(loginHref((await headers()).get('x-muyuan-return')||''));if(user.role!=='ADMIN')redirect('/sales?access=restricted');return {user,boot:await workspaceBootstrap(user)};});
export function jsonForClient<T>(value:unknown):T{return JSON.parse(JSON.stringify(value));}
