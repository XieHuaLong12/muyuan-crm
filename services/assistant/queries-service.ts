import { z } from 'zod';
import { formatInTimeZone } from 'date-fns-tz';
import { type Actor, HttpError, requireAdmin, scope } from '@/lib/auth';
import { db } from '@/lib/db';
import { dayKey,localDate,periodRange } from '@/lib/time';
import { followTypes,purchases,stages } from '@/lib/constants';
import { type AssistantCard, type AssistantLink, type SnapshotRow } from '@/lib/assistant';
import { taskLabels,priorityLabels } from '@/lib/assistant-actions';
import { overdueTasks,sentQuotesIn,staleQuotes } from '@/lib/metrics';
import { currentCustomers } from '@/lib/customer-group';
import { legacyWaRows,visibleLegacyTasks,visibleLegacyFollowUps,visibleDemandFields } from '@/services/wa-legacy-visibility';
import { restrictedWaHistory } from '@/services/wa-metric-visibility';
import { accessible,duplicates } from '@/services/customer-service';
import { generateWhatsAppReply } from '@/services/whatsapp-ai-service';
import { finalIntelligence } from '@/services/customer-intelligence-service';
import { orderDetail,orderList } from '@/services/order-service';
import { productDetail,productList } from '@/services/product-service';
import { adsAnalytics,analyticsQuery } from '@/services/identity-analytics-service';
import { dashboardQuery,scopedTouchResults } from '@/services/outreach-analytics-service';
import { filtersSchema,shiftDay } from './snapshot-service';
import { objectId } from './guard-service';

const page=z.coerce.number().int().min(1).max(400).default(1);
const paged=z.object({page}).strict(), empty=z.object({}).strict();
const keyword=z.string().trim().max(100).optional();
const byName=z.object({name:keyword}).strict();
const analysis=z.object({compare:z.boolean().optional(),dimension:z.enum(['country','city','owner','product','source','stage','purchaseType']).optional(),filters:filtersSchema.optional()}).strict();
const period=paged.extend({name:keyword,from:z.string().date().optional(),to:z.string().date().optional()});
export const readSchemas={
  search_customers:filtersSchema, get_customer_detail:byName,find_duplicate_customers:byName,
  get_chat_history:period,generate_reply:byName,summarize_conversation:byName,get_followup_history:period,
  find_overdue_customers:paged,list_tasks:paged.extend({view:z.enum(['all','today','tomorrow','overdue','done']).default('all'),
    priority:z.enum(['HIGH','MEDIUM','LOW']).optional(), source:z.string().trim().max(40).optional()}),
  analyze_leads:analysis,analyze_sales_funnel:analysis,analyze_objections:analysis,
  analyze_ads:analyticsQuery.strict(),analyze_outreach:dashboardQuery.extend({country:keyword}).strict(),
  search_products:paged.extend({q:keyword}),get_order_status:paged.extend({q:keyword}),
  generate_daily_report:empty,generate_weekly_report:empty,
  create_canvas:z.object({kind:z.enum(['mindmap','chart','flow','document','slides','table','timeline']),title:z.string().trim().min(1).max(100).optional()}).strict()
};
export type ReadName=keyof typeof readSchemas;
export const needsCustomer = new Set<ReadName>(['get_customer_detail','find_duplicate_customers','get_chat_history','get_followup_history','generate_reply','summarize_conversation']);
export type WaEvidence={messages:{customerId:string;ids:string[]}[];summaries:string[];followUps:string[];demand:{customerId:string;ids:string[]}[]};
export type Dependencies={wa?:WaEvidence;customers:string[];tasks:string[];products:string[];snapshots:string[];orders:string[];admin:boolean};
export const newRefs=():Dependencies=>({wa:{messages:[],summaries:[],followUps:[],demand:[]},customers:[],tasks:[],products:[],snapshots:[],orders:[],admin:false});
export type QueryContext={user:Actor;now:Date;timezone:string;refs:Dependencies;operationId:string;productId?:string;orderId?:string;quoteId?:string};
const list=(title:string,source:string,items:AssistantLink[],text?:string):AssistantCard=>({type:'list',title,source,items,text:text||(!items.length?'没有符合条件的记录':undefined)});
const customerLink=(id:string,name:string,detail:string):AssistantLink=>({label:name,detail,customerId:id,href:'/customers/'+encodeURIComponent(id)});
const dateText=(v:Date|string|null,tz:string)=>v?formatInTimeZone(v,tz,'yyyy-MM-dd HH:mm'):'—';
const pct=(n:number,d:number)=>d?Number((100*n/d).toFixed(1))+'%':'—';
const lookup=(dict:Record<string,string>,key:string)=>dict[key]||key||'—';

