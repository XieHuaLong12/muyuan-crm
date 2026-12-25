import { after, NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle,ok } from '@/lib/http';
import { sameOrigin } from '@/services/assistant/guard-service';
import { dispatch } from '@/services/assistant/conversation-service';
export const dynamic='force-dynamic';
type Context={params:Promise<{path?:string[]}>};
function request(req:NextRequest,ctx:Context,method:'GET'|'POST'|'PATCH'){
  return handle(async()=>{
    const user=await requireUser();
    if(method!=='GET')sameOrigin(req);
    const data=await dispatch(user,'threads',await ctx.params,method,method==='GET'?{}:await req.json().catch(()=>null),Object.fromEntries(req.nextUrl.searchParams),fn=>after(fn));
    const res=ok(data);res.headers.set('Cache-Control','private, no-store');return res;
  });
}
export const GET=(req:NextRequest,ctx:Context)=>request(req,ctx,'GET');
export const POST=(req:NextRequest,ctx:Context)=>request(req,ctx,'POST');
export const PATCH=(req:NextRequest,ctx:Context)=>request(req,ctx,'PATCH');
