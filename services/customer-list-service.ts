import {visibleLegacyFollowUps,visibleLegacyTaskSource} from './wa-legacy-visibility';
import {customerRedactions,legacyCustomerView,visibleLegacyLeads} from './legacy-customer-service';
import { authorizedReplies } from './crm-queue-service';
import { KANBAN_STAGES } from '@/lib/bos-kanban';
import { effectivePurchase } from '@/lib/lead-presentation';
import { purchases } from '@/lib/constants';
import { confirmedZone } from '@/lib/sales-window';
import type { RevisitItem } from '@/lib/sales-revisit';
import { lastSocial,revisitCandidates } from './crm-revisit-service';
import {followWhere,workFilters,workKeys,workRows,workSummary,preferences} from './crm-work-service';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { Actor, HttpError, scope } from '@/lib/auth';
import { dayKey, localDate, periodRange, type Period } from '@/lib/time';
import { CUSTOMER_SORT_KEYS, defaultCustomerSortDirection } from '@/lib/customer-columns';
import { customerGroupWhere } from '@/lib/customer-group';
import { entryOf, inWorkHours, workHoursOf } from '@/lib/entry-time';
import { contactNumber } from '@/lib/phone-country';

const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).default('');
export const customerListQuery = z.object({
  // 新客户 (current) and 旧客户 (legacy) are separate pages; each lists only its own group (lib/customer-group.ts).
  // `all` is for pickers that search every customer, such as starting a chat.
  group: z.enum(['current', 'legacy', 'all']).default('current'),
  work:z.enum(workKeys).default('all'),
  buyer:z.string().trim().max(32).refine(v=>!v||Object.hasOwn(purchases,v),'请选择已有客户身份').default(''),
  revisit:z.enum(['','all','quote','sample','stock','repeat']).default(''),
  ad:z.string().trim().max(100).default(''),
  q: z.string().trim().max(100).default(''),
  stage: z.string().trim().max(32).default(''),
  country: z.string().trim().max(100).default(''),
  source: z.string().trim().max(40).default(''),
  owner: z.string().trim().max(191).default(''),
  product: z.string().trim().max(100).default(''),
  from: dateKey,
  to: dateKey,
  wonFrom: dateKey,
  wonTo: dateKey,
  qualified: z.enum(['', 'true']).default(''),
  behavior: z.enum(['', 'quoted', 'replied', 'won']).default(''),
  period: z.enum(['', 'WEEK', 'MONTH', 'YEAR']).default(''),
  date: dateKey,
  assign: z.enum(['', 'pending']).default(''),
  grade: z.enum(['', 'A', 'B', 'C', 'D', 'none']).default(''),
  // 进线时间 inside or outside the working hours (lib/entry-time); only customers with a known clock time match either.
  entry: z.enum(['', 'off', 'in']).default(''),
  // Every sortable column a user can add in 「定制列」 (lib/customer-columns.ts); productInterest is one of them, so older bookmarked links still open.
  sort: z.enum(['priority', ...CUSTOMER_SORT_KEYS]).default('inquiryAt'),
  dir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().refine(v => [10, 50, 100].includes(v), '每页数量只能是 10、50 或 100').default(10),
});
export type CustomerListQuery = z.infer<typeof customerListQuery>;

