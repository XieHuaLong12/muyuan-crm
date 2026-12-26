import { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle,ok } from '@/lib/http';
import { listTemplates,sendTemplateMessage } from '@/services/whatsapp-template-service';
export const dynamic='force-dynamic';
export async function GET(req:NextRequest){return handle(async()=>ok(await listTemplates(await requireUser(),Object.fromEntries(req.nextUrl.searchParams))));}
export async function POST(req:NextRequest){return handle(async()=>{
  const user=await requireUser();
  const result=await sendTemplateMessage(await req.json(),user);
  const {id,status,sentAt,direction,customerId,conversationId}=result.message;
  return ok({message:{id,status,sentAt,direction,customerId,conversationId},error:'error' in result?result.error:undefined});
});}
