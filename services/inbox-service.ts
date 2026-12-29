import {waRoomRevision} from './wa-message-events';
import {visibleLegacyTasks} from './wa-legacy-visibility';
import { pendingReplies, type ReplySnapshot } from './crm-pending-reply-service';
import { choiceText, effectivePurchase } from '@/lib/lead-presentation';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { Actor, HttpError, requireAdmin, scope } from '@/lib/auth';
import { gupshupSource } from '@/lib/gupshup';
import { canonicalPhone } from '@/lib/contact-identity';
import { isLegacyCustomer } from '@/lib/customer-group';
import { accessible } from './customer-service';
import { listWhatsAppMessages } from './whatsapp-message-service';
import { serviceWindow } from './whatsapp-window-service';
import { messageMediaHref } from './whatsapp-media-service';
import { assignMessageInTx, reconcilePendingIdentityMessages } from './identity-chain-service';
import { lockIdentity, resolveActiveContact } from './contact-identity-service';
import { createInboundCustomer } from './whatsapp-webhook-service';
import { retryTransaction } from '@/lib/transaction-retry';
import {restrictedWaHistory} from './wa-metric-visibility';
import {allowedUnmatched,allowedWaContacts} from './wa-visibility';
import {readableHistoryMessages} from './wa-metric-visibility';
import { waBusinesses, businessKey, maskAccount } from './wa-business-service';
import { archiveSelector } from './inbox-context-service';
import { queueFilters, workPriority } from './bos-sales-service';
import { messagePreview } from '@/lib/message-preview';
import type { CustomerTagView } from '@/lib/customer-tags';
import { tagsOf } from './customer-tag-service';
import { sceneStates } from './ai/gateway';
import { todoCount, todoCustomers, type TodoItem } from './todo-service';
import { storedTranslations } from './message-translation-service';

