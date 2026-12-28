// 使用加载过 template-analytics-fixture 的本机隔离库。只修改两位验收用户的个人关注项。
import assert from 'node:assert/strict';
import { base, closeBrowser, launch, pageOf, scale } from './browser.mjs';

const route = '/outreach/templates';
const templates = ['01_pb_mattress_english', '02_pb_mattress_english', 'pb_mattress_english_c'];
const browser = await launch();

async function audit(role, width, height, thorough = false) {
  const { p, go, shot, errors, bad, requests, dialogs, context } = await pageOf(browser, role, width, height);
  const byName = (name) => p.getByRole('button', { name, exact: true }).first();
  const picker = p.getByRole('dialog', { name: '选择模板' });
  const detail = p.getByRole('dialog', { name: '首发客户明细' });
  const grade = p.getByLabel('客户等级', { exact: true });
  const checkbox = (name) => picker.getByRole('checkbox', { name, exact: true });
  const path = (url) => url.origin === base && url.pathname === '/api' + route;
  const compare = p.getByRole('button', { name: /^02_pb_mattress_english，/ });
  const prefix = role + '-' + width + '-';
  async function capture(label) {
    await p.evaluate(() => document.fonts.ready);
    await shot(prefix + label);
    const overflow = await p.evaluate(() => {
      const targets = document.querySelectorAll('html,body,.bos-main,[role="dialog"],[role="dialog"] label,[aria-busy="false"] button');
      return [...targets].filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 3)
        .map(el => [el.tagName, el.className, el.clientWidth, el.scrollWidth]);
    });
    assert.deepEqual(overflow, [], label);
  }
  async function request(method, action, status = 200) {
    const response = p.waitForResponse(r => path(new URL(r.url())) && r.request().method() === method);
    await action();
    const result = await response;
    assert.equal(result.status(), status);
    const json = await result.json();
    await byName('刷新').waitFor();
    assert.equal(json.success, status === 200);
    return json.data;
  }
  const refresh = () => request('GET', () => byName('刷新').click());
  async function choose(wanted, inspect = false) {
    await byName('选择模板').click();
    await picker.waitFor();
    if (inspect) {
      const search = picker.getByLabel('搜索模板');
      await search.fill('qa_long_');
      assert.equal(await picker.getByRole('checkbox').count(), 1);
      await search.fill('no_match_icebreaker');
      await picker.getByText('没有匹配的模板').waitFor();
      await search.fill('');
    }
    for (const name of templates) await checkbox(name).setChecked(wanted.includes(name));
    if (role === 'sales') assert.equal(await picker.getByText('同步 Gupshup').count(), 0);
    if (inspect) await capture('picker');
    const report = await request('PUT', () => byName('保存选择').click());
    await picker.waitFor({ state: 'hidden' });
    assert.deepEqual(report.lines.map(t => t.name).sort(), [...wanted].sort());
    return report;
  }
  try {
    await go('/outreach');
    const tab = p.locator('.bos-section-tabs').getByRole('link', { name: '破冰模板分析', exact: true });
    await tab.click();
    await p.waitForURL(url => url.pathname === route);
    await p.getByRole('heading', { name: '破冰模板分析', exact: true }).waitFor();
    assert.equal(await tab.getAttribute('aria-current'), 'page');
    const initial = await refresh();
    assert.equal(initial.query.range, '30');
    if (initial.selected.length) await choose([]);
    await p.getByText('选择要跟踪的破冰模板').waitFor();
    if (thorough) await capture('empty');
    await choose(templates, thorough);
    await p.reload({ waitUntil: 'domcontentloaded' });
    await compare.waitFor();
    const report = await refresh();
    assert.equal(report.selected.length, 3);
    assert.equal(report.overall.sent, role === 'admin' ? 13 : 9);
    if (role === 'admin') {
      const m = report.overall;
      assert.deepEqual([m.mature, m.replied, m.effective, m.replyRate, m.effectiveRate, m.failed, m.queued],
        [10, 4, 2, 40, 20, 1, 1]);
    }
    await capture('summary');
    if (thorough) {
      await choose(templates.slice(1));
      assert.equal((await refresh()).overall.sent, 8);
      assert.deepEqual((await choose(templates)).overall, report.overall);
      for (const days of ['7', '90', '30']) {
        const data = await request('GET', () => byName('近 ' + days + ' 天').click());
        assert.equal(data.overall.sent, days === '7' ? 9 : 13);
      }
      for (const [value, expected] of [['A', 5], ['B', 4], ['C', 4], ['ALL', 13]]) {
        const data = await request('GET', () => grade.selectOption(value));
        assert.equal(data.overall.sent, expected);
        if (value === 'B') await capture('grade');
      }
      await byName('自定义').click();
      const from = p.getByLabel('开始日期', { exact: true });
      const to = p.getByLabel('结束日期', { exact: true });
      await from.fill(report.to);
      await to.fill(report.from);
      await request('GET', () => byName('查询').click(), 400);
      await p.getByRole('alert').filter({ hasText: /起止日期/ }).waitFor();
      await capture('invalid');
      await from.fill(report.from);
      await to.fill(report.to);
      const range = await request('GET', () => byName('查询').click());
      assert.deepEqual(range.overall, report.overall);
      assert.equal(new URL(p.url()).searchParams.get('range'), 'custom');
      await p.locator('summary').filter({ hasText: '统计口径' }).click();
      await capture('custom');
      await p.locator('summary').filter({ hasText: '统计口径' }).click();
    }
    await compare.click();
    await detail.waitFor();
    await capture('details');
    const rows = detail.locator('a[href^="/messages"]');
    const line = report.lines.find(t => t.name === templates[1]);
    assert.equal(await rows.count(), line.records.length);
    if (thorough) {
      await detail.getByLabel('筛选回复状态').selectOption('effective');
      assert.equal(await rows.count(), 1);
      await detail.getByLabel('筛选回复状态').selectOption('all');
      await p.keyboard.press('Escape');
      await detail.waitFor({ state: 'detached' });
      await compare.click();
    }
    const href = await rows.first().getAttribute('href');
    assert.equal(href, line.records[0].href);
    assert.ok(new URL(href, base).searchParams.get('conversation'));
    await rows.first().click();
    await p.waitForURL(url => url.pathname === '/messages');
    await p.locator('.mi-room-head').getByText(line.records[0].name, { exact: false }).first().waitFor();
    if (thorough) await capture('conversation');
    assert.deepEqual(errors, []);
    assert.deepEqual(dialogs, []);
    assert.deepEqual(bad, thorough ? [['/api' + route, 400]] : []);
    assert.equal(requests.filter(([method, url]) => url === '/api' + route && method === 'POST').length, 0);
    console.log('通过', role, width, scale, report.overall.sent, '位首发客户，回到对应会话');
  } catch (err) {
    await shot(prefix + 'error').catch(() => {});
    console.error({ errors, bad });
    throw err;
  } finally { await context.close(); }
}

try {
  await audit('admin', 1600, 1000, true);
  await audit('sales', 1366, 768);
} finally { await closeBrowser(browser); }
