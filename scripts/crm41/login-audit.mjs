import assert from 'node:assert/strict';
import { launch, closeBrowser, pageOf, out, fs, path } from './browser.mjs';

// No credentials are entered or captured. Separate authenticated runners verify the destination.
const b = await launch();
const results = [];
try {
  for (const [w, h, touch] of [
    [1440, 950, false],
    [390, 844, true],
  ]) {
    const view = await pageOf(b, null, w, h, touch);
    const { p, go, context, shot, bad, errors } = view;
    await go('/login');
    const button = p.getByRole('button', { name: '进入工作台' });
    await button.waitFor();
    assert.equal(await button.isEnabled(), true);
    assert.equal(await p.getByRole('main').count(), 1);
    assert.equal(await p.getByRole('heading', { level: 1, name: '木远 CRM' }).count(), 1);
    assert.equal(await p.locator('input[type=password]').inputValue(), '');
    assert.equal(await p.locator('input[type=email]').inputValue(), '');
    await shot('login-' + w);
    for (const [width, height] of touch
      ? [
          [390, 844],
          [360, 420],
          [320, 640],
          [640, 320],
        ]
      : [
          [1440, 950],
          [1280, 850],
          [1024, 768],
          [768, 1024],
        ]) {
      await p.setViewportSize({ width, height });
      await p.locator('input[type=email]').focus();
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(() => document.activeElement.type), 'password');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(() => document.activeElement.type), 'submit');
      await button.scrollIntoViewIfNeeded();
      const size = await p.evaluate(() => {
        const targets = [...document.querySelectorAll('button,input')].map((e) => e.getBoundingClientRect());
        return {
          window: innerWidth,
          page: document.documentElement.scrollWidth,
          minHeight: Math.min(...targets.map((t) => t.height)),
          minWidth: Math.min(...targets.map((t) => t.width)),
          inBounds:
            targets.every((t) => t.left >= 0 && t.right <= innerWidth) &&
            targets.at(-1).bottom <= innerHeight + 1 &&
            targets.at(-1).top >= 0,
        };
      });
      assert.equal(size.window, width);
      assert.ok(
        size.page <= width && size.inBounds && size.minHeight >= 44 && size.minWidth >= 44,
        JSON.stringify(size),
      );
      results.push({ width, height, ...size });
    }
    assert.deepEqual(bad, []);
    assert.deepEqual(errors, []);
    await context.close();
  }
  fs.writeFileSync(path.join(out, 'login.json'), JSON.stringify(results, null, 2));
  console.log('登录页检查通过', results.length, '组');
} finally {
  await closeBrowser(b);
}
process.exit(process.exitCode ?? 0);
