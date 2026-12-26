import assert from 'node:assert/strict';
import { launch, closeBrowser, pageOf, targets, fs, path, out } from './browser.mjs';

// A fresh acceptance copy is required. Reading consumes the signed-in user's own unread flags.
assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/crm41_confirm\d+_test$/);
await targets();
const browser = await launch();
const results = [];
try {
  for (const role of ['admin', 'sales']) {
    for (const width of [1440, 390]) {
      const mobile = width === 390;
      const { p, context, go, shot, requests, errors, bad } = await pageOf(
        browser,
        role,
        width,
        mobile ? 844 : 950,
        mobile,
      );
      const name = role + '-' + width;
      const nav = (mobile ? '.bos-mobile-nav' : '#bos-primary-nav') + ' a[href="/messages"] b';
      const totals = async () =>
        p.locator('.mi-counts span b').evaluateAll((nodes) => nodes.map((n) => Number(n.textContent)));
      try {
        await go('/messages?sort=LATEST');
        await p.locator('.mi-thread-item').first().waitFor();
        await p.waitForLoadState('networkidle');
        const [dm, comments, initial] = await totals();
        const data = { role, width, dm, comments, initial, changes: [] };
        assert.equal(dm, 28);
        // The second Instagram asset has one comment and no grant for the salesperson.
        assert.equal(comments, role === 'admin' ? 4 : 3);
        assert.equal(initial, (role === 'admin' ? 9 : 8) - (mobile ? 2 : 0));
        assert.equal(await p.locator('.mi-thread-item[title*="review.qa"]').count(), role === 'admin' ? 1 : 0);
        assert.equal(Number(await p.locator(nav).innerText()), initial);
        await shot(name + '-start');
        let expected = initial;
        for (const [kind, label] of [
          ['wa', mobile ? '样品与售后' : '澳洲批发咨询'],
          ['social', mobile ? 'Instagram' : 'Facebook'],
        ]) {
          const found = p.locator('.mi-thread-item[aria-label*="未读"][title*="' + label + '"]').first();
          await found.waitFor({ timeout: 5500 });
          const rid = await found.getAttribute('data-room');
          const req0 = requests.length;
          const started = performance.now();
          await found.click();
          await p.locator('.mi-room .mi-message').first().waitFor({ timeout: 5000 });
          expected--;
          await p.waitForFunction(
            ({ nav, n }) => {
              const count = document.querySelectorAll('.mi-counts span b')[2];
              return (
                count &&
                Number(count.textContent) === n &&
                Number(document.querySelector(nav)?.textContent || '0') === n
              );
            },
            { nav, n: expected },
            { timeout: 6000 },
          );
          const ms = Math.round(performance.now() - started);
          assert.ok(
            requests.slice(req0).some(([, url, status]) => url === '/api/notifications' && status === 200),
            '查看成功后要立即刷新',
          );
          await p.getByRole('button', { name: '返回会话列表', exact: true }).click();
          await p.locator('.mi-list').waitFor();
          await p.waitForLoadState('networkidle');
          const [remainingDm, remainingComments, unread] = await totals();
          assert.equal(unread, expected);
          assert.equal(remainingDm, dm);
          assert.equal(remainingComments, comments);
          assert.equal(Number(await p.locator(nav).innerText()), expected);
          assert.ok(
            !(await p.locator('.mi-thread-item[data-room="' + rid + '"]').getAttribute('aria-label')).includes(
              '未读',
            ),
          );
          data.changes.push({ kind, unread, ms });
          console.log(name, kind, expected, ms);
          await shot(name + '-' + kind);
        }
        await p.reload({ waitUntil: 'networkidle' });
        assert.equal((await totals())[2], expected);
        assert.equal(Number(await p.locator(nav).innerText()), expected);
        assert.deepEqual(errors, []);
        assert.deepEqual(bad, []);
        results.push(data);
        fs.writeFileSync(path.join(out, 'badge.json'), JSON.stringify(results));
      } catch (error) {
        await shot(name + '-failed').catch(() => {});
        console.error(
          name,
          await totals().catch(() => []),
          await p
            .locator(nav)
            .textContent({ timeout: 500 })
            .catch(() => '-'),
          errors.slice(0, 1),
          bad.slice(0, 2),
        );
        throw error;
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await closeBrowser(browser);
}
