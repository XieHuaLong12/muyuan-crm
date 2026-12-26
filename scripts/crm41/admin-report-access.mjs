// R01/R02/R10. Use scripts/crm41/browser.mjs with the isolated, offline review instance.
// Keep only assertion results. Never export cookies, request bodies, entity IDs or report values.
import assert from 'node:assert/strict';
import { launch, closeBrowser, pageOf, base, engine, fs, out, path } from './browser.mjs';

const result = { engine, checks: [], blockedReadReceipts: 0 };
const check = (id, detail) => {
  result.checks.push({ id, detail, passed: true });
  console.log(id, detail);
};
const b = await launch();
let step = '管理员登录';
const log = path.join(out, 'admin-report-access.json');
try {
  const { p, go, context, shot, errors, bad, dialogs, requests } = await pageOf(b, 'admin');
  const blocked = [];
  const timeout = 35000;
  const overview = '/command-center';
  const workbench = '/workbench';
  const report = '/api/bos/report';
  const current = () => new URL(p.url());
  const visible = (selector) => p.locator(selector).waitFor({ timeout });
  const until = (pathname) => p.waitForURL((u) => u.origin === base && u.pathname === pathname, { timeout });
  // Navigation can open a chat. Allow the real room load but never confirm a read
  // receipt or any other business mutation. The browser guard still blocks external requests.
  const readOnly = new Set([
    '/api/auth/login',
    '/api/auth/logout',
    '/api/workspace/search',
    '/api/crm/profile',
    '/api/inbox/rooms',
    '/api/inbox/conversations',
  ]);
  await p.route('**/api/**', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method())) return route.fallback();
    if (req.method() === 'POST') {
      if (readOnly.has(url.pathname)) return route.fallback();
      if (url.pathname === '/api/inbox/social/actions' && req.postDataJSON()?.kind === 'READ') {
        result.blockedReadReceipts++;
        return route.abort('aborted');
      }
      if (url.pathname === '/api/inbox/private') {
        const op = req.postDataJSON()?.action?.op;
        if (op === 'load') return route.fallback();
        if (op === 'read') {
          result.blockedReadReceipts++;
          return route.abort('aborted');
        }
      }
    }
    blocked.push(url.pathname);
    return route.abort('blockedbyclient');
  });
  const readyReport = async (range = 'month') => {
    await until(overview);
    await visible('.mrpt[data-report-id][data-range="' + range + '"]');
    assert.equal(await p.locator('.rp-kpis .rp-pick').count(), 6);
    assert.equal(await p.locator('.mu-isolated').count(), 1);
  };
  const readyDesk = async (role) => {
    await until(workbench);
    await visible('.my-day-scroll[aria-busy="false"]');
    await p.locator('.my-day-heading small').filter({ hasText: '更新' }).waitFor({ timeout });
    assert.equal(await p.locator('.my-day-error,.mrpt').count(), 0);
    assert.equal(await p.locator('[aria-label="负责人范围"]').count(), role === 'admin' ? 1 : 0);
    assert.deepEqual(
      await p.locator('.my-day-cards button').evaluateAll((cards) => cards.map((b) => b.dataset.kind)),
      ['reply', 'follow', 'contact'],
    );
    assert.equal(await p.locator('.my-day > .day-facts button[aria-pressed]').count(), 3);
  };
  const shell = async (section, label, role = 'admin') => {
    await visible('.bos[data-section="' + section + '"][data-screen="' + label + '"] .mu-isolated');
    for (const css of [
      '.bos-sidebar',
      '#bos-primary-nav',
      '.bos-topbar',
      '.mu-crumb',
      '.mu-command-trigger',
      '.mu-bell',
      '.mu-new',
      'main.bos-main',
    ]) {
      assert.equal(await p.locator(css).count(), 1, css);
    }
    const home = role === 'admin' ? overview : workbench;
    for (const css of ['.bos-brand', '.mu-home'])
      assert.equal(await p.locator(css).getAttribute('href'), home);
    assert.equal(await p.locator('.mu-crumb span').last().textContent(), label);
    assert.equal(
      await p.locator('#bos-primary-nav [aria-current=page]').getAttribute('href'),
      section === 'today' ? workbench : section === 'analytics' ? overview : '/messages',
    );
    const tabs = p.locator('.bos-section-tabs');
    if (section === 'analytics') {
      assert.equal(await tabs.count(), 1);
      const names = await tabs.locator('a').allTextContents();
      assert.equal(names.length, 8);
      assert.equal(new Set(names).size, names.length);
      assert.equal(await tabs.locator('[aria-current=page]').textContent(), label);
    } else assert.equal(await tabs.count(), 0);
    assert.equal(await p.locator('.bos-main [role=alert]').count(), 0);
  };
  const api = async (url, status, scope) => {
    const data = await p.evaluate(async (url) => {
      const r = await fetch(url, { cache: 'no-store', redirect: 'error' }),
        body = await r.json();
      const d = body.data;
      return {
        status: r.status,
        ok: body.success,
        private: r.headers.get('cache-control')?.includes('no-store'),
        hasData: d !== undefined,
        scope: d?.scope,
        range: d?.selected?.range,
        noProfit: d?.kpis?.grossProfit === null,
      };
    }, url);
    assert.equal(data.status, status);
    assert.equal(data.ok, status === 200);
    assert.equal(data.hasData, status === 200);
    if (url.startsWith(report)) assert.equal(data.private, true);
    if (scope) {
      assert.equal(data.scope, scope);
      assert.equal(data.range, 'year');
      if (scope === '个人') assert.equal(data.noProfit, true);
    }
  };
  async function logout() {
    await p.locator('.bos-sidebar [aria-label="退出登录"]').click();
    await until('/login');
    await visible('.mu-login');
    assert.equal(await p.locator('.mrpt,.rp-drawer').count(), 0);
  }
  async function login(role) {
    assert.equal(current().origin, base);
    assert.equal(current().pathname, '/login');
    await p.locator('input[type=email]').fill(role + '@example.com');
    await p.locator('input[type=password]').fill(process.env.SEED_ADMIN_PASSWORD);
    await p.locator('button[type=submit]').click();
    await visible('.mu-isolated');
    assert.equal(
      await p.locator('.bos-account small').textContent(),
      role === 'admin' ? '管理员' : '销售顾问',
    );
  }
  async function notifications(role) {
    step = role + ' 通知与深链';
    await p.locator('.mu-bell').click();
    const box = p.locator('dialog.mu-command[open]');
    await box.locator('.mu-command-list a, .mu-command-list p:not([role])').first().waitFor({ timeout });
    const direct = box.locator('a[href^="/messages?"][href*="conversation="]').first();
    const target = (await direct.count())
      ? direct
      : box.locator('a[href^="/messages?"][href*="social="]').first();
    if (!(await target.count())) {
      await p.keyboard.press('Escape');
      result.checks.push({ id: 'R01', detail: role + ' 无可用会话通知，未验证点击', passed: null });
      return;
    }
    const href = new URL(await target.getAttribute('href'), base);
    assert.equal(href.origin, base);
    const keys = href.searchParams.get('social') ? ['social'] : ['conversation', 'customer'];
    assert.ok(keys.every((k) => href.searchParams.get(k)));
    await target.click();
    await until('/messages');
    await visible('.mi-room .mi-heading');
    await p.locator('.mi-room .mi-message').first().waitFor({ timeout });
    assert.ok(keys.every((k) => current().searchParams.get(k) === href.searchParams.get(k)));
    assert.equal(await p.locator('.mrpt').count(), 0);
    check(
      'R01',
      (role === 'admin' ? '管理员' : '销售') +
        '通知打开对应' +
        (keys.includes('social') ? '社交会话' : '客户与会话') +
        '，未发送已读回执',
    );
    return href.pathname + href.search;
  }
  await readyReport();
  await shell('analytics', '经营总览');
  await go('/');
  await readyReport();
  check('R01', '管理员登录与根路径均进入本月至今');
  step = '原有图表和晨报';
  const openMore = async (name) => {
    await p.locator('.rp-tools-more summary').click();
    await p.locator('.rp-tools-more').getByRole('button', { name, exact: true }).click();
    await p.getByRole('dialog', { name, exact: true }).waitFor({ timeout });
  };
  const close = async () => {
    await p.keyboard.press('Escape');
    await p.locator('.rp-drawer').waitFor({ state: 'detached' });
  };
  await openMore('我的图表');
  await p
    .locator('.rp-doc')
    .getByText(/我的 AI 图表|还没有收藏的图表/)
    .first()
    .waitFor({ timeout });
  assert.ok(
    requests.some(
      ([method, api, status]) => method === 'GET' && api === '/api/assistant/views' && status === 200,
    ),
  );
  const chart = await p.locator('.aw-pinned').count();
  if (chart) {
    await p.locator('.aw-pinned svg[role="img"]').first().waitFor({ timeout });
    assert(await p.locator('.aw-pinned a[href^="/assistant?thread="]').first().isVisible());
    await shot('41-pinned');
  }
  await close();
  check('R02', chart ? '已加载原有图表入口及收藏列表' : '已加载图表入口，当前账号暂无固定图表');
  await openMore('今日晨报');
  await visible('.rp-drawer #brief-headline');
  assert.equal(await p.locator('.cockpit-brief-stats>div').count(), 4);
  await close();
  await go('/command-center?range=lastMonth#brief');
  await readyReport('lastMonth');
  await visible('.rp-drawer #brief-headline');
  await close();
  assert.equal(current().hash, '');
  assert.equal(current().searchParams.get('range'), 'lastMonth');
  check('R10', '原晨报及 #brief 书签可打开并返回历史月报');
  step = '分析子页';
  const dates = await p
    .locator('.bos-section-tabs a')
    .evaluateAll((links) =>
      links.map((a) => ({ label: a.textContent, params: Object.fromEntries(new URL(a.href).searchParams) })),
    );
  const { startDate, endDate } = dates.find((t) => t.label === '客户').params;
  assert.ok(startDate && endDate);
  const tab = async (label, href, content) => {
    step = '分析子页 ' + label;
    await p.locator('.bos-section-tabs').getByRole('link', { name: label, exact: true }).click();
    await until(href);
    await visible(content);
    await shell('analytics', label);
    const q = current().searchParams;
    assert.equal(q.get('startDate') || q.get('from'), startDate);
    assert.equal(q.get('endDate') || q.get('to'), endDate);
    assert.equal(q.get('range') || q.get('preset'), 'custom');
    check('R02', label + ' 路径、高亮、面包屑及历史区间');
  };
  await tab('客户', '/command-center/customers', '[aria-label="客户分析视图"]');
  await tab('广告', '/analytics/ads', '.v-ads');
  await tab('消息与时段', '/command-center/messages', '.mr-kpis');
  await tab('经营总览', overview, '.mrpt[data-report-id]');
  await readyReport('custom');
  step = '今日和收件箱';
  const sidebar = async (label) =>
    p.locator('#bos-primary-nav').getByRole('link', { name: label, exact: true }).click();
  await sidebar('今日');
  await readyDesk('admin');
  await shell('today', '今日工作台');
  await sidebar('收件箱');
  await visible('.mi-list');
  await shell('messages', '全部会话');
  await sidebar('分析');
  await readyReport();
  await shell('analytics', '经营总览');
  check('R02', '今日、收件箱、分析连续切换，原有框架与高亮正常');
  step = '全局搜索';
  await p.locator('.mu-command-trigger').click();
  await p.locator('dialog.mu-command[open] input[type=search]').fill('经营总览');
  const command = p.locator('dialog.mu-command[open] a[href="/command-center"]');
  await command.waitFor();
  assert.equal(await command.count(), 1);
  await p.keyboard.press('Escape');
  check('R02', '管理员全局搜索中只有一个经营总览入口');
  step = '管理员旧接口和历史链接';
  await api('/api/bos/cockpit?range=year', 200, '团队');
  await go('/command-center/analysis?range=quarter');
  await readyReport('quarter');
  await go('/today?queue=follow');
  await readyDesk('admin');
  assert.equal(current().searchParams.get('queue'), 'follow');
  check('R10', '管理员旧接口保持团队范围，旧季度和今日书签直达原目标');
  await notifications('admin');
  step = '匿名访问';
  await logout();
  for (const url of ['/', '/workbench?queue=contact', '/command-center?range=year']) {
    await go(url);
    await until('/login');
    assert.equal(current().searchParams.get('next'), url === '/' ? null : url);
    assert.equal(await p.locator('.mrpt,.rp-drawer').count(), 0);
  }
  await api(report, 401);
  await api(report + '/morning', 401);
  await api('/api/bos/cockpit', 401);
  check('R01', '未登录用户进入登录页，next 保留明确目标，三个接口均返回 401');
  step = '管理员深链与账号切换';
  await login('admin');
  await readyReport('year');
  const previous = await p.locator('.mrpt').getAttribute('data-report-id');
  await go('/command-center?range=week');
  await readyReport('week');
  await logout();
  await login('sales');
  await readyDesk('sales');
  await shell('today', '今日工作台', 'sales');
  await p.waitForLoadState('networkidle', { timeout });
  const dismiss = p.locator('.bos-live-toast [aria-label="关闭提醒"]');
  while (await dismiss.count()) await dismiss.first().click();
  await p.mouse.move(0, 0);
  await shot('40-sales');
  await p.goBack({ waitUntil: 'domcontentloaded' });
  await until('/sales');
  await visible('.mu-isolated');
  assert.equal(current().searchParams.get('access'), 'restricted');
  assert.equal(await p.locator('.mrpt,.rp-drawer,.rp-kpis').count(), 0);
  assert.ok(!(await p.evaluate((id) => document.documentElement.innerHTML.includes(id), previous)));
  check('R01', '管理员登录恢复本年深链，同浏览器切换销售并后退未显示管理员报告');
  step = '销售权限与旧接口';
  await go('/');
  await readyDesk('sales');
  await api(report, 403);
  await api(report + '/morning', 403);
  await api('/api/bos/cockpit?range=year', 200, '个人');
  await go('/command-center?range=month');
  await until('/sales');
  await visible('.mu-isolated');
  assert.equal(current().searchParams.get('access'), 'restricted');
  assert.equal(await p.locator('.mrpt,.rp-drawer,#bos-primary-nav a[href="/command-center"]').count(), 0);
  await go('/today?queue=reply');
  await readyDesk('sales');
  assert.equal(current().searchParams.get('queue'), 'reply');
  check('R01', '销售默认进入今日，越权页面重定向，报告与晨报接口均返回 403');
  check('R10', '销售旧接口保留个人范围及利润隐藏，今日书签保留队列');
  const href = await notifications('sales');
  await logout();
  if (href) {
    await go(href);
    await until('/login');
    assert.ok(current().searchParams.get('next') === href);
    await login('sales');
    await until('/messages');
    await visible('.mi-room .mi-heading');
    assert.ok([...new URL(href, base).searchParams].every(([k, v]) => current().searchParams.get(k) === v));
    check('R01', '匿名会话通知经销售登录后恢复原会话');
    await logout();
  }
  step = '销售登录受限深链';
  await go('/command-center?range=lastMonth');
  await until('/login');
  await login('sales');
  await readyDesk('sales');
  assert.equal(await p.locator('.mrpt,.rp-drawer').count(), 0);
  check('R01', '销售登录时收到管理员专用深链，仍返回今日工作台');
  step = '请求与页面检查';
  assert.equal(blocked.length, 0);
  assert.equal(errors.length, 0);
  assert.equal(dialogs.length, 0);
  const unexpected = bad.filter(
    ([url, status]) =>
      ![401, 403].includes(status) || ![report, report + '/morning', '/api/bos/cockpit'].includes(url),
  );
  assert.equal(unexpected.length, 0);
  assert.equal(bad.length, 5);
  assert.ok(!requests.some(([, route]) => route.endsWith('/generate')));
  check('R10', '除预期的权限拒绝外无接口错误、无浏览器异常、无生成请求');
  await context.close();
  fs.writeFileSync(log, JSON.stringify(result, null, 2) + '\n');
} catch (e) {
  console.error(
    '导航验收失败',
    step,
    e.name,
    e.stack
      ?.split('\n')
      .find((line) => line.includes('admin-report-access.mjs:'))
      ?.trim() || '',
  );
  process.exitCode = 1;
} finally {
  await closeBrowser(b);
}
process.exit(process.exitCode ?? 0);