export async function customerTool(ctx:QueryContext,tool:ReadName,args:unknown,id:string):Promise<AssistantCard>{
  const {user,refs,timezone:tz}=ctx;
  readSchemas[tool].parse(args);
  const c=await accessible(objectId.parse(id),user);
  refs.customers.push(id);
  if(tool==='find_duplicate_customers'){
    const matches=await duplicates(c,c.id);
    const found=await db.customer.findMany({where:{...scope(user),id:{in:matches.map(m=>m.id)}},select:{id:true,name:true,city:true}});
    refs.customers.push(...found.map(v=>v.id));
    return list('可能重复的客户','规范化电话、邮箱和历史联系方式',found.map(v=>customerLink(v.id,v.name,v.city+' · 联系方式匹配')),'可到客户页核对，助手不会合并记录。');
  }
  if(tool==='generate_reply'){
    const reply=await generateWhatsAppReply(id,user,undefined,ctx.operationId,true,undefined,
      ids=>refs.wa?.messages.push({customerId:id,ids}));
    const meta={model:reply.model};
    return {type:'draft',customerId:id,basedOnMessageId:reply.basedOnMessageId,title:c.name+' · '+(c.language||'客户语言')+'回复草稿',
      text:reply.reply,source:'AI 建议 · '+(meta?.model||'智能回复'),items:[
      {label:reply.replyZh,detail:reply.warnings.join('；')||reply.nextStep},
      ...(reply.quoteHref?[{label:'核对报价草稿',href:reply.quoteHref}]:[])]};
  }
  if(tool==='get_chat_history'||tool==='get_followup_history'){
    const q=period.parse(args),skip=(q.page-1)*25;
    const range={...(q.from?{gte:localDate(q.from+'T00:00',tz)}:{}),lt:q.to?localDate(shiftDay(q.to,1)+'T00:00',tz):new Date(+ctx.now+1)};
    if(tool==='get_chat_history'){
      const items=await db.whatsAppMessage.findMany({where:{...await legacyWaRows(id,user),sentAt:range},orderBy:[{sentAt:'desc'},{id:'desc'}],take:25,skip,
        select:{id:true,direction:true,source:true,messageType:true,content:true,status:true,sentAt:true}});
      refs.wa?.messages.push({customerId:id,ids:items.map(m=>m.id)});
      return list(c.name+' · 消息记录','WhatsApp · '+tz+' · 第 '+q.page+' 页',items.map(m=>({label:(m.direction==='INBOUND'?'客户':'我方')+' · '+(m.status||'状态未知')+' · '+m.source,
        detail:dateText(m.sentAt,tz)+' '+(m.content||m.messageType).slice(0,1200),href:'/messages?customer='+id})));
    }
    const history=await db.followUp.findMany({where:{...await visibleLegacyFollowUps(user),customerId:id,customer:scope(user),followUpAt:range},orderBy:[{followUpAt:'desc'},{id:'desc'}],take:25,skip});
    refs.wa?.followUps.push(...history.map(f=>f.id));
    const restricted=(await restrictedWaHistory([id])).size>0;
    return list(c.name+' · 真实跟进','跟进记录 · '+tz+' · 第 '+q.page+' 页',history.map(v=>customerLink(id,dateText(v.followUpAt,tz)+' · '+lookup(followTypes,v.type),v.content)),
      (restricted?'':'最近客户消息 '+dateText(c.lastInboundAt,tz)+' · ')+'下次安排 '+dateText(c.nextFollowUpAt,tz));
  }
  if(tool==='summarize_conversation'){
    if(!(await restrictedWaHistory([id])).size){
      const intel=await db.customerIntelligence.findUnique({where:{customerId:id}});
      const summary=intel?.aiAnalysis?finalIntelligence(intel.aiAnalysis,intel.humanOverrides).summary:intel?.summary||c.aiSummary;
      if(summary){
        refs.wa?.summaries.push(id);
        return {type:'answer',title:c.name+' · 会话摘要',text:summary,source:'已保存分析 · '+dateText(intel?.analyzedAt||c.aiLastAnalyzedAt,tz)};
      }
    }
    const messages=await db.whatsAppMessage.findMany({where:{...await legacyWaRows(id,user),status:{notIn:['FAILED','PENDING', 'UNKNOWN', 'ENQUEUED']}},select:{id:true,sentAt:true,content:true,direction:true},orderBy:{sentAt:'desc'},take:5});
    refs.wa?.messages.push({customerId:id,ids:messages.map(m=>m.id)});
    return list('尚无已保存摘要','最近对话摘录 · 未推进分析游标',messages.map(m=>({label:(m.direction==='INBOUND'?'客户':'我方')+' · '+dateText(m.sentAt,tz),detail:m.content.slice(0,400)})));
  }
  const [quotes,follow,demands,orders]=await Promise.all([
    db.quotation.findMany({where:{customerId:id,id:ctx.quoteId},orderBy:{createdAt:'desc'},select:{id:true,quoteNumber:true,status:true,sentAt:true},take:5}),
    db.followUp.findFirst({where:{...await visibleLegacyFollowUps(user),customerId:id,customer:scope(user)},orderBy:{followUpAt:'desc'},select:{id:true,content:true}}),
    visibleDemandFields(id),
    db.order.findMany({where:{customerId:id},take:5,select:{id:true,orderNo:true,status:true}})]);
  if(follow)refs.wa?.followUps.push(follow.id);
  refs.wa?.demand.push({customerId:id,ids:demands.map(f=>f.id)});
  refs.orders.push(...orders.map(v=>v.id));
  return list(c.name,'客户档案 · '+dateText(c.updatedAt,tz),[
    customerLink(c.id,'查看客户', [c.companyName,c.country,c.city,lookup(stages,c.stage),lookup(purchases,c.purchaseType),'采购数量 '+(c.quantity??'—')].filter(Boolean).join(' · ')),
    {label:'产品与需求',detail:[c.productInterest,c.productModel,...demands.map(v=>v.field+' '+v.value)].filter(Boolean).join(' · ')||'—'},
    {label:'最近跟进',detail:follow?.content||'—'},...quotes.map(q=>({label:q.quoteNumber,href:'/products/quotes/'+q.id,detail:q.status==='SENT'&&q.sentAt?'发送于 '+dateText(q.sentAt,tz):q.status==='DRAFT'?'草稿 · 尚未发出':'无发送依据'})),
    ...orders.map(o=>({label:o.orderNo,detail:o.status,href:'/orders/detail/'+o.id}))]);
}

