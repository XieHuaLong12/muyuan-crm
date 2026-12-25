import type { NextRequest } from 'next/server';
import { handle,ok } from './http';
import { HttpError, requireUser } from './auth';
import { sameOrigin } from './whatsapp-web-sync-http';

export function adminRequest(req:NextRequest,handler:(user:Awaited<ReturnType<typeof requireUser>>,input:unknown)=>Promise<unknown>){
  return handle(async()=>{
    const user=await requireUser(true);
    let input:unknown=Object.fromEntries(req.nextUrl.searchParams);
    if(req.method!=='GET'){
      sameOrigin(req);
      if(!req.headers.get('content-type')?.startsWith('application/json'))throw new HttpError(415,'仅接受 JSON');
      if(req.nextUrl.search)throw new HttpError(400,'不接受额外参数');
      const data=await req.text();
      if(Buffer.byteLength(data)>32768)throw new HttpError(413,'配置过长');
      try{input=JSON.parse(data);}catch{throw new HttpError(400,'配置格式无效');}
    }
    const res=ok(await handler(user,input));
    res.headers.set('Cache-Control','private, no-store');
    return res;
  });
}
