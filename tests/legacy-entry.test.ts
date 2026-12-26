import test from 'node:test';
import assert from 'node:assert/strict';
import nextConfig from '../next.config';

// Freeze the pre-existing public contract independently of the shared registry.
const expected = {
  '/command-center/analysis': '/command-center',
  '/finance': '/command-center',
  '/command-center/countries': '/command-center',
  '/command-center/plan': '/command-center',
  '/command-center/legacy': '/command-center',
  '/analytics': '/command-center/customers',
  '/funnel': '/command-center',
  '/orders/list': '/orders',
  '/customer-directory': '/customers',
  '/whatsapp': '/messages',
  '/whatsapp/inbox': '/messages',
  '/today': '/workbench',
  '/growth': '/growth/intake',
};

test('old bookmarks resolve with or without the Next redirect phase', async () => {
  const rules = await nextConfig('phase-production-build').redirects!();
  assert.equal(rules.length, Object.keys(expected).length);
  assert.deepEqual(Object.fromEntries(rules.map(({ source, destination }) => [source, destination])), expected);

  for (const [source, destination] of Object.entries(expected)) {
    const entry = await import(new URL('../app' + source + '/route.ts', import.meta.url).href);
    assert.equal(entry.dynamic, 'force-dynamic', source);
    assert.equal(entry.POST, undefined, source);
    for (const query of [
      '',
      '?customer=qa&conversation=one&sort=LATEST',
      '?q=%E5%AE%A2%E6%88%B7%20A+B&id=1&id=2&empty=&flag&encoded=%2f%26%23',
      '?next=//outside.invalid/other&redirect=https%3A%2F%2Foutside.invalid&value=%0D%0ALocation%3A%20x',
    ]) {
      // Call the route directly. A running Next server applies redirects first,
      // so an ordinary HTTP test against next start cannot prove this fallback.
      const request = new Request('http://internal.invalid:3000' + source + query, {
        headers: { 'x-forwarded-host': 'outside.invalid', 'x-forwarded-proto': 'http' },
      });
      const response: Response = await entry.GET(request);
      assert.equal(response.status, 307, source);
      assert.equal(response.headers.get('location'), destination + query, source);
      assert.equal(response.headers.get('cache-control'), 'private, no-store', source);
      assert.equal(response.body, null, source);
    }
  }
});
