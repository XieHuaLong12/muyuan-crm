'use client';

import { useState } from 'react';
import { Button, Typography } from '@/components/ui/bos';
import { api } from '@/lib/client';
import type { Artwork } from '@/lib/assistant-canvas';
import type { ActionView } from '@/lib/assistant-actions';
import { dayKey, localDate } from '@/lib/time';
import { PreviewCard } from '../action-panel';

type Props={artwork:Artwork;selected:string[];save:()=>Promise<number>;onChanged:()=>void};
type Result={nodeId:string;title:string;preview?:ActionView;error?:string};
const describe=(e:unknown)=>e instanceof Error?e.message:'无法生成预览，请核对计划';

export function PlanPreviews(props:Props) {
  return <SelectedPlans key={[props.artwork.id,...props.selected].join('/')} {...props}/>;
}

function SelectedPlans({artwork:a,selected,save,onChanged}:Props){
  const nodes=a.content.nodes.filter(n=>selected.includes(n.id));
  const [results,setResults]=useState<Result[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function prepare(){
    if(busy)return;
    setBusy(true);setError('');
    try{
      if(nodes.length>100)throw new Error('每批最多 100 个节点，请缩小选择范围。');
      const revision=await save();
      const known=new Set(results.filter(r=>r.preview).map(r=>r.nodeId));
      const next=results.filter(r=>r.preview);
      // 逐节点生成预览，绝不发起确认请求。数据库内的唯一关联保证刷新及旧版本恢复都不会重复创建。
      for(const node of nodes){
        if(known.has(node.id))continue;
        const row:Result={nodeId:node.id,title:node.label};
        try {
          const day=node.plan?.end??dayKey(new Date(),a.timezone);
          const dueDate=localDate(day+'T17:30',a.timezone).toISOString();
          row.preview=await api<ActionView>('assistant/previews','POST',{
            threadId:a.threadId,artifactId:a.id,nodeId:node.id,revision,
            actions:[{tool:'create_task',title:node.label,dueDate,reminderMinutes:30}],
          });
        }catch(e){row.error=describe(e);}
        next.push(row);
        setResults([...next]);
      }
    }catch(e){setError(describe(e));}finally{setBusy(false);}
  }
  return <section className="aa-stack" aria-label="所选节点的任务方案">
    <Typography variant="caption">每个节点单独核对。关联客户的任务交给实际负责人，无客户时由本人执行。建议结束日 17:30 截止，提前 30 分钟提醒，可在预览中调整。</Typography>
    {(!results.length||results.some(r=>r.error)||busy)&&<Button disabled={busy} onClick={prepare} variant="primary">
      {busy?'正在核对 '+results.length+' / '+nodes.length:results.length?'仅重试未生成项':'预览所选 '+nodes.length+' 个节点的任务'}
    </Button>}
    {error&&<p role="alert" className="bos-cost-error">{error}</p>}
    {results.map(r=><div key={r.nodeId} className="aa-stack">
      <strong>{r.title}</strong>
      {r.preview?<PreviewCard previewId={r.preview.id} initial={r.preview} onChanged={onChanged}/>:<p role="alert" className="bos-cost-error">{r.error}</p>}
    </div>)}
  </section>;
}
