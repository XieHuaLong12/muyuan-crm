import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { sameOrigin } from '@/services/assistant/guard-service';
import { setPinned } from '@/services/assistant/artifacts-service';
export const dynamic='force-dynamic';
export function PATCH(req:Request,ctx:{params:Promise<{id:string}>}){return handle(async()=>{sameOrigin(req);return ok(await setPinned(await requireUser(true),(await ctx.params).id,await req.json()));});}
