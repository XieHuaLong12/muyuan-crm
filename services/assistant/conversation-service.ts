import { createHmac,randomUUID } from 'node:crypto';
import type { AssistantTurn,Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { type Actor, HttpError, scope } from '@/lib/auth';
import { type AssistantCard, type AssistantTurnView, READ_TOOLS } from '@/lib/assistant';
import { kinds } from '@/lib/assistant-canvas';
import { legacyWaRows,visibleLegacyTasks,visibleLegacyFollowUps,visibleDemandFields } from '@/services/wa-legacy-visibility';
import { restrictedWaHistory } from '@/services/wa-metric-visibility';
import { runAi,sceneStates } from '@/services/ai/gateway';
import { assistantFlags,objectId,ownedThread,requireAssistant } from './guard-service';
import { previewActions,undoPreview } from './actions-service';
import { createArtifact, resolveNode } from './artifacts-service';
import { assertCustomers, createSnapshot,readSnapshot,filtersSchema,resultPage,refreshSnapshot,drillSnapshot } from './snapshot-service';
import { businessTool,customerTool,leadCard,needsCustomer,newRefs,readSchemas,workReport,type Dependencies,type QueryContext } from './queries-service';
import { request,planTurn,cardSchema,type TurnRequest,type Step } from './planner-service';

const title=z.string().trim().min(1,'请输入会话标题').max(120);
const newThread=z.object({title:title.default('新对话')}).strict();
const patch=z.object({title:title.optional(),archived:z.literal(true).optional()}).strict().refine(v=>!!v.title||v.archived,'请指定更改');
const page=z.object({cursor:objectId.optional(),take:z.coerce.number().int().min(1).max(100).default(30)}).strict();
const noFields=z.object({}).strict();
const json=(v:unknown)=>JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const unique=(s:string[])=>Array.from(new Set(s));
const missing=()=>new HttpError(404,'记录不可用，请重新选择');
const stateView=(row:AssistantTurn)=>({id:row.id,clientTurnId:row.clientTurnId,status:row.status,progress:row.progress,createdAt:row.createdAt.toISOString()});
async function checkAccess(user:Actor,refs:Dependencies){
  if(refs.admin&&user.role!=='ADMIN')throw missing();
  const ids=unique(refs.customers);
  const keys=unique(refs.snapshots);
  if(keys.length){
    const results=await db.assistantSnapshot.findMany({where:{ownerId:user.id,id:{in:keys},expiresAt:{gt:new Date()}},select:{ids:true}});
    if(results.length!==keys.length)throw missing();
    for(const r of results)ids.push(...r.ids as string[]);
  }
  await assertCustomers(user,unique(ids));
  if(keys.length&&(await restrictedWaHistory(unique(ids))).size){
    for(const id of keys)await readSnapshot(user,id,true);
  }
  // Pre-upgrade cards contain rendered text with no message ids. For these only, withhold
  // the entire turn if any contributing customer now has inaccessible history.
  if((await restrictedWaHistory(refs.wa?.summaries??unique(ids))).size)throw missing();
  for(const source of refs.wa?.messages??[]){
    const selected=unique(source.ids);
    if(selected.length&&await db.whatsAppMessage.count({where:{...await legacyWaRows(source.customerId,user),id:{in:selected}}})!==selected.length)
      throw missing();
  }
  for(const source of refs.wa?.demand??[]){
    const fields=new Set((await visibleDemandFields(source.customerId)).map(f=>f.id));
    if(source.ids.some(id=>!fields.has(id)))throw missing();
  }
  const notes=unique(refs.wa?.followUps??[]);
  if(notes.length&&await db.followUp.count({where:{AND:[await visibleLegacyFollowUps(user),{customer:scope(user),id:{in:notes}}]}})!==notes.length)
    throw missing();
  const tasks=unique(refs.tasks),products=unique(refs.products),orders=unique(refs.orders);
  if(tasks.length&&await db.task.count({where:{...await visibleLegacyTasks(user),id:{in:tasks}}})!==tasks.length)throw missing();
  if(products.length&&await db.product.count({where:{id:{in:products},deletedAt:null}})!==products.length)throw missing();
  if(orders.length&&await db.order.count({where:{id:{in:orders},customer:scope(user)}})!==orders.length)throw missing();
}

async function view(user:Actor,row:AssistantTurn):Promise<AssistantTurnView>{
  try{await checkAccess(user,row.refs as unknown as Dependencies);}
  catch(e){if(!(e instanceof HttpError))throw e;
    return {...stateView(row),question:'',progress:'数据不可用',cards:[{type:'error',title:'来源已失效，请重新查询'}]};}
  const stale=(row.status==='RUNNING'||row.status==='QUEUED')&&+row.updatedAt<Date.now()-300000;
  return {...stateView(row),question:row.question,...(stale?{status:'INTERRUPTED',progress:'处理中断，请核对历史。不会自动重发。'}:{}),cards:row.cards as unknown as AssistantCard[]};
}
export async function createThread(user:Actor,raw:unknown){
  requireAssistant();
  const v=newThread.parse(raw);
  return db.$transaction(tx=>tx.assistantThread.create({data:{ownerId:user.id,title:v.title}}));
}
export async function threadList(user:Actor,raw:unknown){
  requireAssistant();
  const q=page.parse(raw);
  if(q.cursor)await ownedThread(user,q.cursor);
  const rows=await db.assistantThread.findMany({where:{ownerId:user.id,archivedAt:null},orderBy:[{lastActiveAt:'desc'},{id:'desc'}],
    select:{id:true,title:true,lastActiveAt:true},take:q.take+1,...(q.cursor?{cursor:{id:q.cursor},skip:1}:{})});
  return {rows:rows.slice(0,q.take),nextCursor:rows.length>q.take?rows[q.take-1].id:null,flags:assistantFlags()};
}
export async function patchThread(user:Actor,id:string,raw:unknown){
  const current=await ownedThread(user,id),v=patch.parse(raw);
  const edit=await db.$transaction(tx=>tx.assistantThread.updateMany({where:{id:current.id,ownerId:user.id,archivedAt:null},
    data:{title:v.title,...(v.archived?{archivedAt:new Date()}:{})}}));
  if(!edit.count)throw missing();
  return {id};
}
export async function threadView(user:Actor,id:string,raw:unknown){
  const thread=await ownedThread(user,id),q=page.parse(raw);
  if(q.cursor&&!await db.assistantTurn.count({where:{id:q.cursor,threadId:id,ownerId:user.id}}))throw missing();
  const rows=await db.assistantTurn.findMany({where:{ownerId:user.id,threadId:id},orderBy:[{createdAt:'desc'},{id:'desc'}],
    take:q.take+1,...(q.cursor?{cursor:{id:q.cursor},skip:1}:{})});
  const turns:AssistantTurnView[]=[];
  for(const r of rows.slice(0,q.take).reverse())turns.push(await view(user,r));
  return {thread,turns,nextCursor:rows.length>q.take?rows[q.take-1].id:null};
}

async function selection(user:Actor,threadId:string,input:TurnRequest,refs:Dependencies){
  const c=input.context;
  let ids:string[]|undefined;
  if(input.scope==='checked'){
    ids=c?.ids;
    if(!ids?.length)throw new HttpError(400,'未勾选任何客户，请先选择');
  }else if(input.scope==='current'){
    if(!c?.customerId)throw new HttpError(400,'请先选择当前客户');
    ids=[c.customerId];
  }else if(input.scope!=='none'&&input.scope!=='page'&&input.selectionRef){
    const snap=await readSnapshot(user,input.selectionRef);
    if(snap.threadId!==threadId)throw missing();
    refs.snapshots.push(snap.id);
    const set=new Set(snap.rows.map(r=>r.id));
    if(input.memberIds?.some(id=>!set.has(id)))throw missing();
    ids=input.memberIds||[...set];
    if(!input.scope&&c?.customerId&&!set.has(c.customerId))throw new HttpError(409,'请先选择使用上批结果还是当前客户');
  }else if((input.scope==='result'&&!input.node)||input.memberIds){
    throw new HttpError(400,'请重新选择已有的查询结果');
  }else if(!input.scope&&c?.customerId)ids=[c.customerId];
  if(input.node){
    const {artifactId,nodeId,revision}=input.node;
    if(!await db.assistantArtifact.count({where:{ownerId:user.id,threadId,id:artifactId,archivedAt:null}}))throw missing();
    const node=await resolveNode(user,artifactId,nodeId,revision);
    ids=node.customerIds;
    if(node.sourceId)refs.snapshots.push(node.sourceId);
  }
  if(c?.quoteId&&(!c.customerId||!await db.quotation.count({where:{id:c.quoteId,customerId:c.customerId,customer:scope(user)}})))throw missing();
  if(c?.messageId){
    if(!c.customerId||!await db.whatsAppMessage.count({where:{...await legacyWaRows(c.customerId,user),id:c.messageId}}))throw missing();
    refs.wa?.messages.push({customerId:c.customerId,ids:[c.messageId]});
  }
  if(c?.customerId)refs.customers.push(c.customerId);
  if(ids)refs.customers.push(...ids);
  if(c?.taskId)refs.tasks.push(c.taskId);
  if(c?.orderId)refs.orders.push(c.orderId);
  if(c?.productId)refs.products.push(c.productId);
  await checkAccess(user,refs);
  return ids?unique(ids):undefined;
}

export async function acceptTurn(user:Actor,id:string,raw:unknown){
  const input=request.parse(raw),thread=await ownedThread(user,id);
  const secret=process.env.AUTH_SECRET;
  if(!secret)throw new HttpError(503,'助手暂不可用');
  const fingerprint=createHmac('sha256',secret).update(JSON.stringify(input)).digest('hex');
  const identity={ownerId:user.id,threadId:thread.id,clientTurnId:input.clientTurnId};
  const prior=async()=>{
    const row=await db.assistantTurn.findUnique({where:{ownerId_threadId_clientTurnId:identity}});
    if(!row)return null;
    if(row.fingerprint!==fingerprint)throw new HttpError(409,'请求编号已绑定其他内容');
    return {turn:stateView(row),accepted:false};
  };
  const existing=await prior();if(existing)return existing;
  const refs=newRefs();
  await selection(user,id,input,refs);
  try{
    const row=await db.$transaction(async tx=>{
      const changed=await tx.assistantThread.updateMany({where:{id,ownerId:user.id,archivedAt:null},data:{lastActiveAt:new Date()}});
      if(!changed.count)throw missing();
      if(await tx.assistantTurn.count({where:{threadId:id,status:{in:['QUEUED','RUNNING']},updatedAt:{gte:new Date(Date.now()-300000)}}}))throw new HttpError(409,'上一条仍在处理，请稍候');
      return tx.assistantTurn.create({data:{...identity,operationId:randomUUID(),fingerprint,question:input.text,status:'QUEUED',progress:'已受理',refs:json(refs),cards:[]}});
    });
    return {turn:stateView(row),accepted:true};
  }catch(e){const replay=await prior();if(replay)return replay;throw e;}
}

const suggestion=z.object({suggestion:z.string().trim().min(1).max(500)}).strict();
async function summarize(ctx:QueryContext,scene:'assistant_report'|'assistant_analyze',facts:object){
  if(!(await sceneStates())[scene])return;
  const answer=await runAi({scene,actorId:ctx.user.id,operationId:ctx.operationId,step:scene,context:facts,
    systemPrompt:'只根据匿名汇总给出一条可供核对的下一步工作建议，不重复数字，不推断客户或承诺价格。只返回 JSON {"suggestion":"中文建议"}。',parse:v=>suggestion.parse(v)});
  return {type:'answer' as const,title:'下一步建议',source:'AI 建议 · '+answer.meta.model,text:answer.data.suggestion};
}
export async function processTurn(user:Actor,id:string,raw:unknown,now=new Date()){
  const input=request.parse(raw);
  const claim=await db.$transaction(tx=>tx.assistantTurn.updateMany({where:{id:objectId.parse(id),ownerId:user.id,status:'QUEUED'},data:{status:'RUNNING',progress:'正在解析请求'}}));
  if(!claim.count)return;
  const turn=await db.assistantTurn.findUniqueOrThrow({where:{id}});
  const {threadId,operationId}=turn;
  const cards:AssistantCard[]=[],refs=newRefs();
  async function save(progress:string,status='RUNNING'){
    const changed=await db.$transaction(tx=>tx.assistantTurn.updateMany({where:{id,ownerId:user.id,status:'RUNNING'},
      data:{status,progress,cards:json(z.array(cardSchema).parse(cards)),refs:json(refs)}}));
    if(!changed.count)throw new HttpError(409,'生成已停止');
  }
  try{
    if(!process.env.AUTH_SECRET||turn.fingerprint!==createHmac('sha256',process.env.AUTH_SECRET).update(JSON.stringify(input)).digest('hex'))throw missing();
    await ownedThread(user,threadId);
    const live=await db.user.findFirst({where:{id:user.id,isActive:true,role:user.role},select:{id:true}});
    if(!live)throw missing();
    const {timezone}=await db.setting.findUniqueOrThrow({where:{id:'system'},select:{timezone:true}});
    const ctx:QueryContext={user,timezone,now,refs,operationId,quoteId:input.context?.quoteId,orderId:input.context?.orderId,productId:input.context?.productId};
    let ids=await selection(user,threadId,input,refs);
    let snap=refs.snapshots.length?await readSnapshot(user,refs.snapshots[0]):undefined;
    if(input.scope==='page'){
      if(input.context?.page!=='customers')throw new HttpError(400,'请从客户清单选择当前筛选范围');
      snap=await createSnapshot(user,threadId,{filters:{},pageFilters:input.context.filters||{}},now);
      ids=snap.rows.map(r=>r.id);refs.snapshots.push(snap.id);
    }
    if(input.text.match(/勾选|已选中/)&&!input.context?.ids?.length&&!input.memberIds?.length)throw new HttpError(400,'当前没有勾选客户');
    const ordinal=input.text.match(/第\s*(\d+)\s*(?:个|位)/);
    if(ordinal){
      const chosen=ids?.[Number(ordinal[1])-1];if(!chosen)throw new HttpError(400,'该序号不在当前选择内');ids=[chosen];
    }
    if(!input.shortcut&&/^(请|帮我)?撤销(刚才|刚刚|上次|本次)?(新增|添加|加上)?的?标签([，, ]*保留任务|[，, ]*任务保留)?[。！]?$/.test(input.text)){
      const last=await db.assistantAction.findFirst({where:{ownerId:user.id,role:user.role,threadId,inverseOf:null,status:{in:['SUCCEEDED','PARTIAL']},
        items:{some:{tool:'add_customer_tags',status:'SUCCEEDED'}}},orderBy:[{createdAt:'desc'},{id:'desc'}],select:{id:true}});
      if(!last)throw new HttpError(404,'当前会话没有可撤销的新增标签');
      const preview=await undoPreview(user,last.id,{tool:'add_customer_tags'});
      cards.push({type:'preview',title:'仅撤销新增标签',id:preview.id,source:'原标签、工作日志和任务不变'});
      return await save('等待确认','DONE');
    }
    const {steps,source}=await planTurn(ctx,input);
    const proposed:Extract<Step,{kind:'propose'}>[]=[];
    const suggested=steps.some(s=>'tool' in s&&s.tool==='generate_reply')?0:1;
    let extra=suggested;
    const bind=(s:Awaited<ReturnType<typeof readSnapshot>>)=>{
      snap=s;ids=s.rows.map(r=>r.id);refs.snapshots.push(s.id);
      cards.push({type:'result',title:'找到 '+ids.length+' 位客户',source:'客户清单 · '+source,id:s.id});
    };
    const selectName=async(name?:string)=>{
      if(!name)return true;
      if(ids&&!ids.length)throw new HttpError(400,'当前选择为空，请重新选择');
      const result=await createSnapshot(user,threadId,{filters:{q:name},ids},now);
      const exact=result.rows.filter(r=>r.name.toLowerCase()===name.toLowerCase());
      if(exact.length===1&&(!ids||ids.includes(exact[0].id))){ids=[exact[0].id];refs.customers.push(...ids);return true;}
      if(ids?.length===1&&exact.some(v=>v.id===ids![0]))return true;
      bind(result);cards.push({type:'answer',title:'请点选准确的客户，再重新提出操作。'});return false;
    };
    const hasWrite=steps.some(v=>v.kind==='propose');
    if(steps.some(v=>'text' in v)&&hasWrite)throw new HttpError(400,'请先明确意图，再单独请求修改');
    // 同一批预览使用同一个目标。允许先筛选再提案，提案后不接受第二次定位。
    const firstProposal=steps.findIndex(s=>s.kind==='propose');
    const targetNames=unique(steps.flatMap(v=>('tool' in v||v.kind==='propose')&&v.name?[v.name]:[]));
    if(hasWrite&&(targetNames.length>1||targetNames.some(name=>!input.text.toLowerCase().includes(name.toLowerCase()))||
      steps.slice(firstProposal+1).some(s=>'tool' in s&&(s.name||!['generate_daily_report','generate_weekly_report'].includes(s.tool))||s.kind==='propose'&&s.name&&s.name!==(steps[firstProposal] as Extract<Step,{kind:'propose'}>).name))){
      throw new HttpError(400,'请先完成查询并点选客户，再对同一范围生成修改预览');
    }
    for(const step of steps){
      if('text' in step){cards.push({type:'answer',title:step.kind==='clarify'?'需要确认':'助手建议',source,text:step.text});break;}
      await save(step.kind==='propose'?'正在核对修改范围':'正在处理 · '+READ_TOOLS[step.tool]);
      if(!await selectName(step.name))return save('等待选择','DONE');
      if(step.kind==='propose'){
        if(step.action.tool==='add_work_log'&&snap&&/今天的分析|本次分析|这批.*分析/.test(input.text)){
          const groups=new Map<string,number>();
          for(const row of snap.rows)for(const v of row.objections)groups.set(v,(groups.get(v)||0)+1);
          step.action.content='已分析 '+snap.rows.length+' 位客户，未发报价 '+snap.rows.filter(r=>!r.sentQuote).length+
            ' 位。异议可重叠，'+[...groups].map(([k,v])=>k+' '+v+' 位').join('、')+'。';
        }
        proposed.push(step);continue;
      }
      const {tool,args}=step;
      if(tool==='search_customers'){
        const restricted=!!(input.memberIds||input.node||input.scope==='checked'||input.scope==='page'||input.scope==='current'||input.selectionRef&&(hasWrite||/这批|这一批|其中|上次|排除|继续筛选/.test(input.text)));
        if(restricted&&!ids?.length)throw new HttpError(400,'选择为空，请重新选择');
        bind(await createSnapshot(user,threadId,{filters:args,...(restricted?{ids}:{})},now));
      }else if(needsCustomer.has(tool)){
        if(!await selectName(typeof args.name==='string'?args.name:undefined))return save('等待选择','DONE');
        if(ids?.length!==1)throw new HttpError(400,'请先在客户清单中点选一位客户');
        cards.push(await customerTool(ctx,tool,args,ids[0]));
      }else if(tool==='analyze_leads'||tool==='analyze_objections'||tool==='analyze_sales_funnel'){
        const q=readSchemas.analyze_leads.parse(args);
        const filters=filtersSchema.parse({...snap?.query.filters,...q.filters});
        if(!snap&&!ids&&!Object.keys(filters).length)filters.window='last_7_calendar_days';
        if(!snap||q.filters&&Object.keys(q.filters).length||ids?.length!==snap.rows.length){
          if(ids&&!ids.length)throw new HttpError(400,'当前结果为空');
          bind(await createSnapshot(user,threadId,{filters,ids},now));
        }
        if(!snap)throw missing();
        let previous;
        if(q.compare){
          if(!filters.from&&(!filters.window||filters.window==='all'))throw new HttpError(400,'请先指定询盘日期区间再与上期比较');
          if(snap.query.ids||snap.query.pageFilters||input.scope==='checked'||input.scope==='current'||input.node||input.memberIds)
            throw new HttpError(400,'固定名单无法代表上期客户，请改用独立的日期和业务筛选条件对比');
          const prior=await createSnapshot(user,threadId,{filters,previous:true},now);
          refs.snapshots.push(prior.id);previous=prior.rows;
        }
        const result=leadCard(snap.rows,tool,q.dimension,previous);result.id=snap.id;cards.push(result);
        if(extra&&!input.shortcut&&source.startsWith('AI')){
          extra--;const note=await summarize(ctx,'assistant_analyze',{customers:snap.rows.length,qualified:snap.rows.filter(r=>r.qualified).length,quoted:snap.rows.filter(r=>r.sentQuote).length});
          if(note)cards.push(note);
        }
      }else if(tool==='create_canvas'||tool==='generate_daily_report'||tool==='generate_weekly_report'){
        requireAssistant('canvas');
        const report=tool==='create_canvas'?null:await workReport(ctx,tool==='generate_weekly_report');
        const spec=report?{kind:'document' as const,title:report.title}:readSchemas.create_canvas.parse(args);
        if(!report&&ids?.length&&(!snap||ids.length!==snap.rows.length)){snap=await createSnapshot(user,threadId,{filters:{},ids},now);refs.snapshots.push(snap.id);}
        let sourceId=snap?.id;
        const text=report?[report.text,...(snap?['本次分析 · '+snap.rows.length+' 位客户，其中 '+snap.rows.filter(r=>!!r.evidence).length+' 位有异议证据，'+snap.rows.filter(r=>!r.sentQuote).length+' 位未发报价。']:[])].join('\n'):undefined;
        if(report&&report.ids.length){
          const union=unique([...report.ids,...(snap?.rows.map(r=>r.id)||[])]);
          if(!snap||union.length!==snap.rows.length){
            const merged=await createSnapshot(user,threadId,{filters:{},ids:union},now);
            sourceId=merged.id;refs.snapshots.push(sourceId);
          }
        }
        const a=await createArtifact(user,{kind:spec.kind,title:spec.title||kinds[spec.kind],threadId,sourceId,text});
        cards.push({type:'artifact',title:a.title,id:a.id,text,source:report?'本人任务、日志、跟进与已发报价':'私人作品 · '+kinds[a.kind as keyof typeof kinds]});
        if(report&&extra&&!input.shortcut&&source.startsWith('AI')){
          extra--;const note=await summarize(ctx,'assistant_report',report.counts);if(note)cards.push(note);
        }
      }else cards.push(await businessTool(ctx,tool,args));
    }
    if(proposed.length){
      await save('正在生成逐行差异');
      let node=input.node;
      const named=new Set(proposed.flatMap(p=>p.name?[p.name]:[]));
      const branches=new Set(proposed.flatMap(p=>p.branch?[p.branch]:[]));
      if(named.size>1||branches.size>1)throw new HttpError(400,'请分别核对不同的操作目标');
      if(branches.size&&!node){
        const needle=[...branches][0].replace(/分支$/,'');
        if(!snap||!needle||!input.text.includes(needle))throw new HttpError(400,'请从导图点选目标分支');
        const map=await db.assistantArtifact.findFirst({where:{threadId,ownerId:user.id,kind:'mindmap',archivedAt:null},orderBy:{updatedAt:'desc'},select:{id:true}});
        if(!map)throw new HttpError(400,'请先生成导图并选择分支');
        const {getArtifact}=await import('./artifacts-service');
        const art=await getArtifact(user,map.id);
        const matches=art.content.nodes.filter(n=>n.label.includes(needle));
        if(art.sourceId!==snap.id||matches.length!==1)throw new HttpError(400,'请在当前导图中点选一个分支');
        node={artifactId:art.id,nodeId:matches[0].id,revision:art.revision};
        const members=(await resolveNode(user,node.artifactId,node.nodeId,node.revision)).customerIds;
        ids=ids?ids.filter(id=>members.includes(id)):members;
        if(!ids.length)throw new HttpError(400,'所选客户与分支没有交集');
      }
      if(/分支/.test(input.text)&&!node)throw new HttpError(400,'请从画布点选分支');
      const general=proposed.every(v=>['add_work_log','save_review_draft','update_task'].includes(v.action.tool));
      if(!general&&!ids?.length&&!node&&!(proposed.every(v=>v.action.tool==='create_task')&&!snap))
        throw new HttpError(400,'请先选择需要修改的客户');
      if(!general&&(ids?.length??0)>100)throw new HttpError(400,'命中 '+ids!.length+' 位客户，请每次选择至多 100 位确认');
      if(!general&&ids&&ids.length>1&&!node&&!/全部|这批|这些|逐一|每位|每个|批量|已选|勾选/.test(input.text))
        throw new HttpError(400,'当前有多位客户。请点选一位，或明确批量范围');
      const selectionRef=!general&&ids?.length?snap?.id:undefined;
      const action=await previewActions(user,{threadId,turnId:id,actions:proposed.map(v=>v.action),
        selectionRef,customerIds:ids?.length&&(!general||ids.length===1)?ids:undefined,...(!general?node:{})});
      cards.push({type:'preview',title:'修改预览',id:action.id,source:'等待本人确认'});
    }
    await checkAccess(user,refs);
    await save(proposed.length?'等待确认':'处理完成','DONE');
  }catch(error){
    const safe=error instanceof HttpError&&error.status<500?error.message:error instanceof z.ZodError?'参数或模型结果不符合要求，请调整输入':error instanceof HttpError?error.message:'处理未完成，请核对原记录后重试';
    cards.push({type:'error',title:'未完成',text:safe});
    await save('未完成','FAILED').catch(()=>undefined);
  }
}

export async function getTurn(user:Actor,id:string,cancel=false){
  requireAssistant();
  const where={id:objectId.parse(id),ownerId:user.id,thread:{ownerId:user.id,archivedAt:null}};
  if(cancel)await db.$transaction(tx=>tx.assistantTurn.updateMany({where:{...where,status:{in:['QUEUED','RUNNING']}},data:{status:'CANCELLED',progress:'已停止后续步骤，已产生的费用和已保存内容保留'}}));
  const row=await db.assistantTurn.findFirst({where});if(!row)throw missing();
  return view(user,row);
}

const pathSchema=z.object({path:z.array(objectId).max(2).optional()}).strict();
export async function dispatch(user:Actor,area:'threads'|'turns'|'results',params:unknown,method:'GET'|'POST'|'PATCH',body:unknown,query:unknown,
  schedule?:(run:()=>Promise<void>)=>void){
  requireAssistant();
  const [id,operation]=pathSchema.parse(params).path||[];
  if(method!=='GET')noFields.parse(query);
  if(area==='turns'&&!id&&method==='POST'){
    // A report question is never passed to the general planner or its action tools.
    const { answerReport }=await import('../report-ai-questions');
    return answerReport(user,body);
  }
  if(area==='threads'){
    if(!id&&method==='GET')return threadList(user,query);
    if(!id&&method==='POST')return createThread(user,body);
    if(id&&!operation&&method==='GET')return threadView(user,id,query);
    if(id&&!operation&&method==='PATCH')return patchThread(user,id,body);
    if(id&&operation==='turns'&&method==='POST'){
      const result=await acceptTurn(user,id,body);
      if(result.accepted){
        const run=async()=>{await processTurn(user,result.turn.id,body);};
        if(schedule)schedule(run);else await run();
      }
      return result.turn;
    }
  }
  if(area==='results'&&id&&!operation&&method==='GET')return resultPage(user,id,query);
  noFields.parse(query);
  if(area==='results'&&id&&operation==='drill'&&method==='POST')return drillSnapshot(user,id,body);
  noFields.parse(body);
  if(area==='results'&&id&&operation==='refresh'&&method==='POST')return refreshSnapshot(user,id);
  if(area==='turns'&&id&&(!operation&&method==='GET'||operation==='cancel'&&method==='POST'))return getTurn(user,id,!!operation);
  throw missing();
}
