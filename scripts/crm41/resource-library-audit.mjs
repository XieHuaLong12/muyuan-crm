// 在加载过 review-fixtures 的隔离库运行。复用带验收标记的两份资料，结束时只移除本脚本添加的草稿附件。
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { base, closeBrowser, fs, launch, pageOf, scale, targets } from './browser.mjs';

const target = await targets();
const tabs = [
  ['资料文件', '/products/materials'],
  ['产品库', '/products'],
  ['报价列表', '/products/quotes'],
];
const doc = await PDFDocument.create();
doc.addPage([440, 300]).drawText('ISOLATED TEST - Sample catalogue. Do not send.', { x: 28, y: 230, size: 14 });
const samples = [
  { title: '品牌标志 · 隔离验收', name: 'QA-Library-Brand.png', mimeType: 'image/png', buffer: fs.readFileSync('app/icon.png'), category: 'PHOTO' },
  { title: '产品目录 · 隔离验收', name: 'QA-Library-Catalog.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()), category: 'CATALOG' },
];
const browser = await launch();
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const apiResponse = (p, endpoint) => p.waitForResponse(r => r.url() === base + endpoint && r.request().method() === 'POST');

async function ensureUpload(p, sample) {
  const page = p.locator('.sales-materials');
  const title = page.getByText(sample.title, { exact: true });
  if (!(await title.count())) {
    await button(page, '上传资料').click();
    const form = page.locator('.bos-freight-form');
    const { name, mimeType, buffer } = sample;
    await form.locator('input[type=file]').setInputFiles({ name, mimeType, buffer });
    await form.getByLabel('资料名称', { exact: false }).fill(sample.title);
    await form.getByLabel('分类', { exact: false }).selectOption(sample.category);
    const uploaded = apiResponse(p, '/api/materials');
    await button(form, '上传').click();
    assert.equal((await uploaded).status(), 201);
  }
  await title.waitFor();
  assert.equal(await title.count(), 1);
}

async function inspectFiles(p, shot, role) {
  const page = p.locator('.sales-materials');
  await page.waitFor();
  if (role === 'admin') {
    for (const sample of samples) await ensureUpload(p, sample);
    await p.reload({ waitUntil: 'domcontentloaded' });
  }
  const photo = page.getByText(samples[0].title, { exact: true });
  const pdf = page.getByText(samples[1].title, { exact: true });
  await photo.waitFor();
  await pdf.waitFor();
  if (role === 'sales') {
    for (const name of ['上传资料', '编辑', '换新版', '删除']) assert.equal(await button(page, name).count(), 0);
  }
  const format = page.getByRole('group', { name: '资料格式' });
  const choose = name => format.getByRole('button', { name: new RegExp('^' + name) }).click();
  await choose('图片');
  await photo.waitFor();
  assert.equal(await pdf.count(), 0);
  const thumb = page.locator('img').first();
  await thumb.scrollIntoViewIfNeeded();
  assert.ok(await thumb.evaluate(async img => { await img.decode(); return img.naturalWidth > 0; }));
  await shot(role + '-images');
  await choose('文件');
  await pdf.waitFor();
  assert.equal(await photo.count(), 0);
  await shot(role + '-documents');
  const search = page.getByRole('searchbox', { name: '搜索资料名称、文件名或分类' });
  await search.fill(samples[0].name);
  await page.getByText('没有匹配的资料').waitFor();
  await button(page, '清除筛选').click();
  assert.equal(await search.inputValue(), '');
  await photo.waitFor();
  await pdf.waitFor();
  await choose('图片');
  await choose('全部');
  await photo.waitFor();
  await pdf.waitFor();
  await shot(role + '-materials');
}

async function draftOnly({ p, go, shot, context }) {
  const route = '/messages?customer=' + encodeURIComponent(target.customer) + '&conversation=' + encodeURIComponent(target.conversation);
  const toolbar = p.getByRole('group', { name: '撰写工具' });
  const open = button(toolbar, '资料库');
  const files = p.locator('.mi-file');
  async function synced() {
    await p.waitForTimeout(700);
    await p.locator('.mi-compose-status span').first().filter({ hasText: '已同步' }).waitFor();
  }
  async function clearOwnFiles() {
    for (const line of await files.allInnerTexts()) {
      assert.ok(samples.some(f => line.includes(f.name)), '已有非本次验收的草稿附件，停止操作');
    }
    for (let n = await files.count(); n > 0; n--) {
      await button(files.first(), '移除附件').click();
      await files.nth(n - 1).waitFor({ state: 'detached' });
    }
    await synced();
  }
  await go(route);
  await open.waitFor();
  await synced();
  assert.equal(await p.locator('.mi-composer>textarea').inputValue(), '', '请使用独立空白草稿');
  if (await files.count()) await clearOwnFiles();
  await open.click();
  const panel = p.getByRole('dialog', { name: '产品资料' });
  await panel.getByRole('tab', { name: '资料文件', exact: true }).waitFor();
  const bytes = new Map();
  for (const sample of samples) {
    const row = panel.locator('.mi-file-preview').filter({ hasText: sample.title });
    const href = await row.getByRole('link', { name: '预览' }).getAttribute('href');
    assert.ok(href.startsWith('/api/materials/') && href.includes('?version='));
    const response = await context.request.get(base + href, { maxRedirects: 0 });
    assert.equal(response.status(), 200);
    assert.ok(response.headers()['content-type'].startsWith(sample.mimeType));
    bytes.set(sample.name, await response.body());
    const select = row.locator('button.bos-chat-pick-row');
    await select.click();
    assert.equal(await select.getAttribute('aria-pressed'), 'true');
  }
  const addButton = button(panel, '加入草稿');
  assert.ok(await addButton.isEnabled());
  assert.ok(await addButton.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  }), '选择资料后无需滚动即可点击加入草稿');
  await shot('sales-picker');
  const added = apiResponse(p, '/api/inbox/materials');
  await addButton.click();
  assert.equal((await added).status(), 200);
  await panel.waitFor({ state: 'hidden' });
  await files.nth(1).waitFor();
  await synced();
  await shot('sales-draft');
  await p.reload({ waitUntil: 'domcontentloaded' });
  await open.waitFor();
  await files.nth(1).waitFor();
  await synced();
  assert.equal(await files.count(), 2);
  for (const { name } of samples) {
    const href = await files.filter({ hasText: name }).locator('a').getAttribute('href');
    assert.ok(href.startsWith('/api/whatsapp/media/'));
    const file = await context.request.get(base + href, { maxRedirects: 0 });
    assert.equal(file.status(), 200);
    assert.ok(bytes.get(name).equals(await file.body()), '草稿与预览的文件内容应一致');
  }
  await clearOwnFiles();
  assert.equal(await files.count(), 0);
}

