import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { readLegacyWa } from '@/services/inbox-private-service';

export async function POST(req: Request) {
  return handle(async () => {
    const user = await requireUser();
    return ok(await readLegacyWa(user, await req.json()));
  });
}
