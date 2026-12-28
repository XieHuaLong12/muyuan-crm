// 使用 review-fixtures 和本机隔离服务。仅在页面内模拟在线能力、模型和发送回执。
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { base, launch, closeBrowser, pageOf } from './browser.mjs';

const db = new PrismaClient();
const customer = await db.customer.findFirstOrThrow({ where: { sourceDetail: 'V41-ISOLATED-4100' }, select: { id: true } });
const room = await db.whatsAppConversation.findFirstOrThrow({
  where: { contact: { customerId: customer.id, accountId: '411014100' } }, select: { id: true },
});
const thread = (kind, externalId) => db.socialThread.findFirstOrThrow({ where: { kind, externalId }, select: { id: true } });
const dm = await thread('DM', '4100101');
const comment = await thread('COMMENT', '41001_101');
await db.$disconnect();

const versions = [
  { label: '自然说明', text: "Here's the situation.", meaningZh: '情况是这样的。' },
  { label: '口语表达', text: "So, here's the thing.", meaningZh: '事情是这样的。' },
  { label: '简洁引入', text: 'Let me explain.', meaningZh: '我来解释一下。' },
];
const source = '我需要核对一下你的收货地址，核实一下运费。';
const translation = 'I need to confirm your delivery address to verify the freight cost.';
const ok = (r, data) => r.fulfill({ json: { success: true, data } });

