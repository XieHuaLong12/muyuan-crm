import type { unifiedRooms } from '@/services/inbox-rooms-service';
import type { SocialMessage, SocialThread } from '@/lib/social-contract';
import type { Thread, ChatMessage } from './types';
export type Rooms = Awaited<ReturnType<typeof unifiedRooms>>;
export type Room = Rooms['items'][number];
export type Business = Rooms['businesses'][number];
export type Selection = { social?: string; customer?: string; conversation?: string; archive?: string; businessKey?: string };
export type CenterProps = { actorId: string; timezone: string; admin: boolean; isolated: boolean };
export type ChannelProps = CenterProps & {
  selection: Selection;
  businesses: Business[];
  singleWa?: string;
  onOpen: (target: Selection) => void;
  onResolve: (requested: Selection, target: Selection) => void;
  onBack: () => void;
  onChanged: () => void;
  fullscreen: boolean;
  toggleFullscreen: () => void;
  profile: boolean;
  toggleProfile: () => void;
  drawer: boolean;
  onPost: (id: string) => void;
};
export type Channel = { type: 'social'; thread: SocialThread } | { type: 'wa'; thread: Thread };
export type DisplayMessage = {
  id: string;
  content: string;
  sentAt: string;
  direction: string;
  status: string;
  fileName?: string | null;
  messageType: string;
  wa?: ChatMessage;
  social?: SocialMessage;
  deleted: boolean;
};
export const platformLabels = { WHATSAPP: 'WhatsApp', FACEBOOK: 'Facebook', INSTAGRAM: 'Instagram' };
export function targetFor(r: Room): Selection {
  return r.platform === 'WHATSAPP'
    ? { customer: r.customerId, conversation: r.conversationId || undefined, archive: r.archive || undefined }
    : { social: r.id };
}
export const platformClass = (p: string) => 'mi-platform mi-' + p.toLowerCase();
export const explain = (e: unknown) =>
  e instanceof TypeError ? '网络连接中断，请检查网络后重试' : e instanceof Error ? e.message : '操作未完成，请重试';
