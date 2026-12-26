import { handle, ok } from '@/lib/http';
import { requireUser } from '@/lib/auth';
import { advertisingAccounts } from '@/services/meta-ad-history-service';

export const dynamic = 'force-dynamic';
export function GET() {
  return handle(async () => ok(await advertisingAccounts(await requireUser(true))));
}
