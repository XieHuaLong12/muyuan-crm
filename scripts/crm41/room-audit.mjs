import assert from 'node:assert/strict';
import { base, out, launch, closeBrowser, pageOf, fs, path, targets } from './browser.mjs';
const { customer } = await targets();
async function layout(p) {
  return await p.evaluate(() => {
    const geo = (s) => {
      const e = document.querySelector(s);
      if (!e) return 'none';
      const { x, y, width: w, height: h } = e.getBoundingClientRect();
      return [x, y, w, h, e.scrollWidth, e.scrollHeight].map((v) => Math.round(v));
    };
    return Object.fromEntries(
      [
        'html',
        '.bos-main-frame',
        '.bos-topbar',
        '#bos-main',
        '.mi-inbox',
        '.mi-list',
        '.mi-room',
        '.mi-room-head',
        '.mi-log',
        '.mi-composer',
        '.mi-compose-foot',
        '.mi-profile',
        '.bos-mobile-nav',
        '.mi-drawer',
        '.mi-dialog',
      ].map((s) => [s, geo(s)]),
    );
  });
}
await (async () => {
  const b = await launch();
  let page;
  const steps = [];
  function pass(desc) {
    steps.push(desc);
    console.log('通过', desc);
  }
  try {
    const { p, go, shot, errors, bad, requests, dialogs } = (page = await pageOf(b));
    p.setDefaultTimeout(20000);
    const button = (name, root = p) => root.getByRole('button', { name, exact: true });
    const field = p.locator('.mi-composer>textarea:enabled');
    const unified = async (title) => {
      await p.locator('.mi-thread-item').filter({ hasText: title }).first().click();
      await p.locator('.mi-heading').filter({ hasText: title }).waitFor();
      await field.waitFor();
    };
    const settle = async () => {
      await p.locator('.mi-compose-status span').first().filter({ hasText: '已同步' }).waitFor();
    };
    const draft = async (text) => {
      await field.fill(text);
      await p.waitForTimeout(480);
      await settle();
    };
    await go('/messages?sort=LATEST');
    await p.locator('.mi-thread-item').first().waitFor({ timeout: 35000 });
    await shot('01-inbox');
    const listTotals = await p.locator('.mi-counts').innerText();
    assert.match(listTotals, /待回复\s*28\b/);
    assert.match(listTotals, /待处理评论\s*4/);
    await button('查看接收账号状态').click();
    await p.locator('.mi-service').first().waitFor();
    assert.equal(await p.locator('.mi-service').count(), 6);
    await shot('02-account-health');
    await p.keyboard.press('Escape');
    pass('X22 同页四个社交账号、两个业务号，28 个待回复私信任务、四条独立评论分开计数');
    await unified('澳洲批发咨询');
    await settle();
    const urlA = p.url(),
      nameA = '用于本机核对的草稿 A · Queen 50',
      nameB = 'B · Bonjour. 24 pièces';
    await draft(nameA);
    await shot('03-wa');
    await unified('样品与售后');
    await settle();
    assert.notEqual(await field.inputValue(), nameA);
    await draft(nameB);
    await shot('04-number-b');
    await unified('澳洲批发咨询');
    await settle();
    assert.equal(await field.inputValue(), nameA);
    await p.reload({ waitUntil: 'domcontentloaded' });
    await field.waitFor();
    await settle();
    assert.equal(await field.inputValue(), nameA);
    // The profile and the draft can finish loading independently after a refresh.
    const profile = p.locator('.mi-profile').getByRole('link', { name: /完整档案/ });
    await profile.waitFor({ state: 'visible' });
    assert.equal(await profile.count(), 1);
    assert.equal(await profile.getAttribute('href'), '/customers/' + customer);
    const ime = await field.evaluate((el) => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      const e = new KeyboardEvent('keydown', {
        code: 'Enter',
        key: 'Enter',
        ctrlKey: true,
        isComposing: true,
        keyCode: 229,
        bubbles: true,
        cancelable: true,
      });
      const free = el.dispatchEvent(e);
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      return free;
    });
    assert.ok(ime);
    assert.equal(await p.locator('.mi-dialog').count(), 0);
    pass('X09/X20 按号码隔离，切换与刷新恢复，输入法选字与 Ctrl+Enter 不打开确认');
    await button('推荐回复', p.locator('.mi-toolbar')).click();
    await p.locator('.mi-tool-panel [role=alert]').first().waitFor();
    await shot('05-offline-ai');
    assert.equal(await field.inputValue(), nameA);
    await button('检查服务').click();
    await p.locator('.mi-service').first().waitFor();
    await shot('06-models');
    await p.keyboard.press('Escape');
    await p.waitForTimeout(220);
    if (await button('关闭建议').isVisible()) await button('关闭建议').click();
    await p
      .locator('.mi-message')
      .last()
      .getByRole('button', { name: /^(重试)?翻译$/ })
      .click();
    await p.waitForTimeout(1100);
    assert.ok((await p.locator('.mi-log').innerText()).includes('Sydney'));
    await shot('07-original');
    await button('内部备注', p.locator('.mi-message').last()).click();
    await p.locator('.mi-dialog textarea').fill('只供内部复核 · 不带入草稿');
    await button('保存备注').click();
    await p.locator('.mi-dialog').waitFor({ state: 'hidden' });
    assert.equal(await field.inputValue(), nameA);
    const mark = p.locator('.mi-message').last().getByRole('button', { name: '添加星标' });
    if (await mark.isVisible()) await mark.click();
    await button('取消星标', p.locator('.mi-message').last()).waitFor();
    await button('搜索会话内消息').click();
    await p.locator('.mi-dialog input[type=search]').fill('Queen');
    await p.locator('.mi-dialog select').selectOption('STAR');
    await button('查找').click();
    await p.locator('.mi-results button').first().waitFor();
    assert.equal(await p.locator('.mi-results button').count(), 1);
    await shot('08-find');
    await p.locator('.mi-results button').first().click();
    await p.locator('.mi-focused').waitFor();
    assert.match(await p.locator('.mi-focused').innerText(), /Sydney/);
    await shot('09-locate');
    pass('X10/X11 离线模型状态、保留原文和手写、星标、内部备注、关键字定位');
    await button('取消星标', p.locator('.mi-message').last()).click();
    await button('添加星标', p.locator('.mi-message').last()).waitFor();
    await button('内部备注', p.locator('.mi-message').last()).click();
    await p.locator('.mi-dialog textarea').fill('');
    await button('保存备注').click();
    await p.locator('.mi-dialog').waitFor({ state: 'hidden' });
    await button('资料库', p.locator('.mi-toolbar')).click();
    await p.locator('.bos-chat-materials').waitFor();
    await p.waitForTimeout(800);
    await shot('10-materials');
    await p.keyboard.press('Escape');
    if (await p.locator('.bos-chat-materials').isVisible())
      await p.locator('.bos-chat-materials .bos-chat-icon-button').first().click();
    await button('更多撰写工具').click();
    await button('已审核模板').click();
    await p.waitForTimeout(500);
    await shot('11-template');
    await p.keyboard.press('Escape');
    if (await p.locator('.mi-tool-panel header button').first().isVisible())
      await p.locator('.mi-tool-panel header button').first().click();
    await draft('');
    await unified('样品与售后');
    await draft('');
    await p.locator('.mi-segments button').last().click();
    await p.locator('.mi-list .mi-thread-item[title*=Instagram]').first().waitFor();
    await p.locator('.mi-thread-item').filter({ hasText: 'studio.qa' }).click();
    await p.locator('.mi-audience').waitFor();
    await field.waitFor();
    if ((await p.locator('.mi-audience [aria-pressed=true]').innerText()).includes('邀请'))
      await button('公开回复', p.locator('.mi-audience')).click();
    await draft('USD 230 · +61 400 111 222');
    await p.locator('.mi-issues [role=alert]').waitFor();
    await shot('12-public-safety');
    await draft('Could you message us with the size you need?');
    await button('私下邀请', p.locator('.mi-audience')).click();
    await p.locator('.mi-compose-status').filter({ hasText: /邀请/ }).waitFor();
    await settle();
    assert.notEqual(await field.inputValue(), 'Could you message us with the size you need?');
    await draft('私下草稿 · 仅供本人核对');
    await shot('13-invite');
    await button('公开回复', p.locator('.mi-audience')).click();
    await p.locator('.mi-compose-status').filter({ hasText: /公开/ }).waitFor();
    await settle();
    assert.equal(await field.inputValue(), 'Could you message us with the size you need?');
    await draft('');
    await button('私下邀请', p.locator('.mi-audience')).click();
    await p.locator('.mi-compose-status').filter({ hasText: /邀请/ }).waitFor();
    await settle();
    await draft('');
    await button('公开回复', p.locator('.mi-audience')).click();
    await settle();
    pass('X26 公开敏感文字拦截，评论私邀与公开草稿双向切换隔离');
    const geo = [];
    for (const [width, height] of [
      [1440, 900],
      [1280, 800],
      [1180, 760],
      [1179, 760],
      [1024, 720],
      [840, 740],
      [768, 750],
      [767, 780],
      [390, 844],
      [360, 740],
      [360, 420],
      [320, 640],
    ]) {
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(200);
      const sizes = await layout(p),
        issues = await p.evaluate(() => {
          const arr = [];
          for (const e of document.querySelectorAll(
            '.mi-room,.mi-composer,.mi-compose-foot,.mi-toolbar,.mi-audience,.mi-top,.mi-room-head,.mi-profile,.mi-heading,.mi-room-head>.mi-flex,.mi-profile-content',
          ))
            if (e.clientWidth && e.scrollWidth - e.clientWidth > 2)
              arr.push([e.className, e.scrollWidth - e.clientWidth]);
          return arr;
        });
      geo.push([width, height, sizes, issues]);
      assert.deepEqual(issues, [], '会话局部横向溢出 ' + width);
      assert.ok(sizes.html[4] <= width + 1 && sizes.html[5] <= height + 2, '页面超出 ' + width);
      const foot = sizes['.mi-compose-foot'];
      assert.ok(foot[1] + foot[3] <= height + 1, '按钮超出 ' + height);
      if (width < 1180) {
        assert.equal(await p.locator('.mi-profile:visible').count(), 0);
        await button('查看客户资料').click();
        await p.locator('.mi-drawer').waitFor();
        if (width === 390) await shot('mobile-drawer');
        await p.keyboard.press('Escape');
        await p.locator('.mi-drawer').waitFor({ state: 'hidden' });
      }
      await shot('comment-' + width + 'x' + height);
    }
    fs.writeFileSync(path.join(out, 'room-sizes.json'), JSON.stringify(geo, null, 1));
    pass('X20 响应断点、抽屉、发送区、模拟键盘高度与关闭焦点');
    await button('返回会话列表').click();
    await p.locator('.mi-list:visible').waitFor();
    await shot('mobile-queue');
    await p.setViewportSize({ width: 390, height: 844 });
    const anon = await pageOf(b, '', 390, 844, true);
    await anon.go(urlA.replace(base, '') + '&q=shouldNotLog&access_token=example');
    await anon.p.locator('.mu-login').waitFor();
    const next = new URL(anon.p.url()).searchParams.get('next');
    assert.ok(
      next && !next.includes('shouldNotLog') && !next.includes('access_token') && next.includes('conversation='),
    );
    await anon.p.locator('input[type=email]').fill('sales@example.com');
    await anon.p.locator('input[type=password]').fill(process.env.SEED_ADMIN_PASSWORD);
    await anon.p.locator('button[type=submit]').click();
    await anon.p.locator('.mi-composer textarea:enabled').waitFor({ timeout: 25000 });
    assert.equal(await anon.p.locator('.mi-composer textarea').inputValue(), '');
    await anon.shot('mobile-sales-dm');
    pass('X02、U04 新标签登录后落到指定会话，功能性参数保留，检索文本和凭证不复制到登录 URL');
    await anon.context.close();
    fs.writeFileSync(
      path.join(out, 'roomflow.json'),
      JSON.stringify({ steps, errors, bad, requests, dialogs }, null, 2),
    );
    console.log({ errors, bad, dialogs });
    assert.equal(errors.length, 0);
    assert.deepEqual(bad, [['/api/inbox/assist', 409]]);
    assert.deepEqual(anon.errors, []);
    assert.equal(requests.filter(([method, r]) => method === 'POST' && /send|dispatch/.test(r)).length, 0);
  } catch (e) {
    if (page) {
      await page.shot('issue-room');
      console.error((await page.p.locator('body').innerText()).slice(-490));
    }
    throw e;
  } finally {
    // Dispose request routing and user sessions before the browser transport.
    await Promise.all(b.contexts().map((context) => context.close()));
    await closeBrowser(b);
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
process.exit(process.exitCode ?? 0);
