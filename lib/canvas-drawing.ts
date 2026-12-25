import atlas from 'world-atlas/countries-110m.json';
import { chartGroups, descendants, dimensions, filterRows, groupBy, members, type Artwork, type Vertex } from './assistant-canvas';

const green='#164b3a',line='#86868b',ink='#1d1d1f',paper='#fff',light='#edf4ef',mist='#f5f5f7',accent='#85521b';
export type Mark={tag:'path'|'circle'|'rect'|'text';props:Record<string,string|number>;text?:string;target?:string};
export type Scene={x:number;y:number;w:number;h:number;marks:Mark[]};
export function wrap(text:string,units:number) {
  const result:string[]=[];
  for(const line of text.split('\n')){
    let s='',width=0;
    for(const letter of line) {
      const w=letter.charCodeAt(0)>127?2:1.2;
      if(width+w>units){result.push(s);s='';width=0;}
      s+=letter;width+=w;
    }
    result.push(s);
  }
  return result;
}
export function nodeHeight(n:Vertex) {return Math.max(76,wrap(n.label,24).length*21+42);}
function painter(s:Scene) {
  function add(tag:Mark['tag'],props:Mark['props'],target?:string,text?:string){s.marks.push({tag,props,target,text});}
  const box=(x:number,y:number,width:number,height:number,fill:string,rx=8,target?:string,stroke='none',strokeWidth=1)=>add('rect',{x,y,width,height,fill,rx,stroke,strokeWidth},target);
  const text=(x:number,y:number,value:string,size=14,fill=ink,target?:string,textAnchor='middle',fontWeight=400)=>add('text',{x,y,fontSize:size,fill,textAnchor,fontWeight},target,value);
  const path=(d:string,stroke:string,strokeWidth=2,fill='none',target?:string,opacity=1)=>add('path',{d,stroke,strokeWidth,fill,opacity},target);
  const dot=(cx:number,cy:number,r:number,fill:string,target?:string)=>add('circle',{cx,cy,r,fill},target);
  return {box,text,path,dot};
}
export function drawGraph(a:Artwork,selected:string[]=[],full=false):Scene {
  const c=a.content;
  const root=c.nodes.find(n=>!c.edges.some(e=>e.to===n.id))!;
  const visible=descendants(c,root.id,full||a.kind==='flow');
  const nodes=c.nodes.filter(n=>visible.has(n.id));
  const x=Math.min(...nodes.map(n=>n.x))-163, y=Math.min(...nodes.map(n=>n.y-nodeHeight(n)/2))-70;
  const w=Math.max(...nodes.map(n=>n.x))+163-x,h=Math.max(...nodes.map(n=>n.y+nodeHeight(n)/2))+70-y;
  const s:Scene={x,y,w,h,marks:[]};
  const {box,text,path,dot}=painter(s);
  const list=new Map(nodes.map(n=>[n.id,n]));
  for(const e of c.edges) {
    const from=list.get(e.from),to=list.get(e.to);
    if(!from||!to)continue;
    const horiz=Math.abs(from.x-to.x)>Math.abs(from.y-to.y);
    const dir=Math.sign(horiz?to.x-from.x:to.y-from.y)||1;
    const x1=from.x+(horiz?dir*108:0),x2=to.x-(horiz?dir*108:0);
    const y1=from.y+(horiz?0:dir*nodeHeight(from)/2),y2=to.y-(horiz?0:dir*nodeHeight(to)/2);
    const cx=(x1+x2)/2,cy=(y1+y2)/2;
    path(`M${x1} ${y1} C${horiz?cx:x1} ${horiz?y1:cy} ${horiz?cx:x2} ${horiz?y2:cy} ${x2} ${y2}`,line);
    if(a.kind==='flow')path(horiz?`M${x2-dir*10} ${y2-5} L${x2} ${y2} L${x2-dir*10} ${y2+5}`:`M${x2-5} ${y2-dir*10} L${x2} ${y2} L${x2+5} ${y2-dir*10}`,green);
    const lines=wrap(e.label,20);
    if(e.label){box(cx-72,cy-12,144,lines.length*18+4,paper);lines.forEach((v,i)=>text(cx,cy+4+i*18,v,13,accent));}
  }
  for(const n of nodes) {
    const {id,x,y}=n,h=nodeHeight(n),main=id===root.id||n.tone==='green',isSelected=selected.includes(id);
    const fill=main?green:n.tone==='warning'?'#faf1e6':paper,stroke=isSelected?accent:main?green:line;
    box(x-108,y-h/2,216,h,fill,n.type==='start'||n.type==='end'?h/2:14,id,stroke,isSelected?4:1.25);
    if(n.type==='decision')path(`M${x-108} ${y-12}l12 12 -12 12 -12 -12Z`,accent,1,accent,id);
    const lines=wrap(n.label,24);
    lines.forEach((v,i)=>text(x,y-(lines.length-1)*10.5+i*21-3,v,15,main?paper:ink,id,'middle',600));
    const count=members(c,id,a.kind).length;
    const detail=a.kind==='flow'?({start:'起点',decision:'判断',process:'处理',end:'终点'})[n.type]:count?count+' 位客户':'未关联客户';
    const taskCount=a.tasks.filter(t=>t.nodeId===id).length;
    text(x,y+h/2-11,detail+(taskCount?' · '+taskCount+' 项任务':'')+(!full&&n.collapsed?' · 已折叠':''),11,main?paper:green,id);
    if(isSelected)dot(x+108,y,6,accent,'port:'+id);
  }
  return s;
}

