import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { launch, closeBrowser, pageOf, targets, fs, path, out } from './browser.mjs';

// Only insert a unique, labelled test customer in a disposable copy of the review database.
const { customer, conversation } = await targets();
const db = new PrismaClient();
const b = await launch();
const id = randomUUID(),
  marker = 'V41-ALERT-' + id;
const name = '提醒权限验证 · ' + id.slice(0, 7);
let created = false;
try {
  const { p, go, shot, errors, bad } = await pageOf(b, 'sales', 360, 730, true);
  const current = async () =>
    p.evaluate(async () => (await (await fetch('/api/notifications', { cache: 'no-store' })).json()).data);
  const [admin, sales] = await Promise.all(
    ['admin', 'sales'].map((email) =>
      db.user.findUniqueOrThrow({ where: { email: email + '@example.com' }, select: { id: true } }),
    ),
  );
  assert.equal((await current()).viewerId, sales.id);
  const key = 'crm:pinned-alerts:' + sales.id,
    prev = 'crm:pinned-alerts:' + admin.id;
  const when = new Date();
  const assignment = await db.$transaction(async (tx) => {
    await tx.customer.create({
      data: {
        id,
        name,
        sourceDetail: marker,
        ownerId: sales.id,
        assignedAt: when,
        leadGrade: 'A',
        firstContactDueAt: new Date(+when + 600000),
      },
    });
    return await tx.customerAssignment.create({
      data: { customerId: id, toOwnerId: sales.id, actorId: admin.id, reason: marker, assignedAt: when },
    });
  });
  created = true;
  const poll = async () => {
    const next = p.waitForResponse((r) => r.url().endsWith('/api/notifications'));
    await p.evaluate(() => window.dispatchEvent(new Event('crm:work-changed')));
    return await next;
  };
  const pinned = p.locator('.bos-lead-banner-item').filter({ hasText: name });
  const read = (k = key) => p.evaluate((k) => sessionStorage.getItem(k), k);
  const lastEvent = 'assign:' + assignment.id;
  await poll();
  await pinned.waitFor();
  await p.waitForFunction(
    ([key, id]) => JSON.parse(sessionStorage.getItem(key) || '{}').ids?.includes(id),
    [key, lastEvent],
  );
  assert.deepEqual(Object.keys(JSON.parse(await read())).sort(), ['ids', 'since']);
  await shot('01-live');
  // Emulate the old storage format, including a stale deep link and a second user's data.
  await p.evaluate(
    ([key, prev, id]) => {
      const data = JSON.stringify({
        items: [{ id, title: 'STALE_PIN_TEST', body: 'STALE_PIN_TEST', href: '/settings' }],
        since: Date.now(),
      });
      sessionStorage.setItem(key, data);
      sessionStorage.setItem(prev, data);
    },
    [key, prev, lastEvent],
  );
  await go('/messages?customer=' + customer + '&conversation=' + conversation);
  await pinned.waitFor();
  assert(!(await p.locator('body').innerText()).includes('STALE_PIN_TEST'));
  assert.equal(await read(prev), null);
  assert(!(await read()).includes('STALE_PIN_TEST'));
  assert.equal(await pinned.locator('a').first().getAttribute('href'), '/customers/' + id);
  await p.setViewportSize({ width: 360, height: 420 });
  await p.locator('.mi-composer textarea').first().focus();
  await p.waitForTimeout(400);
  const dims = await p.evaluate(() => {
    const rect = (s) => document.querySelector(s).getBoundingClientRect();
    return [
      rect('.bos-live-tray').bottom,
      rect('.bos-main').top,
      rect('.mi-composer textarea').bottom,
      innerHeight,
      document.body.scrollWidth,
      innerWidth,
    ];
  });
  assert(dims[0] <= dims[1] + 1 && dims[2] <= dims[3] + 1 && dims[4] <= dims[5] + 1, JSON.stringify(dims));
  await shot('02-short');
  // No feed response is available. Do not trust even a formerly visible pin.
  await p.route('**/api/notifications', (r) => r.abort('internetdisconnected'), { times: 1 });
  const lost = p.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/notifications'));
  await p.evaluate(() => window.dispatchEvent(new Event('crm:work-changed')));
  await lost;
  await pinned.waitFor({ state: 'hidden' });
  await poll();
  await pinned.waitFor();
  // Reassign only the isolated test record. The former owner's live reminder must disappear.
  const moved = await db.customer.updateMany({
    where: { id, sourceDetail: marker, ownerId: sales.id },
    data: { ownerId: admin.id },
  });
  assert.equal(moved.count, 1);
  const reply = await (await poll()).json();
  assert(!reply.data.items.some((item) => item.id === lastEvent));
  await pinned.waitFor({ state: 'hidden' });
  await p.waitForFunction(([key, id]) => !sessionStorage.getItem(key)?.includes(id), [key, lastEvent]);
  await p.setViewportSize({ width: 360, height: 730 });
  await go('/workbench');
  const sibling = await p.context().newPage();
  await sibling.goto(new URL('/workbench', p.url()).href);
  await sibling.locator('.bos-main').waitFor();
  await sibling.waitForFunction(() => document.querySelector('.mu-bell')?.getAttribute('aria-label') !== '通知 0');
  const navigations = [];
  p.on('request', (request) => {
    if (request.isNavigationRequest() && new URL(request.url()).pathname === '/login') navigations.push('login');
  });
  await p.locator('.bos-mobile-nav button').click();
  await p.getByRole('button', { name: '退出登录' }).click();
  await p.waitForURL('**/login*');
  await sibling.waitForURL('**/login*');
  await sibling.close();
  assert.deepEqual(navigations, ['login']);
  assert.equal(await read(), null);
  await p.locator('input[type=email]').fill('admin@example.com');
  await p.locator('input[type=password]').fill(process.env.SEED_ADMIN_PASSWORD);
  await p.locator('button[type=submit]').click();
  await p.locator('.bos-main').waitFor();
  assert.equal((await current()).viewerId, admin.id);
  assert.equal(await read(), null);
  assert.deepEqual(errors, []);
  assert.deepEqual(bad, []);
  const result = {
    passed: [
      'lead assigned',
      'old-format migration',
      'short screen',
      'network failure and recovery',
      'owner change',
      'single redirect, logout on both tabs and new session',
    ],
    dims,
  };
  fs.writeFileSync(path.join(out, 'alerts.json'), JSON.stringify(result, null, 2));
  console.log('通过', result);
} finally {
  try {
    await closeBrowser(b);
  } finally {
    try {
      if (created) {
        const removed = await db.customer.deleteMany({ where: { id, sourceDetail: marker } });
        assert.equal(removed.count, 1);
      }
    } finally {
      await db.$disconnect();
    }
  }
}