/** Legacy customer list. All account, read and pending rules are shared with the room list. */
const PAGE_SIZE=30;
export const inboxQuery = z.object({
  q: z.string().trim().max(100).default(''),
  // pending = 待首联: assigned customers nobody has contacted yet, whether or not they have any messages.
  // todo = 待处理 (services/todo-service.ts): the customers worth handling now, with or without messages.
  filter: z.enum(['all', 'unread', 'follow', 'awaiting', 'unmatched', 'pending', 'todo']).default('all'),
  // Administrators may narrow to one salesperson; 'mine' is their own customers. Salespeople always see their own.
  ownerId: z.string().trim().max(191).default(''),
  // Only customers carrying this tag, on every filter.
  tagId: z.string().trim().max(191).default(''),
  // Customer grades to show, comma separated: A, B, C, D and none (未评). Empty = every grade.
  grades: z.string().trim().max(40).default('').transform(value => value.split(',').filter(isGradeKey).join(',')),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

/** Grade filter keys: the four lead grades, and none for customers without one. */
export const GRADE_KEYS = ['A', 'B', 'C', 'D', 'none'] as const;
type GradeKey = (typeof GRADE_KEYS)[number];
const isGradeKey = (value: string): value is GradeKey => (GRADE_KEYS as readonly string[]).includes(value);
const LETTERS = ['A', 'B', 'C', 'D'];
const gradeKeys = (grades: string) => grades.split(',').filter(isGradeKey);

function gradeCondition(grades: string) {
  const keys = gradeKeys(grades);
  if (!keys.length) return Prisma.empty;
  const letters = keys.filter(k => k !== 'none'), none = keys.includes('none');
  const parts = [...(letters.length ? [Prisma.sql`c.leadGrade IN (${Prisma.join(letters)})`] : []), ...(none ? [Prisma.sql`c.leadGrade NOT IN (${Prisma.join(LETTERS)})`] : [])];
  return Prisma.sql`AND (${Prisma.join(parts, ' OR ')})`;
}
function gradeWhere(grades: string): Prisma.CustomerWhereInput {
  const keys = gradeKeys(grades);
  if (!keys.length) return {};
  const letters = keys.filter(k => k !== 'none');
  return { OR: [...(letters.length ? [{ leadGrade: { in: letters } }] : []), ...(keys.includes('none') ? [{ leadGrade: { notIn: LETTERS } }] : [])] };
}

type Row = { customerId: string; lastMessageAt: Date; unread: bigint | number };

function ownerCondition(user: Actor, ownerId: string) {
  if (user.role !== 'ADMIN') return Prisma.sql`AND c.ownerId = ${user.id}`;
  if (ownerId === 'mine') return Prisma.sql`AND c.ownerId = ${user.id}`;
  return ownerId ? Prisma.sql`AND c.ownerId = ${ownerId}` : Prisma.empty;
}

async function conversationRows(user: Actor, query: z.infer<typeof inboxQuery>, page: { take: number; skip: number }, replies: ReplySnapshot) {
  const like = `%${query.q.replace(/[\\%_]/g, char => `\\${char}`)}%`;
  const tagged = Prisma.sql`EXISTS (SELECT 1 FROM CustomerTagLink l JOIN CustomerTag g ON g.id = l.tagId WHERE l.customerId = c.id AND g.name LIKE ${like})`;
  const search = query.q ? Prisma.sql`AND (c.name LIKE ${like} OR c.remarkName LIKE ${like} OR c.email LIKE ${like} OR c.companyName LIKE ${like} OR c.country LIKE ${like} OR c.whatsapp LIKE ${like} OR c.phone LIKE ${like} OR ${tagged})` : Prisma.empty;
  const tag = query.tagId ? Prisma.sql`AND EXISTS (SELECT 1 FROM CustomerTagLink tl WHERE tl.customerId = c.id AND tl.tagId = ${query.tagId})` : Prisma.empty;
  const awaiting = query.filter==='follow'?Prisma.sql`AND EXISTS(SELECT 1 FROM Task ft WHERE ft.customerId=c.id AND ft.type='FOLLOW_UP' AND ft.status<>'DONE' AND ft.deletedAt IS NULL AND (ft.automationKey IS NULL OR ft.automationKey LIKE 'follow:%'))`:query.filter === 'awaiting'
    ? replies.size ? Prisma.sql`AND c.id IN (${Prisma.join([...replies.keys()])})` : Prisma.sql`AND 1=0`
    : Prisma.empty;
  const {waStatsSql}=await import('./inbox-rooms-service');
  const activity=waStatsSql(user,Prisma.sql`${ownerCondition(user,query.ownerId)} ${search} ${tag} ${gradeCondition(query.grades)} ${awaiting}`);
  return db.$queryRaw<Row[]>(Prisma.sql`
    SELECT rooms.customerId,MAX(rooms.lastAt) AS lastMessageAt,SUM(rooms.unread) AS unread
    FROM (${activity}) rooms GROUP BY rooms.customerId
    ${query.filter==='unread'?Prisma.sql`HAVING SUM(rooms.unread)>0`:Prisma.empty}
    ORDER BY lastMessageAt DESC,rooms.customerId ASC
    LIMIT ${page.take} OFFSET ${page.skip}`);
}

/** Conversations with unread customer messages among this person's own customers (legacy personal WhatsApp count). */
export async function unreadConversationCount(user: Actor) {
  const {ownUnread}=await import('./inbox-rooms-service');
  return (await ownUnread(user)).length;
}

/** Newest unread live message per visible business room, independent of other rooms. */
export async function unreadMessagesSince(user: Actor, since: Date) {
  const {ownMessages}=await import('./inbox-rooms-service');
  return ownMessages(user,since);
}

/** Live-number service windows for a page of customers (only the configured Gupshup business number counts). */
async function windows(customerIds: string[]) {
  const accountId = gupshupSource();
  if (!accountId || !customerIds.length) return new Map<string, Date>();
  const rows = await db.whatsAppConversation.findMany({ where: { lastCustomerMessageAt: { not: null },
    contact: { ...await allowedWaContacts(),provider: 'gupshup', accountId, customerId: { in: customerIds }, status: { in: ['MATCHED', 'MANUAL'] } } },
    select: { lastCustomerMessageAt: true, contact: { select: { customerId: true } } } });
  const latest = new Map<string, Date>();
  for (const row of rows) {
    const id = row.contact.customerId!, at = row.lastCustomerMessageAt!;
    if (!latest.has(id) || latest.get(id)! < at) latest.set(id, at);
  }
  return latest;
}

export type InboxConversation = {
  id: string; name: string; companyName: string; country: string; countryCode: string; stage: string; owner: { id: string; name: string };
  lastMessageAt: Date; unread: number; awaiting: boolean; firstContactOverdue: boolean;
  /** 旧客户 (lib/customer-group.ts): chats as usual, outside script testing. */
  legacy: boolean;
  lastMessage: { preview: string; direction: string; status: string } | null;
  window: { status: 'OPEN' | 'CLOSED' | 'UNKNOWN'; expiresAt: Date | null };
  tags: CustomerTagView[];
  /** A/B/C/D or empty, and why (shown when the pointer rests on the avatar). */
  grade: string; gradeReason: string;
};
export type UnmatchedNumber = { key: string; peerPhone: string | null; peerName: string; lastMessage: string; lastMessageAt: Date; reason: string; count: number };
export type PendingCustomer = { id: string; name: string; companyName: string; country: string; countryCode: string; source: string; leadGrade: string;
  purchaseType: string; productInterest: string; quantity: number | null; owner: { id: string; name: string }; assignedAt: Date | null; firstContactDueAt: Date | null;
  tags: CustomerTagView[]; gradeReason: string };
export type InboxPage = { query: z.infer<typeof inboxQuery>; conversations: InboxConversation[]; pending: PendingCustomer[]; pendingTotal: number;
  todo: TodoItem[]; todoTotal: number; hasMore: boolean; unmatchedTotal: number; numbers: UnmatchedNumber[]; sales: { id: string; name: string; role: string }[] };

/** Same owner narrowing as the conversation list, for queries written with Prisma. */
function ownerWhere(user: Actor, ownerId: string): Prisma.CustomerWhereInput {
  if (user.role !== 'ADMIN' || ownerId === 'mine') return { ownerId: user.id };
  return ownerId ? { ownerId } : {};
}

/** Search and tag narrowing for the lists written with Prisma (待首联, 待处理), as the conversation list does in SQL. */
function listWhere(user: Actor, query: z.infer<typeof inboxQuery>): Prisma.CustomerWhereInput {
  const search: Prisma.CustomerWhereInput = query.q ? { OR: [{ name: { contains: query.q } }, { companyName: { contains: query.q } }, { country: { contains: query.q } },
    { whatsapp: { contains: query.q } }, { phone: { contains: query.q } }, { tagLinks: { some: { tag: { name: { contains: query.q } } } } }] } : {};
  return { AND: [scope(user), ownerWhere(user, query.ownerId), search, query.tagId ? { tagLinks: { some: { tagId: query.tagId } } } : {}, gradeWhere(query.grades)] };
}

/** 待首联: the work queue's "new assignment, not contacted yet" customers, so the number matches 今日工作 and the top bar. */
const PENDING_LIMIT = 500;

/** Pending customers ranked like 今日工作 (late first, then good forms and soon deadlines), one page at a time. */
async function pendingCustomers(user: Actor, query: z.infer<typeof inboxQuery>, now: Date, pendingWhere: Prisma.CustomerWhereInput) {
  const rows = await db.customer.findMany({ where: { AND: [listWhere(user, query), pendingWhere] }, orderBy: [{ firstContactDueAt: 'asc' }, { id: 'asc' }], take: PENDING_LIMIT,
    select: { id: true, name: true, companyName: true, country: true, countryCode: true, source: true, leadGrade: true, leadGradeReason: true, purchaseType: true, productInterest: true, quantity: true,
      owner: { select: { id: true, name: true } }, assignedAt: true, firstContactDueAt: true, aiIntent: true, aiScore: true, lastInboundAt: true, lastContactAt: true } });
  const ranked = rows.map(c => ({ c, score: workPriority({ deadline: c.firstContactDueAt, firstContactPending: true, leadGrade: c.leadGrade, purchaseType: c.purchaseType,
    aiIntent: c.aiIntent, aiScore: c.aiScore, lastInboundAt: c.lastInboundAt, lastOutboundAt: null, lastFollowUpAt: null, lastContactAt: c.lastContactAt, staleQuoteSentAt: null }, now).score }))
    .sort((a, b) => b.score - a.score || (a.c.firstContactDueAt?.getTime() ?? Infinity) - (b.c.firstContactDueAt?.getTime() ?? Infinity) || a.c.id.localeCompare(b.c.id));
  const skip = (query.page - 1) * PAGE_SIZE, shown = ranked.slice(skip, skip + PAGE_SIZE);
  const ids=shown.filter(({c})=>c.purchaseType==='OTHER'||!c.purchaseType).map(({c})=>c.id);
  const [tags,legacy]=await Promise.all([
    tagsOf(shown.map(({ c }) => c.id)),
    ids.length ? db.customer.findMany({where:{...scope(user),id:{in:ids}},select:{id:true,manualFields:true,purchaseType:true,notes:true}}) : [],
  ]);
  const displayTypes=new Map(legacy.map(c=>[c.id,effectivePurchase(c)]));
  const pending = shown.map(({ c }): PendingCustomer => ({ id: c.id, name: c.name, companyName: c.companyName, country: c.country,
    countryCode: c.countryCode, source: c.source, leadGrade: c.leadGrade, purchaseType: displayTypes.get(c.id)??c.purchaseType, productInterest: choiceText(c.productInterest), quantity: c.quantity,
    owner: c.owner, assignedAt: c.assignedAt, firstContactDueAt: c.firstContactDueAt, tags: tags.get(c.id) ?? [], gradeReason: c.leadGradeReason }));
  return { pending, hasMore: ranked.length > skip + PAGE_SIZE };
}

export async function inboxConversations(user: Actor, input: unknown): Promise<InboxPage> {
  const query = inboxQuery.parse(input);
  const now = new Date();
  // The chips show their counts on every filter, so salespeople see new assignments and urgent customers while answering chats.
  const base = { AND: [scope(user), ownerWhere(user, query.ownerId)] };
  const replies = await pendingReplies(base);
  const pendingWhere = queueFilters(now, replies).new;
  const [pendingTotal, todoTotal] = await Promise.all([
    db.customer.count({ where: { AND: [base, pendingWhere] } }),
    todoCount(base, now, replies),
  ]);
  const totals = { pendingTotal, todoTotal, todo: [] as TodoItem[], pending: [] as PendingCustomer[] };
  if (query.filter === 'unmatched') return { query, conversations: [], ...totals, hasMore: false, ...(await unmatchedNumbers(user)), sales: await salesOptions(user) };
  if (query.filter === 'pending' || query.filter === 'todo') {
    const [page, sales] = await Promise.all([
      query.filter === 'pending' ? pendingCustomers(user, query, now, pendingWhere) : todoCustomers(user, listWhere(user, query), query, PAGE_SIZE, now, replies),
      salesOptions(user),
    ]);
    const unmatchedTotal = user.role === 'ADMIN' ? await db.whatsAppUnmatchedMessage.count({ where: { ...await allowedUnmatched(),status: 'PENDING', provider: { in: ['gupshup', 'cloud_api'] } } }) : 0;
    return { query, conversations: [], ...totals, ...('pending' in page ? { pending: page.pending } : { todo: page.todo }), hasMore: page.hasMore, unmatchedTotal, numbers: [], sales };
  }
  const rows = await conversationRows(user, query, { take: PAGE_SIZE + 1, skip: (query.page - 1) * PAGE_SIZE }, replies);
  const page = rows.slice(0, PAGE_SIZE), ids = page.map(row => row.customerId);
  const [customers, live, tags] = await Promise.all([
    ids.length ? db.customer.findMany({ where: { AND: [scope(user), { id: { in: ids } }] }, select: { id: true, name: true, companyName: true, country: true, countryCode: true, stage: true, leadGrade: true, leadGradeReason: true,
      firstContactDueAt: true, firstContactAt: true, inquiryAt: true, createdAt: true, owner: { select: { id: true, name: true } },
      whatsappMessages: { where:await readableHistoryMessages(db,ids),orderBy: [{ sentAt: 'desc' }, { id: 'desc' }], take: 1, select: { content: true, direction: true, messageType: true, status: true, fileName: true } } } }) : [],
    windows(ids),
    tagsOf(ids),
  ]);
  const byId = new Map(customers.map(customer => [customer.id, customer]));
  const conversations = page.flatMap((row): InboxConversation[] => {
    const customer = byId.get(row.customerId);
    if (!customer) return [];
    const last = customer.whatsappMessages[0];
    const window = serviceWindow(live.get(customer.id) ?? null, now);
    return [{ id: customer.id, name: customer.name, companyName: customer.companyName, country: customer.country, countryCode: customer.countryCode,
      stage: customer.stage, owner: customer.owner, lastMessageAt: row.lastMessageAt, unread: Number(row.unread),
      awaiting: replies.has(customer.id),
      firstContactOverdue: !replies.has(customer.id) && !customer.firstContactAt && !!customer.firstContactDueAt && customer.firstContactDueAt < now,
      legacy: isLegacyCustomer(customer),
      lastMessage: last ? { preview: messagePreview(last), direction: last.direction, status: last.status } : null,
      window: { status: window.conversationWindowStatus, expiresAt: window.conversationWindowExpiresAt }, tags: tags.get(customer.id) ?? [],
      grade: customer.leadGrade, gradeReason: customer.leadGradeReason }];
  });
  const unmatched = user.role === 'ADMIN' ? await db.whatsAppUnmatchedMessage.count({ where: { ...await allowedUnmatched(),status: 'PENDING', provider: { in: ['gupshup', 'cloud_api'] } } }) : 0;
  return { query, conversations, ...totals, hasMore: rows.length > PAGE_SIZE, unmatchedTotal: unmatched, numbers: [], sales: await salesOptions(user) };
}

async function salesOptions(user: Actor) {
  if (user.role !== 'ADMIN') return [];
  return db.user.findMany({ where: { isActive: true }, select: { id: true, name: true, role: true }, orderBy: [{ role: 'asc' }, { name: 'asc' }] });
}

/** Numbers whose messages could not be tied to one customer (shared or invalid numbers). Administrators link them. */
async function unmatchedNumbers(user: Actor) {
  requireAdmin(user, '未关联号码由管理员处理');
  const items = await db.whatsAppUnmatchedMessage.findMany({ where: { ...await allowedUnmatched(),status: 'PENDING', provider: { in: ['gupshup', 'cloud_api'] } },
    orderBy: { sentAt: 'desc' }, take: 301, select: { id: true, canonicalConversationId:true,provider:true,providerAccountId:true, peerPhone: true, peerName: true, content: true, sentAt: true, reason: true, conversationId: true } });
  const numbers = new Map<string, UnmatchedNumber>();
  for (const item of items) {
    const key = item.canonicalConversationId?'thread:'+item.canonicalConversationId:item.peerPhone||item.conversationId;
    const current = numbers.get(key);
    if (current) current.count++;
    else numbers.set(key, { key, peerPhone: item.peerPhone, peerName: item.peerName, lastMessage: item.content, lastMessageAt: item.sentAt, reason: item.reason, count: 1 });
  }
  return { numbers: [...numbers.values()], unmatchedTotal: items.length };
}

/** Customers an administrator may link a number to: same number first, then name/company matches. */
export async function linkCandidates(user: Actor, input: unknown) {
  requireAdmin(user, '未关联号码由管理员处理');
  const v = z.object({ key: z.string().trim().min(1).max(191), q: z.string().trim().max(100).default('') }).parse(input);
  const phone = v.key.startsWith('thread:')?(await db.whatsAppUnmatchedMessage.findFirst({where:{...await allowedUnmatched(),canonicalConversationId:v.key.slice(7),status:'PENDING'}}))?.peerPhone:canonicalPhone(v.key, undefined, true);
  const select = { id: true, name: true, companyName: true, country: true, stage: true, owner: { select: { name: true } } } as const;
  const [byPhone, bySearch] = await Promise.all([
    phone ? db.customer.findMany({ where: { deletedAt: null, OR: [{ phoneE164: phone }, { whatsappNormalized: phone.slice(1) }, { contactIdentities: { some: { kind: 'PHONE', normalized: phone } } }] }, select, take: 10 }) : [],
    v.q.length >= 2 ? db.customer.findMany({ where: { deletedAt: null, OR: [{ name: { contains: v.q } }, { companyName: { contains: v.q } }, { email: { contains: v.q } }] }, select, take: 10 }) : [],
  ]);
  const seen = new Set<string>();
  return { candidates: [...byPhone.map(c => ({ ...c, samePhone: true })), ...bySearch.map(c => ({ ...c, samePhone: false }))].filter(c => !seen.has(c.id) && !!seen.add(c.id)) };
}

/** Links every pending message from one number to the chosen customer; later messages follow automatically. */
export async function linkUnmatchedNumber(user: Actor, input: unknown) {
  requireAdmin(user, '未关联号码由管理员处理');
  const v=z.object({expected:z.array(z.object({id:z.string().min(1).max(191),version:z.string().datetime()})).max(200).optional(),key:z.string().min(1).max(191),action:z.enum(['link','create','ignore','reject']).default('link'),customerId:z.string().min(1).max(191).optional()}).parse(input);
  return retryTransaction(()=>db.$transaction(async tx=>{
    await lockIdentity(tx);
    const items=await tx.whatsAppUnmatchedMessage.findMany({where:{...await allowedUnmatched(tx),status:'PENDING',provider:{in:['gupshup','cloud_api']},
      ...(v.key.startsWith('thread:')?{canonicalConversationId:v.key.slice(7)}:{OR:[{peerPhone:v.key},{conversationId:v.key}]})},
      orderBy:[{sentAt:'asc'},{id:'asc'}],take:201});
    if(v.expected&&(items.length!==v.expected.length||items.some(i=>!v.expected!.some(e=>e.id===i.id&&e.version===i.updatedAt.toISOString()))))
      throw new HttpError(409,'未关联消息已变化，请重新核对');
    const first=items[0];
    if(!first)throw new HttpError(404,'这个号码没有待关联的消息');
    if(items.some(i=>i.provider!==first.provider||i.providerAccountId!==first.providerAccountId||i.conversationId!==first.conversationId))
      throw new HttpError(409,'该号码涉及多个业务账号，请按会话分别处理');
    if(items.length>200)throw new HttpError(409,'该会话超过 200 条，请先从数据质量页逐条处理');
    if(v.action==='ignore'||v.action==='reject'){
      await tx.whatsAppUnmatchedMessage.updateMany({where:{id:{in:items.map(i=>i.id)},status:'PENDING'},data:{status:v.action==='ignore'?'IGNORED':'REJECTED'}});
      await tx.identityAudit.create({data:{entityType:'INBOX_REVIEW',entityId:first.id,actorId:user.id,reason:v.action,detail:{ids:items.map(i=>i.id)}}});
      return {linked:0,customerId:null};
    }
    let customerId=v.customerId;
    if(v.action==='create'){
      const phone=canonicalPhone(first.peerPhone,undefined,true);
      if(!phone||first.direction!=='inbound'||(await resolveActiveContact({phones:[phone]},tx)).status!=='UNMATCHED')
        throw new HttpError(409,'号码不明确、已存在或命中回收站，请人工关联');
      customerId=await createInboundCustomer(tx,{phone,name:first.peerName,at:first.sentAt,referral:false});
    }
    if(!customerId)throw new HttpError(400,'请选择客户');
    for(const item of items)await assignMessageInTx(tx,{itemId:item.id,customerId,reason:'消息中心人工确认'},user);
    return {linked:items.length,customerId};
  },{timeout:30000}));
}

// Retry only rechecks unique existing mappings. It is never a create operation.
export async function retryUnmatchedNumbers(user:Actor,input:unknown) {
  requireAdmin(user);
  z.object({}).strict().parse(input??{});
  const result=await reconcilePendingIdentityMessages({limit:200},user);
  const remaining=await db.whatsAppUnmatchedMessage.count({where:{...await allowedUnmatched(),status:'PENDING',provider:{in:['gupshup','cloud_api']}}});
  return {createdCustomers:0,imported:result.imported,remaining};
}

const threadQuery = z.object({ businessKey:z.string().length(64).optional(),archive:z.string().min(1).max(191).optional(),focus:z.literal('1').optional(), conversationId:z.string().min(1).max(191).optional(), customerId: z.string().trim().min(1).max(191), before: z.string().trim().min(1).max(191).optional() });

/** One conversation: messages (oldest first), the customer's profile and what the composer may do. */
export async function inboxThread(user: Actor, input: unknown) {
  const {customerId,before,focus,conversationId:selected,businessKey:requested,archive:provided}=threadQuery.parse(input);
  await accessible(customerId, user);
  let conversationId=selected, archive=provided;
  if(archive&&(conversationId||requested))throw new HttpError(409,'历史记录与指定账号不匹配');
  // Pin a concrete conversation, even when there is only one. Never combine messages
  // from the default sender, an archive and a different business account.
  const account = requested
    ? (await waBusinesses(user, db, true)).find(o => o.mode !== 'REVOKED' && o.key === requested)
    : undefined;
  if(requested&&!account)throw new HttpError(403,'业务号已停用或无权访问');
  if(!conversationId&&!archive){
    const rooms=await db.whatsAppConversation.findMany({
      where:{contact:{customerId,status:{in:['MATCHED','MANUAL']},...(account?{provider:account.provider,accountId:account.accountId}:{}),
        ...await allowedWaContacts()}},
      select:{id:true},orderBy:[{lastMessageAt:'desc'},{id:'asc'}]});
    if(!focus&&rooms.length>1)throw new HttpError(409,'客户关联多个会话，请选择业务号和会话');
    if(rooms.length){
      const waiting=rooms.length>1?(await pendingReplies({...scope(user),id:customerId})).get(customerId):undefined;
      conversationId=waiting?.find(w=>rooms.some(r=>r.id===w.conversationId))?.conversationId||rooms[0].id;
    }else if(!account){
      const peers=await db.whatsAppMessage.findMany({where:{customerId,conversationId:null,...await readableHistoryMessages(db,[customerId])},
        distinct:['source','providerAccountId','waId'],orderBy:[{sentAt:'desc'},{id:'desc'}],select:{id:true},take:2});
      if(!focus&&peers.length>1)throw new HttpError(409,'客户关联多个历史号码，请从列表选择具体会话');
      archive=peers[0]?.id;
    }
  }
  const history=archive?await archiveSelector(user,customerId,archive):undefined;
  const archiveAccount = history
    ? (await waBusinesses(user, db, history)).find(o => o.key === businessKey(history.source, history.providerAccountId || 'archive'))
    : undefined;
  if (archiveAccount?.mode === 'REVOKED') throw new HttpError(403, '此业务号已停用');
  // An archive has a receiving identity but never a usable sending credential.
  const historyAlias = history ? archiveAccount?.alias || '历史 WhatsApp ' + maskAccount(history.providerAccountId || '') : '';
  const first=!conversationId&&!history;
  const connected = first && !requested
    ? (await waBusinesses(user, db, true)).filter(o => o.mode !== 'REVOKED' && o.connected)
    : [];
  const picked=requested||(first&&connected.length===1?connected[0].key:undefined);
  const timeline=conversationId||(history?(await db.whatsAppMessage.aggregate({where:history,_min:{id:true}}))._min.id:null);
  if (history && !timeline) throw new HttpError(409, '历史会话已变更，请重新打开');
  if (history && timeline) archive = timeline;
  const revision=await waRoomRevision(timeline);
  const [chat, customer, task, events, tags, mark, deals, suggestion] = await Promise.all([
    listWhatsAppMessages(customerId,user,before,conversationId,picked,history,first),
    db.customer.findUniqueOrThrow({ where: { id: customerId }, select: { id: true, name: true, companyName: true, country: true, countryCode: true, city: true,
      whatsapp: true, phone: true, phoneE164: true, language: true, contactTimezone:true, remarkName:true,stage: true, source: true, notes:true, manualFields:true, purchaseType: true, productInterest: true, productModel: true,
      quantity: true, inquiryAt: true, createdAt: true, whatsappOptInStatus: true, owner: { select: { id: true, name: true } },
      aiSummary: true, aiNextAction: true, aiLastAnalyzedAt: true, leadGrade: true, leadGradeReason: true, leadGradeSource: true, leadGradedAt: true,
      invalidReason: true, currency: true, autoTranslate: true } }),
    visibleLegacyTasks(user).then(visible => db.task.findFirst({
      where: { customerId, AND: visible, status: { not: 'DONE' } },
      orderBy: { dueDate: 'asc' }, select: { id: true, title: true, dueDate: true },
    })),
    db.stageHistory.findMany({ where: { customerId }, orderBy: { changedAt: 'desc' }, take: 4, select: { id: true, fromStage: true, toStage: true, changedAt: true, note: true, changedBy: true } }),
    tagsOf([customerId]),
    db.pendingMark.findUnique({ where: { customerId }, select: { note: true, dueAt: true } }),
    db.deal.count({ where: { customerId } }),
    // DeepSeek's newest open grade suggestion from a customer reply (accepted or dismissed from the avatar).
    db.outreachReply.findFirst({ where: { customerId, gradeSuggestionStatus: 'PENDING' }, orderBy: { receivedAt: 'desc' },
      select: { id: true, gradeSuggestion: true, reason: true, receivedAt: true } }),
  ]);
  // Who changed the stage: a person's name, or 系统 for message facts and deals recorded automatically.
  const actorIds = [...new Set(events.filter(e => !e.note.startsWith('SYSTEM')).map(e => e.changedBy))];
  const [actors, translated, restricted, scenes] = await Promise.all([
    actorIds.length ? db.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }) : [],
    storedTranslations(chat.messages.filter(m => m.messageType !== 'DELETED').map(m => m.id)),
    restrictedWaHistory([customerId]),
    sceneStates(),
  ]);
  const people = new Map(actors.map(u => [u.id, u.name] as const));
  const stageEvents = events.map(({ changedBy, ...e }) => ({ ...e, by: e.note.startsWith('SYSTEM') ? '系统' : people.get(changedBy) ?? '—' }));
  const messages = chat.messages.map(message => ({ id: message.id, direction: message.direction, messageType: message.messageType, content: message.content,
    status: message.status, delivery:message.delivery, source: message.source, sentAt: message.sentAt, fileName: message.fileName, mimeType: message.mimeType,
    attachmentMetadata: message.attachmentMetadata, mediaHref: messageMediaHref(message), translation: translated.get(message.id) ?? null }));
  const {notes,manualFields,...visibleCustomer}=customer;
  const hidden=restricted.has(customerId);
  if(hidden){visibleCustomer.aiSummary='';visibleCustomer.aiNextAction='';visibleCustomer.aiLastAnalyzedAt=null;}
  if(revision!==await waRoomRevision(timeline))throw new HttpError(409,'会话内容已更新，请刷新后重新核对');
  return { activeRoom:conversationId,archive,customer: { ...visibleCustomer, purchaseType:effectivePurchase({notes,manualFields,purchaseType:customer.purchaseType}), productInterest:choiceText(customer.productInterest), legacy: isLegacyCustomer(customer), hasDeal: deals > 0 }, nextTask: task, stageEvents, tags: tags.get(customerId) ?? [], pendingMark: mark,
    gradeSuggestion: !hidden && suggestion && suggestion.gradeSuggestion && suggestion.gradeSuggestion !== customer.leadGrade ? suggestion : null,
    messages, nextCursor: chat.nextCursor,
    window: { status: chat.conversationWindowStatus, expiresAt: chat.conversationWindowExpiresAt, lastCustomerMessageAt: chat.lastCustomerMessageAt },
    sending: { revision,recipient:chat.recipient,configured: chat.configured, businessNumber:chat.businessNumber,provider:chat.provider, templates:chat.templates,
      businessKey:chat.businessKey,businessVersion:chat.businessVersion,alias:historyAlias || chat.alias,brand:archiveAccount?.brand || chat.brand,reason:chat.reason, optedOut: customer.whatsappOptInStatus === 'OPTED_OUT' },
    ai: {configured:scenes.reply_draft,scenes} };
}
