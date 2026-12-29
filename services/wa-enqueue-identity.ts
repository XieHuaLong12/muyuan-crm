import type { DeliveryMessage, ReceiptFact } from '@/lib/wa-delivery';

type Message = Pick<DeliveryMessage,'source'|'status'|'providerAccountId'|'providerMessageId'|'waMessageId'>;
type Fact = Pick<ReceiptFact,'provider'|'accountId'|'gsId'|'messageId'|'status'|'appliedAt'>;

export const isNativeWaId = (id: string) => /^wamid\.\S+$/.test(id);

export function mayHaveQueueAlias(m:Message) {
  return m.source==='gupshup' && m.status==='ENQUEUED' && !!m.providerAccountId && !!m.providerMessageId &&
    !!m.waMessageId && m.waMessageId!==m.providerMessageId && /^[a-zA-Z0-9_-]{22}$/.test(m.waMessageId);
}

// Some V3 enqueue events carried a short queue ID. Never replace a genuine
// WAMID or trust the shape alone. Require the applied enqueue and a single
// corroborated native ID under the exact same account and provider key.
export function verifiedNativeId(m:Message, receipts:readonly Fact[]) {
  if(!mayHaveQueueAlias(m) || receipts.length>100)return null;
  const same=receipts.filter(r=>r.provider===m.source && r.accountId===m.providerAccountId && r.gsId===m.providerMessageId);
  if(!same.some(r=>r.status==='ENQUEUED' && r.messageId===m.waMessageId && r.appliedAt))return null;
  const reports=same.filter(r=>r.status!=='ENQUEUED');
  const id=reports[0]?.messageId;
  if(!id || !isNativeWaId(id) || reports.some(r=>r.messageId!==id ||
      !['SENT','DELIVERED','READ','FAILED'].includes(r.status)))return null;
  const related=receipts.filter(r=>r.provider===m.source && r.accountId===m.providerAccountId &&
    (r.gsId===m.providerMessageId || r.messageId===id || r.messageId===m.waMessageId || r.messageId===m.providerMessageId));
  if(related.some(r=>r.gsId && r.gsId!==r.messageId && r.gsId!==m.providerMessageId))return null;
  if(related.some(r=>r.status==='FAILED') && related.some(r=>['SENT','DELIVERED','READ'].includes(r.status)))return null;
  if(same.some(r=>isNativeWaId(r.messageId) && r.messageId!==id))return null;
  return id;
}
