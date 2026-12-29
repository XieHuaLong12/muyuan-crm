import assert from 'node:assert/strict';
import test from 'node:test';
import { waReplyPolicy, waWindowOpen } from '../components/messages/wa-reply';

const expiry = '2026-12-30T09:10:00.000Z';
const end = Date.parse(expiry);
const thread = {
  activeRoom: 'room', archive: undefined,
  window: { status: 'OPEN' as const, expiresAt: expiry },
  sending: { optedOut: false, reason: '', configured: true, businessKey: 'account', templates: true },
};

test('ordinary replies stay available to the final millisecond and templates remain optional', () => {
  assert.deepEqual(waReplyPolicy(thread, false, end - 1), { open: true, blocked: '', canTemplate: true });
  assert.equal(waWindowOpen(thread, end), false);
  const expired = waReplyPolicy(thread, false, end + 1);
  assert.equal(expired.canTemplate, true);
  assert.match(expired.blocked, /已审核模板/);
});

test('unverified, closed, first-contact and invalid timestamps cannot enable ordinary replies', () => {
  for (const candidate of [
    { ...thread, activeRoom: undefined },
    { ...thread, window: { ...thread.window, status: 'UNKNOWN' as const } },
    { ...thread, window: { ...thread.window, status: 'CLOSED' as const } },
    { ...thread, window: { ...thread.window, expiresAt: null } },
    { ...thread, window: { ...thread.window, expiresAt: 'invalid' } },
  ]) {
    const result = waReplyPolicy(candidate, false, end - 1000);
    assert.equal(result.open, false);
    assert.equal(result.canTemplate, true);
    assert.match(result.blocked, /已审核模板/);
  }
});

test('offline, read-only, opted-out or unconfigured rooms cannot use either action', () => {
  for (const policy of [
    waReplyPolicy(thread, true, end - 1),
    waReplyPolicy({ ...thread, archive: 'archive' }, false, end - 1),
    ...[{ optedOut: true }, { reason: '禁联' }, { configured: false }, { businessKey: null }].map(change =>
      waReplyPolicy({ ...thread, sending: { ...thread.sending, ...change } }, false, end - 1)),
  ]) {
    assert.ok(policy.blocked);
    assert.equal(policy.canTemplate, false);
  }
});

test('no template support leaves the ordinary action available only inside the window', () => {
  const room = { ...thread, sending: { ...thread.sending, templates: false } };
  assert.equal(waReplyPolicy(room, false, end - 1).blocked, '');
  assert.match(waReplyPolicy(room, false, end).blocked, /不支持/);
  assert.equal(waReplyPolicy(room, false, end).canTemplate, false);
});