async function audit(browser, width) {
  const height = width === 390 ? 844 : width === 1294 ? 895 : 960;
  const { p, go, context, shot, errors, dialogs } = await pageOf(browser, 'admin', width, height, width === 390);
  const sent = [], generated = [], inserted = [];
  let pause, pauseInsert, pauseSend, failSend = false, stale = false;
  const button = (name, root = p) => root.getByRole('button', { name, exact: true });
  const input = p.locator('.mi-composer > textarea');
  const tool = (name) => button(name, p.locator('.mi-toolbar'));
  const send = button('回复私信');
  const draftIs = (text) => p.waitForFunction((v) => document.querySelector('.mi-composer > textarea')?.value === v, text);
  const layout = async (label) => {
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await shot(width + '-' + label);
  };
  try {
    await p.route(base + '/api/inbox/thread?*', async (r) => {
      const json = await (await r.fetch()).json();
      Object.assign(json.data.sending, { configured: true, reason: '', optedOut: false });
      Object.assign(json.data.window, { status: 'OPEN', expiresAt: new Date(Date.now() + 3600000).toISOString() });
      await r.fulfill({ json });
    });
    await p.route(base + '/api/inbox/social/threads/*', async (r) => {
      const json = await (await r.fetch()).json();
      for (const k of ['PUBLIC', 'INVITE', 'DM']) json.data.capabilities[k] = { allowed: true };
      await r.fulfill({ json });
    });
    await p.route(base + '/api/inbox/assist', async (r) => {
      const req = r.request().postDataJSON();
      generated.push(req);
      if (pause) await pause.promise;
      const draft = req.mode === 'back' ? source : req.text === '50 件' ? '60 units' : translation;
      await ok(r, { requestId: req.requestId, snapshot: req.snapshot, draft, versions, provider: '隔离模拟', model: 'QA' });
    });
    await p.route(base + '/api/inbox/private', async (r) => {
      const { action } = r.request().postDataJSON();
      if (action.op === 'insert') {
        inserted.push(action.requestId);
        if (pauseInsert) await pauseInsert.promise;
        return ok(r, { recorded: true });
      }
      if (action.op === 'preference') return ok(r, { saved: true });
      if (action.op === 'save' && stale) {
        stale = false;
        return ok(r, { version: action.version + 1, stale: true });
      }
      return r.fallback();
    });
    await p.route(base + '/api/whatsapp/send', async (r) => {
      sent.push(r.request().postDataJSON());
      if (pauseSend) await pauseSend.promise;
      return ok(r, { message: { id: 'mock', status: failSend ? 'FAILED' : 'SENT' } });
    });
    await p.route(base + '/api/inbox/social/actions', (r) => {
      const req = r.request().postDataJSON();
      if (req.kind !== 'READ') sent.push(req);
      return ok(r, { status: req.kind === 'READ' ? 'DONE' : 'SENT' });
    });

    await go('/messages?customer=' + customer.id + '&conversation=' + room.id);
    await p.locator('.mi-composer > textarea:enabled').waitFor();
    await input.fill(source);
    await tool('翻译').click();
    await draftIs(translation);
    assert.deepEqual(inserted, [generated[0].requestId]);
    assert.equal(sent.length, 0);
    await layout('translated');
    await button('中文回译').click();
    await p.locator('.mi-tool-panel .mi-meaning').filter({ hasText: source }).waitFor();
    assert.equal(await input.inputValue(), translation);
    await button('关闭建议').click();
    await button('还原').click();
    await draftIs(source);

    await input.fill('Hi! ' + source + ' Thanks.');
    await input.evaluate((el, n) => el.setSelectionRange(4, 4 + n), source.length);
    await tool('翻译').click();
    await draftIs('Hi! ' + translation + ' Thanks.');
    assert.equal(generated.at(-1).text, source);
    await button('换一版').click();
    await button('换一版', p.locator('.mi-restore')).waitFor();
    assert.equal(generated.at(-1).text, source);
    assert.equal(inserted.length, 3);

    // 模型尚未返回时，快捷键不能发送原稿，迟到结果也不能覆盖新输入。
    await input.fill(source);
    pause = Promise.withResolvers();
    const started = p.waitForRequest(base + '/api/inbox/assist');
    await tool('翻译').click();
    await started;
    assert.ok(await send.isDisabled());
    await input.press('Control+Enter');
    await input.fill('已改稿');
    pause.resolve();
    await p.locator('.mi-tool-panel [role=alert]').waitFor();
    pause = undefined;
    assert.equal(await input.inputValue(), '已改稿');
    assert.equal(inserted.length, 3);
    await button('关闭建议').click();

    // 即使模型已经响应，写入前切换了目标语言，也要保留草稿。
    pauseInsert = Promise.withResolvers();
    const recording = p.waitForRequest((req) =>
      req.url() === base + '/api/inbox/private' && req.postDataJSON().action.op === 'insert',
    );
    await tool('翻译').click();
    await recording;
    const language = p.getByLabel('客户语言', { exact: true });
    await language.selectOption({ label: '法语' });
    await p.locator('.mi-tool-panel').getByText(/本次建议已过期/).waitFor();
    pauseInsert.resolve();
    await p.locator('.mi-tool-panel [role=alert]').waitFor();
    pauseInsert = undefined;
    assert.equal(await input.inputValue(), '已改稿');
    await button('关闭建议').click();
    await language.selectOption({ label: '英语' });

    await input.fill('50 件');
    await tool('翻译').click();
    await p.locator('.mi-version .mi-check').waitFor();
    assert.ok(await button('替换并保留原稿').isDisabled());
    assert.equal(await input.inputValue(), '50 件');
    await button('关闭建议').click();
    await input.fill('是这样的');
    await tool('优化').click();
    await p.locator('.mi-version').nth(2).waitFor();
    const meanings = await p.locator('.mi-version .mi-meaning').allTextContents();
    assert.deepEqual(meanings, versions.map((v) => '中文意思　' + v.meaningZh));
    assert.equal(await input.inputValue(), '是这样的');
    const last = await p.locator('.mi-version').last().boundingBox();
    const panel = await p.locator('.mi-tool-panel').boundingBox();
    assert.ok(last.y + last.height <= panel.y + panel.height, '短句三版应同时可见');
    await layout('polish');
    await button('用这条').nth(1).click();
    await draftIs(versions[1].text);
    assert.equal(sent.length, 0);
    pauseSend = Promise.withResolvers();
    const request = p.waitForRequest(base + '/api/whatsapp/send');
    await send.click();
    await request;
    assert.ok(await send.isDisabled());
    assert.ok(await tool('资料库').isDisabled());
    await send.evaluate((el) => el.click());
    pauseSend.resolve();
    pauseSend = undefined;
    await draftIs('');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].content, versions[1].text);
    assert.equal(sent[0].original, '是这样的');
    assert.equal(await p.getByRole('dialog').count(), 0);

    failSend = true;
    await input.fill('Please confirm.');
    await input.press('Control+Enter');
    await p.locator('.mi-issues').getByText(/消息未被接受/).waitFor();
    assert.equal(await input.inputValue(), 'Please confirm.');
    assert.equal(sent.length, 2);
    await input.fill('');
    await p.locator('.mi-compose-status').filter({ hasText: '已同步' }).waitFor();
    stale = true;
    await input.fill('Outdated');
    await input.press('Control+Enter');
    await button('已核对，保留本稿').waitFor();
    assert.equal(sent.length, 2);

    await go('/messages?social=' + dm.id);
    await p.locator('.mi-composer > textarea:enabled').waitFor();
    await input.fill('Hello!');
    await input.press('Meta+Enter');
    await draftIs('');
    assert.equal(sent.at(-1).kind, 'DM');
    assert.equal(sent.length, 3);
    await p.locator('.mi-compose-status').filter({ hasText: '已同步' }).waitFor();
    await p.waitForLoadState('networkidle');
    await go('/messages?social=' + comment.id);
    for (const name of ['公开回复', '私下邀请']) {
      await button(name, p.locator('.mi-audience')).click();
      await p.getByLabel(name + '草稿').fill('How can we help?');
      await button('核对并发送').click();
      await p.getByRole('dialog', { name: '核对' + name }).waitFor();
      await p.keyboard.press('Escape');
      await input.fill('');
    }
    assert.equal(sent.length, 3);
    assert.deepEqual(dialogs, []);
    assert.deepEqual(errors, []);
    console.log(width, '翻译、还原、选区、回译、过期保护、条款差异、三版中文、私信直发、失败保稿及公开与邀请确认通过');
  } catch (error) {
    console.error(await p.locator('.mi-composer').innerText({ timeout: 1000 }).catch(() => '未找到输入框'), errors);
    await shot(width + '-error');
    throw error;
  } finally {
    pause?.resolve();
    pauseInsert?.resolve();
    pauseSend?.resolve();
    await context.close();
  }
}
const browser = await launch();
try {
  for (const width of [1600, 1294, 390]) await audit(browser, width);
} finally {
  await closeBrowser(browser);
}
