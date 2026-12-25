import { requireUser } from '@/lib/auth';
import { ok, handle } from '@/lib/http';
import { exportStatus } from '@/services/assistant/exports-service';
export const dynamic='force-dynamic';
export function GET(req:Request,ctx:{params:Promise<{id:string}>}){return handle(async()=>ok(await exportStatus(await requireUser(),(await ctx.params).id)));}
