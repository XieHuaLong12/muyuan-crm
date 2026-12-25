import { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { ok, handle } from '@/lib/http';
import { sameOrigin } from '@/services/assistant/guard-service';
import { artifactRead, artifactWrite } from '@/services/assistant/artifacts-service';
export const dynamic='force-dynamic';
export const runtime='nodejs';
type Context={params:Promise<{path?:string[]}>};
export function GET(req:NextRequest,ctx:Context){return handle(async()=>ok(await artifactRead(await requireUser(),await ctx.params,Object.fromEntries(req.nextUrl.searchParams))));}
export function POST(req:NextRequest,ctx:Context){return handle(async()=>{sameOrigin(req);return ok(await artifactWrite(await requireUser(),await ctx.params,await req.json(),'POST'));});}
export function PATCH(req:NextRequest,ctx:Context){return handle(async()=>{sameOrigin(req);return ok(await artifactWrite(await requireUser(),await ctx.params,await req.json(),'PATCH'));});}
