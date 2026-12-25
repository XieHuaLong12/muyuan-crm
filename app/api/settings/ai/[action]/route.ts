import type { NextRequest } from 'next/server';
import { adminRequest } from '@/lib/ai-admin-http';
import { action } from '@/services/ai/admin-service';
export const dynamic='force-dynamic';
async function route(req:NextRequest,ctx:{params:Promise<{action:string}>}){
  const params=await ctx.params;
  return adminRequest(req,(user,input)=>action(user,req.method,params.action,input));
}
export {route as GET,route as POST,route as PUT};
