// Only run on an isolated, seeded review workspace with external access disabled.
import assert from 'node:assert/strict';
import { launch, closeBrowser, pageOf, out, path, fs, scale } from './browser.mjs';
const b = await launch();
const report = { screens: [], periods: [], checks: [] };
const done = (s) => {
  console.log(s);
  report.checks.push(s);
};
const phase = process.env.REPORT_PHASE || 'all';
const write = () =>
  fs.writeFileSync(
    path.join(out, 'report-' + phase + '-' + scale + '.json'),
    JSON.stringify(report, null, 2),
  );
let active;
async function desktop() {
  const { p, go, shot, context, bad, errors, requests } = await pageOf(b, 'admin');
  active = shot;
  const loc = (s) => p.locator(s);
  const btn = (name) => p.getByRole('button', { name, exact: true });
  const stable = async (range) => {
    await loc(
      '.mrpt[data-report-id][aria-busy=false]' + (range ? '[data-range="' + range + '"]' : ''),
    ).waitFor();
    await p.waitForTimeout(150);
  };
  const screenshot = async (name) => {
    await p.mouse.move(1, 1);
    await shot(name);
  };
  const close = async () => {
    await p.keyboard.press('Escape');
    await loc('.rp-drawer').waitFor({ state: 'detached' });
    await p.waitForTimeout(90);
  };
  const drawer = async (text, needs = true) => {
    await loc('.rp-drawer .dialog-head').getByText(text, { exact: true }).waitFor();
    if (needs) await loc('.rp-doc [role=status]').waitFor({ state: 'detached' });
    assert.equal(await loc('.rp-doc [role=alert]').count(), 0, await loc('.rp-doc').innerText());
    assert(await loc('.rp-doc').evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  };
  const measure = async (name, one = true) => {
    await p.waitForTimeout(300);
    const metric = await p.evaluate(() => {
      const e = document.querySelector('main'),
        r = e.getBoundingClientRect();
      const bars = document.querySelector('.rp-insights').getBoundingClientRect();
      const check = [
        ...document.querySelectorAll('.mrpt,.mrpt>*,.rp-white,.rp-cell,.rp-pick,.rp-head,.rp-summary-number'),
      ].filter((x) => x.clientWidth > 0);
      return {
        width: innerWidth,
        height: innerHeight,
        client: e.clientHeight,
        scroll: e.scrollHeight,
        mainBottom: r.bottom,
        last: bars.bottom,
        outer: document.documentElement.scrollHeight - innerHeight,
        overflow: Math.max(
          e.scrollWidth - e.clientWidth,
          document.documentElement.scrollWidth - innerWidth,
          ...check.map((x) => x.scrollWidth - x.clientWidth),
        ),
        clipped: check.filter((x) => x.scrollHeight > x.clientHeight + 2).map((x) => x.className),
        columns: getComputedStyle(document.querySelector('.rp-kpis')).gridTemplateColumns.split(' ').length,
      };
    });
    report.screens.push({ name, ...metric });
    console.log(name, metric.client, metric.scroll, metric.overflow, metric.clipped);
    if (name !== 'stress') await screenshot(name);
    assert(metric.overflow <= 1 && metric.outer <= 1, JSON.stringify(metric));
    if (one) {
      assert(
        metric.scroll <= metric.client + 1 && metric.last <= metric.mainBottom + 1,
        JSON.stringify(metric),
      );
      assert.deepEqual(metric.clipped, []);
    }
    return metric;
  };
  await stable('month');
  if (scale !== 1) {
    await measure('30-zoom-125', false);
    await p.addStyleTag({ content: '.mrpt :is(p,span,h1,h2,strong,button){font-size:1.15rem!important}' });
    await measure('31-large-text', false);
    return;
  }
  if (['all', 'screens'].includes(phase)) {
    for (const [width, height] of [
      [1440, 900],
      [1366, 768],
      [1280, 800],
      [1024, 900],
    ]) {
      await p.setViewportSize({ width, height });
      const m = await measure(
        { 1440: '01', 1366: '02', 1280: '03', 1024: '04' }[width] + '-overview-' + width,
        width > 1024,
      );
      assert.equal(m.columns, width === 1024 ? 3 : 6);
    }
    await p.setViewportSize({ width: 1440, height: 900 });
    await btn('折叠侧边栏').click();
    await measure('05-collapsed');
    await btn('展开侧边栏').click();
    await p.waitForTimeout(300);
    await loc('.rp-date summary').click();
    await screenshot('06-dates');
    await p.keyboard.press('Escape');
    done('R09 desktop, tablet, sidebar');
  }
  if (['all', 'drill'].includes(phase)) {
    await loc('.rp-market .rp-list button').first().click();
    await drawer('国家 × 产品透视');
    await screenshot('07-pivot-overview');
    const cell = loc('.rp-doc button.rp-line').first();
    const people = Number((await cell.innerText()).match(/(\d+) 位/)[1]);
    await cell.click();
    await loc('.rp-doc')
      .getByText('相关客户 · ' + people + ' 位', { exact: true })
      .waitFor();
    await screenshot('07-pivot');
    for (const name of ['报价客户', '成交客户', '成交额', '有效客户'])
      await loc('.rp-doc .rp-tabs').getByRole('button', { name, exact: true }).click();
    await close();
    for (const dimension of ['product', 'ad', 'channel', 'country'])
      await loc('.rp-market select').selectOption(dimension);
    await loc('.rp-proof button').first().click();
    await drawer('数据依据');
    await screenshot('08-evidence');
    await close();
    await loc('.rp-bars button').nth(3).click();
    await drawer('本期获客进展');
    assert.match(await loc('.rp-doc a').first().getAttribute('href'), /range=custom&startDate=.*&endDate=/);
    await screenshot('09-funnel');
    await close();
    await loc('.rp-demand .rp-list button').first().click();
    await drawer('需求变化');
    await screenshot('10-demand');
    await close();
    await loc('.rp-findings .rp-list button').first().click();
    await drawer('数据依据');
    await close();
    const before = requests.length;
    for (let i = 0; i < 6; i++) await loc('.rp-pick').nth(i).click();
    assert(!requests.slice(before).some(([, url]) => url.startsWith('/api/bos/report')));
    const cursor = loc('.rp-cursor');
    await cursor.focus();
    await p.keyboard.press('Home');
    await p.keyboard.press('ArrowRight');
    assert.equal(await cursor.getAttribute('aria-valuenow'), '2');
    await screenshot('11-keyboard');
    await p.keyboard.press('Enter');
    await drawer('趋势点明细');
    await close();
    assert(await cursor.evaluate((e) => e === document.activeElement));
    assert.equal(await cursor.getAttribute('aria-valuenow'), '2');
    await btn('查看趋势数据表').click();
    await drawer('趋势数据表', false);
    await close();
    await loc('.rp-more-data').nth(3).click();
    await drawer('广告消耗与获客成本');
    await screenshot('12-cost');
    await close();
    await loc('.rp-more-data').nth(5).click();
    await drawer('成交口径与明细');
    await screenshot('13-breakdown');
    await close();
    done('R08 drill-down, restore focus and point, four dimensions');
  }
  const date = async (range, name) => {
    await loc('.rp-date summary').click();
    await loc('.rp-date').getByRole('button', { name, exact: true }).click();
    if (range === 'custom') {
      await loc('input[name=startDate]').fill('2026-11-15');
      await loc('input[name=endDate]').fill('2026-12-15');
      await loc('.rp-date select').selectOption('year');
      await btn('应用日期').click();
    }
    await stable(range);
  };
  if (['all', 'dates'].includes(phase)) {
    const periods = [
      ['month', '本月至今'],
      ['yesterday', '昨天'],
      ['lastWeek', '上周'],
      ['rollingYear', '过去一年'],
      ['custom', '自定义'],
      ['lastMonth', '上个月'],
    ];
    for (const [i, [range, name]] of periods.entries()) {
      const started = Date.now();
      // Compare against the exact GET used by the page. A second fetch can
      // cross a minute boundary even though the underlying revision is unchanged.
      const load = p.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/bos/report' && r.request().method() === 'GET',
      );
      if (i) await date(range, name);
      else {
        await go('/command-center');
        await stable('month');
      }
      const elapsed = Date.now() - started;
      const d = (await (await load).json()).data;
      assert.equal(d.id, await loc('.mrpt').getAttribute('data-report-id'));
      assert.equal(d.query.range, range);
      assert.equal(await loc('.mrpt h1').innerText(), d.label);
      assert((await loc('.rp-brief').innerText()).includes(d.evidence[0].title));
      assert.equal(await loc('.rp-kpis strong').count(), 6);
      assert.deepEqual(
        await loc('.rp-bars b').allTextContents(),
        ['leads', 'contacted', 'replied', 'qualified', 'quoted', 'won'].map(
          (key) => d.current.funnel[key]?.toLocaleString('zh-CN') ?? '—',
        ),
      );
      assert.equal(await loc('.rp-cursor').getAttribute('aria-valuemax'), String(d.current.trend.length));
      if (d.current.markets.country.length)
        assert((await loc('.rp-market').innerText()).includes(d.current.markets.country[0].name));
      if (d.current.demand?.topics.length)
        assert((await loc('.rp-demand').innerText()).includes(d.current.demand.topics[0].label));
      for (const title of await loc('.rp-findings .rp-list button span').allTextContents())
        assert(d.evidence.some((e) => e.title === title));
      await measure(String(14 + i) + '-' + range);
      await loc('.rp-read').click();
      await drawer('完整经营报告', false);
      const doc = await loc('.rp-doc').innerText();
      for (const t of [
        d.period.start,
        d.period.end,
        d.comparison.start,
        d.comparison.end,
        d.evidence[0].localText ?? d.evidence[0].text,
        d.label,
      ])
        assert(doc.includes(t), t);
      if (!i) await screenshot('20-full');
      await p.emulateMedia({ media: 'print' });
      assert((await loc('.rp-full .rp-print').isVisible()) && !(await loc('main').isVisible()));
      assert(await loc('.rp-doc').evaluate((e) => e.scrollHeight <= e.clientHeight + 1));
      if (!i && p.pdf)
        await p.pdf({
          path: path.join(out, 'isolated-report.pdf'),
          format: 'A4',
          margin: { top: '15mm', bottom: '15mm', left: '16mm', right: '16mm' },
        });
      await p.emulateMedia({ media: 'screen' });
      await close();
      await loc('.rp-ask').click();
      await loc('.ma-tabs').filter({ hasText: d.label }).waitFor();
      const reply = p.waitForResponse(
        (r) => r.url().includes('/api/assistant/turns') && r.request().method() === 'POST',
      );
      const suggested = loc('.ma-start button').first();
      const question = await suggested.innerText();
      assert(d.evidence.some((e) => e.question === question) || !d.evidence.some((e) => e.question));
      await suggested.click();
      const response = await reply,
        answer = await response.json();
      assert.equal(response.status(), 200, answer.error);
      assert.equal(answer.data.reportId, d.id);
      assert(JSON.stringify(answer.data.turn).includes(d.label));
      if (!i) await screenshot('21-ask');
      const timing = p.waitForResponse(
        (r) => r.url().includes('/api/assistant/turns') && r.request().method() === 'POST',
      );
      await p.getByLabel('向木远助手提问').fill('本期和对比期的起止日期是什么？');
      await btn('发送问题').click();
      const answerTime = await (await timing).json();
      assert.equal(answerTime.data.reportId, d.id);
      for (const stamp of [d.period.start, d.period.end, d.comparison.start, d.comparison.end])
        assert(JSON.stringify(answerTime.data.turn).includes(stamp), stamp);
      await btn('关闭智能助手').click();
      report.periods.push({
        range,
        period: d.period,
        comparison: d.comparison,
        values: d.current.values,
        grain: d.grain,
        points: d.current.trend.length,
        ai: d.ai.status,
        print: true,
        answer: true,
        elapsed,
      });
      done('R03 ' + name);
    }
    await loc('.rp-switch summary').click();
    await btn('本期获客后续成交').click();
    await loc('.rp-switch select').waitFor();
    await stable('lastMonth');
    await loc('.rp-pick').last().click();
    await measure('22-cohort');
    for (const v of ['period', '30', '60', '90', 'latest']) {
      const old = await loc('.mrpt').getAttribute('data-report-id');
      await loc('.rp-switch select').selectOption(v);
      await p.waitForFunction((id) => {
        const current = document.querySelector('[data-report-id]')?.dataset.reportId;
        return current && current !== id;
      }, old);
      await stable('lastMonth');
      if (v === '30') {
        await measure('23-d30');
        await loc('.rp-more-data').last().click();
        await drawer('成交口径与明细');
        await screenshot('24-d30-detail');
        await close();
      }
    }
    await date('lastWeek', '上周');
    assert.equal(await loc('.rp-switch select').inputValue(), 'latest');
    done('R05 cohort modes and retention');
  }
  if (['all', 'race'].includes(phase)) {
    let late = false;
    await p.route('**/api/bos/report?*', async (r) => {
      const range = new URL(r.request().url()).searchParams.get('range');
      if (!['rollingYear', 'lastWeek'].includes(range)) return r.continue();
      const response = await r.fetch();
      await new Promise((resolve) => setTimeout(resolve, range === 'rollingYear' ? 1750 : 500));
      if (range === 'rollingYear') late = true;
      await r.fulfill({ response }).catch(() => {});
    });
    const push = async (range, name) => {
      const received = p.waitForRequest(
        (r) =>
          new URL(r.url()).pathname === '/api/bos/report' &&
          new URL(r.url()).searchParams.get('range') === range,
      );
      await loc('.rp-date summary').click();
      await loc('.rp-date').getByRole('button', { name, exact: true }).click();
      await received;
    };
    await push('rollingYear', '过去一年');
    await push('lastWeek', '上周');
    await push('yesterday', '昨天');
    await stable('yesterday');
    for (let n = 0; n < 40 && !late; n++) await p.waitForTimeout(150);
    assert(late);
    await p.unroute('**/api/bos/report?*');
    const id = await loc('.mrpt').getAttribute('data-report-id');
    await p.goBack();
    await stable('lastWeek');
    await p.goForward();
    await stable('yesterday');
    await p.reload();
    await stable('yesterday');
    assert.equal(id, await loc('.mrpt').getAttribute('data-report-id'));
    await screenshot('25-race');
    await loc('.rp-pick').first().click();
    assert((await loc('.rp-plot').innerText()).includes('无分时记录'));
    done('R04 delayed annual response, back/forward, reload and day-only spend');
    await p.route('**/api/bos/report?*', async (r) => {
      const response = await r.fetch(),
        body = await response.json();
      body.data.current.values.amount = 999999999999.99;
      body.data.current.values.cost = 888888888888.88;
      await r.fulfill({ response, json: body });
    });
    await go('/command-center?range=month');
    await stable('month');
    await measure('stress', false);
    done('R09 wide currency stress, browser-only test');
  }
  if (['all', 'states'].includes(phase)) {
    await p.unroute('**/api/bos/report?*');
    await go('/command-center?range=custom&startDate=2018-02-01&endDate=2018-02-04');
    await stable('custom');
    assert.match(await loc('.rp-market').innerText(), /暂无/);
    assert.match(await loc('.rp-demand').innerText(), /暂无/);
    assert.doesNotMatch(await loc('.mrpt').innerText(), /NaN|Infinity/);
    await screenshot('32-empty');
    await go('/command-center?range=month&currency=USD');
    await stable('month');
    assert.equal(await loc('.rp-currency select').inputValue(), 'USD');
    const customers = await loc('.rp-pick strong').nth(4).innerText();
    await loc('.rp-currency select').selectOption('CNY');
    await p.waitForFunction(() => document.querySelector('.rp-currency select')?.value === 'CNY');
    await stable('month');
    assert.equal(await loc('.rp-pick strong').nth(4).innerText(), customers);
    const previous = await loc('.mrpt').getAttribute('data-report-id');
    await loc('.rp-tools-more summary').click();
    const update = p.waitForResponse((r) => r.url().includes('/api/bos/report?'));
    await btn('刷新数据').click();
    await update;
    await stable('month');
    assert.equal(await loc('.mrpt').getAttribute('data-report-id'), previous);
    await p.route(
      '**/api/bos/report?*',
      (r) => r.fulfill({ status: 503, contentType: 'text/plain', body: 'offline' }),
      { times: 1 },
    );
    await loc('.rp-date summary').click();
    await loc('.rp-date').getByRole('button', { name: '上周', exact: true }).click();
    await btn('重试').waitFor();
    assert.equal(await loc('.mrpt[data-report-id]').count(), 0);
    await btn('重试').click();
    await stable('lastWeek');
    assert.deepEqual(bad.splice(0), [['/api/bos/report', 503]]);
    done('R07 empty range, currency-independent customers, refresh and injected HTTP 503 recovery');
  }
  assert.deepEqual(bad, []);
  assert.deepEqual(errors, []);
  assert(!requests.some(([, url]) => url.endsWith('/generate')));
  await context.close();
}
async function phone(width) {
  const { p, shot, context, errors, bad } = await pageOf(b, 'admin', width, 844, true);
  active = shot;
  const loc = (s) => p.locator(s);
  await loc('.mrpt[data-report-id]').waitFor();
  const metrics = await p.evaluate(() => {
    const e = document.querySelector('main');
    return {
      width: innerWidth,
      client: e.clientHeight,
      scroll: e.scrollHeight,
      extra: document.documentElement.scrollHeight - innerHeight,
      overflow: Math.max(e.scrollWidth - e.clientWidth, document.documentElement.scrollWidth - innerWidth),
      columns: getComputedStyle(document.querySelector('.rp-kpis')).gridTemplateColumns.split(' ').length,
    };
  });
  assert.equal(metrics.columns, 2);
  assert.equal(metrics.overflow, 0);
  assert.equal(metrics.extra, 0);
  report.screens.push(metrics);
  await shot('26-phone-' + width);
  await p.setViewportSize({ width, height: 844 + metrics.scroll - metrics.client });
  await p.waitForTimeout(220);
  const full = await loc('main').evaluate((e) => innerHeight + e.scrollHeight - e.clientHeight);
  await p.setViewportSize({ width, height: full });
  await shot('27-phone-full-' + width);
  assert(await loc('main').evaluate((e) => e.scrollHeight <= e.clientHeight + 1));
  await p.setViewportSize({ width, height: 844 });
  await loc('.rp-date summary').tap();
  await loc('.rp-date').getByRole('button', { name: '上个月', exact: true }).tap();
  await loc('.mrpt[data-range=lastMonth]').waitFor();
  await loc('.rp-market .rp-list button').first().tap();
  await loc('.rp-doc button.rp-line').first().waitFor();
  const drawer = await loc('.rp-drawer').boundingBox();
  assert(drawer.width === width && drawer.height === 844);
  assert(await loc('.rp-doc').evaluate((e) => e.scrollWidth === e.clientWidth));
  await shot('28-mobile-pivot-' + width);
  const top = await loc('main').evaluate((e) => e.scrollTop);
  await p.getByRole('button', { name: '关闭', exact: true }).tap();
  await loc('.rp-drawer').waitFor({ state: 'detached' });
  await p.waitForTimeout(300);
  assert.equal(await loc('main').evaluate((e) => e.scrollTop), top);
  await loc('.rp-read').tap();
  assert(await loc('.rp-print table').evaluate((e) => e.scrollWidth <= e.closest('.rp-doc').clientWidth));
  await shot('29-mobile-report-' + width);
  assert.deepEqual(errors, []);
  assert.deepEqual(bad, []);
  await context.close();
  done('R09 mobile ' + width);
}
try {
  if (phase !== 'phone') await desktop();
  if (scale === 1 && ['all', 'phone'].includes(phase)) for (const width of [390, 360]) await phone(width);
} catch (e) {
  if (active) await active('diagnostic-' + phase).catch(() => {});
  throw e;
} finally {
  write();
  await closeBrowser(b);
}