async function audit(role, width, height) {
  const view = await pageOf(browser, role, width, height);
  const { p, shot, context, requests, errors, bad, dialogs } = view;
  const nav = p.locator('#bos-primary-nav');
  const library = nav.getByRole('link', { name: '资料库', exact: true });
  const strip = p.locator('.bos-section-tabs');
  async function verify(index) {
    const [label, href] = tabs[index];
    await p.waitForURL(u => u.origin === base && u.pathname === href);
    await strip.getByRole('link', { name: label, exact: true }).waitFor();
    assert.deepEqual(await nav.locator('a[aria-current="page"]').allTextContents(), ['资料库']);
    assert.deepEqual(await strip.locator('a[aria-current="page"]').allTextContents(), [label]);
    assert.deepEqual(await strip.locator('a').evaluateAll(links => links.map(a => [a.textContent.trim(), a.getAttribute('href')])), tabs);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  try {
    assert.equal(await library.getAttribute('href'), tabs[0][1]);
    await library.click();
    await verify(0);
    await inspectFiles(p, shot, role);
    for (const i of [1, 2, 0]) {
      await strip.getByRole('link', { name: tabs[i][0], exact: true }).click();
      await verify(i);
      if (i) await shot(role + (i === 1 ? '-catalog' : '-quotes'));
    }
    // 窄视口由原框架自动收窄，宽屏还需测试手动折叠后的独立入口。
    const toggle = button(p, '折叠侧边栏');
    if (await toggle.isVisible()) {
      await toggle.click();
      await button(p, '展开侧边栏').waitFor();
      await nav.getByRole('link', { name: '客户', exact: true }).click();
      await p.waitForURL(u => u.pathname === '/customers');
      await library.click();
      await verify(0);
      await p.locator('.bos-sidebar.is-collapsed').waitFor();
      await shot(role + '-collapsed');
      await button(p, '展开侧边栏').click();
    } else assert.ok(width / scale <= 1100);
    if (role === 'sales') await draftOnly(view);
    assert.deepEqual([...errors, ...bad, ...dialogs], []);
    assert.deepEqual(requests.filter(([method, url]) => method === 'POST' && /send|dispatch/.test(url)), []);
    console.log('通过', role, width, height, scale, '资料库导航与权限，无外发');
  } catch (error) {
    await shot(role + '-issue').catch(() => {});
    console.error({ errors, bad });
    throw error;
  } finally {
    await context.close();
  }
}

try {
  await audit('admin', 1600, 1000);
  await audit('sales', 1366, 850);
} finally {
  await closeBrowser(browser);
}
