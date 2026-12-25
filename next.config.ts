import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

// Old addresses that moved into a merged page. Bookmarks keep working and query strings are passed through.
const moved: [string, string][] = [
  ['/workbench', '/ideas'],
  ['/command-center/analysis', '/command-center'],
  ['/finance', '/command-center'],
  ['/command-center/countries', '/command-center'],
  ['/command-center/plan', '/command-center'],
  ['/command-center/legacy', '/command-center'],
  ['/analytics', '/command-center'],
  ['/funnel', '/command-center'],
  ['/orders/list', '/orders'],
  ['/customer-directory', '/customers'],
  ['/whatsapp', '/communication'],
  ['/whatsapp/inbox', '/communication'],
  ['/today', '/'],
  ['/growth', '/analytics/ads'],
];

// Hostinger's build container caps processes and threads per user. By default Next starts one build worker per CPU
// the host reports, and each worker's native SWC binding starts a Tokio runtime with one thread per CPU, so on a
// many-core host "Collecting page data" dies with "OS can't spawn worker thread … (os error 11)". Two workers with two
// Tokio threads each stay far below the cap; NEXT_BUILD_CPUS and TOKIO_WORKER_THREADS raise them where allowed.
process.env.TOKIO_WORKER_THREADS ??= '2';
const buildWorkers = Math.max(1, Math.floor(Number(process.env.NEXT_BUILD_CPUS)) || 2);

const config = (phase: string): NextConfig => ({
  devIndicators: false,
  // 原生渲染器由 office-service 直接交给 Node 加载，不依赖此处的外置名单。
  serverExternalPackages: ['exceljs', 'pptxgenjs', 'docx', '@pdf-lib/fontkit', 'pdf-lib'],
  // webpack 跳过原生导入后，仍须把绑定、平台二进制和中文字体交给执行导出的作品路由。
  outputFileTracingIncludes: {
    '/api/assistant/artifacts/**': [
      './node_modules/@reogrid/font-sc/NotoSansSC-Regular.ttf',
      './node_modules/@resvg/resvg-js*/*.{js,json,node}',
    ],
  },
  experimental: { cpus: buildWorkers },
  distDir: phase === PHASE_DEVELOPMENT_SERVER ? '.next-dev' : '.next',
  async redirects() {
    return moved.map(([source, destination]) => ({ source, destination, permanent: false }));
  },
  // Phones must pick up a new service worker on the next visit, even behind a caching proxy or CDN.
  // Product photos keep their file names when they are replaced, so they are revalidated the same way.
  async headers() {
    return [
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache' }] },
      { source: '/products/:file(.+\\.jpg)', headers: [{ key: 'Cache-Control', value: 'no-cache' }] },
    ];
  },
});
export default config;
