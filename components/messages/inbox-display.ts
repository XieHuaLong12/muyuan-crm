import type { Room } from './RoomTypes';

type Account = { id: string; platform: string; name: string; display?: string };

// Use the authorized inventory, never just the visible page of conversations.
export function inboxDisplay(accounts: Account[], selected?: string) {
  const single = accounts.length === 1 ? accounts[0] : undefined;
  const mixed = new Set(accounts.map((a) => a.platform)).size > 1;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const wa = accounts.filter((a) => a.platform === 'WHATSAPP');
  return {
    singleWa: single?.platform === 'WHATSAPP' ? single.id : undefined,
    hidePicker: !!single && !selected,
    onlyWhatsApp: wa.length > 0 && wa.length === accounts.length,
    label(room: Pick<Room, 'assetId' | 'platform'> & { archive?: string | null }) {
      const account = byId.get(room.assetId);
      if (!account || account.platform !== room.platform || room.archive) return undefined;
      if (single || account.id === selected) return { icon: false, text: '' };
      const peers = accounts.filter((a) => a.platform === room.platform);
      if (peers.length === 1) return { icon: mixed, text: '' };
      const tail = account.display?.match(/(\d{4})$/)?.[1];
      const unique = tail && !peers.some((a) => a !== account && a.display?.endsWith(tail));
      return { icon: mixed, text: unique ? tail : account.name };
    },
  };
}

const receiptText = {
  PENDING: '提交中',
  ENQUEUED: '待回执',
  SENT: '已发送',
  DELIVERED: '已送达',
  READ: '已读',
  FAILED: '发送失败',
  UNKNOWN: '待核对',
};

export function listReceipt(outbound: boolean, status: string) {
  const key = status.toUpperCase();
  if (!outbound || !Object.hasOwn(receiptText, key)) return null;
  return { status: key, label: receiptText[key as keyof typeof receiptText] };
}
