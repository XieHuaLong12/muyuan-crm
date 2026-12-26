import assert from 'node:assert/strict';
import { launch, closeBrowser, pageOf, engine, fs, path, out } from './browser.mjs';

// axe cannot decide whether keyboard focus can actually reach the background
// behind a Radix portal. Exercise live keys, including a reverse traversal.
const routes = ['/customers?new=1', '/messages/replies?new=1', '/expenses?new=1'];
const results = [];
const browser = await launch();
try {
  for (const [width, height] of [
    [1440, 950],
    [390, 844],
  ]) {
    const { p, go, context, bad, errors, requests } = await pageOf(browser, 'admin', width, height, width < 500);
    try {
      for (const url of routes) {
        await go(url);
        const box = p.getByRole('dialog');
        await box.waitFor();
        await p.waitForFunction(() => document.activeElement?.closest('[role=dialog]') !== null);
        assert.equal(await box.count(), 1);
        const data = await box.evaluate((el) => ({
          title: !!document.getElementById(el.getAttribute('aria-labelledby'))?.textContent.trim(),
          controls: el.querySelectorAll('input,button,textarea,select,a[href]').length,
          hiddenBackground: !!document.querySelector(
            '[aria-hidden="true"] .bos-main,.bos-main[aria-hidden="true"]',
          ),
        }));
        assert(data.title && data.hiddenBackground, url + ' missing title / background isolation');
        let keys = 0;
        const visited = new Set();
        const n = Math.max(8, Math.min(data.controls + 3, 60));
        for (const key of ['Shift+Tab', 'Tab']) {
          for (let i = 0; i < n; i++) {
            await p.keyboard.press(key);
            const index = await box.evaluate((el) =>
              el.contains(document.activeElement)
                ? [el, ...el.querySelectorAll('*')].indexOf(document.activeElement)
                : -1,
            );
            assert(index >= 0, engine + ' ' + width + ' ' + url + ' ' + key + ' focus left dialog');
            keys++;
            visited.add(index);
          }
        }
        assert(visited.size >= 2, url + ' keyboard could not move between fields');
        await p.keyboard.press('Escape');
        await box.waitFor({ state: 'hidden' });
        await p.waitForFunction(
          () =>
            !document.querySelector('[aria-hidden="true"] .bos-main,.bos-main[aria-hidden="true"]') &&
            getComputedStyle(document.body).pointerEvents !== 'none' &&
            document.activeElement !== document.body,
        );
        await p.keyboard.press('Tab');
        assert(
          await p.evaluate(
            () =>
              document.activeElement !== document.body && !document.activeElement?.closest('[aria-hidden="true"]'),
          ),
          url + ' page still blocked',
        );
        assert(!new URL(p.url()).searchParams.has('new'), 'one-shot editor flag persisted after close');
        const label = url.startsWith('/customers')
          ? '新建客户'
          : url.startsWith('/messages')
            ? '新建回复'
            : '记一笔';
        const trigger = p.getByRole('button', { name: label, exact: true }).first();
        await trigger.waitFor();
        await trigger.focus();
        await p.keyboard.press('Enter');
        await box.waitFor();
        await p.waitForFunction(() => !!document.activeElement?.closest('[role=dialog]'));
        await p.keyboard.press('Escape');
        await box.waitFor({ state: 'hidden' });
        await p.waitForFunction((el) => el === document.activeElement, await trigger.elementHandle());
        results.push({ engine, width, url, keys, visited: visited.size, closed: true, returnedToOpener: true });
        console.log(engine, width, url, keys, 'keys', visited.size, 'focused elements');
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(bad, []);
      // Customer list filters use a read-only POST to avoid putting personal
      // search terms into the URL. Do not allow any other mutation endpoints.
      assert.deepEqual(
        requests.filter(
          ([method, u]) =>
            method !== 'GET' && !(method === 'POST' && ['/api/auth/login', '/api/crm/customer-list'].includes(u)),
        ),
        [],
      );
    } finally {
      await context.close();
    }
  }
  fs.writeFileSync(path.join(out, 'dialogs.json'), JSON.stringify(results, null, 2));
} finally {
  await closeBrowser(browser);
}
