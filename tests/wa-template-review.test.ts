import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyBinding, reviewStart, summarizeReview } from '../lib/wa-template-review';

test('历史核查只使用处于风险时段的旧版 01/02 快照，不按正文猜测，也不纳入新版', () => {
  const snapshot = (name: string, parameterBinding?: string) => JSON.stringify({ template: { id: 'a', name, parameterBinding } });
  const row = { sentAt: reviewStart, sendTemplateId: 'a', raw: snapshot('01_pb_mattress_english') };
  assert.equal(legacyBinding(row), '01');
  assert.equal(legacyBinding({ ...row, raw: snapshot('02_pb_mattress_english') }), '02');
  assert.equal(legacyBinding({ ...row, sentAt: new Date(+reviewStart - 1) }), null);
  assert.equal(legacyBinding({ ...row, sendTemplateId: 'b' }), null);
  for (const raw of ['{', '{}', snapshot('pb_mattress_english_c'), snapshot('01_pb_mattress_english', 'numbered-v2')])
    assert.equal(legacyBinding({ ...row, raw }), null);
});

test('多次尝试按客户去重，已发、已受理和未知均不代表送达', () => {
  const rows = [['a','DELIVERED'],['a','READ'],['a','FAILED'],['b','FAILED'],['b','ENQUEUED'],
    ['c','SENT'],['d','UNKNOWN'],['e','FAILED'],['f','READ']].map(([customerId,status]) => ({customerId,status}));
  assert.deepEqual(summarizeReview(rows), { customers: 6, reached: 2, unverified: 3, failedOnly: 1 });
});
