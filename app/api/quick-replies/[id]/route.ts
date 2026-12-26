import { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle,ok } from '@/lib/http';
import { deleteQuickReply,updateQuickReply,favoriteQuickReply } from '@/services/quick-reply-service';
export const dynamic='force-dynamic';
type Ctx={params:Promise<{id:string}>};
export async function PATCH(req:NextRequest,ctx:Ctx){return handle(async()=>{const user=await requireUser();const {id}=await ctx.params;const input=await req.json();return ok(input?.action==='favorite'?await favoriteQuickReply(user,id,input):await updateQuickReply(user,id,input));});}
export async function DELETE(req:NextRequest,ctx:Ctx){return handle(async()=>{const user=await requireUser();return ok(await deleteQuickReply(user,(await ctx.params).id,req.nextUrl.searchParams.get('version')));});}
