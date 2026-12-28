import assert from 'node:assert/strict';
import test from 'node:test';
import { pollInbox } from '../components/messages/poll-inbox';

function setup(hidden = false) {
  const page = Object.assign(new EventTarget(), { hidden });
  const reads: { signal: AbortSignal; finish: () => void }[] = [];
  const reader = pollInbox((signal) => new Promise<void>((finish) => {
    reads.push({ signal, finish });
    signal.addEventListener('abort', () => finish(), { once: true });
  }), 12_000, page);
  function show(visible: boolean) {
    page.hidden = !visible;
    page.dispatchEvent(new Event('visibilitychange'));
  }
  return { reader, reads, show };
}

test('slow inbox reads survive a polling interval and tab visibility changes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { reader, reads, show } = setup();
  t.mock.timers.tick(18_000);
  show(false);
  show(true);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].signal.aborted, false);
  reads[0].finish();
  await Promise.resolve();
  t.mock.timers.tick(12_000);
  assert.equal(reads.length, 2);
  reader.stop();
  assert.ok(reads[1].signal.aborted);
  show(true);
  t.mock.timers.tick(60_000);
  assert.equal(reads.length, 2);
});

test('mutation refresh supersedes old read without arming two timers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { reader, reads } = setup();
  const done = reader.refresh();
  assert.ok(reads[0].signal.aborted);
  assert.equal(reads[1].signal.aborted, false);
  reads[1].finish();
  await done;
  t.mock.timers.tick(12_000);
  assert.equal(reads.length, 3);
  reader.stop();
});

test('hidden inbox sleeps, resumes immediately, and recovers after a deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { reader, reads, show } = setup(true);
  await reader.refresh();
  assert.equal(reads.length, 0);
  show(true);
  t.mock.timers.tick(30_000);
  assert.ok(reads[0].signal.aborted);
  await Promise.resolve();
  t.mock.timers.tick(12_000);
  assert.equal(reads.length, 2);
  reads[1].finish();
  await Promise.resolve();
  show(false);
  t.mock.timers.tick(60_000);
  assert.equal(reads.length, 2);
  show(true);
  assert.equal(reads.length, 3);
  reader.stop();
});
