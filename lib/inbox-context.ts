import { z } from 'zod';

export const defaultInboxSort = 'LATEST';
export const inboxSort = z.enum(['LATEST', 'OLDEST', 'EXPIRING']).default(defaultInboxSort);
export const rowId = z.string().trim().min(1).max(191);
export const signature = z.string().regex(/^[0-9a-f]{64}$/);
export const messageScope = z.discriminatedUnion('platform', [
  z
    .object({
      platform: z.literal('WHATSAPP'),
      customerId: rowId,
      conversationId: rowId.optional(),
      archive: rowId.optional(),
      businessKey: signature.optional(),
      audience: z.literal('DM'),
    })
    .strict(),
  z
    .object({ platform: z.literal('SOCIAL'), threadId: rowId, assetId: rowId, audience: z.enum(['PUBLIC', 'INVITE', 'DM']) })
    .strict(),
]);
export type MessageScope = z.infer<typeof messageScope>;
export const languages = [
  '英语',
  '中文',
  '西班牙语',
  '法语',
  '德语',
  '葡萄牙语',
  '阿拉伯语',
  '俄语',
  '日语',
  '韩语',
  '意大利语',
  '荷兰语',
  '越南语',
  '泰语',
  '印尼语',
  '马来语',
  '土耳其语',
  '波兰语',
  '印地语',
] as const;
export const languageInput = z
  .string()
  .trim()
  .max(46)
  .regex(/^[\p{L}\s-]*$/u, '请填写语言名称');
export const audienceLabel = { DM: '私信', PUBLIC: '公开回复', INVITE: '私下邀请' };
export type NoteRow = { id: string; starred: boolean; note: string; version: number };
export type TranslationRow = {
  id: string;
  state: string;
  text: string;
  provider: string;
  target: string;
  model: string;
  error: string;
  at: string;
  revision: string;
};
export type ConversationDraft = { text: string; original: string; kind: 'manual' | 'quick' | 'draft'; attachments: string[] };
export const emptyDraft: ConversationDraft = { text: '', original: '', kind: 'manual', attachments: [] };
export type PrivateRoom = {
  snapshot: string;
  latest: string | null;
  draft: ConversationDraft;
  version: number;
  stale: boolean;
  attachments: { id: string; fileName: string; mimeType: string; size: number }[];
  notes: NoteRow[];
  translations: TranslationRow[];
  preference: { language: string; autoTranslate: boolean; suggested: string; source: string; since: string | null };
};
export type SearchHit = { id: string; text: string; at: string; file: string; direction: string; starred: boolean };
export type RoomSearch = { items: SearchHit[]; next: string | null };
export type AssistMode = 'suggest' | 'polish' | 'translate' | 'back' | 'summary';
export type AssistResult = {
  proof?: string;
  scene: string;
  provider: string;
  model: string;
  requestId: string;
  basedOnMessageId: string | null;
  snapshot: string;
  draft: string;
  meaningZh: string;
  reason: string;
  missingFacts: string[];
  riskFlags: string[];
  nextAction: string;
  sourceMessageIds: string[];
  sourceRecordIds: string[];
  versions: { label: string; text: string; meaningZh: string }[];
  summary: { label: string; text: string; sourceMessageIds: string[] }[];
};
export type SceneHealth = {
  scene: string;
  label: string;
  configured: boolean;
  enabled: boolean;
  available: boolean;
  reason: string;
  model: string;
  provider: string;
  success: { at: string; provider: string; model: string } | null;
  failure: { at: string; reason: string; provider: string; model: string } | null;
};
