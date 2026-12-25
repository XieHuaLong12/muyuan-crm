import { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { actionRoute } from '@/services/assistant/action-http-service';
function privateResponse(data:unknown){
  const res=ok(data); res.headers.set('Cache-Control','private, no-store'); return res;
}
export const dynamic='force-dynamic';
type Context={params:Promise<{path?:string[]}>};
export async function GET(req:NextRequest,ctx:Context) {
  return handle(async()=>privateResponse(await actionRoute(await requireUser(),'work-logs',await ctx.params,Object.fromEntries(req.nextUrl.searchParams),'GET')));
}
