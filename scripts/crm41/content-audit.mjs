import assert from 'node:assert/strict';
import { launch, closeBrowser, pageOf, targets, out, fs, path, base } from './browser.mjs';

// The markers below belong to the disposable review fixtures only. Wait for
// rendered business data, not the shell, network idle or a guessed timeout.
const t = await targets();
const routes = [
  ['today', '/workbench', ['待回复', '32', '待跟进', '待联系']],
  ['inbox', '/messages?sort=LATEST', ['待处理评论', '4', '28', '访客']],
  [
    'room',
    '/messages?customer=' + t.customer + '&conversation=' + t.conversation,
    ['澳洲批发咨询', 'Could you quote delivery to Sydney for 50 queen mattresses?'],
  ],
  ['customers', '/customers', ['Alex · 隔离验收', '全部客户']],
  ['intake', '/growth/intake', ['进线核对', '社交接收账号']],
  ['people', '/command-center/customers', ['客户总数', '首次询盘']],
  [
    'ads',
    '/analytics/ads?range=custom&startDate=2026-12-01&endDate=2026-12-20&accountId=' + t.ac,
    ['20 / 20', '562', '3.74'],
  ],
  ['hours', '/command-center/messages', ['客户回复', '首次联系', '我方响应', '独立客户']],
  ['social', '/analytics/social', ['有效外部评论', '私信会话', '已核实回流']],
  ['expense', '/expenses?month=2026-12', ['285.60', '617.00', '562.00']],
];
const b = await launch();
const data = [];
try {
  for (const width of [1440, 390]) {
    const { p, context, bad, errors } = await pageOf(b, 'admin', width, width === 1440 ? 950 : 844, width === 390);
    for (let round = 1; round <= 3; round++) {
      for (const [id, url, markers] of routes) {
        const r = await p.goto(new URL(url, base).href, { waitUntil: 'domcontentloaded' });
        assert.equal(r?.status(), 200);
        const time = await p.waitForFunction(
          (expected) => {
            const text = document.querySelector('#bos-main')?.innerText?.replace(/\s+/g, ' ') || '';
            return expected.every((k) => text.includes(k)) ? Math.round(performance.now()) : false;
          },
          markers,
          { polling: 'raf', timeout: 15000 },
        );
        const readyMs = await time.jsonValue();
        assert.ok(Number.isFinite(readyMs) && readyMs > 0);
        data.push({ width, round, id, readyMs });
        console.log(width, round, id, readyMs);
        fs.writeFileSync(path.join(out, 'times.json'), JSON.stringify(data, null, 2));
      }
    }
    assert.deepEqual(bad, []);
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await closeBrowser(b);
}
process.exit(process.exitCode ?? 0);
