// Render the same geometric M as components/ui/brand.tsx for the manifest and installed app.
// Run from the repository root with Node. Neither fonts nor a network are required.
import { readFile, writeFile } from 'node:fs/promises';
import { Resvg } from '@resvg/resvg-js';

const component=await readFile('components/ui/brand.tsx','utf8');
const path=component.match(/<path d="([^"]+)"/)?.[1];
if(!path)throw new Error('找不到木远标志的路径');
for(const [file,size,mask] of [
  ['app/icon.png',64],['app/apple-icon.png',180,true],['public/icons/icon-192.png',192],
  ['public/icons/icon-512.png',512],['public/icons/maskable-512.png',512,true]
]){
  const scale=mask?0.59:0.72,offset=12*(1-scale);
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">
    <rect width="24" height="24" rx="${mask?0:6}" fill="#6155ce"/>
    <path transform="translate(${offset} ${offset}) scale(${scale})" d="${path}"
      fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
  await writeFile(file,new Resvg(svg).render().asPng());
}
