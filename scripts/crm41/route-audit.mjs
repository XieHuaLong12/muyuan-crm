import { auditAccess } from './accessibility.mjs';
import {
  base,
  out,
  engine,
  launch,
  closeBrowser,
  pageOf,
  fs,
  path,
  scale,
  textScale,
  targets,
} from './browser.mjs';
const { customer, conversation, product, order, quote, social, ad, ac } = await targets();
const date = '?range=custom&startDate=2026-12-01&endDate=2026-12-20&accountId=' + ac;
const room = '/messages?customer=' + customer + '&conversation=' + conversation;
const routes = [
  ['today', '/workbench'],
  ['inbox', '/messages'],
  ['customers', '/customers'],
  ['intake', '/growth/intake'],
  ['people-analysis', '/command-center/customers'],
  ['expense', '/expenses'],
  ['boards', '/customers?board=1'],
  ['customer', '/customers/' + customer],
  ['follow', '/sales'],
  ['tasks', '/tasks'],
  ['review', '/workbench/review'],
  ['review-history', '/workbench/history'],
  ['pending', '/messages?filter=awaiting'],
  ['room', room],
  ['comment', '/messages?kind=COMMENT'],
  ['social-thread', '/messages?social=' + social],
  ['replies', '/messages/replies'],
  ['new-reply', '/messages/replies?new=1'],
  ['library', '/outreach/library'],
  ['unmatched', '/messages?filter=unmatched'],
  ['legacy', '/customers/legacy'],
  ['crm', '/crm'],
  ['new', '/customers?new=1'],
  ['products', '/products'],
  ['materials', '/products/materials'],
  ['product', '/products/' + product],
  ['product-edit', '/products/' + product + '/edit'],
  ['product-new', '/products/new'],
  ['freight', '/products/freight'],
  ['margin', '/products/margin'],
  ['quotes', '/products/quotes'],
  ['quote-settings', '/products/quotes/settings'],
  ['quote-new', '/products/quotes/new?customerId=' + customer],
  ['quote', '/products/quotes/' + quote],
  ['orders', '/orders'],
  ['order', '/orders/detail/' + order],
  ['targets', '/targets'],
  ['integrations', '/settings/integrations'],
  ['numbers', '/settings/integrations/whatsapp'],
  ['sync', '/communication/whatsapp-sync'],
  ['connect', '/settings/channels'],
  ['debug', '/admin/integration-debug'],
  ['cockpit', '/command-center'],
  ['funnel', '/command-center/customers?view=funnel'],
  ['ads', '/analytics/ads' + date],
  ['ad-metrics', '/analytics/ads' + date + '&view=metrics'],
  ['ad', '/analytics/ads/' + ad + date],
  ['reconcile', '/analytics/ads/reconcile?tab=history'],
  ['hours', '/command-center/messages'],
  ['quality', '/analytics/conversations'],
  ['loss', '/analytics/loss-reasons'],
  ['data', '/analytics/data-quality'],
  ['social', '/analytics/social'],
  ['outreach', '/outreach'],
  ['outreach-review', '/outreach/review'],
  ['expense-new', '/expenses?new=1'],
  ['settings', '/settings'],
  ['settings-ai', '/settings/ai'],
  ['assistant', '/assistant'],
  ['ideas', '/ideas'],
  ['team', '/team'],
  ['performance', '/sales/performance'],
  ['history', '/communication/history'],
  ['home', '/'],
  ['old-inbox', '/communication'],
  ['deep-old', room.replace('/messages', '/communication')],
  ['not-found', '/crm41-missing-page'],
  ['offline', '/offline.html'],
];
for (const [from, to] of [
  ...fs.readFileSync('next.config.ts', 'utf8').matchAll(/\['(\/[^']+)', '(\/[^']+)'\]/g),
].map((r) => [r[1], r[2]]))
  routes.push(['alias-' + from.slice(1).replaceAll('/', '-'), from + '?range=this_month', to]);
