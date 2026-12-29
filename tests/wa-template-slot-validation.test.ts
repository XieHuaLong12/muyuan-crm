import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mattressInputError } from '../lib/wa-template';

for (const id of ['01', '02']) {
  const name = id + '_pb_mattress_english';
  test(id + ' 将市场和产品填反的旧草稿不能进入发送或普通回复', () => {
    for (const item of ['memory foam / high-density foam mattresses', 'vacuum-packed mattresses',
      'Smart Electric Mattress', 'compressed sofas', '记忆棉床垫']) {
      const correct = ['Test', item, 'Australia', '1–5', 'Facebook'];
      assert.equal(mattressInputError(name, correct), '');
      assert.match(mattressInputError(name, ['Test', 'Australia', item, '1–5', 'Facebook']), /市场国家/);
      assert.ok(mattressInputError(name, ['Test', 'Facebook', 'Australia', item, '1–5']));
    }
    assert.equal(mattressInputError(name, ['Test', 'X-100', 'New Zealand', '100+', 'Instagram']), '');
  });
}

test('市场字段检查只作用于两份长版床垫模板', () => {
  assert.equal(mattressInputError('pb_mattress_english_c', ['Test', 'Instagram']), '');
  assert.equal(mattressInputError('other', ['Test', 'Australia', 'mattresses']), '');
});