export function leadCard(rows:SnapshotRow[],tool:ReadName,dimension?:keyof SnapshotRow,previous?:SnapshotRow[]):AssistantCard{
  const metrics:{label:string;value:string;filter?:string}[]=[];
  function add(label:string,filter:string,p:(c:SnapshotRow)=>boolean){
    const n=rows.filter(p).length;
    metrics.push({label,value:n+' 人 · '+pct(n,rows.length)+(previous?'（上期 '+previous.filter(p).length+' 人）':''),filter});
  }
  if(tool!=='analyze_objections'){
    add('询盘队列','all',()=>true);add('有效','qualified',r=>r.qualified);
    if(tool==='analyze_sales_funnel'){
      add('曾回复','replied',r=>r.replied);add('曾发送报价','sentQuote',r=>r.sentQuote);add('有成交','won',r=>r.won);
    }else{
      add('批发商','wholesale',r=>r.purchaseType==='WHOLESALE');add('未发报价','unsent',r=>!r.sentQuote);add('高意向','highIntent',r=>r.highIntent);
      metrics.push({label:'表单留资',value:rows.reduce((a,c)=>a+c.forms,0)+' 条'});
    }
  }
  const groups=new Map<string,number>();
  for(const row of rows){
    const keys=dimension?[String(row[dimension]||'待核实')]:tool==='analyze_sales_funnel'?[row.stage]:row.objections;
    for(const key of keys)groups.set(key,(groups.get(key)||0)+1);
  }
  const field=dimension||(tool==='analyze_sales_funnel'?'stage':'objections');
  for(const [key,n] of groups) metrics.push({label:field==='stage'?lookup(stages,key):field==='purchaseType'?lookup(purchases,key):key,value:n+' 人',filter:field+'='+key});
  return {type:'metrics',title:tool==='analyze_sales_funnel'?'销售漏斗与当前阶段':tool==='analyze_objections'?'异议分布':'客资分析',metrics,
    source:'CRM · 询盘日期归属 · 分母 '+rows.length+' 位客户',text:field==='objections'?'异议可重叠，缺少证据列为待核实。异议不代表已流失。':'按客户去重，历史到达与当前分布分列。'};
}

