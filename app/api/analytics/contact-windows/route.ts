import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { contactWindowReport } from '@/services/contact-window-service';

export function GET(req: Request) {
  return handle(async () =>
    ok(await contactWindowReport(await requireUser(true), Object.fromEntries(new URL(req.url).searchParams))),
  );
}
