import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { runAi } from '../services/ai/gateway';
import { published,routesOf } from '../services/ai/config';
import { requestBody } from '../services/ai/transport';
import { HttpError } from '../lib/auth';

async function main(){
  const cfg=await published();
  if(!cfg?.managed)throw new Error('测试需要已发布场景');
  const open=routesOf(cfg).scenes.find(s=>s.scene==='reply_draft')!;
  const deep=routesOf(cfg).scenes.find(s=>s.scene==='demand_extract')!;
  if(process.argv[2]==='read'){
    console.log([open.model,open.effort,deep.model,deep.effort,cfg.version].join('/'));
    return;
  }
  if(process.argv[2]==='held'){
    const rows=await db.aiUsageLog.findMany({where:{provider:'openai',settlement:'REVIEW'},select:{reservedUnits:true,periodId:true,createdAt:true}});
    if(!rows.length||rows.some(r=>r.periodId!==rows[0].periodId))throw Error('在途记录未恢复');
    const budget=await db.aiBudgetPeriod.findUniqueOrThrow({where:{id:rows[0].periodId}});
    if(!budget.heldUnits.gt(0)||!budget.heldUnits.equals(rows.reduce((total,r)=>total.plus(r.reservedUnits),budget.heldUnits.minus(budget.heldUnits))))
      throw Error('账期预占不匹配');
    const start=Date.parse(process.argv[3]);
    console.log(String(rows.filter(r=>r.createdAt.getTime()>=start).length));return;
  }
  const prompt='return json';
  const n=12400-4096-Buffer.byteLength(JSON.stringify(requestBody(open,prompt,JSON.stringify({text:''}))));
  if(n<1)throw new Error('请求长度超出测试边界');
  globalThis.fetch=async()=>{
    await new Promise(r=>setTimeout(r,900));
    return Response.json({model:open.model,status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"ok":true}'}]}],
      usage:{input_tokens:10000,input_tokens_details:{cached_tokens:0,cache_write_tokens:0},output_tokens:1000}});
  };
  await runAi({scene:'reply_draft',actorId:'test-worker',operationId:randomUUID(),systemPrompt:prompt,context:{text:'x'.repeat(n)},parse:v=>v});
  console.log('OK');
}
main().catch(e=>{if(e instanceof HttpError&&e.status===409)console.log('BLOCKED');else process.exitCode=1;}).finally(()=>db.$disconnect());
