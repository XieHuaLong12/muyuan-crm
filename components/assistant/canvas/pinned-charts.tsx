'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button, Card, Typography } from '@/components/ui/bos';
import { api, dateTimeText } from '@/lib/client';
import type { Artwork, Summary } from '@/lib/assistant-canvas';
import { drawChart } from '@/lib/canvas-drawing';
import { Marks } from './content-editor';
import './canvas.css';

function Pinned({id}:{id:string}) {
  const [art,set]=useState<Artwork>();
  const [error,setError]=useState('');
  const [working,busy]=useState(false);
  useEffect(()=>{
    let done=false;
    api<Artwork>('assistant/artifacts/'+id).then(v=>{if(!done)set(v);}).catch(()=>{if(!done)setError('图表来源已变化');});
    return ()=>{done=true;};
  },[id]);
  if(!art?.pinned)return error?<Card>{error}</Card>:null;
  const scene=drawChart(art);
  const refresh=async()=>{
    busy(true);setError('');
    try{
      await api('assistant/artifacts/'+id+'/refresh','POST',{baseRevision:art.revision});
      set(await api<Artwork>('assistant/artifacts/'+id));
    }catch(e){set(undefined);setError(e instanceof Error?e.message:'图表刷新失败');}
    finally{busy(false);}
  };
  return <Card>
    <Link href={'/assistant?thread='+art.threadId+'&artifact='+id}><Typography as="h3">{art.title} ↗</Typography></Link>
    <svg role="img" aria-label={art.title} viewBox={`0 0 ${scene.w} ${scene.h}`}><Marks scene={scene}/></svg>
    <Typography variant="caption">快照 · {dateTimeText(art.asOf,art.timezone)} <Button onClick={()=>void refresh()} disabled={working}>刷新数据</Button></Typography>
  </Card>;
}
export function PinnedCharts({empty}:{empty?:string}={}){
  const [feedback,show]=useState("正在读取收藏…");
  const [list,setList]=useState<Summary[]>([]);
  useEffect(()=>{
    let current=true;
    api<{items:Summary[]}>('assistant/views').then(r=>{if(current){setList(r.items);show(empty??"");}}).catch(()=>{if(current){setList([]);show("收藏暂不可用，请稍后重试");}});
    return ()=>{current=false;};
  },[empty]);
  return list.length?<div className="aw-pinned"><Typography as="h2" variant="heading">我的 AI 图表</Typography>{list.map(a=><Pinned id={a.id} key={a.id}/>)}</div>:empty?<p>{feedback}</p>:null;
}