type Geometry={type:string;arcs:number[][]|number[][][];properties:{name:string}};
let countries:{name:string;path:string}[]|undefined;
function world() {
  if(countries)return countries;
  // world-atlas 1:110m (Natural Earth)，经纬度等距圆柱投影。仅使用国家维度。
  const {scale,translate}=atlas.transform;
  const points=atlas.arcs.map(arc=>{
    let x=0,y=0;
    return arc.map(([dx,dy])=>{
      x+=dx;y+=dy;
      return `${((x*scale[0]+translate[0]+180)*2).toFixed(2)} ${((90-y*scale[1]-translate[1])*2).toFixed(2)}`;
    });
  });
  countries=(atlas.objects.countries.geometries as Geometry[]).map(feature=>{
    const rings=(feature.type==='MultiPolygon'?feature.arcs.flat():feature.arcs) as number[][];
    return {name:feature.properties.name,path:rings.map(ring=>'M'+ring.flatMap(i=>i>=0?points[i]:[...points[~i]].reverse()).join('L')+'Z').join(' ')};
  });
  return countries;
}
export function drawChart(a:Artwork):Scene {
  const s:Scene={x:0,y:0,w:768,h:388,marks:[]};
  const {box,text,path,dot}=painter(s);
  const {style,dimension}=a.content.chart;
  const rows=filterRows(a.rows,a.content.chart);
  const groups=chartGroups(a),N=groups.length,max=Math.max(1,...groups.map(g=>g.ids.length));
  if(!rows.length){text(384,192,'没有符合筛选条件的客户',15,line);return s;}
  const indexById=new Map(rows.map(r=>[r.id,r]));
  const status=(ids:string[])=>[ids.length,ids.filter(id=>indexById.get(id)?.qualified).length,ids.filter(id=>indexById.get(id)?.sentQuote).length];
  const short=(v:string)=>Array.from(v).length>12?Array.from(v).slice(0,11).join('')+'…':v;
  const eyebrow=style==='funnel'?'历史到达 · 各项独立计数':style==='map'?'国家分布':style==='sankey'?'来源 → 当前阶段':dimensions[dimension];
  text(22,30,`${eyebrow}   /   ${rows.length} 位客户${dimension==='objections'?' · 异议可重叠':''}`,15,green,undefined,'start',600);
  if(style==='bar'||style==='line') {
    const step=Math.max(100,670/N);
    s.w=step*N+98;
    for(let i=0;i<=4;i++){
      const y=314-i*58;
      path(`M48 ${y} H${s.w-24}`,light,1);
      if(Number.isInteger(i*max/4))text(38,y+4,String(i*max/4),13,line,undefined,'end');
    }
    if(style==='line')path('M'+groups.map((g,i)=>`${50+step*(i+.5)} ${314-232*g.ids.length/max}`).join('L'),green,3);
    groups.forEach((g,i)=>{
      const x=50+step*(i+.5),id=String(i);
      const values=status(g.ids);
      const bars=style==='line'?[values[0]]:values;
      bars.forEach((num,j)=>{
        const height=num/max*232;
        if(style==='line')dot(x,314-height,7,green,id);
        else box(x-33+j*23,314-height,20,height,[green,line,accent][j],5,id);
        text(style==='line'?x:x-23+j*23,304-height,String(num),13,ink,id);
      });
      wrap(short(g.label),14).forEach((v,k)=>text(x,338+16*k,v,13,ink,id));
    });
    if(style==='bar') ['客户','有效','已发报价'].forEach((v,i)=>{dot(482+i*84,25,5,[green,line,accent][i]);text(496+i*84,30,v,13,ink,undefined,'start');});
  } else if(style==='ring') {
    s.h=Math.max(s.h,95+N*32);
    let angle=-Math.PI/2;
    const p=(t:number)=>[190+111*Math.cos(t),209+111*Math.sin(t)].join(' ');
    groups.forEach(({label,ids},i)=>{
      const next=angle+Math.PI*2*ids.length/rows.length, color=[green,accent,line,ink][i%4];
      const mid=(angle+next)/2;
      path(`M${p(angle)} A111 111 0 0 1 ${p(mid)} A111 111 0 0 1 ${p(next)}`,color,44,'none',String(i));
      angle=next;
      dot(380,82+i*32,6,color,String(i));text(400,87+i*32,short(label),14,ink,String(i),'start');
      text(730,87+i*32,`${ids.length}   ·   ${(100*ids.length/rows.length).toFixed(1)}%`,14,green,String(i),'end');
    });
    text(190,216,rows.length+' 人',20);
  } else if(style==='funnel') {
    groups.forEach(({label,ids},i)=>{
      const y=58+i*62,width=440*ids.length/max;
      box(384-width/2,y,width,50,green,8,String(i));
      text(42,y+30,label,14,ink,String(i),'start');
      text(716,y+30,`${ids.length} · ${(100*ids.length/rows.length).toFixed(1)}%`,14,green,String(i),'end');
    });
  } else if(style==='scatter') {
    path('M60 60V330H730',line);
    text(78,60,'有效人数',13,line,undefined,'start');text(690,358,'客户人数',13,line);
    groups.forEach(({label,ids},i)=>{
      const [total,valid]=status(ids),x=60+total/max*610,y=330-valid/max*242;
      dot(x,y,8,green,String(i)); text(x,y-14,short(label),13,ink,String(i));
    });
  } else if(style==='heat') {
    s.h=Math.max(180,104+N*48);
    ['客户','有效','已发报价'].forEach((v,i)=>text(302+i*170,66,v,14,green));
    groups.forEach(({label,ids},i)=>{
      text(22,107+i*48,short(label),14,ink,String(i),'start');
      status(ids).forEach((v,j)=>{
        box(222+170*j,80+i*48,157,40,v/max>.6?green:v?light:mist,8,String(i));
        text(302+170*j,106+i*48,String(v),14,v/max>.6?paper:green,String(i));
      });
    });
  } else if(style==='map') {
    const names=new Intl.DisplayNames(['en'],{type:'region'});
    const rewrite:Record<string,string>={US:'United States of America',KR:'South Korea',KP:'North Korea',CZ:'Czechia',AE:'United Arab Emirates'};
    const map=world();
    const byName=new Map<string,{n:number;i:number}>();
    let unknown=0;
    groups.forEach(({ids},i)=>{
      const code=indexById.get(ids[0])?.countryCode;
      const name=code?(rewrite[code]||names.of(code)):'';
      if(name&&map.some(m=>m.name===name))byName.set(name,{n:ids.length+(byName.get(name)?.n||0),i});
      else unknown+=ids.length;
    });
    for(const country of map){
      const g=byName.get(country.name);
      s.marks.push({tag:'path',props:{d:country.path,fill:g?green:mist,stroke:paper,strokeWidth:.7,transform:'translate(24 50)',fillRule:'evenodd',opacity:g?.n?(.4+.6*g.n/max):1},target:g?String(g.i):undefined});
    }
    s.h=448;
    text(24,429,'Natural Earth · 1:110m     未匹配国家或底图缺失 '+unknown+' 人',13,line,undefined,'start');
  } else {
    const left=groupBy(rows,'source'),right=groupBy(rows,'stage');
    const factor=250/rows.length;
    const levels=(list:typeof left)=>{
      let top=62;
      return list.map(g=>{const pos=top;top+=g.ids.length*factor+28;return {...g,top:pos,offset:0};});
    };
    const l=levels(left),r=levels(right);
    s.h=336+28*Math.max(l.length,r.length);
    for (const from of l) for (const to of r){
      const targets=new Set(to.ids),thickness=from.ids.filter(id=>targets.has(id)).length*factor;
      if(!thickness)continue;
      const y1=from.top+from.offset+thickness/2,y2=to.top+to.offset+thickness/2;
      path(`M194 ${y1} C380 ${y1} 380 ${y2} 574 ${y2}`,green,thickness,'none',undefined,.28);
      from.offset+=thickness;to.offset+=thickness;
    }
    for(const side of [l,r])side.forEach(g=>{
      const h=g.ids.length*factor;
      box(side===l?182:574,g.top,12,h,green,2);
      text(side===l?174:596,g.top+h/2+5,short(g.label)+' '+g.ids.length,13,ink,undefined,side===l?'end':'start');
    });
  }
  return s;
}

export function escapeMarkup(value:string) {
  return value.replace(/[\p{Cc}]/gu,c=>c==='\n'||c==='\r'||c==='\t'?c:'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
}
// 元素及属性完全由绘图指令生成，不反序列化用户 SVG，也不嵌入事件、外部资源或记录 ID。
export function svgImage(s:Scene) {
  const markup=s.marks.map(m=>{
    const attrs=Object.entries(m.props).map(([k,v])=>k.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())+'="'+escapeMarkup(String(v))+'"').join(' ');
    return `<${m.tag} ${attrs}>${escapeMarkup(m.text||'')}</${m.tag}>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${s.w}" height="${s.h}" viewBox="${s.x} ${s.y} ${s.w} ${s.h}" font-family="Noto Sans SC, PingFang SC, Microsoft YaHei, sans-serif"><rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" fill="#fff"/>${markup}</svg>`;
}
