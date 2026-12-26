import { NextRequest } from 'next/server';
import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { listWhatsAppMessages } from '@/services/whatsapp-message-service';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  return handle(async () => {
    const user = await requireUser();
    const id=z.string().trim().min(1).max(191);
    const {customerId,before,conversationId,businessKey}=z.object({customerId:id,before:id.optional(),conversationId:id.optional(),
      businessKey:z.string().length(64).optional()}).parse(Object.fromEntries(req.nextUrl.searchParams));
    const page=await listWhatsAppMessages(customerId,user,before,conversationId,businessKey);
    // Do not expose origin URLs, attachment descriptors or internal provider identifiers.
    const {providerAccountId,...visible}=page;void providerAccountId;
    return ok({...visible,messages:page.messages.map(({attachmentMetadata,...m})=>{void attachmentMetadata;return m;})});
  });
}
