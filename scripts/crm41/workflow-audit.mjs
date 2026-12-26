import assert from 'node:assert/strict';
import { launch, closeBrowser, pageOf, targets, fs, path, out } from './browser.mjs';

const sessions = [];
const steps = [];
let view;
const target = await targets();
const b = await launch();
const enter = async (role, w = 1440, h = 900, pwa = false) => {
  const page = await pageOf(b, role, w, h, w < 768, pwa);
  sessions.push(page);
  view = page;
  return page;
};
const pass = (s) => {
  steps.push(s);
  console.log('通过', s);
};
const button = (page, name) => page.getByRole('button', { name, exact: true });
try {
  {
    const { p, go, shot, context, requests } = await enter('admin');
    const trigger = p.locator('.mu-command-trigger');
    const search = p.getByRole('searchbox', { name: '输入搜索内容' });
    const list = p.locator('.mu-command-list');
    const input = async (term) => {
      const response = p.waitForResponse(
        (r) => r.url().endsWith('/api/workspace/search') && r.request().postDataJSON()?.q === term.toLowerCase(),
      );
      await search.fill(term);
      const r = await response;
      assert.equal(r.request().method(), 'POST');
      assert.equal(r.status(), 200);
      assert.equal(r.headers()['cache-control'], 'private, no-store');
      await list.getByRole('status').waitFor({ state: 'hidden' });
      return (await r.json()).data;
    };
    await p.keyboard.press('Meta+k');
    await search.waitFor();
    const names = await input('Alex');
    assert(names.some((x) => x.href === '/customers/' + target.customer));
    const org = await input('Sydney Test');
    assert(org.some((x) => x.kind === '公司' && x.href === '/customers/' + target.customer));
    const phone = await input('0006');
    assert(phone.some((x) => x.hint.includes('•••• 0006') && x.href === '/customers/' + target.customer));
    assert(!JSON.stringify(phone).includes('61491570006'));
    await shot('01-private-search');
    const ads = await input(target.ad);
    assert(
      ads.some(
        (x) => x.kind === '广告' && x.href.includes('/analytics/ads/' + target.ad) && x.href.includes(target.ac),
      ),
    );
    assert(!p.url().includes(target.ad));
    for (const term of ['Sydney Test', 'Alex', '助手']) {
      await p.keyboard.press('Escape');
      await p.keyboard.press('Control+k');
      await search.waitFor();
      await input(term);
      assert.equal(await search.inputValue(), term);
    }
    await list.getByText('打开侧边助手').click();
    await p.locator('.ma-host.ma-side').waitFor();
    await shot('02-helper');
    await button(p, '关闭智能助手').click();
    await p.locator('.ma-host').waitFor({ state: 'hidden' });
    assert(await trigger.evaluate((el) => el === document.activeElement));
    await trigger.click();
    await input('Alex');
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('ArrowUp');
    await p.keyboard.press('Enter');
    await p.waitForURL((u) => u.pathname === '/customers/' + target.customer);
    await p.locator('.v-person h1').waitFor();
    await shot('03-full-customer');
    await p.locator('.bos-sidebar-toggle').click();
    await p.locator('.bos-sidebar.is-collapsed').waitFor();
    assert.equal((await p.locator('.bos-sidebar').boundingBox()).width, 60);
    await go('/products');
    await p.locator('.bos-sidebar.is-collapsed').waitFor();
    await p.locator('.bos-sidebar-toggle').click();
    assert.equal((await p.locator('.bos-sidebar').boundingBox()).width, 216);
    pass('U01 U02 搜索公司、客户、脱敏电话和广告，键盘选中，侧边助手，折叠恢复');
    await button(p, '快速新建').click();
    const creation = await list.getByRole('link').evaluateAll((rows) => rows.map((r) => r.getAttribute('href')));
    assert.deepEqual(creation, [
      '/customers?new=1',
      '/messages/replies?new=1',
      '/products/quotes/new',
      '/expenses?new=1',
    ]);
    await list.getByText('记一笔').click();
    await p.waitForURL((u) => u.pathname === '/expenses' && u.searchParams.get('new') === '1');
    await button(p, '保存记录').waitFor();
    await p.locator('.em-chips').first().waitFor();
    await shot('04-expense-form');
    pass('U06 E01 管理员快速新建落到可编辑的费用表单，未保存');
    await go('/messages?kind=COMMENT&platform=FACEBOOK&sort=LATEST');
    await p.locator('.mi-thread-item').first().waitFor();
    await button(p, '筛选和排序').click();
    await button(p, '保存我的视图').click();
    await button(p, '更新我的视图').waitFor();
    await go('/messages');
    await p.locator('.mi-thread-item').first().waitFor();
    await button(p, '筛选和排序').click();
    await p.locator('.mi-views').getByText('应用', { exact: true }).click();
    await p.waitForURL(
      (u) =>
        u.searchParams.get('kind') === 'COMMENT' &&
        u.searchParams.get('platform') === 'FACEBOOK' &&
        u.searchParams.get('sort') === 'LATEST',
    );
    await p.locator('.mi-thread-item').first().waitFor();
    await shot('05-restored-filters');
    await button(p, '筛选和排序').click();
    await p.locator('.mi-views').getByText('移除', { exact: true }).click();
    await button(p, '保存我的视图').waitFor();
    assert(!requests.some(([, url]) => url.includes('oauth')));
    pass('M01 按平台、受众和排序保存视图，跨页面恢复，不发起 OAuth');
    await context.close();
  }
  {
    const { p, go, shot, context } = await enter('sales', 390, 844, true);
    const phone = p.locator('.bos-mobile-nav');
    assert.deepEqual(await phone.locator('a').evaluateAll((els) => els.map((e) => e.getAttribute('href'))), [
      '/workbench',
      '/messages',
      '/customers',
      '/outreach',
    ]);
    await phone.getByRole('button', { name: '更多' }).click();
    const more = p.locator('.bos-more-sheet');
    await more.waitFor();
    assert.equal(await more.locator('a[href*="growth"],a[href*="expenses"],a[href*="settings"]').count(), 0);
    await shot('06-sales-more');
    await more.getByRole('button', { name: '关闭' }).click();
    await p.locator('.mu-command-trigger').click();
    const response = p.waitForResponse((r) => r.url().endsWith('/api/workspace/search'));
    await p.locator('.mu-command input').fill(target.ad);
    const hits = (await (await response).json()).data;
    assert(!hits.some((x) => x.kind === '广告'));
    await p.keyboard.press('Escape');
    await p.locator('.mu-command').waitFor({ state: 'hidden' });
    await button(p, '快速新建').click();
    assert.equal(await p.locator('.mu-command-list a[href*="expenses"]').count(), 0);
    await p.keyboard.press('Escape');
    await go('/expenses');
    await p.waitForURL((u) => u.pathname !== '/expenses');
    await shot('07-restricted');
    pass('X02 销售底栏、更多、全局搜索、新建和直接网址均遵从角色权限');
    await context.close();
  }
  {
    const { p, go, shot, context, requests } = await enter('admin', 390, 844, true);
    const more = p.locator('.bos-mobile-nav').getByRole('button', { name: '更多' });
    await more.click();
    await p.locator('.bos-more-grid a[href="/growth/intake"]').waitFor();
    await p.locator('.bos-more-grid a[href="/expenses"]').waitFor();
    await shot('08-admin-more');
    await p.locator('.bos-more-close').click();
    await p.locator('.mu-bell').click();
    const notification = p.locator('.mu-command-list a[href*="' + target.social + '"]');
    await notification.waitFor();
    await shot('09-nested-notification');
    await notification.click();
    const text = p.locator('.mi-composer>textarea:enabled');
    await text.waitFor();
    await p
      .locator('.mi-room')
      .getByText(/How many units can we fit in a 40 ft container/)
      .first()
      .waitFor();
    await p
      .locator('.mi-room')
      .getByText(/160 × 200 cm/)
      .first()
      .waitFor();
    const draft = 'Local review only, no message sent.';
    assert(['', draft].includes(await text.inputValue()), '只在隔离范围内处理本用例生成的草稿');
    const save = async (value) => {
      await text.fill(value);
      await p.waitForTimeout(550);
      await p.locator('.mi-compose-status span').first().filter({ hasText: '已同步' }).waitFor();
    };
    await save(draft);
    await shot('10-nested-draft');
    await button(p, '查看客户资料').click();
    await p.locator('.mi-drawer').waitFor();
    await p.goBack();
    await p.locator('.mi-drawer').waitFor({ state: 'hidden' });
    assert.equal(await text.inputValue(), draft);
    await shot('11-return-from-profile');
    await p.reload();
    await text.waitFor();
    assert.equal(await text.inputValue(), draft);
    await save('');
    await button(p, '返回会话列表').click();
    await p.locator('.mi-list .mi-thread-item').first().waitFor();
    assert(!new URL(p.url()).searchParams.has('social'));
    await shot('12-comments-list');
    assert(!requests.some(([m, url]) => m === 'POST' && /send|dispatch/.test(url)));
    pass('X32 隔离通知进入楼中楼，核对父评论、子评论和私有草稿，从资料返回、刷新、回列表');
    await go('/messages?kind=COMMENT&platform=FACEBOOK&sort=LATEST');
    await p.locator('.mi-thread-item').first().waitFor();
    const entry = p.locator('.mi-thread-item').filter({ hasText: 'Riley' }).first();
    await entry.click();
    await p.locator('.mi-room-head').waitFor();
    await p.goBack();
    await entry.waitFor();
    assert.equal(new URL(p.url()).searchParams.get('sort'), 'LATEST');
    assert.equal(new URL(p.url()).searchParams.get('platform'), 'FACEBOOK');
    await shot('13-restored-thread-list');
    pass('U04 同页面浏览器后退回原评论列表，筛选与排序保留');
    await context.close();
  }
  {
    const { p, go, shot, context } = await enter('sales', 390, 844, true);
    await p.waitForFunction(() => !!navigator.serviceWorker?.controller);
    const url = '/messages?customer=' + target.customer + '&conversation=' + target.conversation;
    await go(url);
    await p.locator('.mi-room-head').waitFor();
    const values = await p.evaluate(async () => {
      const names = await caches.keys();
      const items = await Promise.all(
        names.map(async (name) => (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname)),
      );
      return items.flat();
    });
    assert.deepEqual(values, ['/offline.html']);
    await context.setOffline(true);
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.getByText('木远 CRM · 网络未连接').waitFor();
    await shot('14-offline');
    assert(!(await p.locator('body').innerText()).includes('Alex'));
    await context.setOffline(false);
    await p.locator('.mi-room-head').waitFor();
    assert.equal(new URL(p.url()).searchParams.get('conversation'), target.conversation);
    await shot('15-online');
    pass('X21 Chrome 实际离线导航与联网恢复，缓存仅离线提示页，不缓存业务内容');
    await context.close();
  }
  assert.deepEqual(
    sessions.flatMap((v) => v.errors),
    [],
  );
  assert.deepEqual(
    sessions.flatMap((v) => v.bad),
    [],
  );
} catch (e) {
  console.error(e.message.slice(0, 260));
  if (view && !view.p.isClosed()) {
    await view.shot('workflow-issue').catch(() => {});
    console.error((await view.p.locator('body').innerText()).slice(-300));
  }
  throw e;
} finally {
  fs.writeFileSync(
    path.join(out, 'workflows.json'),
    JSON.stringify(
      { steps, errors: sessions.flatMap((v) => v.errors), bad: sessions.flatMap((v) => v.bad) },
      null,
      2,
    ),
  );
  await closeBrowser(b);
}

// All browser contexts, the browser and Prisma have closed. Some third-party
// launchers leave a MessagePort open. Preserve any failed assertion's exit code.
process.exit(process.exitCode ?? 0);
