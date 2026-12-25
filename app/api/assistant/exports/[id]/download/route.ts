import { requireUser } from '@/lib/auth';
import { handle } from '@/lib/http';
import { downloadFile } from '@/services/assistant/exports-service';
export const dynamic='force-dynamic';
export function GET(req:Request,ctx:{params:Promise<{id:string}>}){return handle(async()=>{
  const {bytes,headers}=await downloadFile(await requireUser(),(await ctx.params).id);
  return new Response(bytes,{headers});
});}
