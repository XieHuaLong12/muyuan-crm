import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { listArtifacts } from '@/services/assistant/artifacts-service';
export const dynamic='force-dynamic';
export function GET(){return handle(async()=>ok(await listArtifacts(await requireUser(true),{pinned:'1'})));}