function nextDay(key: string) {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Inquiry window with the legacy fallback: records without inquiryAt use createdAt. */
function inquiryWindow(range: Prisma.DateTimeFilter): Prisma.CustomerWhereInput {
  return { OR: [{ inquiryAt: range }, { inquiryAt: null, createdAt: range }] };
}

const groupWhere = (group: CustomerListQuery['group']): Prisma.CustomerWhereInput => group === 'all' ? {} : customerGroupWhere(group);
/** Filters that narrow the list (not the page, sort or group): links from dashboards set them. */
const NARROWING = ['buyer','revisit','ad', 'q', 'stage', 'country', 'source', 'owner', 'product', 'from', 'to', 'wonFrom', 'wonTo', 'qualified', 'behavior', 'period', 'assign', 'grade', 'entry'] as const;

function listWhere(user: Actor, q: CustomerListQuery, timezone: string): Prisma.CustomerWhereInput {
  const and: Prisma.CustomerWhereInput[] = [scope(user), groupWhere(q.group)];
  const today = dayKey(new Date(), timezone);
  if (q.stage === 'pending') and.push({ nextFollowUpAt: { lt: localDate(`${nextDay(today)}T00:00`, timezone) } });
  else if (q.stage) and.push({ stage: q.stage });
  if (q.country) and.push({ country: q.country });
  if(q.buyer && !['OTHER','PERSONAL'].includes(q.buyer)) and.push({purchaseType:q.buyer});
  if (q.source) and.push({ source: q.source });
  if (q.owner) and.push({ ownerId: q.owner });
  if (q.assign === 'pending') and.push({ pendingAssignment: true });
  if (q.grade) and.push({ leadGrade: q.grade === 'none' ? '' : q.grade });
  if (q.product) and.push({ OR: [{ productInterest: { contains: q.product } }, { productModel: { contains: q.product } }] });
  if (q.q) {
    and.push({ OR: ['name','remarkName','notes','productInterest','productModel','companyName','whatsapp','email','phone'].map(field => ({ [field]: { contains: q.q } })) });
  }
  if (q.from || q.to) {
    and.push(inquiryWindow({
      ...(q.from ? { gte: localDate(`${q.from}T00:00`, timezone) } : {}),
      ...(q.to ? { lt: localDate(`${nextDay(q.to)}T00:00`, timezone) } : {}),
    }));
  }
  if (q.wonFrom || q.wonTo) {
    and.push({ deals: { some: { dealDate: {
      ...(q.wonFrom ? { gte: localDate(`${q.wonFrom}T00:00`, timezone) } : {}),
      ...(q.wonTo ? { lt: localDate(`${nextDay(q.wonTo)}T00:00`, timezone) } : {}),
    } } } });
  }
  if (q.period && q.date) {
    const range = periodRange(q.period as Period, q.date, timezone);
    and.push(inquiryWindow({ gte: range.start, lt: range.end }));
  }
  if (q.qualified === 'true') and.push({ isQualified: true });
  if (q.behavior === 'quoted') and.push({ isQualified: true, OR: [{ quotedAt: { not: null } }, { stage: 'QUOTED' }] });
  if (q.behavior === 'replied') and.push({ stage: { notIn: ['NEW', 'CONTACTED', 'INVALID'] } });
  if (q.behavior === 'won') and.push({ isQualified: true, deals: { some: {} } });
  return { AND: and };
}

const include = { owner: { select: { name: true } }, deals: { select: { id: true, dealDate: true } } } as const;
/** Grades with their own tab in the list; D (无效) stays in the grade filter. */
export const GRADE_TABS = ['A', 'B', 'C'] as const;

/** Paged customer list. Filtering and sorting happen in the database; only the requested page is loaded. */
function entryFilter(q:CustomerListQuery,settings:{timezone:string;workStartHour:number;workEndHour:number},user:Actor,
  revisits=new Map<string,RevisitItem>()) {
  const timezone = settings.timezone;
  const byEntry = async (initial: Prisma.CustomerWhereInput): Promise<Prisma.CustomerWhereInput> => {
    let base=initial;
    if(q.ad){
      const permitted=await visibleLegacyLeads(user);
      base={AND:[base,{leadAttributions:{some:{AND:[permitted,{OR:[
        {adId:q.ad},{adName:{contains:q.ad}},{campaignName:{contains:q.ad}},
      ]}]}}}]};
    }
    if(['OTHER','PERSONAL'].includes(q.buyer)){
      // A historic personal-buyer answer can refine a blank or generic value only until manually corrected.
      const rows=await db.customer.findMany({where:{AND:[base,{purchaseType:{in:['','OTHER','PERSONAL']}}]},
        select:{id:true,purchaseType:true,manualFields:true,notes:true}});
      base={AND:[base,{id:{in:rows.filter(c=>effectivePurchase(c)===q.buyer).map(c=>c.id)}}]};
    }
    if(q.entry){
      const hours = workHoursOf(settings);
      const keys = await db.customer.findMany({ where: base, select: { id: true, inquiryAt: true, createdAt: true } });
      const ids = keys.filter(c => { const entry = entryOf(c, timezone); return entry.exact && inWorkHours(entry.at, timezone, hours) === (q.entry === 'in'); }).map(c => c.id);
      base={AND:[base,{id:{in:ids}}]};
    }
    if(q.revisit){
      const [matching,waiting]=await Promise.all([revisitCandidates(user,base,timezone),authorizedReplies(user,base)]);
      const ids:string[]=[];
      for(const [id,value] of matching)if(!waiting.has(id)&&(q.revisit==='all'||q.revisit===value.group)){
        revisits.set(id,value);ids.push(id);
      }
      base={AND:[base,{id:{in:ids}}]};
    }
    return base;
  };
  return byEntry;
}

/** 与客户列表共用完整范围，助手快照不受列表分页影响。 */
export async function customerFilterForSnapshot(user:Actor, input:unknown) {
  const q = customerListQuery.strict().parse(input);
  const settings = await db.setting.findUniqueOrThrow({where:{id:'system'},select:{timezone:true,workStartHour:true,workEndHour:true}});
  const base=await entryFilter(q,settings,user)(listWhere(user,q,settings.timezone));
  return q.work==='all'?base:{AND:[base,(await workFilters(settings.timezone,(await preferences(user)).stars,new Date(),base,await authorizedReplies(user,base)))[q.work]]};
}

const boardPages=z.record(z.string().regex(/^[A-Z0-9_]{1,32}$/),z.coerce.number().int().min(1).max(100000));
const workspaceQuery=z.object({filter:customerListQuery,columns:boardPages.optional()}).strict();
export async function customerWorkspace(user:Actor,input:unknown){
  const {filter,columns}=workspaceQuery.parse(input);
  return customerList(user,filter,columns);
}

export async function customerList(user: Actor, input: unknown, columnPages?:Record<string,number>) {
  const q = customerListQuery.parse(input);
  const dir = q.dir ?? defaultCustomerSortDirection(q.sort);
  const settings = await db.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { timezone: true, workStartHour: true, workEndHour: true, crmPolicy:true } });
  const timezone = settings.timezone;
  // The hour of day is read in the company's time zone, which the database cannot do portably: narrow by id.
  const revisits=new Map<string,RevisitItem>();
  const byEntry = entryFilter(q,settings,user,revisits);
  const base = await byEntry(listWhere(user, q, timezone));
  const now = new Date();
  const [prefs, replies] = await Promise.all([preferences(user), authorizedReplies(user,base)]);
  const work=(await workFilters(timezone,prefs.stars,now,base,replies))[q.work];
  const where:Prisma.CustomerWhereInput={AND:[base,work]};
  const skip = (q.page - 1) * q.pageSize;
  const group = groupWhere(q.group);
  // A dashboard link (a stage, an owner, a period) counts both groups; say how many of them sit on the other page.
  const countOtherGroup = async () => {
    if (q.group === 'all' || (q.work === 'all' && !NARROWING.some(key => q[key]))) return 0;
    const other = q.group === 'legacy' ? 'current' : 'legacy';
    const otherBase = await byEntry(listWhere(user, { ...q, group: other }, timezone));
    // A link to the other group preserves the selected work tab as well as search filters.
    // Never use this group's scoped IDs to filter the opposite group.
    const otherWork = ['reply', 'todo', 'contact'].includes(q.work)
      ? (await workFilters(timezone, prefs.stars, now, otherBase,await authorizedReplies(user,otherBase)))[q.work]
      : work;
    return db.customer.count({ where: { AND: [otherBase, otherWork] } });
  };
  const [otherTotal, countries, pool, grades,summary] = await Promise.all([
    countOtherGroup(),
    db.customer.groupBy({ by: ['country'], where: { AND: [scope(user), group, { country: { not: '' } }] }, orderBy: { country: 'asc' } }),
    user.role === 'ADMIN' ? db.customer.count({ where: { AND: [{ deletedAt: null, pendingAssignment: true }, group] } }) : Promise.resolve(0),
    // A / B / C tabs: how many of the page's customers each automatic form grade holds, whatever the other filters.
    db.customer.groupBy({ by: ['leadGrade'], where: { AND: [scope(user), group, { leadGrade: { in: [...GRADE_TABS] } }] }, _count: { _all: true } }),
    workSummary(base,timezone,prefs,now,replies),
  ]);
  let rows;
  type Column={key:string;label:string;page:number;pages:number;total:number};
  const columns:Column[]=[];
  const size=10;
  const derived=q.sort==='priority'||q.sort==='inquiryAt';
  const orderBy:Prisma.CustomerOrderByWithRelationInput=q.sort==='owner'?{owner:{name:dir}}:
    q.sort==='deals'?{deals:{_count:dir}}:{[q.sort]:dir};
  if(derived||columnPages){
    // Every matching customer participates in grouping. Only visible ids load the profile fields.
    const keys=await db.customer.findMany({where,select:{id:true,stage:true,nextFollowUpAt:true,inquiryAt:true,createdAt:true},
      ...(!derived?{orderBy:[orderBy,{id:'asc' as const}]}:{})});
    const today = dayKey(new Date(), timezone);
    const bucket = (c: (typeof keys)[number]) => {
      if (!c.nextFollowUpAt) return 2;
      const due = dayKey(c.nextFollowUpAt, timezone);
      return due === today ? 0 : due < today ? 1 : 2;
    };
    const inquiry = (c: (typeof keys)[number]) => (c.inquiryAt ?? c.createdAt).getTime();
    const sign = dir === 'asc' ? 1 : -1;
    if(derived)keys.sort((a, b) => q.sort === 'priority'
      ? bucket(a) - bucket(b) || inquiry(b) - inquiry(a) || a.id.localeCompare(b.id)
      : (inquiry(a) - inquiry(b)) * sign || a.id.localeCompare(b.id));
    let ids:string[];
    if(columnPages){
      const groups=new Map<string,string[]>(KANBAN_STAGES.map(c=>[c.key,[]]));
      for(const k of keys){
        if(!groups.has(k.stage)) groups.set(k.stage,[]);
        groups.get(k.stage)!.push(k.id);
      }
      ids=[];
      for(const [key,people] of groups){
        const total=people.length;
        const pages=Math.max(1,Math.ceil(total/size));
        const page=Math.max(1,Math.min(pages,Object.hasOwn(columnPages,key)?columnPages[key]:1));
        columns.push({key,label:KANBAN_STAGES.find(s=>s.key===key)?.label||key||'未分阶段',total,page,pages});
        ids.push(...people.slice((page-1)*size,page*size));
      }
    }else ids=keys.slice(skip,skip+q.pageSize).map(c=>c.id);
    const page=await db.customer.findMany({where:{AND:[where,{id:{in:ids}}]},include});
    const people=new Map(page.map(c=>[c.id,c]));
    rows=ids.map(id=>people.get(id)!).filter(Boolean);
  }else{
    rows=await db.customer.findMany({where,include,orderBy:[orderBy,{id:'asc'}],skip,take:q.pageSize});
  }
  const total=summary[q.work];
  const ids=rows.map(c=>c.id);
  const [facts,due,active,restricted]=await Promise.all([
    workRows(scope(user),ids,now,settings,replies,user),
    db.task.groupBy({by:['customerId'],where:{customerId:{in:ids},customer:scope(user),AND:await visibleLegacyTaskSource(),...followWhere},_min:{dueDate:true}}),
    lastSocial(user,ids),customerRedactions(user,ids),
  ]);
  const earliest=new Map(due.map(t=>[t.customerId,t._min.dueDate]));
  return {summary,prefs,board:columnPages?{columns,size}:null,
    rows: rows.map(row => {
      const c=legacyCustomerView(row,restricted);
      const last=[active.get(c.id),c.lastWhatsAppAt,c.lastInboundAt,c.lastOutboundAt].filter((d):d is Date=>!!d).sort((a,b)=>+b-+a)[0];
      const next=[earliest.get(c.id),c.nextFollowUpAt].filter((d):d is Date=>!!d).sort((a,b)=>+a-+b)[0];
      return {...c,revisit:revisits.get(c.id),work:facts.get(c.id),contact:contactNumber(c),entryZone:confirmedZone(c).timezone,
        lastCommunicationAt:last||null,earliestPlan:next||null};
    }), total, otherTotal, page: q.page, pageSize: q.pageSize, countries: countries.map(c => c.country), pool,
    grades: Object.fromEntries(GRADE_TABS.map(grade => [grade, grades.find(g => g.leadGrade === grade)?._count._all ?? 0])) as Record<(typeof GRADE_TABS)[number], number>,
  };
}

/**
 * What the list's side preview shows: the customer, the latest follow-ups and a deal summary — without the WhatsApp
 * history and lead payloads the full profile loads. Same visibility as the list: sales only see their own customers.
 */
export async function customerPreview(id: unknown, user: Actor) {
  const customerId = z.string().trim().min(1).max(191).parse(id);
  const [visibility,restricted] = await Promise.all([visibleLegacyFollowUps(user),customerRedactions(user,[customerId])]);
  const c = await db.customer.findFirst({
    where: { id: customerId, ...scope(user) },
    include: {
      owner: { select: { name: true } },
      deals: { select: { id: true, dealAmount: true, currency: true, dealDate: true }, orderBy: { dealDate: 'desc' } },
      followUps: { where:visibility, select: { id: true, type: true, content: true, followUpAt: true, nextFollowUpAt: true }, orderBy: { followUpAt: 'desc' }, take: 3 },
      _count: { select: { followUps: {where:visibility}, submissions: true } },
    },
  });
  if (!c) throw new HttpError(404, '客户不存在或无访问权限');
  const { _count, ...customer } = legacyCustomerView(c,restricted);
  return { ...customer, contact: contactNumber(customer), followUpCount: _count.followUps, submissionCount: _count.submissions };
}
