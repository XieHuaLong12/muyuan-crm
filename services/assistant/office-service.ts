import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { formatInTimeZone } from 'date-fns-tz';
import { drawChart, drawGraph, escapeMarkup, svgImage, wrap } from '@/lib/canvas-drawing';
import { chartGroups, display, filterRows, kinds, members, type Artwork, type Format } from '@/lib/assistant-canvas';
import { purchases, sources, stages } from '@/lib/constants';
import { HttpError } from '@/lib/auth';

const fontPath=join(process.cwd(),'node_modules','@reogrid','font-sc','NotoSansSC-Regular.ttf');
const yn=(v?:boolean)=>v==null?'—':v?'是':'否';
const stamp=(a:Artwork)=>'木远 CRM · '+kinds[a.kind]+' · 版本 '+a.revision+' · '+formatInTimeZone(a.asOf,a.timezone,'yyyy-MM-dd HH:mm')+' ('+a.timezone+')';
const clean=(value:string)=>value.replace(/[\p{Cc}]/gu,c=>c==='\n'||c==='\r'||c==='\t'?c:'')
  .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,'[邮箱已隐藏]')
  .replace(/(?<!\d)\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d(?::\d\d)?)?(?!\d)|(?<!\d)\+?\d[\d ()-]{7,}\d(?!\d)/g,
    m=>/^\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d(?::\d\d)?)?$/.test(m)?m:'[号码已隐藏]');
