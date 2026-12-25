import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { defaultContent, type Artwork } from '../lib/assistant-canvas';
import { renderFile } from '../services/assistant/office-service';

async function checkExportBuild() {
  // 导出由作品路由受理并在响应后生成。仅编译通过不能保证部署时带上原生库和字体。
  const trace = '.next/server/app/api/assistant/artifacts/[[...path]]/route.js.nft.json';
  const { files }: { files: string[] } = JSON.parse(await readFile(trace, 'utf8'));
  const suffixes = [
    '/@resvg/resvg-js/index.js',
    '/@resvg/resvg-js/js-binding.js',
    '/@reogrid/font-sc/NotoSansSC-Regular.ttf',
  ];
  for (const suffix of suffixes) {
    assert.ok(files.some(file => file.endsWith(suffix)), `导出路由缺少 ${suffix}`);
  }
  const nativePrefix = `/resvgjs.${process.platform}-${process.arch}`;
  assert.ok(files.some(file => file.includes(nativePrefix) && file.endsWith('.node')),
    `导出路由缺少平台渲染器 ${nativePrefix}`);

  const title = '核对运费';
  const artwork: Artwork = {
    id: 'build-check', threadId: 'build-check', kind: 'flow', title, revision: 1,
    sourceId: null, asOf: '2026-12-25T07:00:00Z', timezone: 'Asia/Shanghai',
    content: defaultContent('flow', title, [], '2026-12-25', 'build-check'),
    rows: [], pinned: false, canPin: false, tasks: [],
  };
  const png = await renderFile(artwork, 'png');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0);
  const pdf = await PDFDocument.load(await renderFile(artwork, 'pdf'));
  assert.equal(pdf.getTitle(), title);
  assert.ok(pdf.getPageCount() >= 2);
  console.log(`导出检查通过 ${process.platform}-${process.arch} · PNG ${png.readUInt32BE(16)}×${png.readUInt32BE(20)} · PDF ${pdf.getPageCount()} 页`);
}

checkExportBuild().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
