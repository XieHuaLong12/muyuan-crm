import type { Prisma } from '@prisma/client';
import {restrictedWaHistory} from './wa-metric-visibility';
import {visibleDemandFields} from './wa-legacy-visibility';
import { z } from 'zod';
import { db } from '@/lib/db';
import { scope, type Actor } from '@/lib/auth';
import { customerGroupWhere, isLegacyCustomer } from '@/lib/customer-group';
import { dayKey } from '@/lib/time';
import { authorizedQueue,describeRoom } from './crm-queue-service';
import { salesWindow } from '@/lib/sales-window';
import { elapsed,policyFor } from '@/lib/crm-policy';
import type { WaitingRoom } from './crm-pending-reply-service';
import { workFilters, workRows, workSummary } from './crm-work-service';

export const dailyQuery = z.object({
  queue: z.enum(['todo','reply','follow','contact','today','uncontacted','window']).default('todo'),
  kind:z.enum(['all','dm','comment','visitor']).default('all'),
  group: z.enum(['all','current','legacy']).default('all'),
  mine: z.enum(['0','1']).default('0'),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  sort: z.enum(['priority','newest','oldest']).default('priority'),
}).strict();
const size = 20;
type DailyQuery = z.infer<typeof dailyQuery>;
type Priority = { id: string; createdAt: Date; waiting?: Date; due?: Date };

/** Queue ordering is applied to the entire permitted cohort, before pagination. */
export function compareWork(a: Priority, b: Priority, sort: DailyQuery['sort'], now: Date) {
  if (sort === 'priority') {
    const rank = (r: Priority) => r.waiting ? 0 : r.due && r.due < now ? 1 : r.due ? 2 : 3;
    const time = (r: Priority) => +(r.waiting ?? r.due ?? r.createdAt);
    const diff = rank(a) - rank(b) || time(a) - time(b);
    if (diff) return diff;
  }
  return (sort === 'oldest' ? 1 : -1) * (+b.createdAt - +a.createdAt) || a.id.localeCompare(b.id);
}

