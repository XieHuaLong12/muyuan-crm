import assert from 'node:assert/strict';
import { launch, closeBrowser, pageOf, engine, base, out, fs, path } from './browser.mjs';

// Per-row details may be private or expensive. Navigation controls and shared
// shell routes can still prefetch. Compare actual hrefs, never customer names.
const checks = [
  ['product-image', '/products', 'tbody a.bos-product-thumb'],
  ['product-model', '/products?lang=en', 'tbody td:nth-child(2) a[href^="/products/"]'],
  ['margin', '/products/margin', 'tbody td:first-child a[href^="/products/"]'],
  ['quote', '/products/quotes', 'tbody a[href^="/products/quotes/"]'],
  ['customer', '/products/quotes', 'tbody a[href^="/customers/"]'],
];
const b = await launch();
const results = [];
try {
  for (const role of ['admin', 'sales']) {
    const { p, context, errors, bad, go } = await pageOf(b, role, 1440, 950);
    // App Router navigation can keep the previous document's "networkidle"
    // state. Observe requests after the click, including the next route's own
    // panel loads, before navigating away to test another entry point.
    const inFlight = new Set();
    let lastActivity = Date.now();
    const mark = (r) => {
      inFlight.delete(r);
      lastActivity = Date.now();
    };
    p.on('requestfinished', mark);
    p.on('requestfailed', mark);
    const waitForView = async () => {
      lastActivity = Date.now();
      const until = lastActivity + 15000;
      while (inFlight.size || Date.now() - lastActivity < 600) {
        assert(Date.now() < until, 'pending requests on linked page');
        await p.waitForTimeout(60);
      }
    };
    let requests = [];
    p.on('request', (r) => {
      inFlight.add(r);
      lastActivity = Date.now();
      const u = new URL(r.url());
      if (u.searchParams.has('_rsc')) requests.push(u.pathname);
    });
    try {
      for (const [id, url, selector] of checks) {
        if (id === 'margin' && role === 'sales') continue;
        requests = [];
        await go(url);
        const link = p.locator(selector).first();
        await link.waitFor();
        await p.waitForLoadState('networkidle');
        const links = await p
          .locator('tbody td a[href]')
          .evaluateAll((all) => all.map((el) => new URL(el.href).pathname));
        const detailLoads = requests.filter((key) => links.includes(key)).length;
        assert.equal(detailLoads, 0, 'unexpected per-row prefetch on ' + id);
        const dest = new URL(await link.getAttribute('href'), base);
        assert.equal(dest.origin, base);
        const prefetch = requests.length;
        await link.click();
        await p.waitForURL((u) => u.pathname === dest.pathname && u.search === dest.search);
        await p
          .locator(id === 'customer' ? '.v-person h1' : '#bos-main h1')
          .first()
          .waitFor();
        await waitForView();
        assert.equal(await p.locator('#bos-main [role=alert]').count(), 0);
        results.push({ engine, role, id, links: links.length, prefetch, detailLoads, opened: true });
        console.log(engine, role, id, 'links', links.length, 'requests', prefetch, 'opened');
      }
      assert.deepEqual(bad, []);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  fs.writeFileSync(path.join(out, 'catalog.json'), JSON.stringify(results, null, 2));
} finally {
  await closeBrowser(b);
}