const safeCell=(v:string)=>/^[\s\uFEFF]*[=+\-@＝＋－＠\t\r\n]/u.test(v)?"'"+v:v;
type Cell=string|number|Date;
type Grid=Cell[][];
const show=(value:Cell)=>value instanceof Date?value.toISOString().slice(0,10):String(value);
const date=(day:string)=>new Date(day+'T00:00:00Z');
const sheetData=(a:Artwork):Grid=>{
  if(a.kind==='timeline'){
    return [['计划节点','负责人','开始日期','结束日期','依赖','计划状态','关联客户','实际任务状态'],...a.content.nodes.map(n=>{
      const p=n.plan!;
      const names=a.rows.filter(r=>n.customers.includes(r.id)).map(r=>clean(r.name));
      return [clean(n.label),clean(p.assignee),date(p.start),date(p.end),p.depends.map(id=>clean(a.content.nodes.find(v=>v.id===id)!.label)).join('、'),p.status,
        names.join('、'),a.tasks.filter(t=>t.nodeId===n.id).map(t=>display({TODO:'待处理',DOING:'进行中',DONE:'已完成'},t.status)).join('、')||'尚未建任务'];
    })];
  }
  if (a.kind==='chart') {
    const rows=filterRows(a.rows,a.content.chart),byId=new Map(rows.map(r=>[r.id,r]));
    return [['分组','人数','分母（去重客户）','有效客户','已发送报价'],...chartGroups(a).map(g=>[clean(g.label),g.ids.length,rows.length,
      g.ids.filter(id=>byId.get(id)?.qualified).length,g.ids.filter(id=>byId.get(id)?.sentQuote).length])];
  }
  const annotations=new Map(a.content.notes.map(n=>[n.id,clean(n.note)]));
  return [['客户','国家','城市','询盘日期','客户来源','采购身份','当前阶段','有效','已发报价','异议（可重叠）','人工假设'],
    ...a.rows.map(r=>[clean(r.name),clean(r.country)||'—',clean(r.city)||'—',r.day?date(r.day):'—',display(sources,r.source),display(purchases,r.purchaseType),
      display(stages,r.stage),yn(r.qualified),yn(r.sentQuote),r.objections.join('、')||'待核实',annotations.get(r.id)||''])];
};
function outline(a:Artwork) {
  const c=a.content,output:string[]=[],seen=new Set<string>();
  function visit(id:string,prefix:string) {
    if(seen.has(id))return;
    seen.add(id);
    const n=c.nodes.find(n=>n.id===id)!;
    const count=members(c,n.id,a.kind).length;
    output.push(prefix+'- '+clean(n.label)+(count?' · '+count+' 位客户':''));
    for(const e of c.edges.filter(e=>e.from===id)) {
      if(e.label)output.push(prefix+'  - 条件「'+clean(e.label)+'」');
      visit(e.to,prefix+'  ');
    }
  }
  for(const n of c.nodes.filter(n=>!c.edges.some(e=>e.to===n.id)))visit(n.id,'');
  return output;
}
const sections=(a:Artwork)=>a.content.sections.map(s=>({title:clean(s.title),body:clean(s.body)}));
const caption=(a:Artwork)=>`${a.sourceId?'来源为授权查询快照，按客户去重，共 '+(a.kind==='chart'?filterRows(a.rows,a.content.chart):a.rows).length+' 人。异议可重叠，待核实不计已知异议。':'个人作品，无客户查询快照。'}`;
const mark=(value:string)=>escapeMarkup(value).replace(/([\\*_`\[\]|])/g,'\\$1').replace(/\r?\n/g,'  \n');
function markdown(a:Artwork,grid:Grid){
  const lines=['# '+mark(a.title),stamp(a),'',caption(a),''];
  if(a.kind==='mindmap'||a.kind==='flow')lines.push(...outline(a).map(mark),'');
  for(const s of sections(a))lines.push('## '+mark(s.title),'',mark(s.body),'');
  if(grid.length>1)lines.push(...[grid[0],grid[0].map(()=>''),...grid.slice(1)].map((row,i)=>'| '+row.map(cell=>i===1?'---':mark(show(cell))).join(' | ')+' |'));
  return lines.join('\n');
}
function html(a:Artwork,grid:Grid) {
  const esc=escapeMarkup;
  const rows=grid.map((row,i)=>'<tr>'+row.map(cell=>`<${i?'td':'th'}>${esc(show(cell))}</${i?'td':'th'}>`).join('')+'</tr>').join('');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(a.title)}</title><style>body{max-width:70em;margin:4% auto;padding:16px;font:15px/1.8 system-ui;color:#1d1d1f}h1,h2,th{color:#164b3a}p{white-space:pre-wrap;overflow-wrap:anywhere}section{overflow-x:auto}table{border-collapse:collapse}th,td{padding:9px;border:1px solid #eee;text-align:left}th{background:#edf4ef}</style><h1>${esc(a.title)}</h1><small>${esc(stamp(a))}</small><p>${caption(a)}</p>${sections(a).map(s=>`<h2>${esc(s.title)}</h2><p>${esc(s.body)}</p>`).join('')}${grid.length>1?'<section><table>'+rows+'</table></section>':''}</html>`;
}

async function excel(a:Artwork,grid:Grid){
  const {default:Excel}=await import('exceljs');
  const workbook=new Excel.Workbook();
  const write=(title:string,rows:Grid)=>{
    const page=workbook.addWorksheet(title,{views:[{state:'frozen',ySplit:1}]});
    page.columns=rows[0].map((_,i)=>({width:Math.min(52,Math.max(16,...rows.map(r=>show(r[i]??'').length*1.8+2)))}));
    for (const row of rows) {
      if(row.some(cell=>typeof cell==='string'&&cell.length>32767))throw new HttpError(413,'单元格过长，请分批导出');
      const r=page.addRow(row);
      r.eachCell(cell=>{
        cell.alignment={vertical:'middle',wrapText:true};
        if(cell.type===Excel.ValueType.Date)cell.numFmt='yyyy-mm-dd';
        if(cell.type===Excel.ValueType.String)cell.numFmt='@';
        if(r.number===1){
          cell.font={bold:true,color:{argb:'FFFFFFFF'}};
          cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF164B3A'}};
        }
      });
    }
    page.getRow(1).height=28;
    page.autoFilter={from:{row:1,column:1},to:{row:rows.length,column:rows[0].length}};
  };
  write(a.kind==='timeline'?'计划表':a.kind==='chart'?'分组分析':'客户清单',grid);
  write('来源与口径',[['项目','说明'],['标题',a.title],['数据截至',stamp(a)],['说明',caption(a)],['报价','仅计有发送记录的已发送报价'],['单位','客户人数，不含货币换算'],...sections(a).map(s=>[s.title,s.body])]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
async function word(a:Artwork,grid:Grid) {
  const {Document,Paragraph,TextRun,Table,TableRow,TableCell,Packer,HeadingLevel,WidthType,PageOrientation}=await import('docx');
  const para=(v:string,heading?:'Heading1'|'Heading2')=>new Paragraph({heading,spacing:{after:150,before:heading?200:0},children:[new TextRun({text:v,font:'Microsoft YaHei',size:heading?30:21,bold:!!heading,color:heading?'164B3A':'1D1D1F'})]});
  const children:(InstanceType<typeof Paragraph>|InstanceType<typeof Table>)[]=[para(a.title,HeadingLevel.HEADING_1),para(stamp(a)),para(caption(a))];
  for(const section of sections(a))children.push(para(section.title,HeadingLevel.HEADING_2),...section.body.split('\n').map(p=>para(p)));
  if(grid.length>1)children.push(para('数据明细',HeadingLevel.HEADING_2),new Table({width:{size:100,type:WidthType.PERCENTAGE},rows:grid.map((r,i)=>
    new TableRow({tableHeader:i===0,children:r.map(cell=>new TableCell({shading:i?undefined:{fill:'EDF4EF'},children:[para(show(cell))]}))}))}));
  return Packer.toBuffer(new Document({title:a.title,creator:'木远 CRM',sections:[{properties:{page:{size:{orientation:grid.length>1?PageOrientation.LANDSCAPE:PageOrientation.PORTRAIT}}},children}]}));
}
async function slides(a:Artwork,grid:Grid){
  const {default:Pptx}=await import('pptxgenjs');
  const ppt=new Pptx();
  ppt.layout='LAYOUT_WIDE';ppt.author='木远 CRM';ppt.title=a.title;
  const slide=(title:string)=>{
    const page=ppt.addSlide();
    page.addText(title,{x:.65,y:.48,w:12,h:.85,fontSize:28,color:'164B3A',bold:true,fontFace:'Microsoft YaHei',fit:'shrink'});
    page.addText(stamp(a),{x:.65,y:6.85,w:12,h:.28,fontSize:11,color:'86868B'});
    return page;
  };
  function body(title:string,value:string){
    const lines=wrap(value||'—',78);
    for(let i=0;i<lines.length;i+=10)slide(title+(i?' · 续':'')).addText(lines.slice(i,i+10).join('\n'),{x:.7,y:1.75,w:11.8,h:4.8,fontSize:19,fontFace:'Microsoft YaHei',fit:'shrink',valign:'top',color:'1D1D1F'});
  }
  body(a.title,caption(a));
  const rows=a.kind==='chart'?filterRows(a.rows,a.content.chart):a.rows;
  body('关键指标',a.sourceId?`客户  ${rows.length} 人\n有效  ${rows.filter(r=>r.qualified).length} 人\n已发报价  ${rows.filter(r=>r.sentQuote).length} 人\n成交  ${rows.filter(r=>r.won).length} 人`:'尚未关联数据快照');
  if(grid.length>1) {
    const selected=a.kind==='chart'?[0,1,2,3,4]:[0,1,2,3,5,8,9];
    const cells=grid.map(r=>selected.map(i=>show(r[i])));
    for(let i=1;i<cells.length;i+=8) {
      const page=slide('客户结构 · '+i+'–'+Math.min(i+7,cells.length-1));
      page.addTable([cells[0].map(text=>({text,options:{fill:{color:'164B3A'},bold:true,color:'FFFFFF'}})),...cells.slice(i,i+8).map(r=>r.map(text=>({text})))],{x:.68,y:1.6,w:12,h:4.85,fontFace:'Microsoft YaHei',fontSize:12,color:'1D1D1F',border:{pt:.5,color:'EDF4EF'},margin:.07,autoPage:true,autoPageRepeatHeader:true});
    }
  }else body('数据结构','—');
  const notes=sections(a);
  for(const s of notes)body(s.title,s.body);
  if(!notes.some(s=>s.title.includes('问题')))body('待解决的问题','—');
  if(!notes.some(s=>s.title.includes('计划')))body('行动计划','—');
  return Buffer.from(await ppt.write({outputType:'nodebuffer',compression:true}) as Buffer);
}
function drawing(a:Artwork) {
  const scene=a.kind==='chart'?drawChart(a):drawGraph(a,[],true);
  const titleLines=wrap(a.title,Math.max(28,Math.floor(scene.w/11)));
  const head=titleLines.length*27+19;
  scene.y-=head;scene.h+=head;
  titleLines.forEach((t,i)=>scene.marks.push({tag:'text',props:{x:scene.x+20,y:scene.y+32+i*27,fontSize:20,fill:'#164b3a'},text:t}));
  return scene;
}
async function png(a:Artwork) {
  // 托管构建可能未应用 Next 的外置配置。保留 Node 原生导入，避免 webpack 解析平台专用的 .node 文件。
  const {renderAsync}=await import(/* webpackIgnore: true */ '@resvg/resvg-js');
  const scene=drawing(a);
  const scale=Math.min(2,16000/scene.w,16000/scene.h,Math.sqrt(16_000_000/(scene.w*scene.h)));
  const pixels=await renderAsync(svgImage(scene),{font:{fontFiles:[fontPath],loadSystemFonts:false,defaultFontFamily:'Noto Sans SC'},fitTo:{mode:'zoom',value:scale}});
  return pixels.asPng();
}
async function pdf(a:Artwork,grid:Grid){
  const {PDFDocument,rgb}=await import('pdf-lib');
  const {default:fontkit}=await import('@pdf-lib/fontkit');
  const pdf=await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font=await pdf.embedFont(await readFile(fontPath),{subset:true});
  pdf.setTitle(a.title);
  if(['mindmap','flow','chart'].includes(a.kind)) {
    const image=await pdf.embedPng(await png(a));
    const scale=Math.min(1,14000/Math.max(image.width,image.height));
    const width=image.width*scale,height=image.height*scale;
    pdf.addPage([width+48,height+48]).drawImage(image,{x:24,y:24,width,height});
  }
  let page=pdf.addPage([595,842]),y=790;
  function paragraph(text:string,size=11,heading=false){
    const lines=wrap(text.replaceAll('✓','已完成').replaceAll('–','—'),Math.floor(950/size));
    for(const v of lines) {
      if (y<50){page=pdf.addPage([595,842]);y=790;}
      page.drawText(v.replace(/\t/g,'  '),{x:42,y,font,size,color:heading?rgb(.09,.29,.23):rgb(.114,.114,.122)});
      y-=size*1.7;
    }
    y-=5;
  }
  paragraph(a.title,20,true);paragraph(stamp(a),10);paragraph(caption(a));
  if(a.kind==='mindmap'||a.kind==='flow')for(const entry of outline(a))paragraph(entry);
  for(const s of sections(a)){paragraph(s.title,15,true);paragraph(s.body);}
  if(grid.length>1){
    paragraph('数据明细',15,true);
    for (const r of grid.slice(1)) {
      paragraph(r.map((v,i)=>show(v)?show(grid[0][i])+' '+show(v):'').filter(Boolean).join('  /  '));
    }
  }
  return Buffer.from(await pdf.save());
}

export async function renderFile(original:Artwork,format:Format) {
  const a={...original,title:clean(original.title),content:{...original.content,nodes:original.content.nodes.map(n=>({...n,label:clean(n.label)})),edges:original.content.edges.map(e=>({...e,label:clean(e.label)}))}};
  if(a.rows.length>2000&&!['xlsx','csv','svg','png','json'].includes(format))throw new HttpError(413,'文件过大，请先按日期分批导出');
  const grid=sheetData(a);
  switch(format) {
    case 'csv':return Buffer.from('\uFEFF'+grid.map(r=>r.map(v=>'"'+(typeof v==='string'?safeCell(v):show(v)).replaceAll('"','""')+'"').join(',')).join('\r\n'));
    case 'xlsx':return excel(a,grid);
    case 'html':return Buffer.from(html(a,grid));
    case 'md':return Buffer.from(markdown(a,grid));
    case 'docx':return word(a,grid);
    case 'pptx':return slides(a,grid);
    case 'svg':return Buffer.from(svgImage(drawing(a)));
    case 'png':return png(a);
    case 'pdf':return pdf(a,grid);
    case 'json': {
      const mapping=new Map(a.content.nodes.map((n,i)=>[n.id,'n'+i]));
      return Buffer.from(JSON.stringify({schemaVersion:1,title:a.title,kind:'mindmap',content:{
        nodes:a.content.nodes.map(n=>({id:mapping.get(n.id),label:n.label,x:n.x,y:n.y,locked:n.locked,tone:n.tone,collapsed:n.collapsed})),
        edges:a.content.edges.map(e=>({from:mapping.get(e.from),to:mapping.get(e.to),label:e.label})),direction:a.content.direction
      }},null,2));
    }
  }
}
