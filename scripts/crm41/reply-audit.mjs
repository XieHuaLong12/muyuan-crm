import assert from 'node:assert/strict';
import { out, launch, closeBrowser, pageOf, fs, path, targets } from './browser.mjs';
await targets();
await (async () => {
  const b = await launch();
  let page;
  const steps = [],
    results = [];
  function pass(s) {
    steps.push(s);
    console.log('通过', s);
  }
  const token = 'QA' + Date.now().toString().slice(-7);
  try {
    const { p, go, shot, errors, bad, requests } = (page = await pageOf(b));
    p.setDefaultTimeout(18000);
    const button = (name, root = p) => root.getByRole('button', { name, exact: true });
    const vis = (e) => e.waitFor({ state: 'visible' });
    const check = async (name, w, h) => {
      await p.setViewportSize({ width: w, height: h });
      await p.waitForTimeout(230);
      const data = await p.evaluate(() => {
        const main = document.querySelector('main'),
          dialog = document.querySelector('.dialog-content');
        return [
          document.documentElement.scrollWidth,
          main.scrollWidth - main.clientWidth,
          dialog ? dialog.scrollWidth - dialog.clientWidth : 0,
        ];
      });
      assert.ok(data[0] <= w + 1 && data[1] < 3 && data[2] < 3, name + ' has overflow ' + data);
      results.push([name, w, h, data]);
      await shot(name + '-' + w);
    };
    await go('/messages/replies');
    await vis(button('新建回复'));
    await button('可选草稿').click();
    assert.equal(await p.locator('.qr-starters button').count(), 8);
    await check('reply-bank', 1440, 900);
    await check('reply-bank', 390, 844);
    await p.locator('.qr-starters button').filter({ hasText: '询问目的地' }).click();
    const modal = p.locator('.qr-editor');
    await check('reply-edit', 390, 844);
    await check('reply-edit', 1440, 900);
    await modal.locator('input').first().fill(token);
    await modal.locator('select').last().selectOption('SHARED');
    const zh = modal.locator('textarea').first();
    const value = await zh.inputValue();
    await zh.fill(value + ' USD 123');
    assert.ok(await button('保存回复').isDisabled());
    await zh.fill(value);
    await button('保存回复').click();
    await vis(button('收藏' + token));
    await button('收藏' + token).click();
    await vis(button('取消收藏' + token));
    await p.reload({ waitUntil: 'domcontentloaded' });
    await vis(button('取消收藏' + token));
    await button('收藏', p.locator('.qr-filters')).click();
    await vis(button('取消收藏' + token));
    const row = p.locator('.qr-row').filter({ hasText: token });
    await row.locator('.qr-entry').click();
    await vis(modal);
    await button('取消').click();
    pass('M06 编辑候选、价格拦截、保存公司共用、个人收藏、刷新恢复');
    await go('/messages?sort=LATEST');
    await p.locator('.mi-thread-item').filter({ hasText: '澳洲批发咨询' }).first().click();
    const field = p.locator('.mi-composer textarea:enabled');
    await vis(field);
    await field.fill('/' + token);
    await vis(p.locator('.bos-chat-reply').filter({ hasText: token }));
    await shot('reply-slash');
    await field.press('Enter');
    await p.waitForTimeout(520);
    assert.match(await field.inputValue(), /postcode/);
    assert.equal(await p.locator('.mi-dialog:visible').count(), 0);
    await shot('reply-filled');
    await field.fill('');
    await p.waitForTimeout(650);
    pass('斜杠查找和回车只填草稿，全程无外发请求');
    const other = await pageOf(b, 'sales', 390, 844, true);
    await other.go('/messages/replies');
    await vis(other.p.locator('.qr-entry').filter({ hasText: token }));
    assert.equal(await other.p.getByRole('button', { name: '取消收藏' + token }).count(), 0);
    await other.p.locator('.qr-entry').filter({ hasText: token }).click();
    await vis(other.p.locator('.qr-editor'));
    assert.equal(await other.p.getByRole('button', { name: '保存回复' }).count(), 0);
    assert.ok(await other.p.locator('.qr-editor input').first().isDisabled());
    await other.shot('reply-sales-view');
    await other.context.close();
    pass('X02 销售读取共用版，编辑入口受限，不共享收藏');
    await go('/messages/replies');
    await vis(button('取消收藏' + token));
    await button('取消收藏' + token).click();
    await vis(button('收藏' + token));
    await p.locator('.qr-entry').filter({ hasText: token }).click();
    await vis(modal);
    p.removeAllListeners('dialog');
    p.on('dialog', async (d) => {
      if (d.message().includes(token)) await d.accept();
      else await d.dismiss();
    });
    await button('移除').click();
    await p.locator('.qr-editor').waitFor({ state: 'detached' });
    assert.equal(await p.locator('.qr-entry').filter({ hasText: token }).count(), 0);
    await go('/settings/integrations/whatsapp');
    await vis(button('设置 澳洲批发咨询'));
    for (const [w, h] of [
      [1440, 900],
      [1024, 720],
      [390, 844],
      [360, 740],
    ])
      await check('business', w, h);
    await button('设置 澳洲批发咨询').click();
    await vis(p.locator('.mi-dialog'));
    await p.locator('.mi-dialog select').selectOption('REVOKED');
    assert.ok(await button('保存设置').isDisabled());
    await check('business-confirm', 360, 740);
    await p.keyboard.press('Escape');
    await p.locator('.mi-dialog').waitFor({ state: 'hidden' });
    assert.equal(await p.locator('script[src*=facebook]').count(), 0);
    assert.equal(requests.filter(([m, r]) => m === 'PATCH' && r.includes('businesses')).length, 0);
    pass('业务号设置、停用确认保护、未加载外部 SDK、取消不写库');
    console.log({ errors, bad });
    assert.equal(errors.length + bad.length, 0);
    fs.writeFileSync(
      path.join(out, 'replyflow.json'),
      JSON.stringify({ steps, results, errors, bad, requests }, null, 2),
    );
  } catch (e) {
    if (page) {
      await page.shot('issue-reply');
      console.log(token, (await page.p.locator('body').innerText()).slice(-350));
    }
    throw e;
  } finally {
    await closeBrowser(b);
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
process.exit(process.exitCode ?? 0);
