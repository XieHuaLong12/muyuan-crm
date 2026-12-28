import { db } from '@/lib/db';
import { socialPending,socialListConditions } from './social-inbox-service';
import { scope, type Actor } from '@/lib/auth';
import { authorizedReplies } from './crm-queue-service';
import { AD_LEAD_FRESH_HOURS, sources } from '@/lib/constants';
import { ringFor, type RingMode } from '@/lib/lead-grade';
import { getReminders } from './workflow-service';
import { firstContactFocus } from './sales-team-service';
import { TEST_LEAD_NOTE } from './meta-lead-service';
import { todayWorkCounts } from './bos-sales-service';
import { inboxUnreadSnapshot, ownMessages } from './inbox-rooms-service';
import { currentCustomers } from '@/lib/customer-group';

export type NotificationItem = {
  id: string;
  kind: 'POOL_LEAD' | 'NEW_LEAD' | 'ASSIGNED' | 'FIRST_CONTACT_OVERDUE' | 'REPEAT_SUBMISSION' | 'TASK_DUE' | 'TASK_OVERDUE' | 'LEAD_NEEDS_HUMAN' | 'NEW_MESSAGE';
  title: string;
  body: string;
  href: string;
  at: string;
  urgent: boolean;
  /** Leads: 'loop' rings until someone opens or dismisses it (and stays pinned), 'once' chimes, 'none' stays quiet. */
  ring?: RingMode;
  /** Shared with the server's phone push for the same event, so a device shows one notification, not two. */
  tag?: string;
};

const WINDOW_MS = 24 * 3600_000;
const sourceLabel = (source: string) => sources[source as keyof typeof sources] ?? source;

// 同一轮通知的两个角标共用当前用户的待回复快照。下次请求重新核对客户归属和渠道权限。
async function workSummary(user: Actor, now: Date) {
  const [settings, replies] = await Promise.all([
    db.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { adLeadFirstContactMinutes: true, timezone: true } }),
    authorizedReplies(user, scope(user)),
  ]);
  const [focus, todayWork] = await Promise.all([
    firstContactFocus(user, replies),
    user.role === 'ADMIN' ? { today: 0, todayOverdue: 0 } : todayWorkCounts(user, now, { timezone: settings.timezone, replies }),
  ]);
  return { settings, focus, todayWork };
}

/**
 * One cheap feed the browser polls every ~20 seconds. Items carry stable ids so the client shows each
 * event once (in-page toast, sound, desktop notification), and counts drive the top-bar badges.
 */
