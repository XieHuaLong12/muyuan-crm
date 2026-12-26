import { z } from 'zod';
import { afterResponse } from '@/lib/after-response';
import { type Actor, HttpError } from '@/lib/auth';
import { db } from '@/lib/db';
import { asBranch, exportOptions, key, type Format } from '@/lib/assistant-canvas';
import { requireAssistant } from './guard-service';
import { getArtifact } from './artifacts-service';

const formats=z.enum(['png','svg','xlsx','csv','pdf','md','html','json','docx','pptx']);
const spec=z.object({baseRevision:z.number().int().positive(),format:formats,nodeId:key.optional()}).strict();
const mime:Record<Format,string>={
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',csv:'text/csv; charset=utf-8',pdf:'application/pdf',
  json:'application/json',md:'text/markdown; charset=utf-8',svg:'image/svg+xml',png:'image/png',html:'text/html; charset=utf-8'
};
const expired=()=>new HttpError(404,'文件不可用或已过期，请从作品重新导出');
const jobFields={id:true,artifactId:true,revision:true,format:true,nodeId:true,createdAt:true,expiresAt:true,status:true} as const;
const fileName=(title:string,format:Format)=>title.replace(/[^\p{L}\p{N} _-]/gu,'_').slice(0,60)+'_木远.'+format;
async function readJob(user:Actor,id:unknown) {
  requireAssistant('canvas');
  const job=await db.assistantExport.findFirst({where:{id:key.parse(id),ownerId:user.id,expiresAt:{gt:new Date()}},select:jobFields});
  if(!job)throw expired();
  const a=await getArtifact(user,job.artifactId,job.revision);
  const artwork=job.nodeId?asBranch(a,job.nodeId):a;
  const format=formats.parse(job.format);
  if(!exportOptions[a.kind].includes(format))throw expired();
  return {job,artwork,format,filename:fileName(artwork.title,format)};
}

export async function requestExport(user:Actor,id:unknown,input:unknown) {
  const v=spec.parse(input);
  const a=await getArtifact(user,id,undefined,false);
  if(a.revision!==v.baseRevision)throw new HttpError(409,'请保存最新版本后再导出');
  if(!exportOptions[a.kind].includes(v.format))throw new HttpError(400,'作品不支持此格式');
  if(v.nodeId&&(a.kind!=='mindmap'||!a.content.nodes.some(n=>n.id===v.nodeId)))throw new HttpError(400,'分支已变化');
  const job=await db.$transaction(async tx=>{
    const now=new Date();
    await tx.assistantExport.updateMany({where:{expiresAt:{lt:now},status:{not:'EXPIRED'}},data:{file:null,status:'EXPIRED'}});
    await tx.assistantExport.updateMany({where:{ownerId:user.id,status:{in:['QUEUED','RUNNING']},createdAt:{lt:new Date(Date.now()-180000)}},data:{status:'FAILED'}});
    if(await tx.assistantExport.count({where:{ownerId:user.id,status:{in:['QUEUED','RUNNING']}}})>=3)throw new HttpError(429,'导出任务较多，请稍后再试');
    return tx.assistantExport.create({data:{ownerId:user.id,artifactId:a.id,revision:a.revision,format:v.format,
      nodeId:v.nodeId,status:'QUEUED',expiresAt:new Date(Date.now()+15*60_000)},select:jobFields});
  });
  afterResponse(()=>renderExport(user,job.id));
  return job;
}

export async function renderExport(user:Actor,id:unknown) {
  const jobId=key.parse(id);
  const where={id:jobId,ownerId:user.id};
  const claim=await db.$transaction(tx=>tx.assistantExport.updateMany({where:{...where,status:'QUEUED'},data:{status:'RUNNING'}}));
  if(!claim.count)return;
  try {
    const actor=await db.user.findFirst({where:{id:user.id,isActive:true,role:user.role},select:{id:true,name:true,email:true,role:true}});
    if(!actor)throw expired();
    const {artwork,format}=await readJob(actor,jobId);
    const file=await (await import('./office-service')).renderFile(artwork,format);
    if(!file.length||file.length>20_000_000)throw new HttpError(413,'文件过大，请分批导出');
    await readJob(actor,jobId);
    await db.$transaction(tx=>tx.assistantExport.updateMany({where:{...where,status:'RUNNING',expiresAt:{gt:new Date()}},data:{status:'READY',file:new Uint8Array(file)}}));
  } catch (error) {
    const status=error instanceof HttpError && error.status===413?'TOO_LARGE':'FAILED';
    await db.$transaction(tx=>tx.assistantExport.updateMany({where:{...where,status:'RUNNING'},data:{status,file:null}}));
  }
}

export async function exportStatus(user:Actor,id:unknown) {
  const {job,filename}=await readJob(user,id);
  const stale=['QUEUED','RUNNING'].includes(job.status)&&Date.now()-job.createdAt.getTime()>180_000;
  return {...job,status:stale?'FAILED':job.status,filename};
}
export async function downloadFile(user:Actor,id:unknown) {
  const {job,format,filename}=await readJob(user,id);
  const r=await db.assistantExport.findFirst({where:{id:job.id,ownerId:user.id,status:'READY',expiresAt:{gt:new Date()}},select:{file:true}});
  if(!r?.file)throw expired();
  await readJob(user,id);
  return {bytes:new Uint8Array(r.file),headers:{
    'Content-Type':mime[format],'Content-Disposition':`attachment; filename="BOS.${format}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"
  }};
}