export async function businessTool(ctx:QueryContext,tool:ReadName,args:unknown):Promise<AssistantCard>{
  const {user,refs,now,timezone:tz}=ctx;
  if(tool==='analyze_ads'){
    requireAdmin(user);refs.admin=true;
    const result=await adsAnalytics(analyticsQuery.strict().parse(args),user);
    const {current,window}=result;
    return list('广告表现 · '+current.total+' 组',window.from+' 至 '+window.to+' · '+window.timezone+' · 同步 '+dateText(result.lastAdsSync?.finishedAt||null,tz),
      current.rows.map(r=>({label:r.name+' · '+(r.currency||'币种未知'),href:'/analytics/ads?'+new URLSearchParams(Object.entries(result.query).map(([k,v])=>[k,String(v)])).toString(),
        detail:'花费 '+(r.spend??'—')+' · CPL '+(r.cpl??'—')+' · 归因成交 '+r.attributedOrders+' · 未归因 '+r.unattributedOrders+' · ROAS '+(r.roas??'—')+(r.currencyMismatch?' · 币种不符':r.missingSpend?' · 缺少花费':'')})),
      current.spendStatus==='AVAILABLE'?result.definitions.roas:'无可用花费或无法分摊 · '+current.spendStatus);
  }
  if(tool==='analyze_outreach'){
    const result=await scopedTouchResults(user,args,now),total=result.overall;
    refs.customers.push(...result.customerIds);
    return list((result.position.startsWith('T')?'破冰':'唤醒')+' · '+result.position,'话术效果 · '+(result.since?dateText(result.since,tz):'全部日期')+' 至 '+dateText(now,tz),
      result.groups.map(g=>({label:g.key,detail:'触达 '+g.sent+' · 可观察 '+g.matured+' · 回复 '+pct(g.replied,g.matured)+' · 有效 '+pct(g.effective,g.matured)+' · 后续报价 '+g.quoted+' · 成交 '+g.won})),
      '24 小时有效回复 '+total.effective+' / '+total.matured+'（'+pct(total.effective,total.matured)+'），未满观察期且未回复 '+(total.sent-total.matured)+' 条。仅显示相关性。');
  }
  if(tool==='search_products'){
    const q=readSchemas.search_products.parse(args);
    const page=ctx.productId?null:await productList(user,q);
    const target=ctx.productId||(page?.total===1?page.products[0]?.id:null);
    if(target){
      const p=await productDetail(user,target);
      refs.products.push(p.id);
      return list(p.model+' · '+p.nameCn,'产品库 · 起订量 '+(p.moqs.map(m=>m.channelLabelCn+' '+m.minQty).join(' / ')||'待确认'),
        p.variants.map(v=>({label:v.labelCn||v.sku,href:'/products/'+p.id,detail:[v.lengthCm,v.widthCm,v.heightCm].map(d=>d??'—').join(' × ')+' cm · '+(v.packingRaw||'包装待确认')+' · '+(v.startingPrice?v.startingPrice.currency+' '+v.startingPrice.amount+' 起 '+v.startingPrice.incoterm:'价格待确认')})));
    }
    refs.products.push(...(page?.products??[]).map(p=>p.id));
    return list('产品库 · '+page!.total+' 款','在售型号 · 第 '+q.page+' 页',page!.products.map(p=>({label:p.model+' · '+p.name,detail:p.variantCount+' 个规格',href:'/products/'+p.id})));
  }
  if(tool==='get_order_status'){
    const q=readSchemas.get_order_status.parse(args);
    const orders=ctx.orderId?[await orderDetail(user,ctx.orderId)]:(await orderList(user,q)).orders;
    refs.orders.push(...orders.map(o=>o.id));refs.customers.push(...orders.map(o=>o.customer.id));
    return list('订单进度','订单 · '+tz,orders.map(o=>({label:o.orderNo+' · '+o.customer.name,href:'/orders/detail/'+o.id,
      detail:o.statusLabel+' · '+o.paymentLabel+' · 预计交付 '+dateText(o.estimatedDelivery,tz)})));
  }
  if(tool==='find_overdue_customers'){
    const {page}=paged.parse(args);
    const first={...scope(user),AND:[currentCustomers],firstContactAt:null,firstContactDueAt:{not:null},stage:'NEW'};
    const [waiting,tasks,quotes]=await Promise.all([
      db.customer.findMany({where:first,select:{id:true,name:true,firstContactDueAt:true},orderBy:{id:'asc'}}),
      db.task.findMany({where:overdueTasks(now,await visibleLegacyTasks(user)),select:{id:true,title:true,dueDate:true,customerId:true},orderBy:{id:'asc'}}),
      db.quotation.findMany({where:staleQuotes(now,scope(user)),select:{customer:{select:{id:true,name:true}},sentAt:true},orderBy:{sentAt:'desc'}})]);
    const items:AssistantLink[]=[...waiting.map(c=>customerLink(c.id,c.name,'待首联 · '+dateText(c.firstContactDueAt,tz))),
      ...tasks.map(t=>({label:t.title,taskId:t.id,detail:'任务逾期 · '+dateText(t.dueDate,tz),href:'/tasks?view=ALL&taskId='+t.id})),
      ...quotes.map(q=>customerLink(q.customer.id,q.customer.name,'报价超三天未联系 · '+dateText(q.sentAt,tz)))];
    refs.customers.push(...waiting.map(c=>c.id),...quotes.map(q=>q.customer.id));refs.tasks.push(...tasks.map(t=>t.id));
    return list('待首联 '+waiting.length+' · 逾期任务 '+tasks.length+' · 超时报价 '+quotes.length,'CRM 工作清单 · '+dateText(now,tz),items.slice((page-1)*25,page*25));
  }
  if(tool!=='list_tasks')throw new HttpError(400,'请选择已支持的查询');
  const q=readSchemas.list_tasks.parse(args),day=shiftDay(dayKey(now,tz),q.view==='tomorrow'?1:0);
  const where={...await visibleLegacyTasks(user),priority:q.priority,source:q.source,
    ...(q.view==='done'?{status:'DONE'}:q.view==='overdue'?{status:{not:'DONE'},dueDate:{lt:now}}:
      q.view==='today'||q.view==='tomorrow'?{dueDate:{gte:localDate(day+'T00:00',tz),lt:localDate(shiftDay(day,1)+'T00:00',tz)}}:{})};
  const tasks=await db.task.findMany({where,orderBy:[{dueDate:'asc'},{id:'asc'}],skip:(q.page-1)*25,take:25,select:{id:true,title:true,priority:true,dueDate:true,status:true,source:true}});
  refs.tasks.push(...tasks.map(t=>t.id));
  return list('任务清单','原任务中心 · '+tz,tasks.map(t=>({label:t.title,taskId:t.id,href:'/tasks?view=ALL&taskId='+t.id,
    detail:[dateText(t.dueDate,tz),lookup(taskLabels,t.status),lookup(priorityLabels,t.priority),t.source].join(' · ')})));
}

