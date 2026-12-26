import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { launch, closeBrowser, pageOf, engine, out, fs, path, targets } from './browser.mjs';

// One manual, non-media expense per invocation. No deletion, ad sync or spend changes.
// The audit history is part of the evidence and remains on the disposable schema.
const url = new URL(process.env.DATABASE_URL);
assert(/^\/crm41_confirm\d+_test$/.test(url.pathname) && !url.search && !url.hash);
assert(process.env.META_APP_ID === '410000000012345' && process.env.CRM_LEDGER_FIXTURES === '1');
await targets();
const db = new PrismaClient();
const b = await launch();
const marker = '隔离验收 · 快递 ' + randomUUID().slice(0, 10);
const records = async () =>
  db.expenseEntry.findMany({
    where: { note: marker },
    select: {
      kind: true,
      currency: true,
      amount: true,
      category: true,
      occurredOn: true,
      changes: { select: { operation: true } },
    },
  });
try {
  const { p, context, go, shot, errors, bad, requests } = await pageOf(b, 'admin', 390, 844, true);
  const box = p.getByRole('dialog');
  const editor = () => p.getByRole('button', { name: '记一笔', exact: true }).first();
  const amount = box.locator('input[name=amount]');
  const params = 'month=2026-12&currency=USD';
  await go('/expenses?' + params + '&new=1');
  await amount.fill('7.89');
  await p.keyboard.press('Escape');
  await box.waitFor({ state: 'hidden' });
  assert.equal(new URL(p.url()).search, '?' + params);
  await editor().click();
  await amount.waitFor();
  assert.equal(await amount.inputValue(), '');
  await amount.fill('91.27');
  await box.locator('input[name=note]').fill(marker);
  await box.locator('input[name=occurredOn]').fill('2026-12-18');
  await box.getByRole('button', { name: '快递', exact: true }).click();
  assert.equal(await box.locator('input[list=em-currencies][required]').inputValue(), 'USD');
  assert.equal((await records()).length, 0);
  const post = p.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/expenses' && r.request().method() === 'POST',
  );
  await box.getByRole('button', { name: '保存记录' }).click();
  assert((await post).ok());
  await box.waitFor({ state: 'hidden' });
  const row = p.getByRole('row').filter({ hasText: marker });
  await row.waitFor();
  assert.match(await p.locator('.em-notice').innerText(), /已记一笔/);
  await p.reload({ waitUntil: 'domcontentloaded' });
  await row.waitFor();
  assert.equal(await box.count(), 0);
  assert.equal(new URL(p.url()).search, '?' + params);
  assert.equal(await row.count(), 1);
  assert.match(await row.innerText(), /USD\s+91\.27/);
  const [entry, ...others] = await records();
  assert.equal(others.length, 0);
  assert.deepEqual(
    [
      entry.kind,
      entry.category,
      entry.currency,
      entry.amount.toFixed(2),
      entry.occurredOn.toISOString().slice(0, 10),
    ],
    ['EXPENSE', '快递', 'USD', '91.27', '2026-12-18'],
  );
  assert.equal(entry.changes.length, 1);
  assert.equal(requests.filter(([m, u]) => m === 'POST' && u === '/api/expenses').length, 1);
  assert.deepEqual(bad, []);
  assert.deepEqual(errors, []);
  await row.scrollIntoViewIfNeeded();
  await shot('ledger-confirmation');
  fs.writeFileSync(
    path.join(out, 'ledger.json'),
    JSON.stringify({
      engine,
      closed: true,
      filters: true,
      oneWrite: true,
      afterReload: true,
      changes: entry.changes.length,
      errors,
      bad,
    }),
  );
  console.log('通过', engine, '关闭、快速重开、保留原筛选、重读一条 USD 91.27 快递和一条变更记录');
  await context.close();
} finally {
  try {
    await closeBrowser(b);
  } finally {
    await db.$disconnect();
  }
}
