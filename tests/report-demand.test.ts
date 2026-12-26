import assert from 'node:assert/strict';
import test from 'node:test';
import { mapLeadFields } from '../lib/meta-lead-fields';
import { reportCalendar } from '../lib/report-period';
import { formTopics, summarizeDemand, reportDemand } from '../services/report-demand';

test('R08 · 从表单回答识别需求，广告名称、题干、姓名不作为客户证据', () => {
  const fields = mapLeadFields([
    { label: '', name: 'full_name', value: 'Sample' },
    { label: '', name: 'Do you want a sample?', value: 'No' },
    { label: '', name: 'Anything else?', value: 'I want a custom size and a shipping cost estimate.' },
  ]);
  assert.deepEqual(formTopics(JSON.stringify(fields)), ['运费', '定制']);
  assert.equal(formTopics('broken'), null);
  assert.equal(formTopics(JSON.stringify({ adName: '批发价', name: 'Sample' })), null);
  assert.deepEqual(formTopics(JSON.stringify({ concerns: '样品和运费', quantity: '整柜' })), [
    '运费',
    '样品',
    '装柜量',
  ]);
});

test('R08 · 同人同主题跨来源去重，单列社交访客，空样本不虚构关键词或识别率', () => {
  const at = new Date('2026-01-09T23:00Z');
  const hit = {
    id: 'one',
    visitor: false,
    at,
    labels: ['样品'],
    link: { label: '表单', href: '/customers/c' },
  };
  const report = summarizeDemand(
    [
      {
        rows: [
          hit,
          { ...hit, labels: ['样品', '运费'] },
          { ...hit, id: 'two', labels: [] },
          { ...hit, visitor: true, link: { label: '评论', href: '/messages?social=one' } },
        ],
      },
    ],
    'Asia/Shanghai',
  );
  assert.deepEqual([report.sample, report.recognized, report.visitors, report.coverage], [2, 1, 1, 50]);
  const sample = report.topics.find((t) => t.label === '样品');
  assert.deepEqual([sample?.count, sample?.visitors, sample?.links.length], [1, 1, 2]);
  assert.ok(sample?.links.every((item) => item.label.includes('2026-01-10')));
  assert.match(report.note, /2026-01-10/);
  assert.equal(summarizeDemand([], 'UTC').topics.length, 0);
  assert.equal(summarizeDemand([], 'UTC').coverage, null);
});

test('R01 · 销售不可读取经营报告需求和证据', async () => {
  const { period } = reportCalendar({}, 'Asia/Shanghai', 'CNY', new Date('2026-12-26T08:30Z'));
  await assert.rejects(reportDemand({ id: 's', name: 'S', email: '', role: 'SALES' }, period), /管理员/);
});
