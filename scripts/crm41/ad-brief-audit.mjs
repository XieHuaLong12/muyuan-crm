// Read-only, requires the isolated workspace from review-fixtures.ts and its Dec 2026 account.
import assert from 'node:assert/strict';
import { launch, closeBrowser, pageOf } from './browser.mjs';

const browser = await launch();
try {
  const { p, go, shot, requests, bad, errors } = await pageOf(browser);
  const button = (name) => p.getByRole('button', { name, exact: true });
  const close = async () => {
    await p.keyboard.press('Escape');
    await p.locator('.rp-drawer').waitFor({ state: 'detached' });
  };
  const load = p.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/bos/report' && r.request().method() === 'GET',
  );
  await go('/command-center?range=custom&startDate=2026-12-01&endDate=2026-12-24&currency=CNY');
  const data = (await (await load).json()).data;
  const { ads } = data.current;
  const fixture = ads.accounts.find((a) => a.accountId === '41991000');
  assert.equal(fixture.currency, 'USD');
  assert.equal(fixture.timezone, 'Asia/Tokyo');
  assert.equal(fixture.confirmed, 20);
  assert.equal(fixture.amount, 562);
  assert.equal(fixture.aligned, null);
  assert.equal(ads.spend, null);
  assert.equal(ads.cost, null);
  await p.locator('.mrpt[aria-busy=false]').waitFor();
  assert.match(await p.locator('.rp-kpis').innerText(), /USD 562/);
  const lines = p.locator('.rp-proof button');
  assert.deepEqual(await lines.locator('b').allTextContents(), ['结果', '问题', '建议']);
  for (const i of [0, 1, 2]) {
    await lines.nth(i).click();
    await p
      .locator('.rp-doc')
      .getByText(/数据依据/)
      .first()
      .waitFor();
    await p
      .locator('.rp-doc')
      .getByText(/验证建议/)
      .first()
      .waitFor();
    if (i === 1) await shot('33-brief-evidence');
    await close();
  }
  await button('查看完整报告').click();
  const row = p.locator('.rp-print tbody tr').first();
  assert.match(await row.innerText(), /USD 562/);
  assert.match(await row.innerText(), /当地已核实小计/);
  assert.equal(await row.locator('td').last().innerText(), '—');
  await shot('34-full-spend');
  await close();
  await button('广告消耗明细').click();
  const account = p.locator('.rp-ledger').filter({ hasText: '41991000' });
  await account.waitFor();
  assert.match(await account.innerText(), /20\/24 天/);
  const url = new URL(await account.locator('a').first().getAttribute('href'), p.url());
  assert.equal(url.searchParams.get('accountId'), '41991000');
  assert.equal(url.searchParams.get('to'), '2026-12-25');
  await shot('35-account-currency');
  await go(url.href);
  await p.getByText('账户与同步记录', { exact: true }).waitFor();
  await p.waitForLoadState('networkidle');
  await shot('36-account-check');
  await p.getByRole('link', { name: '历史补拉', exact: true }).click();
  await button('检查覆盖').click();
  await p.getByText(/天中有.*天待核对/).waitFor();
  assert.equal(await button('只补缺口').count(), 0, '未授权账户不应允许真实补拉');
  await shot('37-history');
  await button('显示全部日期').click();
  await button('只看缺口').click();
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(350);
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await shot('38-history-phone');
  assert.deepEqual(
    requests.filter(([method, path]) => method !== 'GET' && /\/meta\/ads\//.test(path)),
    [],
  );
  assert.deepEqual(bad, []);
  assert.deepEqual(errors, []);
  console.log(
    'Verified executive brief, native spend, time boundaries, drill-through and credential-free history.',
  );
} finally {
  await closeBrowser(browser);
}
