import type { DeliveryDiagnostic } from '@/lib/wa-delivery';

/** Keep a missing timestamp missing, even when a later event proves delivery. */
export function deliveryTimeline(d: DeliveryDiagnostic) {
  return [
    { label: 'CRM 创建记录', time: d.submittedAt },
    { label: '已发送', time: d.sentAt },
    { label: '已送达', time: d.deliveredAt },
    { label: '已读', time: d.readAt },
    { label: '发送失败', time: d.failedAt },
  ]
    .filter((event): event is { label: string; time: string } => !!event.time && Number.isFinite(Date.parse(event.time)))
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

export function deliveryFailure(d: DeliveryDiagnostic) {
  if (d.status !== 'FAILED') return null;
  const reason = d.failureReason || '未记录具体原因，请按消息编号核查。';
  return d.failureCode ? `错误码 ${d.failureCode} · ${reason}` : reason;
}

export function deliveryIds(d: DeliveryDiagnostic, id: string) {
  const ids = [{ title: 'CRM 消息编号', value: id }];
  if (d.providerMessageId) ids.push({ title: '平台消息编号', value: d.providerMessageId });
  if (d.waMessageId && d.waMessageId !== d.providerMessageId)
    ids.push({ title: 'WhatsApp 消息编号', value: d.waMessageId });
  return ids;
}
