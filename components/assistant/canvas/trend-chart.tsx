'use client';

import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { chartGroups, dimensions, filterRows, type Artwork } from '@/lib/assistant-canvas';

export default function TrendChart({artwork:a,select}:{artwork:Artwork;select?:(index:number)=>void}) {
  const c=a.content.chart;
  const rows=filterRows(a.rows,c),lookup=new Map(rows.map(r=>[r.id,r]));
  const data=chartGroups(a).map(({label,ids})=>({
    label,客户:ids.length,有效:ids.filter(id=>lookup.get(id)?.qualified).length,已发报价:ids.filter(id=>lookup.get(id)?.sentQuote).length
  }));
  const bar=c.style==='bar',Chart=bar?BarChart:LineChart;
  const size=Math.max(300,data.length*94+24);
  return <>
    <strong>{dimensions[c.dimension]} · {rows.length} 位客户{c.dimension==='objections'?' · 异议可重叠':''}</strong>
    <div style={{minWidth:size,height:'clamp(236px, 32dvh, 420px)'}}>
      <ResponsiveContainer width="100%" height="100%" minWidth={size}>
        <Chart data={data} margin={{top:24,right:14,bottom:6,left:0}} onClick={e=>{
          if(e.activeTooltipIndex!=null)select?.(Number(e.activeTooltipIndex));
        }}>
          <CartesianGrid vertical={false} stroke="var(--bos-border)"/>
          <XAxis dataKey="label" tick={{fontSize:12}} tickLine={false} axisLine={false} tickFormatter={s=>s.length>12?s.slice(0,11)+'…':s}/>
          <YAxis width={26} tickLine={false} axisLine={false} tick={{fontSize:12}} allowDecimals={false}/>
          <Tooltip cursor={{fill:'var(--bos-bg)'}} contentStyle={{borderRadius:12,fontSize:13,borderColor:'var(--bos-border)'}}/>
          <Legend iconType="circle" iconSize={7} wrapperStyle={{fontSize:12}}/>
          {bar?<Bar dataKey="客户" fill="#164b3a" isAnimationActive={false} radius={[4,4,0,0]} maxBarSize={32} label={{position:'top',fontSize:13,fill:'#164b3a'}}/>:
            <Line type="linear" dataKey="客户" isAnimationActive={false} stroke="#164b3a" strokeWidth={2} dot={{r:4}}/>}
          {bar&&<Bar dataKey="有效" fill="#86868b" isAnimationActive={false} radius={[4,4,0,0]} maxBarSize={32}/>}
          {bar&&<Bar dataKey="已发报价" fill="#85521b" isAnimationActive={false} radius={[4,4,0,0]} maxBarSize={32}/>}
        </Chart>
      </ResponsiveContainer>
    </div>
  </>;
}
