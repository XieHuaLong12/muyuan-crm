import { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { sendWhatsAppMessage } from '@/services/whatsapp-message-service';
export const dynamic = 'force-dynamic';
export async function POST(req: NextRequest) {
  return handle(async () => {
    const user = await requireUser();
    const result=await sendWhatsAppMessage(await req.json(),user,req.nextUrl.origin);
    const {id,status,sentAt,direction,customerId,conversationId}=result.message;
    return ok({message:{id,status,sentAt,direction,customerId,conversationId},
      error:'error' in result?result.error:undefined});
  });
}
