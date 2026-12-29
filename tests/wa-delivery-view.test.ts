import test from 'node:test';
import assert from 'node:assert/strict';
import { describeDelivery, type DeliveryDiagnostic, type DeliveryMessage, type ReceiptFact } from '../lib/wa-delivery';
import { deliveryFailure, deliveryIds, deliveryTimeline } from '../components/messages/delivery-view';

const queued: DeliveryDiagnostic = {
  status: 'ENQUEUED', label: '等待回执', overdue: true,
  submittedAt: '2026-12-28T08:00:00.000Z', sentAt: null, deliveredAt: null, readAt: null, failedAt: null,
  lastReceiptAt: null, providerMessageId: 'gs-1', waMessageId: null,
  failureCode: null, failureReason: null, advice: '请核对消息编号',
};

test('等待回执超时不显示为失败，不将提交时间当作确认发送时间', () => {
  assert.equal(deliveryFailure(queued), null);
  assert.deepEqual(deliveryTimeline(queued), [{ label: 'CRM 创建记录', time: queued.submittedAt }]);
});

test('失败时同时显示原因及错误码，历史失败缺失详情时不猜测', () => {
  const failed = { ...queued, status: 'FAILED', overdue: false, failedAt: '2026-12-28T08:00:07Z' };
  assert.deepEqual(deliveryTimeline(failed).map((e) => e.label), ['CRM 创建记录', '发送失败']);
  assert.match(deliveryFailure(failed)!, /未记录具体原因/);
  assert.equal(deliveryFailure({ ...failed, failureCode: '131026', failureReason: '消息无法送达' }),
    '错误码 131026 · 消息无法送达');
});

test('已读消息不补造缺失的发送或送达时间，编号不重复显示', () => {
  const read = { ...queued, status: 'READ', overdue: false, readAt: '2026-12-28T08:01:00Z' };
  assert.deepEqual(deliveryTimeline(read).map((e) => e.label), ['CRM 创建记录', '已读']);
  assert.deepEqual(deliveryIds({ ...read, waMessageId: 'gs-1' }, 'crm-1').map((id) => id.value), ['crm-1', 'gs-1']);
  assert.deepEqual(deliveryIds({ ...read, waMessageId: 'wa-1' }, 'crm-1').map((id) => id.value), ['crm-1', 'gs-1', 'wa-1']);
});

test('销售端没有平台编号时，仅显示原有的 CRM 消息编号', () => {
  assert.deepEqual(deliveryIds({ ...queued, providerMessageId: null }, 'local-1'),
    [{ title: 'CRM 消息编号', value: 'local-1' }]);
});

test('真实服务格式的失败回执保留错误码、中文解释与平台信息，其他账号的回执不串入时间线', () => {
  const message: DeliveryMessage = {
    id: 'local-1', source: 'gupshup', providerAccountId: 'test-account', providerMessageId: 'gs-1',
    waMessageId: 'wamid.1', status: 'FAILED', sentAt: new Date(queued.submittedAt),
    failedAt: null, deliveredAt: null, readAt: null,
  };
  const time = new Date('2026-12-28T08:00:15Z');
  const failure: ReceiptFact = {
    receiptKey: 'event-1', provider: 'gupshup', accountId: 'test-account', messageId: 'wamid.1', gsId: 'gs-1',
    status: 'FAILED', failureCode: '131049', occurredAt: time, createdAt: time, appliedAt: time,
  };
  const d = describeDelivery(message, [failure, { ...failure, accountId: 'other', status: 'SENT' }],
    { failureCode: '131049', failureReason: 'Marketing limit' });
  const notice = deliveryFailure(d)!;
  assert.match(notice, /131049/);
  assert.match(notice, /营销/);
  assert.match(notice, /Marketing limit/);
  assert.deepEqual(deliveryTimeline(d), [
    { label: 'CRM 创建记录', time: queued.submittedAt },
    { label: '发送失败', time: time.toISOString() },
  ]);
});