export async function workReport(ctx:QueryContext,weekly:boolean){
  const {now,user,timezone:tz,refs}=ctx;
  const day=dayKey(now,tz),start=weekly?periodRange('WEEK',day,tz).start:localDate(day+'T00:00',tz);
  const range={gte:start,lte:now};
  const own={deletedAt:null,ownerId:user.id};
  const [entries,tasks,follows,quotes]=await Promise.all([
    db.personalWorkLog.findMany({where:{ownerId:user.id,archivedAt:null,occurredAt:range},orderBy:{occurredAt:'asc'}}),
    db.task.findMany({where:{AND:[await visibleLegacyTasks(user),{OR:[{customer:own},{customerId:null,assigneeId:user.id},{customerId:null,assigneeId:null,createdBy:user.id}]},
      {OR:[{completedAt:range},{status:{not:'DONE'},dueDate:{gte:start,lt:localDate(shiftDay(day,weekly?8:2)+'T00:00',tz)}}]}]},select:{id:true,title:true,status:true,customerId:true,dueDate:true}}),
    db.followUp.findMany({where:{...await visibleLegacyFollowUps(user),createdBy:user.id,customer:scope(user),followUpAt:range},select:{customerId:true}}),
    db.quotation.findMany({where:{...sentQuotesIn({start,end:new Date(+now+1)},scope(user)),createdBy:user.id},select:{customerId:true}})]);
  const allowed=new Set((await db.customer.findMany({where:{...scope(user),id:{in:entries.flatMap(l=>l.customerId?[l.customerId]:[])}},select:{id:true}})).map(c=>c.id));
  const logs=entries.filter(l=>!l.customerId||allowed.has(l.customerId));
  const ids=[...new Set([...logs,...tasks,...follows,...quotes].flatMap(r=>r.customerId?[r.customerId]:[]))];
  refs.customers.push(...ids);refs.tasks.push(...tasks.map(t=>t.id));
  const done=tasks.filter(t=>t.status==='DONE'),pending=tasks.filter(t=>t.status!=='DONE');
  const period=periodRange('WEEK',day,tz);
  const title=(weekly?period.year+' 年第 '+period.index+' 周 工作周报':day+' 工作日报')+'草稿';
  const overdue=pending.filter(t=>t.dueDate<now);
  const text=[dayKey(start,tz)+' 至 '+dateText(now,tz)+' · '+tz,
    '已完成 · 任务 '+done.length+' 项，登记跟进 '+follows.length+' 次，发出报价 '+quotes.length+' 份',
    ...done.map(t=>'✓ '+t.title),'工作日志 · '+logs.length+' 条',...logs.map(l=>l.content),
    '待处理 · '+pending.length+' 项',...pending.map(t=>'· '+t.title+'（截止 '+dateText(t.dueDate,tz)+'）'),
    ...(weekly?['需要复核 · 本期逾期待办 '+overdue.length+' 项','建议计划 · '+(overdue.length?'先核对逾期待办并与负责人确认下一步':pending.length?'按到期日逐项核对未完成任务':'复核本周跟进及报价结果')]:[])].join('\n');
  return {title,text,ids,counts:{done:done.length,pending:pending.length,logs:logs.length,follows:follows.length,quotes:quotes.length}};
}
