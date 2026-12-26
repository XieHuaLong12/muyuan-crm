import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { launch, closeBrowser, pageOf, targets, fs, path, out } from './browser.mjs';

const url = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
assert(/^\/crm41_journey\d+_test$/.test(url.pathname) && !url.search && !url.hash);
const t = await targets();
const db = new PrismaClient();
const ig = await db.socialThread.findFirstOrThrow({
  where: { kind: 'COMMENT', externalId: '4100201' },
  select: { id: true, visitor: { select: { customerId: true } } },
});
assert.equal(ig.visitor.customerId, null, '请用未关联的专用旅程副本');
const original = await db.whatsAppMessage.findFirstOrThrow({
  where: { customerId: t.customer, sourceMessageId: 'qa-journey-ctwa-4100' },
  select: { conversationId: true },
});
assert.ok(original.conversationId);
const b = await launch();
let page;
const checked = [];
function pass(s) {
  checked.push(s);
  console.log('通过', s);
}
async function effects() {
  return await Promise.all([
    db.whatsAppMessage.count({ where: { direction: 'OUTBOUND' } }),
    db.socialAction.count(),
    db.advertisingFeedback.count(),
    db.customer.count(),
    db.order.count(),
    db.quotation.count(),
  ]);
}
try {
  const before = await effects();
  const { p, go, shot, errors, bad, context } = (page = await pageOf(b, 'admin', 1440, 960));
  const card = p.locator('.mu-ad-touch').filter({ hasText: 'Alex · 隔离验收' });
  const open = card.getByRole('link', { name: '打开会话', exact: true });
  const room = p.locator('.mi-selected .mi-room-head');
  const address = (ad) => '/analytics/ads/' + ad + '?accountId=' + t.ac;
  const key = (name) => new URL(p.url()).searchParams.get(name);
  const button = (name, root = p) => root.getByRole('button', { name, exact: true });
  async function place() {
    await card.waitFor();
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await p.waitForTimeout(240);
  }
  const dialog = p
    .getByRole('dialog')
    .filter({ hasText: /预览影响|确认影响范围/ })
    .last();
  async function review(action) {
    const panel = p
      .locator('.mi-identity')
      .filter({ has: button(action) })
      .first();
    await button(action, panel).click();
    if (action === '关联已有客户') {
      await dialog.getByPlaceholder('客户、公司或号码').fill('Alex');
      await dialog.locator('.mi-results button').filter({ hasText: 'Alex · 隔离验收' }).click();
      await dialog.getByLabel('同时确认本次询盘').check();
    }
    await dialog.locator('textarea').fill('仅用于本机广告来源与身份撤销验收');
    await button('预览影响', dialog).click();
    await button('确认' + action, dialog).waitFor();
    const saved = await db.socialThread.findUniqueOrThrow({
      where: { id: ig.id },
      select: { visitor: { select: { customerId: true } } },
    });
    assert.equal(saved.visitor.customerId, action === '关联已有客户' ? null : t.customer, '预览不可提前修改归属');
    await shot(action === '关联已有客户' ? '04-link-preview' : '07-unlink-preview');
    await button('确认' + action, dialog).click();
    await dialog.waitFor({ state: 'hidden' });
  }

  await go(address('4100091'));
  await place();
  assert.match(await card.innerText(), /广告直达 WhatsApp/);
  assert.equal(
    new URL(await open.getAttribute('href'), p.url()).searchParams.get('conversation'),
    original.conversationId,
  );
  await shot('01-wa-ad');
  await open.click();
  await room.waitFor();
  assert.match(await room.innerText(), /样品与售后/);
  assert.equal(key('conversation'), original.conversationId);
  assert.equal(key('customer'), t.customer);
  await p.getByText('Can you show the fabric samples?', { exact: true }).last().waitFor();
  assert.equal(await button('核对并发送').isDisabled(), true);
  assert.match(await p.locator('.mi-selected').innerText(), /仅可读|仅可读取|只读/);
  await shot('02-wa-origin');
  pass('广告点击精确返回该客户的第二业务号，保留只读状态与原始来信');
  await go(address('4100092') + '&startDate=2026-12-16&endDate=2026-12-17');
  assert.equal(await card.count(), 0, '旧日期参数不应展示区间外的 15 日留资');
  await go(address('4100092') + '&startDate=2026-12-15&endDate=2026-12-15');
  await place();
  assert.match(await card.innerText(), /澳洲批发咨询/);
  await open.click();
  await room.waitFor();
  assert.equal(key('customer'), t.customer);
  assert.match(await room.innerText(), /澳洲批发咨询/);
  pass('旧日期参数前后边界与既有表单留资，打开该客户的待回复会话');
  await go('/messages?social=' + ig.id);
  await room.waitFor();
  await button('关联已有客户').first().waitFor();
  await shot('03-ig-visitor');
  await review('关联已有客户');
  await p.getByText('本次询盘已记录', { exact: true }).first().waitFor();
  const linked = await db.socialThread.findUniqueOrThrow({
    where: { id: ig.id },
    select: { inquiryId: true, visitor: { select: { customerId: true } } },
  });
  assert.equal(linked.visitor.customerId, t.customer);
  assert.ok(linked.inquiryId);
  const inquiry = await db.customerLeadAttribution.findUniqueOrThrow({ where: { id: linked.inquiryId } });
  assert.deepEqual(
    [inquiry.adId, inquiry.accountId, inquiry.source, inquiry.customerId],
    ['4100093', t.ac, 'SOCIAL', t.customer],
  );
  pass('Instagram Reel 访客预览后关联现有客户并确认询盘，归属原广告');
  await go(address('4100093'));
  await place();
  assert.match(await card.innerText(), /Instagram 互动/);
  assert.equal(new URL(await open.getAttribute('href'), p.url()).searchParams.get('social'), ig.id);
  await shot('05-ig-ad');
  await open.click();
  await room.waitFor();
  assert.equal(key('social'), ig.id);
  assert.match(await room.innerText(), /Instagram 评论/);
  await p.getByText('Is a king size available for display in our store?', { exact: true }).last().waitFor();
  await shot('06-ig-return');
  pass('广告明细返回正确的社交账号和原评论，不切到已关联客户的 WhatsApp');
  await review('撤销关联');
  await button('关联已有客户').first().waitFor();
  await go(address('4100093'));
  assert.equal(await card.count(), 0);
  const after = await effects();
  assert.deepEqual(after, before, '无联系人、订单、报价、外发动作或回传增量');
  assert.deepEqual(errors, []);
  assert.deepEqual(bad, []);
  pass('撤销后广告明细恢复，无重复客户、外发消息、平台动作、订单或反馈增量');
  await context.close();
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ checked, errors, bad }, null, 2));
} catch (e) {
  if (page) await page.shot('failed').catch(() => {});
  console.error(e);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
  await closeBrowser(b);
}
process.exit(process.exitCode ?? 0);
