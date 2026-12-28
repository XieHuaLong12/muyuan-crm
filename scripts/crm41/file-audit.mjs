import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { launch, closeBrowser, pageOf, targets, fs, path, out } from './browser.mjs';

const data = await targets();
const route = '/messages?customer=' + data.customer + '&conversation=' + data.conversation;
const browser = await launch();
const checks = [];
const proof = (value) => {
  checks.push(value);
  console.log('通过', value);
};
const view = await pageOf(browser, 'sales', 390, 844, true);
const { p, go, shot, context } = view;
const chip = p.locator('.mi-file');
const sync = async () => {
  await p.waitForTimeout(625);
  await p.locator('.mi-compose-status span').first().filter({ hasText: '已同步' }).waitFor();
};
const loaded = async () => {
  await p.getByRole('button', { name: '资料库', exact: true }).waitFor();
  await p.locator('.mi-compose-status span').first().filter({ hasText: '已同步' }).waitFor();
};
const doc = await PDFDocument.create();
const page = doc.addPage([440, 300]);
const font = await doc.embedFont(StandardFonts.Helvetica);
page.drawText('ISOLATED TEST - Draft quotation', { x: 24, y: 254, size: 16, font });
page.drawText('Queen, 50 pcs   /   Sydney, AU', { x: 24, y: 203, size: 13, font });
page.drawText('Freight and warehouse address are pending confirmation.', { x: 24, y: 169, size: 12, font });
page.drawText('No offer made. Do not distribute.', { x: 24, y: 50, size: 10, font });
const pdf = Buffer.from(await doc.save());
const filename = 'QA-Queen-50-review.pdf';

try {
  await go(route);
  await loaded();
  assert.equal(await p.locator('.mi-composer>textarea').inputValue(), '', '请使用独立的空白验收草稿');
  // Only recover leftovers created by a previous interrupted execution of this script.
  for (const name of await chip.allInnerTexts())
    assert(name.includes(filename) || name.includes('Queen-50-sample.txt'));
  while (await chip.count()) await chip.first().getByRole('button', { name: '移除附件' }).click();
  await sync();
  await p.getByRole('button', { name: '更多撰写工具' }).click();
  const chooser = p.waitForEvent('filechooser');
  await p.getByRole('button', { name: '上传附件' }).click();
  await (await chooser).setFiles([{ name: filename, mimeType: 'application/pdf', buffer: pdf }]);
  await chip.getByText(filename, { exact: false }).waitFor({ state: 'attached' });
  const close = p.getByRole('button', { name: '关闭更多操作' });
  if (await close.isVisible()) await close.click();
  await sync();
  await shot('01-quotation-upload');
  const href = await chip.locator('a').first().getAttribute('href');
  assert(href?.startsWith('/api/whatsapp/media/'));
  const read = await context.request.get(new URL(href, p.url()).href);
  assert.equal(read.status(), 200);
  assert(pdf.equals(await read.body()));
  proof('M12 X11 手机选择 PDF 报价加入草稿，本人预览字节一致');
  await p.getByRole('button', { name: '资料库', exact: true }).click();
  const materials = p.getByRole('dialog', { name: '产品资料' });
  await materials.waitFor();
  const item = materials.locator('.mi-file-preview').filter({ hasText: '澳洲样品需求' });
  await item.waitFor();
  assert((await item.innerText()).includes('版本'));
  const link = await item.getByRole('link', { name: '预览' }).getAttribute('href');
  assert(link.startsWith('/api/materials/') && link.includes('?version='));
  const sample = await context.request.get(new URL(link, p.url()).href);
  assert.equal(sample.status(), 200);
  assert((await sample.text()).includes('Quantity: 50'));
  await item.locator('button').click();
  await shot('02-library');
  await materials.getByRole('button', { name: '加入草稿' }).click();
  await chip.nth(1).waitFor();
  await sync();
  await shot('03-private-files');
  await p.reload({ waitUntil: 'domcontentloaded' });
  await loaded();
  await chip.nth(1).waitFor();
  assert.equal(await chip.count(), 2);
  proof('M08 M12 资料从版本预览加入同一草稿，刷新后两份附件都能恢复');
  const admin = await pageOf(browser, 'admin', 1440, 950, false);
  await admin.go(route);
  await admin.p.locator('.mi-compose-status span').first().filter({ hasText: '已同步' }).waitFor();
  assert.equal(await admin.p.locator('.mi-file').count(), 0);
  const forbidden = await admin.context.request.get(new URL(href, p.url()).href);
  assert.equal(forbidden.status(), 403);
  await admin.shot('04-admin-isolation');
  await admin.context.close();
  proof('M08 X02 另一账号无法通过会话或附件直链读取未发报价');
  for (let i = 0; i < 2; i++) await chip.first().getByRole('button', { name: '移除附件' }).click();
  await sync();
  await p.reload({ waitUntil: 'domcontentloaded' });
  await loaded();
  assert.equal(await chip.count(), 0);
  assert.equal(await p.locator('.mi-composer>textarea').inputValue(), '');
  assert.deepEqual([...view.errors, ...view.bad, ...admin.errors, ...admin.bad], []);
  assert.deepEqual(
    [...view.requests, ...admin.requests].filter(
      ([method, url]) => method === 'POST' && /send|dispatch/.test(url),
    ),
    [],
  );
  proof('M08 清除附件后刷新仍为空，未提交任何客户发送请求');
} catch (err) {
  await shot('file-issue').catch(() => {});
  console.error((await p.locator('body').innerText()).slice(-250));
  throw err;
} finally {
  fs.writeFileSync(
    path.join(out, 'files.json'),
    JSON.stringify({ checks, errors: view.errors, http: view.bad }, null, 2),
  );
  await context.close();
  await closeBrowser(browser);
}
process.exit(process.exitCode ?? 0);
