import { handle, ok } from '@/lib/http';
import { requireUser } from '@/lib/auth';
import { verifyAdvertisingAccount } from '@/services/meta-ads-service';

export function POST(_: Request, { params }: { params: Promise<{ accountId: string }> }) {
  return handle(async () => ok(await verifyAdvertisingAccount((await params).accountId, await requireUser(true))));
}