const core = new Set(
  'today inbox customers intake people-analysis expense boards customer room comment social-thread replies products quote-new ad hours social outreach settings assistant'.split(
    ' ',
  ),
);
const restricted = new Set(
  'intake people-analysis expense review review-history unmatched product-edit product-new margin quote-settings targets integrations numbers sync connect debug cockpit funnel ads ad-metrics ad reconcile hours quality loss data social expense-new settings settings-ai team history'.split(
    ' ',
  ),
);
const { ONLY = '', ROLES = 'admin,sales', WIDTHS = '1440,390', SNAP = 'all' } = process.env;
const cases = routes.filter(([id]) => !ONLY || (ONLY === 'core' && core.has(id)) || ONLY.split(',').includes(id));
const breaks = [];
const results = [];
async function run(b, role, w) {
  const mobile = w <= 430 || process.env.LANDSCAPE === '1';
  const d = await pageOf(
    b,
    role,
    w,
    { 844: 390, 740: 360, 640: 320, 1440: 950, 1280: 850, 1024: 768, 390: 844, 360: 740, 320: 640 }[w] || 830,
    mobile,
  );
  const { p, go, shot, errors, bad, requests, context } = d;
  for (const [id, url, redirect] of cases) {
    const special = ['not-found', 'offline'].includes(id);
    const record = { engine, role, width: w, scale, textScale, id, url: url.split('?')[0] },
      start = Date.now();
    const reportIssue = (m) => {
      record.issues ??= [];
      record.issues.push(m);
    };
    const prev = [errors.length, bad.length, requests.length];
    try {
      const request = await go(url);
      await p
        .locator(special ? 'main' : '#bos-main,.mu-status,.mu-login')
        .first()
        .waitFor({ timeout: 6500 })
        .catch(() => {});
      await p.evaluate(() => document.fonts.ready);
      // CSR panels can still be fetching customer data after the shell has
      // mounted. Changing documents at that point also aborts WebKit's RSC
      // preloads. Finish network activity and require real content, keeping
      // the original HTTP, console and heading assertions for every page.
      await Promise.all([
        p.waitForTimeout(mobile ? 390 : 300),
        p.waitForLoadState('networkidle', { timeout: 16000 }),
      ]);
      if (!special) {
        await p.waitForFunction(
          () => {
            const main = document.querySelector('#bos-main');
            return (
              main &&
              !/正在读取档案…|正在核对会话与账号权限…|正在核对获客客户与费用…|正在核对日消耗…/.test(main.innerText)
            );
          },
          null,
          { timeout: 9000 },
        );
        if (['customer', 'room', 'deep-old'].includes(id))
          await p
            .locator(id === 'customer' ? '.v-person h1' : '.mi-room .mi-message')
            .first()
            .waitFor({ timeout: 9000 });
      }
      record.settled = Date.now() - start;
      // Font-only reflow stress case, distinct from zoom emulated by the viewport and the device scale ratio.
      if (textScale !== 1)
        await p.evaluate((factor) => {
          const textNodes = [...document.querySelectorAll('body *')].filter(
            (el) =>
              el instanceof HTMLElement &&
              (['SELECT', 'TEXTAREA', 'INPUT'].includes(el.tagName) ||
                [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim())),
          );
          const sizes = textNodes.map((el) => parseFloat(getComputedStyle(el).fontSize));
          textNodes.forEach((el, i) => (el.style.fontSize = sizes[i] * factor + 'px'));
        }, textScale);
      // Measure the rendered result after a synthetic font change. A synchronous
      // layout read in the mutating task precedes ResizeObserver and paint.
      if (textScale !== 1)
        await p.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
      const body = await p.evaluate(() => {
        const $ = (sel) => document.querySelector(sel),
          all = (sel) => [...document.querySelectorAll(sel)];
        const visible = (e) =>
          e &&
          getComputedStyle(e).visibility !== 'hidden' &&
          e.offsetWidth > 0 &&
          e.offsetHeight > 0 &&
          (!e.closest('details:not([open])') ||
            e.closest('summary')?.parentElement === e.closest('details:not([open])')) &&
          (typeof e.checkVisibility !== 'function' || e.checkVisibility({ contentVisibilityAuto: true }));
        const top = $('#bos-main'),
          n = performance.getEntriesByType('navigation')[0];
        const vals = (sel) => all(sel).filter(visible);
        const touch = new Map();
        const overlaps = new Set();
        if (innerWidth < 768) {
          const widgets = vals(
            'button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab]',
          );
          const boxes = [];
          // Only compare visible rectangles. A clipped row in an inner scroller
          // may extend underneath a pinned footer in layout coordinates.
          const visiblePart = (node) => {
            const b = node.getBoundingClientRect();
            const clipped = { left: b.left, x: b.x, y: b.y, right: b.right, bottom: b.bottom };
            for (let parent = node.parentElement; parent; parent = parent.parentElement) {
              const style = getComputedStyle(parent);
              const rect = parent.getBoundingClientRect();
              if (style.overflowX !== 'visible') {
                clipped.left = clipped.x = Math.max(clipped.x, rect.x);
                clipped.right = Math.min(clipped.right, rect.right);
              }
              if (style.overflowY !== 'visible') {
                clipped.y = Math.max(clipped.y, rect.y);
                clipped.bottom = Math.min(clipped.bottom, rect.bottom);
              }
              if (style.position === 'fixed') break;
            }
            return clipped;
          };
          for (const el of widgets) {
            if (
              el.matches(':disabled,[inert] *,[aria-hidden=true] *,[aria-hidden=true]') ||
              (el.closest('details:not([open])') && !el.matches('summary'))
            )
              continue;
            const box = visiblePart(el);
            if (box.left < innerWidth && box.right > 0 && box.y < innerHeight && box.bottom > 0) {
              if (getComputedStyle(el).pointerEvents !== 'none') {
                const cls = (node) =>
                  node.localName + '.' + (node.classList[0] || node.parentElement?.classList[0] || '');
                for (const [other, r] of boxes) {
                  if (el.contains(other) || other.contains(el)) continue;
                  const dx = Math.min(box.right, r.right, innerWidth) - Math.max(box.x, r.x, 0);
                  const dy = Math.min(box.bottom, r.bottom, innerHeight) - Math.max(box.y, r.y, 0);
                  if (dx > 3 && dy > 3)
                    overlaps.add([cls(other), cls(el), Math.round(dx), Math.round(dy)].join(' '));
                }
                boxes.push([el, box]);
              }
            }
            const label = el.labels?.[0];
            const rect = (item) => {
              const b = item.getBoundingClientRect();
              return [Math.round(b.width), Math.round(b.height)];
            };
            const [w, h] = rect(el);
            if ((w >= 44 && h >= 44) || (label && rect(label).every((n) => n >= 44))) continue;
            const b = el.getBoundingClientRect();
            if (b.width === 0 || b.height === 0 || getComputedStyle(el).pointerEvents === 'none') continue;
            // Only class names and dimensions leave the DOM, never a phone number or user-provided text.
            const key = [
              el.parentElement?.classList[0] || el.parentElement?.localName,
              el.localName,
              el.classList[0] || el.getAttribute('type') || '',
            ].join('.');
            if (!touch.has(key)) touch.set(key, [w, h, 0]);
            touch.get(key)[2]++;
          }
        }
        const cut = [],
          scroll = [];
        for (const el of vals(
          'main,main section,main form,main :is(div,nav,article,header,footer,.mi-room),[role=dialog]',
        )) {
          if (el.clientWidth === 0 || el.scrollWidth <= el.clientWidth + 3) continue;
          const s = getComputedStyle(el),
            label = (
              el.tagName.toLowerCase() +
              '.' +
              String(el.className).split(' ').slice(0, 2).join('.') +
              '+' +
              (el.scrollWidth - el.clientWidth)
            ).slice(0, 100);
          if (['auto', 'scroll'].includes(s.overflowX)) {
            scroll.push(label);
            continue;
          }
          if (s.textOverflow !== 'ellipsis' && s.whiteSpace !== 'nowrap') cut.push(label);
        }
        // Print previews retain the paper's layout width. Check rendered edges after the transform.
        const pageEdges = vals('.bos-quote-scale-inner').map((page) => {
          const paper = page.getBoundingClientRect();
          const frame = page.parentElement.getBoundingClientRect();
          return [
            paper.left - frame.left,
            frame.right - paper.right,
            paper.top - frame.top,
            frame.bottom - paper.bottom,
          ].map(Math.round);
        });
        // The smallest calendar intentionally uses 8 px of its parent gutters for seven adjacent 44 px targets.
        const dayEdges = vals('.bos-rec-grid').map((calendar) => {
          const frame = calendar.getBoundingClientRect();
          return [frame.left, innerWidth - frame.right, calendar.clientWidth - calendar.scrollWidth].map(
            Math.round,
          );
        });
        const menus = vals(
          '#bos-primary-nav a[aria-current],.bos-mobile-nav [aria-current],.mu-settings[aria-current]',
        );
        const headings = vals('h1').map((el) => el.textContent.slice(0, 44));
        const failed =
          /(Application error|Minified React error|Unhandled Runtime Error|Internal Server Error|This page could not be found|加载出现异常)/.test(
            document.body.innerText,
          );
        return {
          pageEdges,
          dayEdges,
          main: all('main').length,
          shell: all('#bos-main').length,
          brand: all('.bos-brand[aria-label="木远 CRM"]').length,
          nav: all('#bos-primary-nav').length,
          rail: $('.bos-sidebar')?.offsetWidth || 0,
          navCut: vals('#bos-primary-nav a,.mu-settings').some((el) => el.scrollWidth - el.clientWidth > 3),
          old: all(
            '#bos-main .bos-brand,#bos-main .bos-main,main main,.legacy-shell,.v2-sidebar,.v2-topbar,.workspace>.sidebar',
          ).length,
          tools: all('.mu-command-trigger').length,
          selected: menus.map((a) => a.getAttribute('href') || a.textContent),
          headings,
          failed,
          activeAdmin: vals('#bos-primary-nav a').length,
          topbar: vals('.bos-topbar').length,
          toolbarCount: all('.bos-topbar').length,
          phoneRoom:
            innerWidth < 768 &&
            vals('.mi-selected .mi-room-head').length === 1 &&
            vals('.mi-room-head button[aria-label="返回会话列表"]').length === 1 &&
            vals('.mi-heading h2').length === 1,
          brandText: $('.bos-brand')?.getAttribute('aria-label'),
          title: document.title,
          active: location.pathname,
          doc: [
            document.documentElement.scrollWidth,
            innerWidth,
            document.documentElement.scrollHeight,
            innerHeight,
          ],
          scrollTop: top ? [top.clientHeight, top.scrollHeight, top.scrollWidth, top.clientWidth] : [],
          touch: Object.fromEntries(touch),
          overlaps: Array.from(overlaps).slice(0, 12),
          cut: cut.slice(0, 15),
          scroll: scroll.slice(0, 8),
          ttfb: Math.round(n.responseStart),
          loaded: Math.round(n.loadEventEnd),
          size: Math.round(n.transferSize / 1024),
          sensitive: all('#bos-primary-nav a,.bos-mobile-nav a,.mu-settings').filter((a) =>
            /^\/(settings|growth|expenses|analytics|command-center)/.test(a.getAttribute('href') || ''),
          ).length,
          textLength: document.body.innerText.length,
          alert: vals('[role=alert]')
            .map((e) => e.innerText?.slice(0, 64))
            .filter(Boolean)
            .slice(0, 3),
        };
      });
      Object.assign(record, body);
      record.status = request.status();
      if (request.status() >= 400 && id !== 'not-found') reportIssue('status ' + request.status());
      if (Object.keys(body.touch).length) reportIssue('存在未达到 44×44 的可点击控件');
      if (body.failed || body.textLength < 8) reportIssue('载入异常');
      if (
        !special &&
        (body.main !== 1 ||
          body.shell !== 1 ||
          body.nav !== 1 ||
          body.tools !== 1 ||
          body.brand !== 1 ||
          body.old !== 0)
      )
        reportIssue('页面框架重复或缺失');
      if (!special && !body.title.includes('木远')) reportIssue('页面标题');
      if (
        !special &&
        body.rail !== (body.doc[1] < 768 ? 0 : body.doc[1] <= 1100 ? 60 : body.doc[1] < 1180 ? 208 : 216)
      )
        reportIssue('侧栏宽度或折叠状态错误');
      if (body.navCut) reportIssue('可见导航操作被裁切');
      if (body.overlaps.length) reportIssue('触控操作遮挡');
      if (body.pageEdges.some((edges) => edges.some((n) => n < 0))) reportIssue('报价纸张预览超出可视框');
      if (body.dayEdges.some((edges) => edges.some((n) => n < -1))) reportIssue('复盘日历超出屏幕或未显示全周');
      if (body.cut.some((label) => label.startsWith('div.my-day-'))) reportIssue('今日队列横向裁切');
      if (body.doc[0] > body.doc[1] + 1) reportIssue('页面横滚');
      if (body.scrollTop[2] > body.scrollTop[3] + 3) reportIssue('主内容横滚');
      if (!special && (body.toolbarCount !== 1 || body.topbar !== (body.phoneRoom ? 0 : 1)))
        reportIssue('顶栏丢失或重复');
      if (!special && body.doc[1] !== Math.round(w / scale)) reportIssue('视口被页面撑开');
      if (!special && body.doc[1] >= 768 && body.activeAdmin !== (role === 'admin' ? 6 : 4))
        reportIssue('主导航入口数量与权限不符');
      if (body.headings.length > 1) reportIssue('重复 h1');
      if (role === 'sales' && body.sensitive > 0) reportIssue('销售导航越权');
      if (!special && !body.phoneRoom && !body.headings.length) reportIssue('缺少主标题');
      if (role === 'sales' && restricted.has(id) && new URL(base + url).pathname === body.active)
        reportIssue('复核销售访问界限');
      if (id === 'deep-old' && (!p.url().includes('conversation=' + conversation) || body.active !== '/messages'))
        reportIssue('旧会话参数丢失');
      if (redirect && role === 'admin' && (!p.url().includes('range=this_month') || !p.url().includes(redirect)))
        reportIssue('重定向参数或归属');
      if (process.env.AXE_MODULE) {
        record.accessibility = await auditAccess(p);
        if (record.accessibility.violations.length) reportIssue('可访问性规则未通过');
      }
      if (SNAP === 'all' || (SNAP === 'core' && core.has(id)) || record.issues)
        await shot(role + '-' + w + '-' + id);
      if (!special) {
        const scrolled = await p.evaluate(() => {
          const el = document.querySelector('#bos-main');
          if (!el) return null;
          const list = [
            el,
            document.scrollingElement,
            ...el.querySelectorAll('section,.bos-table-scroll,.mi-entries,.mi-log,.crm-board'),
          ].filter((e) => e && e.clientHeight > 75 && e.scrollHeight - e.clientHeight > 10);
          return list
            .filter((e) => e === document.scrollingElement || /scroll|auto/.test(getComputedStyle(e).overflowY))
            .slice(0, 6)
            .map((e) => {
              e.scrollTop = e.scrollHeight;
              const end = e.scrollTop,
                max = e.scrollHeight - e.clientHeight;
              e.scrollTop = 0;
              return [Math.round(end), Math.round(max)];
            });
        });
        record.scrolled = scrolled;
        if (scrolled?.some(([y, max]) => y < max - 6)) reportIssue('未滚到底');
      }
    } catch (e) {
      reportIssue(String(e).slice(0, 210));
    }
    record.ms = Date.now() - start;
    record.errors = errors.slice(prev[0]);
    record.http = bad.slice(prev[1]).filter(([, c]) => c !== 404 || id !== 'not-found');
    record.api = requests.length - prev[2];
    if (record.errors.length || record.http.length) reportIssue('浏览器或 HTTP 异常');
    results.push(record);
    if (record.issues) {
      breaks.push(record);
      console.log(
        'CHECK',
        role,
        w,
        id,
        record.active,
        record.issues,
        record.http,
        record.doc?.slice(0, 2),
        record.headings,
      );
    }
    fs.writeFileSync(path.join(out, 'routes.json'), JSON.stringify(results, null, 1));
  }
  await context.close();
  console.log('checked', role, w, cases.length);
}
await (async () => {
  const b = await launch();
  try {
    const cases = ROLES.split(',').flatMap((role) =>
      WIDTHS.split(',')
        .map(Number)
        .map((w) => [role, w]),
    );
    while (cases.length)
      await Promise.all(
        cases
          .splice(0, Math.max(1, Math.min(3, Number(process.env.WORKERS) || 3)))
          .map(([role, w]) => run(b, role, w)),
      );
    console.log('checked', results.length, 'flagged', breaks.length);
    if (breaks.length) process.exitCode = 1;
  } finally {
    await closeBrowser(b);
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

// All browser contexts, the browser and Prisma have closed. Some third-party
// launchers leave a MessagePort open. Preserve any failed assertion's exit code.
process.exit(process.exitCode ?? 0);
