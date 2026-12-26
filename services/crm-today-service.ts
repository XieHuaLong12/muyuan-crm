import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { scope, type Actor } from '@/lib/auth';
import { customerGroupWhere, isLegacyCustomer } from '@/lib/customer-group';
import { dayKey } from '@/lib/time';
import { pendingReplies } from './crm-pending-reply-service';
import { workFilters, workRows, workSummary } from './crm-work-service';

export const dailyQuery = z.object({
  queue: z.enum(['todo','reply','follow','contact','today','uncontacted']).default('todo'),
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
  const [settings, replies] = await Promise.all([
    db.setting.findUniqueOrThrow({ where:{ id:'system' }, select:{timezone:true,crmPolicy:true,workStartHour:true,workEndHour:true} }),
    pendingReplies(base),
  ]);
  const zone = settings.timezone;
  const filters = await workFilters(zone, [], now, base, replies);
  const where: Prisma.CustomerWhereInput = { AND:[base,filters[query.queue]] };
  const due = filters.follow.tasks!.some;
  const [counts, keys] = await Promise.all([
    workSummary(base, zone, {stars:[],dense:false,views:[]}, now, replies),
    db.customer.findMany({ where, select:{ id:true, createdAt:true, tasks:{
      where:due, select:{dueDate:true}, orderBy:[{dueDate:'asc'},{id:'asc'}], take:1,
    } } }),
  ]);
  const ranked = keys.map(c=>({id:c.id,createdAt:c.createdAt,due:c.tasks[0]?.dueDate,waiting:replies.get(c.id)?.[0]?.since}));
  const order = query.sort !== 'priority' ? query.sort :
    query.queue === 'today' ? 'newest' : query.queue === 'contact' || query.queue === 'uncontacted' ? 'oldest' : 'priority';
  if (query.queue === 'follow') ranked.forEach(row=>{row.waiting=undefined;});
  ranked.sort((a,b)=>compareWork(a,b,order,now));
  const pages = Math.max(1,Math.ceil(ranked.length/size));
  const page = Math.min(query.page,pages);
  const ids = ranked.slice((page-1)*size,page*size).map(r=>r.id);
  const [rows, facts] = await Promise.all([
    db.customer.findMany({
      where: { AND: [where,{id:{in:ids}}] },
      select: {
        id:true, name:true,remarkName:true,country:true,companyName:true,stage:true,source:true,
        createdAt:true,inquiryAt:true,productInterest:true,productModel:true,owner:{select:{name:true}},
        tasks:{where:due,select:{title:true,dueDate:true},orderBy:[{dueDate:'asc'},{id:'asc'}],take:1},
      },
    }),
    workRows(base, ids, now, settings, replies),
  ]);
  const index = new Map(rows.map(c=>[c.id,c]));
  return {
    date:dayKey(now,zone), at:now.toISOString(), zone, counts, query:{...query,page}, pages,
    rows:ids.flatMap(id=>{
      const c = index.get(id), w = facts.get(id);
      if (!c || !w) return [];
      const plan = c.tasks[0];
      return [{
        id, name:c.remarkName || c.name, country:c.country, company:c.companyName, stage:c.stage,
        owner:c.owner.name, legacy:isLegacyCustomer(c), source:c.source,
        product:c.productModel || c.productInterest, created:c.createdAt.toISOString(),
        work:{...w,since:w.since?.toISOString()},
        plan:plan ? { title:plan.title, due:plan.dueDate.toISOString(), overdue:dayKey(plan.dueDate,zone)<dayKey(now,zone) } : null,
      }];
    }),
  };
}
export type TodayDesk = Awaited<ReturnType<typeof todayDesk>>;
