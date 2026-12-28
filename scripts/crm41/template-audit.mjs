// 预先加载 review-fixtures，在关闭外发的本机验收站运行。浏览器只核对页面提交，不能证明平台受理。
// QAREPORT=templates node --env-file=.env scripts/crm41/template-audit.mjs
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { base, closeBrowser, launch, out, pageOf } from './browser.mjs';

const db = new PrismaClient();
async function fixture() {
  try {
    const customer = await db.customer.findFirstOrThrow({
      where: { sourceDetail: 'V41-ISOLATED-4100', owner: { email: 'sales@example.com' } },
      select: { id: true, name: true, phoneE164: true },
    });
    const room = await db.whatsAppConversation.findFirstOrThrow({
      where: { contact: { customerId: customer.id, accountId: '411014100' } },
      select: { id: true },
    });
    return { customer, room };
  } finally {
    await db.$disconnect();
  }
}
const { customer, room } = await fixture();
const name = customer.name.split(' ')[0];
const longText =
  "Hi {{1}}, Jason here from LVANJU Furniture 👋\n\nThanks for your {{5}} inquiry about {{2}} for {{3}}.\n\nFor your initial order of around {{4}} units, I've picked a few popular models. Can I send you some photos?";
const shortText =
  "Hi {{1}}, I'm Jason from LVANJU, a mattress supplier in Foshan, China 👋\n\nThanks for filling out the form in our {{2}} ad!\n\nEven if you buy just one mattress, you can get our wholesale price.\n\nWhat size are you looking for?";
const imageUrl =
  'data:image/svg+xml;base64,' +
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="256" viewBox="0 0 600 256">' +
      '<rect width="600" height="256" fill="#eef1f9"/><rect x="158" y="49" width="284" height="100" rx="24" fill="#7477b2"/>' +
      '<rect x="158" y="41" width="284" height="68" rx="24" fill="#fff" stroke="#7477b2" stroke-width="3"/>' +
      '<text x="300" y="211" text-anchor="middle" fill="#434965" font-size="24" font-family="sans-serif">QA · 02 · 测试配图</text></svg>',
  ).toString('base64');
const business = { body: longText, variables: 5, language: 'en', category: 'MARKETING' };
const templates = [
  { ...business, id: 'retail', name: 'pb_mattress_english_c', body: shortText, variables: 2 },
  { ...business, id: 'text', name: '01_pb_mattress_english' },
  { ...business, id: 'image', name: '02_pb_mattress_english', imageUrl },
];
const field = (source, label, value, note) => ({ source, label, value, note, context: '' });
const fields = [
  field('firstName', '客户名', name, '取自客户姓名'),
  field('market', '市场国家', 'Australia', '来自客户国家'),
  field('productLine', '产品类型', 'vacuum-packed mattresses', '来自产品意向'),
  field('quantity', '首单数量', '50', '来自首单件数'),
  field('platform', '来源渠道', 'Facebook', '来自询盘平台'),
];
const values = fields.map((v) => v.value);
const previews = { text: 'a'.repeat(64), image: 'b'.repeat(64), retail: 'c'.repeat(64) };
const list = {
  status: 'CONNECTED',
  recipient: customer.phoneE164,
  templates,
  suggestion: { templateId: 'text' },
  previews,
  fills: { text: fields, image: fields, retail: [fields[0], fields[4]] },
};
const render = (text, params) => text.replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1]);
const normalize = (text) => text.replace(/\s+/g, ' ').trim();
const ok = (r, data) => r.fulfill({ json: { success: true, data } });

