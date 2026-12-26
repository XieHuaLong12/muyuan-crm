import { handle, ok } from '@/lib/http';
import { deauthorizeSocial } from '@/services/social-accounts-service';
export const dynamic = 'force-dynamic';
export async function POST(req: Request) {
  return handle(async () => {
    const data = await req.formData();
    await deauthorizeSocial(data.get('signed_request'));
    return ok({ received: true });
  });
}
