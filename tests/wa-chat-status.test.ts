import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Status } from '../components/messages/ChatMedia';

function render(status: string, failureReason?: string) {
  return renderToStaticMarkup(createElement(Status, { status, failureReason }));
}

test('提交中和平台受理只显示小钟，不暗示已发送', () => {
  for (const status of ['PENDING', 'ENQUEUED']) {
    const html = render(status);
    assert.match(html, /lucide-clock3/);
    assert.match(html, /title="发送状态待确认"/);
    assert.match(html, /aria-label="发送状态待确认"/);
    assert.equal(html.replace(/<[^>]*>/g, ''), '');
    assert.doesNotMatch(html, /lucide-check|已发送|已送达|已读|button/);
  }
});

test('发送、送达、已读分别为单勾、双勾和蓝色双勾，附简短可见和无障碍标签', () => {
  for (const [status, label, icon] of [
    ['SENT', '已发送', 'lucide-check'],
    ['DELIVERED', '已送达', 'lucide-check-check'],
    ['READ', '已读', 'lucide-check-check'],
  ]) {
    const html = render(status);
    assert.ok(html.includes(icon + ' '));
    assert.equal(html.includes('is-read'), status === 'READ');
    assert.ok(html.includes('title="' + label + '"'));
    assert.ok(html.includes('aria-label="' + label + '"'));
    assert.equal(html.replace(/<[^>]*>/g, ''), label);
    assert.doesNotMatch(html, /button|投递诊断|等待回执/);
  }
});

test('保留失败原因和结果未知的重发风险提示，不把其他状态当成已发送', () => {
  const html = render('FAILED', '模板不匹配 · Invalid parameter');
  assert.equal(html.replace(/<[^>]*>/g, ''), '发送失败 · 模板不匹配');
  assert.match(render('FAILED'), /发送失败/);
  assert.match(render('UNKNOWN'), /结果未知，请核对后再发/);
  assert.equal(render('OTHER'), '');
});
