import { z } from 'zod';
import { HttpError, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';

export const objectId = z.string().trim().max(191).regex(/^[a-zA-Z0-9_-]+$/, '记录编号不正确');
export const assistantFlags = () => ({
  enabled: process.env.AI_ASSISTANT_ENABLED === 'true',
  writes: process.env.AI_ASSISTANT_WRITES_ENABLED === 'true',
  canvas: process.env.AI_ASSISTANT_CANVAS_ENABLED === 'true',
});

export function requireAssistant(mode?: 'writes' | 'canvas') {
  const flags = assistantFlags();
  if (!flags.enabled) throw new HttpError(404, '助手未启用');
  if (mode && !flags[mode]) throw new HttpError(403, mode === 'writes' ? '已暂停业务修改，请重新预览后再确认' : '创作画布未启用');
}

export function sameOrigin(req: Request) {
  const origin = req.headers.get('origin');
  const host = req.headers.get('host') || new URL(req.url).host;
  if (!origin || !['https://' + host, 'http://' + host].includes(origin) ||
    req.headers.get('sec-fetch-site') === 'cross-site') throw new HttpError(403, '请求来源不受信任');
  if (Number(req.headers.get('content-length')) > 4_000_000) throw new HttpError(413, '请求内容过大，请缩小范围');
}

export async function ownedThread(user: Actor, value: unknown) {
  requireAssistant();
  const row = await db.assistantThread.findFirst({where:{id:objectId.parse(value),ownerId:user.id,archivedAt:null}});
  if (!row) throw new HttpError(404,'会话不可用');
  return row;
}