export async function notificationFeed(user: Actor) {
  const admin = user.role === 'ADMIN';
  const now = new Date(), since = new Date(now.getTime() - WINDOW_MS);
  // Administrators see every reminder in the bell count, but are only interrupted for their own work:
  // other people's tasks are announced to the people who own them.
  const personal: Actor = { ...user, role: 'SALES' };
  const unread = inboxUnreadSnapshot(user);
  const {where:unreadSocial}=socialListConditions(user,{status:'UNREAD'});
  const [{ settings, focus, todayWork }, reminders, ownReminders, assignments, poolRows, oldestPool, humanEvents, unreadConversations, newMessages, autoAssigned, social] = await Promise.all([
    workSummary(user, now),
    getReminders(user),
    admin ? getReminders(personal) : Promise.resolve(null),
    db.customerAssignment.findMany({
      where: { toOwnerId: user.id, actorId: { not: user.id }, assignedAt: { gte: since }, customer: { deletedAt: null, ownerId: user.id, pendingAssignment: false } },
      orderBy: { assignedAt: 'desc' }, take: 20,
      include: { customer: { select: { id: true, name: true, country: true, assignedAt: true, firstContactDueAt: true, leadGrade: true, leadGradeReason: true } } },
    }),
    admin ? db.customer.findMany({ where: { deletedAt: null, historyState:null, pendingAssignment: true, createdAt: { gte: since }, AND: [currentCustomers] }, orderBy: { createdAt: 'desc' }, take: 20,
      select: { id: true, name: true, country: true, source: true, productInterest: true, createdAt: true, leadGrade: true, leadGradeReason: true } }) : Promise.resolve([]),
    admin ? db.customer.findFirst({ where: { deletedAt: null, historyState:null, pendingAssignment: true, AND: [currentCustomers] }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }) : Promise.resolve(null),
    admin ? db.metaLeadEvent.findMany({ where: { status: 'FAILED', createdAt: { gte: since }, OR: [{ error: { contains: 'AMBIGUOUS' } }, { error: { contains: '缺少可确认' } }] },
      orderBy: { createdAt: 'desc' }, take: 10, select: { leadgenId: true, error: true, createdAt: true } }) : Promise.resolve([]),
    // Match the visible inbox total without turning team messages into personal alerts.
    Promise.all([unread, db.socialThread.count({ where: unreadSocial })]).then(([rooms, count]) => rooms.total + count),
    unread.then(({ personal }) => ownMessages(user, since, personal)),
    // Administrators also hear about fresh leads the rules assigned straight to a salesperson.
    admin ? db.leadAlert.findMany({ where: { kind: 'NEW', createdAt: { gte: since }, customer: { deletedAt: null, pendingAssignment: false, OR: [{ inquiryAt: { gte: new Date(now.getTime() - AD_LEAD_FRESH_HOURS * 3600_000) } }, { inquiryAt: null }] } },
      orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, createdAt: true, customer: { select: { id: true, name: true, country: true, leadGrade: true, leadGradeReason: true, owner: { select: { name: true } } } } } }) : Promise.resolve([]),
    socialPending(user),
  ]);
  const items: NotificationItem[] = [];
  for(const task of social.filter(t=>t.pendingSince>=since || t.category==='COMPLAINT')
    .sort((a,b)=>+b.pendingSince-+a.pendingSince).slice(0,30)) {
    items.push({
      id:'social:'+task.id+':'+task.pendingSince.getTime(),kind:'NEW_MESSAGE',
      title:task.category==='COMPLAINT'?'投诉待处理':task.kind==='COMMENT'?'评论待处理':'私信待回复',
      at:task.pendingSince.toISOString(),body:[task.brand,task.assetName,task.name||'待确认访客'].filter(Boolean).join(' · '),
      href:task.href,urgent:task.category==='COMPLAINT',ring:'none',
    });
  }
  const created=await db.leadAlert.findMany({where:{kind:'MANUAL_NEW',createdAt:{gte:since},customer:{deletedAt:null,ownerId:user.id,historyState:null}},include:{customer:{select:{name:true}}},orderBy:{createdAt:'desc'},take:30});
  for(const a of created)items.push({id:'new:'+a.id,kind:'NEW_LEAD',title:'新建客户',body:a.customer.name,href:'/customers/'+a.customerId,urgent:false,ring:'none',at:a.createdAt.toISOString()});
  const gradeTitle = (grade: string) => grade ? `${grade} 级` : '';
  for (const c of poolRows) {
    const ring = ringFor(c.leadGrade);
    items.push({ id: `pool:${c.id}`, kind: 'POOL_LEAD', title: `${gradeTitle(c.leadGrade)}新线索待分配`, urgent: ring === 'loop', ring, tag: `lead:${c.id}`, at: c.createdAt.toISOString(), href: '/customers?assign=pending',
      body: [c.name, c.country, c.leadGradeReason || [sourceLabel(c.source), c.productInterest].filter(Boolean).join(' · ')].filter(Boolean).join(' · ') });
  }
  for (const a of autoAssigned) {
    const c = a.customer;
    items.push({ id: `lead:${a.id}`, kind: 'NEW_LEAD', title: `${gradeTitle(c.leadGrade)}新线索 · 已分配给 ${c.owner.name}`, urgent: false, ring: c.leadGrade === 'D' ? 'none' : 'once', tag: `lead:${c.id}`,
      at: a.createdAt.toISOString(), href: `/customers/${c.id}`, body: [c.name, c.country, c.leadGradeReason].filter(Boolean).join(' · ') });
  }
  for (const a of assignments) {
    const due = a.customer.firstContactDueAt, assigned = a.customer.assignedAt;
    const minutes = due && assigned && a.customer.assignedAt?.getTime() === a.assignedAt.getTime() ? Math.round((due.getTime() - assigned.getTime()) / 60000) : null;
    const quick = minutes !== null && minutes <= 120;
    // A fresh ad lead with a short deadline rings until opened, unless its form graded it C or D.
    const ring: RingMode = quick && ringFor(a.customer.leadGrade) === 'loop' ? 'loop' : 'once';
    items.push({ id: `assign:${a.id}`, kind: 'ASSIGNED', title: `新分配客户${a.customer.leadGrade ? ` · ${a.customer.leadGrade} 级` : ''}`, at: a.assignedAt.toISOString(), href: `/customers/${a.customer.id}`,
      urgent: quick, ring, tag: `assign:${a.customer.id}`,
      body: `${a.customer.name}${a.customer.country ? ` · ${a.customer.country}` : ''}${minutes === null ? '' : quick ? ` · 请在 ${minutes} 分钟内联系` : ' · 请按首联要求联系'}${a.customer.leadGradeReason ? ` · ${a.customer.leadGradeReason}` : ''}` });
  }
  for (const r of ownReminders ?? reminders) {
    const key = r.task.automationKey ?? '';
    const firstContact = key.startsWith('first-contact:'), repeat = key.startsWith('resubmit:');
    // A new assignment already announced itself; its first-contact reminder only matters once overdue.
    if (firstContact && r.kind === 'EARLY') continue;
    const kind: NotificationItem['kind'] = repeat ? 'REPEAT_SUBMISSION' : firstContact ? 'FIRST_CONTACT_OVERDUE' : r.kind === 'OVERDUE' ? 'TASK_OVERDUE' : 'TASK_DUE';
    const title = repeat ? (r.kind === 'OVERDUE' ? '再次留资的客户还没有联系' : '老客户再次留资') : firstContact ? '首次联系已超时' : r.kind === 'OVERDUE' ? '任务已到期' : '任务即将到期';
    items.push({ id: `reminder:${r.id}`, kind, title, at: r.remindAt.toISOString(), urgent: repeat || firstContact || r.kind === 'OVERDUE',
      ...(repeat && r.kind !== 'OVERDUE' && r.task.customer ? { ring: 'loop' as const, tag: `repeat:${r.task.customer.id}` } : {}),
      href: r.task.customer ? `/customers/${r.task.customer.id}` : '/tasks', body: r.task.title });
  }
  for (const e of humanEvents) {
    const testLead = e.error.includes(TEST_LEAD_NOTE);
    items.push({ id: `lead-human:${e.leadgenId}`, kind: 'LEAD_NEEDS_HUMAN', title: testLead ? '收到 Meta 测试线索' : '广告线索需要人工处理', urgent: false, at: e.createdAt.toISOString(),
      href: '/growth/intake', body: testLead ? '接入已打通；测试工具的占位数据没有联系方式，不会建客户' : e.error.includes('AMBIGUOUS') ? '联系方式对应多个客户，请认领到正确的客户' : '线索缺少可确认的手机号或邮箱，请人工认领' });
  }
  const media: Record<string, string> = { IMAGE: '[图片]', VIDEO: '[视频]', AUDIO: '[语音]', VOICE: '[语音]', DOCUMENT: '[文件]', STICKER: '[贴纸]' };
  for (const m of newMessages) {
    const text = /^\[[^\]]*\]$/.test(m.content.trim()) || !m.content.trim() ? media[m.messageType] ?? '[消息]' : m.content;
    items.push({ id: `message:${m.id}`, kind: 'NEW_MESSAGE', title: `${m.name} 发来新消息`, urgent: false, at: new Date(m.sentAt).toISOString(),
      href: `/messages?customer=${encodeURIComponent(m.customerId)}` + ('conversationId' in m && typeof m.conversationId==='string' && m.conversationId?'&conversation='+encodeURIComponent(m.conversationId):'&archive='+encodeURIComponent(m.id)), body: text.length > 120 ? `${text.slice(0, 120)}…` : text });
  }
  items.push(...await (await import('./crm-warning-service')).activeWarnings(user,now,since));
  items.sort((a, b) => b.at.localeCompare(a.at));
  return {
    viewerId: user.id,
    viewerRole: user.role,
    at: now.toISOString(),
    adLeadMinutes: settings.adLeadFirstContactMinutes,
    counts: { reminders: reminders.length, pendingFirstContact: focus.pending, overdueFirstContact: focus.overdue, pool: focus.pool, poolOldestAt: oldestPool?.createdAt.toISOString() ?? null, ...todayWork, unreadConversations },
    items,
  };
}
export type NotificationFeed = Awaited<ReturnType<typeof notificationFeed>>;
