import assert from 'node:assert/strict';
import { launch, closeBrowser, pageOf, targets, fs, path, out } from './browser.mjs';

// This spends only test users' read flags; no successful message response is synthesized.
assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/crm41_(?:confirm|replay)\d+_test$/);
const { customer } = await targets();
const b = await launch();
const checks = [];
try {
  for (const role of ['admin', 'sales']) {
    const { p, go, shot, bad, errors, context } = await pageOf(b, role, 1440, 950);
    // A same-document history update does not reset the browser's networkidle event.
    // Account for any fresh preloads before forcing the next full-document navigation.
    const pending = new Set();
    let lastRequest = 0;
    p.on('request', (req) => {
      pending.add(req);
      lastRequest = Date.now();
    });
    const done = (req) => {
      pending.delete(req);
      lastRequest = Date.now();
    };
    p.on('requestfinished', done);
    p.on('requestfailed', done);
    const settle = async () => {
      const start = Date.now();
      while (pending.size || Date.now() - Math.max(start, lastRequest) < 650) {
        assert.ok(Date.now() - start < 15000, '会话页面仍有请求未完成');
        await p.waitForTimeout(50);
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(bad, []);
    };
    const list = '/messages?sort=LATEST';
    const generic = list + '&customer=' + encodeURIComponent(customer);
    const active = p.locator('.mi-thread-item[aria-current="true"]');
    const header = p.locator('.mi-room .mi-heading');
    const business = (name) => p.locator('.mi-thread-item').filter({ hasText: name });
    const param = (k) => new URL(p.url()).searchParams.get(k);
    const check = async (name, key = 'conversation') => {
      await header.filter({ hasText: name }).waitFor({ timeout: 9000 });
      await p.waitForLoadState('networkidle');
      await settle();
      assert.equal(await active.count(), 1, '双号客户只能有一个当前会话');
      assert.equal(await active.getAttribute('data-room'), param(key));
      assert.ok((await active.innerText()).includes(name));
      assert.equal(param('sort'), key === 'conversation' ? 'LATEST' : 'OLDEST');
      assert.ok(param(key));
      assert.equal(param(key === 'conversation' ? 'archive' : 'conversation'), null);
      assert.equal((await p.locator('.mi-room .mi-message').count()) > 0, true);
    };
    try {
      await go(list);
      await p.waitForLoadState('networkidle');
      const before = await p.evaluate(() => history.length);
      await go(generic);
      await check('澳洲批发咨询');
      assert.equal(await p.evaluate(() => history.length), before + 1, '固定业务号不能额外插入一页');
      assert.equal(await business('样品与售后').count(), 1);
      const pinned = param('conversation');
      await p.mouse.move(15, 5);
      await shot(role + '-resolved');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await check('澳洲批发咨询');
      assert.equal(param('conversation'), pinned);
      await p.goBack({ waitUntil: 'domcontentloaded' });
      await business('样品与售后').waitFor();
      await settle();
      assert.equal(param('customer'), null);
      assert.equal(param('conversation'), null);
      assert.equal(param('sort'), 'LATEST');
      checks.push({ role, step: 'link-reload-back' });
      console.log(role, '客户链接、刷新与返回');
      let release, started;
      const held = new Promise((r) => {
        release = r;
      });
      const blocked = new Promise((r) => {
        started = r;
      });
      const match = '**/api/inbox/thread?**';
      const handler = async (r) => {
        const params = new URL(r.request().url()).searchParams;
        if (params.get('customerId') === customer && !params.has('conversationId')) {
          started();
          await held;
        }
        await r.continue();
      };
      await p.route(match, handler);
      try {
        await go(generic);
        let timer;
        try {
          await Promise.race([
            blocked,
            new Promise((_, no) => {
              timer = setTimeout(() => no(Error('未观察到真实会话请求')), 7000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        await business('样品与售后').click();
        await header.filter({ hasText: '样品与售后' }).waitFor();
      } finally {
        release();
      }
      await check('样品与售后');
      await p.unroute(match, handler);
      assert.notEqual(param('conversation'), pinned);
      assert.match(await p.locator('.mi-room').innerText(), /Bonjour/);
      await shot(role + '-switch');
      await p.getByRole('button', { name: '返回会话列表', exact: true }).click();
      await p.waitForFunction(() => !location.search.includes('customer='));
      assert.equal(param('sort'), 'LATEST');
      await settle();
      assert.equal(await active.count(), 0);
      checks.push({ role, step: 'delayed-response' });
      console.log(role, '迟到的请求未改变当前业务号');
      await go('/messages?sort=OLDEST');
      const old = p.locator('.mi-thread-item[title*="历史 WhatsApp"]').first();
      const name = (await old.locator('.mi-account span').innerText()).trim();
      assert.ok(name.includes('••••'));
      await settle();
      await old.click();
      await check(name, 'archive');
      assert.equal(await p.locator('.mi-compose-foot button').last().isDisabled(), true);
      await p.reload({ waitUntil: 'domcontentloaded' });
      await check(name, 'archive');
      await shot(role + '-archive');
      assert.deepEqual(errors, []);
      assert.deepEqual(bad, []);
      checks.push({ role, step: 'archive' });
      console.log(role, '只读历史、列表和标题一致');
      fs.writeFileSync(path.join(out, 'deep-links.json'), JSON.stringify(checks));
    } catch (err) {
      await shot(role + '-failure').catch(() => {});
      console.error('检查未通过', role, await active.count(), errors.length, bad.length);
      throw err;
    } finally {
      await context.close();
    }
  }
} finally {
  await closeBrowser(b);
}