async function audit(browser, width, height, mobile) {
  const { p, context, go, shot, errors, dialogs, bad } = await pageOf(
    browser,
    'sales',
    width,
    height,
    mobile,
  );
  const calls = [];
  const hold = Promise.withResolvers();
  let partial = false;
  const atTemplates = (url) => url.origin === base && url.pathname === '/api/whatsapp/templates';
  const panel = p.locator('.mi-template');
  const preview = panel.locator('.mi-template-preview');
  const select = panel.locator('select[aria-label="选择审核模板"]');
  const quantity = panel.locator('input[aria-label="首单数量"]');
  const send = panel.locator('.mi-primary');
  const button = (label) => p.getByRole('button', { name: label, exact: true });
  const details = panel.locator('details');
  async function expand(open) {
    if ((await details.evaluate((el) => el.open)) !== open) await details.locator('summary').click();
  }
  async function layout(label) {
    const overflow = await p.evaluate(() => {
      const nodes = document.querySelectorAll(
        'html, [role=dialog], .mi-template, .mi-template-preview, .mi-template details',
      );
      return Array.from(nodes)
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          return el.scrollWidth > el.clientWidth + 1 || rect.left < -1 || rect.right > innerWidth + 1;
        })
        .map((el) => [el.tagName, el.className, el.clientWidth, el.scrollWidth]);
    });
    assert.deepEqual(overflow, [], width + 'px ' + label + ' 出现横向溢出 ' + JSON.stringify(overflow));
    await shot(width + '-template-' + label);
  }
  async function checkPreview(expected) {
    await preview.waitFor();
    const text = normalize(await preview.innerText());
    assert.ok(text.includes(normalize(expected)), '预览应包含 ' + expected + '，实际显示 ' + text);
    assert.doesNotMatch(text, /\{\{\d+\}\}/);
    await panel.locator('.mi-primary:enabled').waitFor();
  }
  try {
    await p.route(base + '/api/inbox/thread?*', async (r) => {
      if (r.request().method() !== 'GET') return r.abort();
      const json = await (await r.fetch({ maxRedirects: 0 })).json();
      if (json.data?.customer?.id === customer.id && json.data.activeRoom === room.id) {
        Object.assign(json.data.sending, {
          configured: true,
          templates: true,
          optedOut: false,
          reason: '',
          alias: 'Gupshup · 隔离验收',
        });
      }
      await r.fulfill({ json });
    });
    await p.route(atTemplates, async (r) => {
      const req = r.request();
      if (req.method() === 'GET') {
        const query = new URL(req.url()).searchParams;
        if (query.get('customerId') !== customer.id || query.get('conversationId') !== room.id)
          return r.abort();
        if (partial) {
          const blank = fields.map((f) =>
            f.source === 'quantity' ? { ...f, value: '', note: '请核对首单总件数' } : f,
          );
          return ok(r, { ...list, fills: { ...list.fills, text: blank, image: blank } });
        }
        return ok(r, list);
      }
      if (req.method() !== 'POST') return r.abort();
      calls.push(req.postDataJSON());
      await hold.promise;
      return ok(r, { message: { id: 'qa-only', status: 'UNKNOWN' }, error: '隔离验收，未发送到平台。' });
    });
    await go('/messages?customer=' + customer.id + '&conversation=' + room.id);
    await button('更多撰写工具').click();
    await button('已审核模板').click();
    await select.waitFor();
    assert.equal(await select.inputValue(), 'text', '即使零售模板排在第一，也应选中批发推荐');
    assert.equal(await select.locator('option').count(), 3);
    await checkPreview(render(longText, values));
    assert.equal(await details.evaluate((el) => el.open), false, '整组资料齐全时应优先展示预览');
    assert.deepEqual(await preview.locator('mark').allTextContents(), [
      name,
      'Facebook',
      'Australia',
      values[2],
      '50',
    ]);
    assert.equal(await panel.locator('img').count(), 0);
    await layout('01');
    await select.selectOption('retail');
    await checkPreview(render(shortText, [name, 'Facebook']));
    assert.deepEqual(await preview.locator('mark').allTextContents(), [name, 'Facebook']);
    await layout('retail');
    partial = true;
    await panel.getByRole('button', { name: '重新读取审核状态和客户资料' }).click();
    await quantity.waitFor();
    assert.equal(await quantity.inputValue(), '');
    assert.equal(
      await panel.locator('.mi-template-fields input').first().getAttribute('aria-label'),
      '首单数量',
    );
    assert.ok(await details.evaluate((el) => el.open));
    assert.ok(await send.isDisabled(), '缺少首单数量时禁发');
    assert.match(await preview.locator('mark.is-empty').innerText(), /首单数量/);
    await layout('incomplete');
    await quantity.fill('0');
    assert.ok(await send.isDisabled());
    await quantity.fill('70');
    await expand(false);
    const edited = [...values];
    edited[3] = '70';
    const expected = render(longText, edited);
    await checkPreview(expected);
    await select.selectOption('image');
    await checkPreview(expected);
    const picture = panel.locator('img');
    await picture.waitFor();
    await picture.evaluate((img) => img.decode());
    assert.equal(await picture.getAttribute('src'), imageUrl);
    await layout('02');
    await select.selectOption('text');
    await checkPreview(expected);
    assert.equal(await panel.locator('img').count(), 0);
    await select.selectOption('image');
    await checkPreview(expected);
    assert.equal(calls.length, 0, '打开、切换和编辑模板均不得提交');

    // 在第一份响应被拦截时双击。即使请求尚未完成，也应只提交一次且不弹出浏览器二次确认。
    const submitted = p.waitForRequest((req) => atTemplates(new URL(req.url())) && req.method() === 'POST');
    await Promise.all([submitted, send.dblclick()]);
    assert.ok(await send.isDisabled());
    hold.resolve();
    await panel.waitFor({ state: 'hidden' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].customerId, customer.id);
    assert.equal(calls[0].conversationId, room.id);
    assert.equal(calls[0].templateId, 'image');
    assert.equal(calls[0].previewKey, previews.image);
    assert.deepEqual(calls[0].params, edited);
    assert.equal(calls[0].expectedText, expected);
    assert.deepEqual(dialogs, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(bad, []);
    console.log(width + 'px 模板界面验收通过，拦截 1 次本地提交，未发送至平台。截图目录 ' + out);
  } catch (e) {
    await shot(width + '-template-error').catch(() => {});
    throw e;
  } finally {
    hold.resolve();
    await p.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
}

const browser = await launch();
try {
  await audit(browser, 1600, 960, false);
  await audit(browser, 1294, 895, false);
  await audit(browser, 390, 844, true);
} finally {
  await closeBrowser(browser);
}
