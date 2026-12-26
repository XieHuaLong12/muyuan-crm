import { createRequire } from 'node:module';
import { PrismaClient } from '@prisma/client';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium, webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.env.QA_ENGINE || 'chromium';
assert(['chromium', 'webkit'].includes(engine), '只接受 chromium 或 webkit');
const database = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
const port = Number(process.env.QAPORT || 3413);
assert(Number.isInteger(port) && port > 1024 && port < 65536);
assert(
  database.protocol === 'mysql:' &&
    database.hostname === '127.0.0.1' &&
    /^\/crm41_[a-z0-9]+_test$/.test(database.pathname),
);
assert(
  process.env.SEED_ADMIN_PASSWORD && process.env.CRM_BLOCK_EXTERNAL === '1' && process.env.CRM_ISOLATED === '1',
  '仅允许使用关闭外发的本机验收服务',
);
const base = 'http://127.0.0.1:' + port;
const report = process.env.QAREPORT || 'desktop';
assert(/^[a-zA-Z0-9-]+$/.test(report));
const out = path.resolve('.cache', 'crm41-audit', report);
fs.mkdirSync(out, { recursive: true });

// Resolve real foreign keys on each new database. These values are never sent to an external site.
export async function targets() {
  const db = new PrismaClient();
  try {
    const select = { id: true };
    const customer = await db.customer.findFirstOrThrow({
      where: { sourceDetail: 'V41-ISOLATED-4100', owner: { email: 'sales@example.com' } },
      select,
    });
    const conversation = await db.whatsAppConversation.findFirstOrThrow({
      where: { contact: { customerId: customer.id } },
      orderBy: { createdAt: 'asc' },
      select,
    });
    const social = await db.socialThread.findFirstOrThrow({
      where: { kind: 'COMMENT', externalId: '41001_101' },
      select,
    });
    const product = await db.product.findFirstOrThrow({ where: { model: 'M-801', deletedAt: null }, select });
    const order = await db.order.findFirstOrThrow({
      where: { orderNo: { startsWith: 'QA-ORD-' }, customer: { owner: { email: 'sales@example.com' } } },
      select,
    });
    const quote = await db.quotation.findFirstOrThrow({
      where: { quoteNumber: { startsWith: 'QA-' }, customer: { owner: { email: 'sales@example.com' } } },
      select,
    });
    const { adId, accountId } = await db.adDimension.findFirstOrThrow({
      where: { accountId: '41991000', adId: '4100092' },
    });
    return {
      customer: customer.id,
      conversation: conversation.id,
      social: social.id,
      product: product.id,
      order: order.id,
      quote: quote.id,
      ad: adId,
      ac: accountId,
    };
  } finally {
    await db.$disconnect();
  }
}
const launch = () =>
  engine === 'webkit'
    ? webkit.launch({ headless: true })
    : chromium.launch({
        headless: true,
        executablePath: process.env.BROWSER_BIN || undefined,
        args: [
          '--disable-background-networking',
          '--disable-component-update',
          '--disable-sync',
          '--no-first-run',
        ],
      });
const scale = Number(process.env.UI_SCALE || 1);
const textScale = Number(process.env.TEXT_SCALE || 1);
assert(scale >= 0.75 && scale <= 2 && textScale >= 1 && textScale <= 2);
async function pageOf(browser, name = 'admin', width = 1440, height = 900, mobile = false, pwa = false) {
  assert(!name || ['admin', 'sales'].includes(name));
  const context = await browser.newContext({
    viewport: { width: Math.round(width / scale), height: Math.round(height / scale) },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: scale,
    serviceWorkers: pwa ? 'allow' : 'block',
    reducedMotion: 'reduce',
  });
  const errors = [],
    bad = [],
    requests = [],
    dialogs = [];
  await context.route('**/*', (r) => {
    const req = r.request(),
      u = new URL(req.url());
    if (![base, 'null'].includes(u.origin)) return r.abort();
    if (
      ['POST', 'PATCH', 'DELETE', 'PUT'].includes(req.method()) &&
      /\/(send|connect|publish|send-template|billing|oauth|webhook|sync-now|test-message|run-job|send-media)(\/|$)/.test(
        u.pathname,
      )
    ) {
      errors.push('禁止外发或接入 ' + u.pathname);
      return r.abort();
    }
    return r.continue();
  });
  const p = await context.newPage();
  p.setDefaultTimeout(15000);
  p.setDefaultNavigationTimeout(35000);
  p.on('pageerror', (e) => errors.push(e.message.slice(0, 210)));
  p.on('console', (e) => {
    if (e.type() === 'error' && !e.text().includes('Failed to load resource')) errors.push(e.text().slice(0, 210));
  });
  p.on('response', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/')) requests.push([r.request().method(), u.pathname, r.status()]);
    if (r.status() >= 400 && r.status() !== 499) bad.push([u.pathname, r.status()]);
  });
  p.on('dialog', async (d) => {
    dialogs.push(d.message());
    await d.dismiss();
  });
  const go = async (url) => {
    const target = new URL(url, base);
    assert(target.origin === base);
    const r = await p.goto(target.href, { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(175);
    return r;
  };
  const shot = async (name, fullPage = false) => {
    await p.waitForTimeout(300);
    return p.screenshot({ path: path.join(out, name + '.png'), animations: 'disabled', fullPage, timeout: 16000 });
  };
  if (name) {
    await go('/login');
    await p.locator('input[type=email]').fill(name + '@example.com');
    await p.locator('input[type=password]').fill(process.env.SEED_ADMIN_PASSWORD);
    await p.locator('button[type=submit]').click();
    await p.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 35000 });
    await p.locator('.bos-main').waitFor({ timeout: 30000 });
    // Let the login redirect finish its initial navigation preloads before the
    // driver starts replacing documents. WebKit aborts them on immediate goto.
    await p.waitForLoadState('networkidle', { timeout: 15000 });
    assert.equal(await p.locator('.mu-isolated').count(), 1, '服务未标记为隔离体验，请检查启动配置');
  }
  return { p, go, shot, errors, bad, requests, dialogs, context };
}
export { base, out, engine, launch, pageOf, fs, path, scale, textScale };

export async function closeBrowser(b) {
  // A closed browser child can leave the driver's close promise pending.
  // Use this only at teardown. A still-connected driver is an error.
  let timer;
  try {
    await Promise.race([
      b.close(),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          if (b.isConnected()) reject(new Error('浏览器未在 15 秒内断开连接'));
          else {
            console.warn('浏览器已断开，结束等待驱动清理');
            resolve();
          }
        }, 15000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
