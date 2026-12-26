import { createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { safeEqual } from '@/lib/secret';
import { mkdir, writeFile, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { db } from '@/lib/db';
import { Actor, HttpError } from '@/lib/auth';
import { graphVersion } from '@/lib/meta-graph';
import {assertWaMediaReadable} from './wa-business-service';
import { parseUpload, type DraftUpload } from './inbox-file-service';
import { accessible } from './customer-service';
export const MEDIA_TYPES_ALLOWED = new Set(['image/jpeg','image/png','image/webp','image/gif','application/pdf','audio/mpeg','audio/ogg','audio/ogg; codecs=opus','audio/mp4','audio/wav','audio/aac','audio/amr','video/mp4','text/plain','application/zip','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
export function mediaKind(mimeType:string){return ['image/jpeg','image/png'].includes(mimeType)?'image':['audio/mpeg','audio/mp4','audio/aac','audio/amr','audio/ogg; codecs=opus'].includes(mimeType)?'audio':mimeType==='video/mp4'?'video':'file';}
export const mediaStorageDir = () => process.env.MEDIA_STORAGE_DIR || path.join(process.cwd(),'uploads','whatsapp');
const storage = mediaStorageDir;
function signature(id:string,expires:string){if(!process.env.AUTH_SECRET)throw new HttpError(503,'未配置媒体签名密钥');return createHmac('sha256',process.env.AUTH_SECRET).update(`${id}:${expires}`).digest('hex');}
export function signedMediaUrl(id:string,origin:string){const expires=String(Date.now()+7*86400000);return `${origin}/api/whatsapp/media/${id}?expires=${expires}&token=${signature(id,expires)}`;}
export function verifyMediaToken(id:string,expires:string,token:string){if(!/^\d+$/.test(expires)||Number(expires)<Date.now()||Number(expires)>Date.now()+7*86400000)return false;return safeEqual(token,signature(id,expires));}
const safeFileName=(name:string)=>name.replace(/[\r\n/\\]/g,'_').slice(0,180)||'attachment';
/** Writes the bytes under a fresh key and records the asset; the file is removed again if the record cannot be saved. */
export async function storeMedia(input:{customerId:string;createdBy:string;fileName:string;mimeType:string;buffer:Buffer;draft?:DraftUpload}){
  const key=randomUUID();await mkdir(storage(),{recursive:true});
  await writeFile(path.join(storage(),key),input.buffer,{flag:'wx',mode:0o600});
  try {
    const data={customerId:input.customerId,createdBy:input.createdBy,fileName:safeFileName(input.fileName),mimeType:input.mimeType,storageKey:key,size:input.buffer.length};
    const draft=input.draft;
    if(!draft) return await db.mediaAsset.create({data});
    const {writeRoom}=await import('./inbox-private-service');
    return await writeRoom(draft.actor,draft.target.scope,async(tx,ctx)=>{
      if(draft.actor.id!==data.createdBy || ctx.party?.id!==input.customerId ||
        ctx.input.platform!=='WHATSAPP' || !ctx.input.conversationId || ctx.threadId!==ctx.input.conversationId)
        throw new HttpError(409,'附件的收件人或会话已变化');
      return tx.mediaAsset.create({data:{...data,draftFile:{create:{
        userId:draft.actor.id,businessKey:ctx.assetId,conversationId:ctx.threadId,
      }}}});
    });
  } catch(error) { await unlink(path.join(storage(),key)).catch(()=>{}); throw error; }
}
async function discardMedia(asset:{id:string;storageKey:string}){await db.mediaAsset.delete({where:{id:asset.id}}).catch(()=>{});await unlink(path.join(storage(),asset.storageKey)).catch(()=>{});}
export async function uploadMedia(file:File,customerId:string,user:Actor,target?:unknown){
  const draft=parseUpload(user,customerId,target);
  await accessible(customerId,user);
  if(!MEDIA_TYPES_ALLOWED.has(file.type))throw new HttpError(400,'支持图片、PDF、音视频、Office 文档、ZIP 和文本文件');
  const kind=mediaKind(file.type),maxMB=kind==='image'?5:['audio','video'].includes(kind)?16:20;
  if(!file.size||file.size>maxMB*1024*1024)throw new HttpError(400,`该文件类型须在 1 字节至 ${maxMB} MB 之间`);
  return storeMedia({customerId,createdBy:user.id,draft,fileName:file.name,mimeType:file.type,buffer:Buffer.from(await file.arrayBuffer())});
}
export async function readMedia(id:string){const asset=await db.mediaAsset.findUnique({where:{id}});if(!asset)throw new HttpError(404,'文件不存在');return {asset,buffer:await readFile(path.join(storage(),asset.storageKey)).catch(()=>{throw new HttpError(404,'文件已不可用，请重新上传');})};}

/** Types a browser may render in place; everything else (SVG, HTML, Office…) is only offered as a download. */
const INLINE_TYPES=/^(image\/(jpeg|png|webp|gif)|audio\/[\w.+-]+|video\/(mp4|3gpp))(;.*)?$/;
export const inlineMedia=(mimeType:string)=>INLINE_TYPES.test(mimeType);

// ── Provider media ──
// Files customers send, and files we send from the WhatsApp Business app on the phone (Meta echoes them back).
// Provider links expire (Gupshup gives a urlExpiry; Meta's need a token), so the file is copied into our own
// storage once and then served like any uploaded attachment. Files sent from BOS are stored before sending.
export const MEDIA_MESSAGE_TYPES=new Set(['IMAGE','VIDEO','AUDIO','VOICE','DOCUMENT','FILE','STICKER']);
const LIVE_SOURCES=new Set(['gupshup','cloud_api']);
const MEDIA_MAX_BYTES=32*1024*1024;
// Only the providers' own media hosts are fetched; a webhook can never make the server request an arbitrary address.
const TRUSTED_MEDIA_HOSTS=[/(^|\.)gupshup\.io$/i,/(^|\.)fbsbx\.com$/i,/(^|\.)fbcdn\.net$/i,/(^|\.)whatsapp\.net$/i,/(^|\.)facebook\.com$/i];
const archived=(mediaUrl:string|null)=>!!mediaUrl&&/^\/api\/whatsapp\/media\/[A-Za-z0-9_-]{1,191}$/.test(mediaUrl);
const extensions:Record<string,string>={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','video/mp4':'mp4','video/3gpp':'3gp',
  'audio/ogg':'ogg','audio/mpeg':'mp3','audio/mp4':'m4a','audio/aac':'aac','audio/amr':'amr','application/pdf':'pdf'};

function cleanMime(value:unknown){
  const mime=typeof value==='string'?value.trim().toLowerCase().slice(0,100):'';
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+(;\s*[a-z0-9.+-]+=[a-z0-9.+"-]+)*$/.test(mime)?mime:'';
}
const record=(value:unknown)=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const text=(value:unknown)=>typeof value==='string'&&value.trim()?value.trim():undefined;

type MediaMessage={id:string;source:string;providerAccountId?:string|null;messageType:string;mediaUrl:string|null;mimeType:string|null;fileName:string|null;raw:string};
/** Where the provider keeps this message's file: Gupshup V2 `payload.url`, V3/Cloud `<type>.url` or a Cloud media id. */
export function providerMediaRef(message:MediaMessage){
  if(!LIVE_SOURCES.has(message.source)||!MEDIA_MESSAGE_TYPES.has(message.messageType.toUpperCase()))return null;
  let raw:Record<string,unknown>|null=null;
  try{raw=record(JSON.parse(message.raw));}catch{raw=null;}
  const v2=record(raw?.payload),type=typeof raw?.type==='string'?raw.type:'',cloud=record(raw?.[type]);
  const url=text(message.mediaUrl?.startsWith('https://')?message.mediaUrl:undefined)||text(v2?.url)||text(cloud?.url)||text(cloud?.link);
  const mediaId=text(cloud?.id)||text(v2?.mediaId);
  const mimeType=cleanMime(message.mimeType)||cleanMime(v2?.contentType)||cleanMime(v2?.['content-type'])||cleanMime(cloud?.mime_type);
  const fileName=message.fileName||text(v2?.name)||text(v2?.filename)||text(cloud?.filename);
  return url||mediaId?{url,mediaId,mimeType,fileName}:null;
}

async function readCapped(response:Response){
  const declared=Number(response.headers.get('content-length')||0);
  if(declared>MEDIA_MAX_BYTES)throw new HttpError(413,'文件超过 32 MB，请在手机 WhatsApp 中查看');
  const reader=response.body?.getReader();if(!reader)return Buffer.alloc(0);
  const chunks:Buffer[]=[];let size=0;
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;
    if(size>MEDIA_MAX_BYTES){await reader.cancel().catch(()=>{});throw new HttpError(413,'文件超过 32 MB，请在手机 WhatsApp 中查看');}
    chunks.push(Buffer.from(value));}
  return Buffer.concat(chunks);
}
function trustedUrl(value:string){
  let url:URL;try{url=new URL(value);}catch{return null;}
  return url.protocol==='https:'&&!url.username&&!url.password&&TRUSTED_MEDIA_HOSTS.some(host=>host.test(url.hostname))?url:null;
}
/** Redirects are followed by hand so every hop stays on HTTPS and on a public host name (never an IP or localhost). */
async function download(url:URL,headers:Record<string,string>={}){
  let current=url;
  for(let hop=0;hop<4;hop++){
    let response:Response;
    try{response=await fetch(current,{headers:hop?{}:headers,redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30_000)});}
    catch{throw new HttpError(502,'暂时无法连接 WhatsApp 媒体服务器，请稍后重试');}
    const location=response.status>=300&&response.status<400?response.headers.get('location'):null;
    if(!location)return response;
    let next:URL;try{next=new URL(location,current);}catch{throw new HttpError(502,'媒体文件地址不安全，已拒绝下载');}
    if(!trustedUrl(next.toString()))throw new HttpError(502,'媒体文件地址不安全，已拒绝下载');
    current=next;
  }
  throw new HttpError(502,'媒体文件重定向次数过多，已停止下载');
}
async function cloudAccessToken(accountId?:string|null){
  if(!accountId||process.env.CRM_BLOCK_EXTERNAL==='1')return '';
  const integration=await db.whatsAppIntegration.findFirst({where:{phoneNumberId:accountId,OR:[{tokenExpiresAt:null},{tokenExpiresAt:{gt:new Date()}}]},select:{status:true,encryptedAccessToken:true}});
  if(integration?.status!=='CONNECTED'||!integration.encryptedAccessToken)return '';
  const {decryptWhatsAppAccessToken}=await import('./whatsapp-connect-service');
  try{return decryptWhatsAppAccessToken(integration.encryptedAccessToken);}catch{return '';}
}
async function fetchProviderMedia(message:MediaMessage,ref:NonNullable<ReturnType<typeof providerMediaRef>>){
  const unavailable=new HttpError(404,'媒体文件已过期或无法从 WhatsApp 下载，请在手机 WhatsApp 中查看');
  if(ref.url){
    const url=trustedUrl(ref.url);if(!url)throw new HttpError(400,'媒体文件不在 WhatsApp 服务商域名下，已拒绝下载');
    let response=await download(url);
    // Gupshup links are normally public until urlExpiry; some accounts require the app key.
    const apiKey=process.env.GUPSHUP_API_KEY?.trim();
    if([401,403].includes(response.status)&&apiKey&&/(^|\.)gupshup\.io$/i.test(url.hostname))response=await download(url,{apikey:apiKey});
    if(!response.ok)throw unavailable;
    return {buffer:await readCapped(response),mimeType:cleanMime(response.headers.get('content-type'))};
  }
  if(message.source!=='cloud_api'||!ref.mediaId||!/^[\w-]{1,128}$/.test(ref.mediaId))throw unavailable;
  const token=await cloudAccessToken(message.providerAccountId);if(!token)throw unavailable;
  const meta=await fetch(`https://graph.facebook.com/${graphVersion()}/${ref.mediaId}`,{headers:{Authorization:`Bearer ${token}`},cache:'no-store',signal:AbortSignal.timeout(20_000)})
    .catch(()=>{throw new HttpError(502,'暂时无法连接 WhatsApp 媒体服务器，请稍后重试');});
  const body=await meta.json().catch(()=>({})) as {url?:string;mime_type?:string};
  const url=body.url?trustedUrl(body.url):null;if(!meta.ok||!url)throw unavailable;
  const response=await download(url,{Authorization:`Bearer ${token}`});
  if(!response.ok)throw unavailable;
  return {buffer:await readCapped(response),mimeType:cleanMime(body.mime_type)||cleanMime(response.headers.get('content-type'))};
}

/** Copies a message's photo, video, voice note or document into storage; returns the asset id (idempotent). */
export async function archiveMessageMedia(messageId:string){
  const message=await db.whatsAppMessage.findUnique({where:{id:messageId},select:{id:true,customerId:true,source:true,providerAccountId:true,messageType:true,mediaUrl:true,mimeType:true,fileName:true,raw:true}});
  if(!message)throw new HttpError(404,'消息不存在');
  await assertWaMediaReadable(messageId,'message');
  if(archived(message.mediaUrl))return message.mediaUrl!.slice('/api/whatsapp/media/'.length);
  const ref=providerMediaRef(message);
  if(!ref)throw new HttpError(404,'这条消息没有可下载的文件');
  if(process.env.CRM_BLOCK_EXTERNAL==='1')throw new HttpError(409,'仅可预览本地已有附件，隔离环境不下载外部媒体');
  const file=await fetchProviderMedia(message,ref);
  await assertWaMediaReadable(messageId,'message');
  if(!file.buffer.length)throw new HttpError(404,'媒体文件为空，请在手机 WhatsApp 中查看');
  const mimeType=ref.mimeType||file.mimeType||'application/octet-stream',bare=mimeType.split(';')[0];
  const fileName=ref.fileName||`${message.messageType.toLowerCase()}-${message.id}.${extensions[bare]||'bin'}`;
  const asset=await storeMedia({customerId:message.customerId,createdBy:'SYSTEM',fileName,mimeType,buffer:file.buffer});
  const saved=await db.whatsAppMessage.updateMany({where:{id:message.id,mediaUrl:message.mediaUrl,messageType:message.messageType,customerId:message.customerId},data:{mediaUrl:`/api/whatsapp/media/${asset.id}`,mimeType,fileName:asset.fileName}});
  if(saved.count){await assertWaMediaReadable(messageId,'message');return asset.id;}
  // Another request archived the same file first: keep theirs.
  await discardMedia(asset);
  const winner=await db.whatsAppMessage.findUniqueOrThrow({where:{id:message.id},select:{mediaUrl:true}});
  await assertWaMediaReadable(messageId,'message');
  if(!archived(winner.mediaUrl))throw new HttpError(409,'媒体文件正在保存，请稍后重试');
  return winner.mediaUrl!.slice('/api/whatsapp/media/'.length);
}

/** Opens a message's file for someone allowed to see the customer, copying it from the provider on first view. */
export async function messageMediaAsset(messageId:string,user:Actor){
  z.string().trim().min(1).max(191).parse(messageId);
  const message=await db.whatsAppMessage.findUnique({where:{id:messageId},select:{customerId:true}});
  if(!message)throw new HttpError(404,'消息不存在');
  await accessible(message.customerId,user);
  return archiveMessageMedia(messageId);
}

/** Background copy after a webhook; failures are retried when someone opens the message. */
export async function archiveMessageMediaQuietly(messageIds:string[]){
  for(const id of messageIds){
    try{await archiveMessageMedia(id);}
    catch(error){console.error('[WhatsApp Media] ARCHIVE_DEFERRED',error instanceof HttpError?error.status:'NETWORK');}
  }
}

/** The link the chat shows for a message's file: archived copy, on-demand copy for live media (received or sent from the phone), or none. */
export function messageMediaHref(message:Pick<MediaMessage,'id'|'source'|'messageType'|'mediaUrl'>){
  if(message.messageType==='DELETED')return null;
  if(archived(message.mediaUrl))return message.mediaUrl;
  if(LIVE_SOURCES.has(message.source)&&MEDIA_MESSAGE_TYPES.has(message.messageType.toUpperCase()))return `/api/whatsapp/messages/${message.id}/media`;
  return null;
}