export async function todayDesk(user: Actor, input: unknown, now = new Date()) {
  const query = dailyQuery.parse(input);
  const base: Prisma.CustomerWhereInput = {
    ...scope(user),
    ...(query.mine === '1' ? { ownerId: user.id } : {}),
    ...(query.group === 'all' ? {} : customerGroupWhere(query.group)),
  };
  const [settings, {replies,visitors}] = await Promise.all([
    db.setting.findUniqueOrThrow({ where:{ id:'system' }, select:{timezone:true,crmPolicy:true,workStartHour:true,workEndHour:true} }),
    authorizedQueue(user,base,query.group==='all'&&query.mine!=='1'),
  ]);
  const zone = settings.timezone;
  const filters = await workFilters(zone, [], now, base, replies);
  const due=filters.follow.tasks!.some;
  const matched=(room:WaitingRoom)=>query.queue!=='reply'||query.kind==='all'||
    (query.kind==='dm'&&room.social?.kind!=='COMMENT')||
    (query.kind==='comment'&&room.social?.kind==='COMMENT')||
    (query.kind==='visitor'&&!room.customerId);
  const visible=new Map<string,WaitingRoom[]>();
  for(const [id,rooms] of replies) visible.set(id,rooms.filter(matched));
  for(const [id,visitor] of visitors) visible.set(id,visitor.rooms.filter(matched));
  const slice=query.queue==='window'?{OR:[filters.reply,filters.follow]}:filters[query.queue];
  const where:Prisma.CustomerWhereInput={AND:[base,slice]};
  const criteria={
    contactTimezone:true, country:true, countryCode:true, city:true, leadGrade:true, aiIntent:true, bestReplyQuality:true, stage:true,
    whatsappOptInStatus:true, outreachState:true,
    crmChannels:{where:{blocked:true},take:1,select:{blocked:true}},
  } as const;
  const [counts,keys]=await Promise.all([
    workSummary(base,zone,{stars:[],dense:false,views:[]},now,replies),
    db.customer.findMany({where,select:{id:true,createdAt:true,
      ...(query.queue==='window'?criteria:{}),
      tasks:{where:due,select:{dueDate:true},orderBy:[{dueDate:'asc'},{id:'asc'}],take:1},
    }}),
  ]);
  const ranked:Priority[]=[];
  let suitable=0;
  for(const c of keys) {
    const waiting=visible.get(c.id)?.[0]?.since;
    if(query.queue==='reply'&&!waiting) continue;
    if(query.queue==='window'&&!waiting) {
      const slot=salesWindow(c,now);
      if(!slot?.open||!slot.reason) continue;
      suitable++;
    }
    ranked.push({id:c.id,createdAt:c.createdAt,due:c.tasks[0]?.dueDate,waiting:query.queue==='follow'?undefined:waiting});
  }
  if(['reply','todo','window'].includes(query.queue)) {
    for(const id of visitors.keys()) {
      const first=visible.get(id)?.[0];
      if(first) ranked.push({id,createdAt:first.since,waiting:first.since});
    }
  }
  const order=query.queue==='window'?'priority':query.sort!=='priority'?query.sort:
    query.queue==='today'?'newest':query.queue==='contact'||query.queue==='uncontacted'?'oldest':'priority';
  ranked.sort((a,b)=>compareWork(a,b,order,now));
  const pages=Math.max(1,Math.ceil(ranked.length/size)), page=Math.min(query.page,pages);
  const ids=ranked.slice((page-1)*size,page*size).map(r=>r.id);
  const customerIds=ids.filter(id=>!visitors.has(id));
  const [rows,facts]=await Promise.all([
    db.customer.findMany({
      where:{AND:[where,{id:{in:customerIds}}]},
      select:{
        id:true,name:true,remarkName:true,companyName:true,source:true,...criteria,
        createdAt:true,inquiryAt:true,productInterest:true,productModel:true,owner:{select:{name:true}},
        tasks:{where:due,select:{title:true,dueDate:true,source:true},orderBy:[{dueDate:'asc'},{id:'asc'}],take:1},
        demandFields:{where:{status:'CONFIRMED',field:{in:['category','quantity','size']}},orderBy:{field:'asc'}},
      },
    }),
    workRows(base,customerIds,now,settings,replies,user),
  ]);
  const restricted=await restrictedWaHistory(customerIds);
  await Promise.all(rows.filter(c=>restricted.has(c.id)).map(async c=>{
    c.demandFields=await visibleDemandFields(c.id,db,c.demandFields);
  }));
  const index=new Map(rows.map(c=>[c.id,c]));
  const rule=policyFor(settings).reply;
  const rooms=[...[...replies.values()].flat(),...[...visitors.values()].flatMap(v=>v.rooms)];
  const comments=rooms.filter(r=>r.social?.kind==='COMMENT').length;
  const visitorTasks=rooms.filter(r=>!r.customerId).length;
  const activeTasks=[...visible.values()].reduce((n,r)=>n+r.length,0);
  const activeVisitors=[...visitors.keys()].filter(id=>visible.get(id)?.length).length;
  const rowFor=(id:string)=>{
    const v=visitors.get(id);
    const selected=visible.get(id)||[];
    const targets=selected.map(describeRoom);
    if(v&&selected.length) {
      const first=selected[0],work={
        fresh:false,contact:false,reply:selected.length,follow:0,incoming:selected.length,historicalIncoming:0,
        conversationId:undefined,replyHref:targets[0].href,rooms:targets,latest:targets[0].asset,ad:'',
        since:first.since.toISOString(),timing:elapsed(first.since,now,rule),
      };
      return {
        id,name:v.name||'待确认访客',visitor:true,company:'',owner:'访客待确认',country:'',stage:'',source:'',
        legacy:false,created:first.since.toISOString(),product:'',work,plan:null,window:null,targets,
      };
    }
    const c=index.get(id),w=facts.get(id);
    if(!c||!w) return null;
    const plan=c.tasks[0];
    return {
      id,name:c.remarkName||c.name,visitor:false,country:c.country,company:c.companyName,stage:c.stage,
      owner:c.owner.name,legacy:isLegacyCustomer(c),source:c.source,
      product:c.demandFields.map(f=>f.value).join(' · ')||c.productModel||c.productInterest,created:c.createdAt.toISOString(),
      work:{...w,since:w.since?.toISOString(),...(query.queue==='reply'&&selected.length?{
        reply:selected.length,since:selected[0].since.toISOString(),timing:elapsed(selected[0].since,now,rule),
        incoming:selected.reduce((n,r)=>n+r.incoming,0),historicalIncoming:selected.reduce((n,r)=>n+r.historical,0),
      }:{})},
      plan:plan?{title:plan.title,due:plan.dueDate.toISOString(),overdue:plan.dueDate<now,promise:plan.source==='PROMISE'}:null,
      window:salesWindow(c,now),targets,
    };
  };
  return {
    date:dayKey(now,zone),at:now.toISOString(),zone,
    counts:{...counts,tasks:counts.tasks+visitorTasks,visitors:visitors.size,comments,dm:rooms.length-comments,
      visitorTasks,replyTasks:rooms.length,activeTasks,activeVisitors,activeCustomers:ranked.length-activeVisitors,suitable},
    query:{...query,page},pages,rows:ids.map(rowFor).filter((c):c is NonNullable<typeof c>=>!!c),
  };
}
export type TodayDesk=Awaited<ReturnType<typeof todayDesk>>;
