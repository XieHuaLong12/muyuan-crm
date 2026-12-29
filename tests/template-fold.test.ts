import assert from 'node:assert/strict';
import test from 'node:test';
import { foldMetrics, marketingLineLimit } from '../components/messages/template-fold';

test('only marketing templates use the text or media fold estimate', () => {
  assert.equal(marketingLineLimit('MARKETING'), 4);
  assert.equal(marketingLineLimit('marketing', 'example.jpg'), 3);
  assert.equal(marketingLineLimit('MARKETING', null), 3);
  assert.equal(marketingLineLimit('UTILITY'), null);
  assert.equal(marketingLineLimit('AUTHENTICATION', 'example.jpg'), null);
});

test('measured lines include soft wraps and blank lines, with no fold at the limit', () => {
  assert.deepEqual(foldMetrics(0, 21, 4), { lines: 0, folded: false });
  assert.deepEqual(foldMetrics(84, 21, 4), { lines: 4, folded: false });
  assert.deepEqual(foldMetrics(84, 21, 3), { lines: 4, folded: true });
  assert.deepEqual(foldMetrics(105.2, 21, 4), { lines: 5, folded: true });
});
