import test from 'node:test';
import assert from 'node:assert/strict';
import { inboxDisplay, listReceipt } from '../components/messages/inbox-display';

const main = { id: 'one', platform: 'WHATSAPP', name: '销售一部', display: '•••• 6695' };
const other = { ...main, id: 'two', name: '销售二部', display: '•••• 1200' };
const ig = { id: 'ig', platform: 'INSTAGRAM', name: 'IG' };
const room = { assetId: main.id, platform: 'WHATSAPP' as const };
const hidden = { icon: false, text: '' };

test('单账号不重复标识，未知账号、历史记录和缺失配置保留完整信息', () => {
  const view = inboxDisplay([main]);
  assert.equal(view.singleWa, main.id);
  assert.equal(view.hidePicker, true);
  assert.equal(view.onlyWhatsApp, true);
  assert.deepEqual(view.label(room), hidden);
  assert.equal(view.label({ ...room, archive: 'archive' }), undefined);
  assert.equal(view.label({ ...room, assetId: other.id }), undefined);
  assert.equal(inboxDisplay([]).label(room), undefined);
  assert.equal(inboxDisplay([]).onlyWhatsApp, false);
  assert.equal(inboxDisplay([main], 'stale').hidePicker, false);
});

test('多业务号显示尾号，冲突或不可用时回退到名称，筛选只隐藏匹配项', () => {
  const view = inboxDisplay([main, other]);
  assert.equal(view.singleWa, undefined);
  assert.equal(view.hidePicker, false);
  assert.deepEqual(view.label(room), { icon: false, text: '6695' });
  assert.equal(inboxDisplay([main, { ...other, display: main.display }]).label(room)?.text, main.name);
  assert.equal(inboxDisplay([{ ...main, display: '' }, other]).label(room)?.text, main.name);
  const selected = inboxDisplay([main, other], main.id);
  assert.deepEqual(selected.label(room), hidden);
  assert.equal(selected.label({ ...room, assetId: other.id })?.text, '1200');
});

test('混合渠道保留图标和评论入口，同渠道多账号可区分', () => {
  const view = inboxDisplay([main, ig]);
  assert.equal(view.onlyWhatsApp, false);
  assert.equal(view.singleWa, undefined);
  assert.deepEqual(view.label(room), { icon: true, text: '' });
  assert.deepEqual(inboxDisplay([main, other, ig]).label(room), { icon: true, text: '6695' });
  assert.equal(inboxDisplay([ig]).onlyWhatsApp, false);
});

test('回执只对应预览中的我方消息，不将入站已读或平台受理显示为送达', () => {
  assert.equal(listReceipt(false, 'READ'), null);
  assert.equal(listReceipt(false, 'DELIVERED'), null);
  assert.equal(listReceipt(true, 'DELETED'), null);
  assert.equal(listReceipt(true, 'RECEIVED'), null);
  assert.equal(listReceipt(true, 'PENDING')?.label, '提交中');
  assert.equal(listReceipt(true, 'ENQUEUED')?.label, '待回执');
  assert.equal(listReceipt(true, 'sent')?.label, '已发送');
  assert.equal(listReceipt(true, 'DELIVERED')?.label, '已送达');
  assert.equal(listReceipt(true, 'READ')?.label, '已读');
  assert.equal(listReceipt(true, 'FAILED')?.label, '发送失败');
  assert.equal(listReceipt(true, 'UNKNOWN')?.label, '待核对');
});
