import { z } from 'zod';
import { db } from '@/lib/db';
import { Actor, HttpError, requireAdmin, scope } from '@/lib/auth';
import { isQualified } from '@/lib/metrics';
import { contactTurns, type ContactRoom, type ContactOptions } from '@/lib/contact-turns';
import { readConfig } from '@/lib/outreach';
import { policyFor } from '@/lib/crm-policy';
import { legacyWaRows } from './wa-legacy-visibility';
import { allowedWaContacts } from './wa-visibility';
import { customerRedactions, visibleLegacyLeads } from './legacy-customer-service';
import { countryCodeOf } from '@/lib/phone-country';
import { ENTRY_CHANNELS, ENTRY_TIME_SOURCE, customerZone, entryChannel, entryLabel, entryOf, inWorkHours, offsetLabel, waitText, workHoursOf, workHoursText } from '@/lib/entry-time';
import { stages } from '@/lib/constants';

const MINUTE = 60_000, DAY = 86_400_000;
/** A customer can have multiple independent business numbers. Use the same
 * confirmed replies and human/automatic classification as the time reports.
 * Never match an outbound by customer id or timestamp alone. */
async function journeyContacts(user: Actor, customerId: string, restricted: boolean, opt: ContactOptions) {
  const [rows, reviews] = await Promise.all([
    db.whatsAppMessage.findMany({
      where: { ...await legacyWaRows(customerId, user), sentAt: { gte: opt.period.start, lte: opt.now },
        direction: { in: ['INBOUND','OUTBOUND'] } },
      select: {
        id:true, direction:true, sentAt:true, content:true, messageType:true, status:true,
        countsContact:true, countsReply:true, requestId:true, sentById:true, readAt:true, deliveredAt:true,
        providerAccountId:true, source:true, waId:true, conversationId:true,
        providerMessageId:true, waMessageId:true, sourceMessageId:true,
        inboundItem:{select:{conversationId:true,customerId:true,answeredBy:true}},
      }, orderBy: [{ sentAt: 'asc' }, { id: 'asc' }],
    }),
    restricted ? [] : db.outreachReply.findMany({
      where: {customerId,customer:scope(user),receivedAt:{lte:opt.now}},
      select:{groupKey:true,quality:true,needsHuman:true,humanEdited:true,judgedBy:true,judgeStatus:true},
    }),
  ]);
  const ids = [...new Set(rows.flatMap(r=>r.inboundItem?.conversationId || r.conversationId || []))];
  const bound = ids.length ? await db.whatsAppConversation.findMany({
    where: { id:{in:ids}, contact:{customerId,status:{in:['MATCHED','MANUAL']},...await allowedWaContacts()} },
    select:{id:true,contact:{select:{provider:true,accountId:true,peerId:true}}},
  }) : [];
  const canonical = new Map(bound.map(b=>[b.id,b.contact]));
  const rooms = new Map<string,ContactRoom>();
  const byId = new Map(rows.map(row=>[row.id,row]));
  for(const m of rows){
    const cid=m.inboundItem?.conversationId || m.conversationId;
    const contact=cid?canonical.get(cid):null;
    if (m.inboundItem && (m.inboundItem.customerId!==customerId ||
        (m.conversationId && m.conversationId!==m.inboundItem.conversationId))) continue;
    if (cid && (!contact || (m.providerAccountId && contact.accountId!==m.providerAccountId))) continue;
    // Import adapters may use a generic source. An explicit business provider
    // that contradicts the canonical room cannot be a witness for that room.
    if (contact && ['cloud_api','gupshup'].includes(m.source) && contact.provider!==m.source) continue;
    const account=m.providerAccountId || contact?.accountId;
    const peer=m.waId || contact?.peerId;
    const identityKnown=!!account?.trim()&&!!peer?.trim()&&!/^(primary|NOT_CONNECTED|unknown)$/i.test(account.trim());
    const key=JSON.stringify([cid,contact?.provider || m.source,account,peer]);
    const room:ContactRoom=rooms.get(key) || {id:key,href:key,label:'WhatsApp',platform:'WHATSAPP',
      unpaired:!cid&&!identityKnown,messages:[]};
    room.messages.push({
      id:m.id,direction:m.direction==='INBOUND'?'INBOUND':'OUTBOUND',sentAt:m.sentAt,
      content:m.content,messageType:m.messageType,status:m.status,countsContact:m.countsContact,
      countsReply:m.countsReply,bos:!!m.requestId,senderId:m.sentById,templateName:null,
      externalKey:m.waMessageId||m.providerMessageId||m.sourceMessageId,answeredBy:m.inboundItem?.answeredBy,
    });
    rooms.set(key,room);
  }
  const turns=contactTurns({rooms:[...rooms.values()],reviews:new Map(reviews.map(r=>[r.groupKey,r]))},opt);
  const first=turns.first;
  const message=first&&rooms.get(first.href)?.messages.find(m=>m.direction==='OUTBOUND'&&
    m.countsContact!==false&&+m.sentAt===+first.at&&['SENT','DELIVERED','READ'].includes(m.status.toUpperCase()));
  const firstReply=turns.events.filter(m=>m.mode==='replies').sort((a,b)=>+a.at-+b.at)[0];
  return {firstOut:message?byId.get(message.id):undefined,firstReply};
}

export async function workHoursSettings() {
  const s = await db.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { timezone: true, workStartHour: true, workEndHour: true } });
  return { timezone: s.timezone, hours: workHoursOf(s) };
}

const hoursInput = z.object({ start: z.coerce.number().int().min(0).max(23), end: z.coerce.number().int().min(1).max(24) })
  .refine(v => v.start < v.end, '下班时间要晚于上班时间');
/** 工作时间: when the one person answering is at work, in the company's time zone. Administrators only. */
export async function updateWorkHours(user: Actor, input: unknown) {
  requireAdmin(user);
  const v = hoursInput.parse(input);
  await db.setting.update({ where: { id: 'system' }, data: { workStartHour: v.start, workEndHour: v.end } });
  return { hours: v, label: workHoursText(v) };
}

/**
 * The customer's way in and what happened after, in order: 进线 → 评级 → 第一条消息 (how long the lead waited) →
 * 送达 / 已读 → 客户回复 → 报价 → 成交 or 流失. Times are the company's; the entry is also given in the customer's own time.
 */
export async function customerJourney(user: Actor, customerId: string, now = new Date()) {
  const [settings,leads,blocked] = await Promise.all([
    db.setting.findUniqueOrThrow({where:{id:'system'},select:{timezone:true,workStartHour:true,workEndHour:true,outreachConfig:true,crmPolicy:true}}),
    visibleLegacyLeads(user,[customerId]),customerRedactions(user,[customerId]),
  ]);
  const restricted=blocked.has(customerId);
  const timezone=settings.timezone, hours=workHoursOf(settings), policy=policyFor(settings);
  const c = await db.customer.findFirst({ where: { id: customerId, ...scope(user) }, select: {
    id: true, name: true, country: true, countryCode: true, phone: true, whatsapp: true, waId: true, source: true, sourceDetail: true,
    inquiryAt: true, createdAt: true, leadGrade: true, leadGradeReason: true, leadGradeSource: true, leadGradedAt: true, stage: true,
    isQualified: true, manualContactAt:true, firstContactAt: true, contactedAt: true, quotedAt: true, lostAt: true, invalidReason: true,
    submissions: { select: { occurredAt: true, ordinal: true }, orderBy: { ordinal: 'asc' } },
    metaLeadEvents: { select: { metaCreatedAt: true, createdAt: true }, take: 1 },
    leadAttributions: { where:leads, orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }], take: 1, select: { source: true, adName: true, campaignName: true, formName: true } },
    deals: { select: { dealDate: true }, orderBy: { dealDate: 'asc' }, take: 1 },
    quotations: { where: { status: 'SENT' }, select: { sentAt: true, createdAt: true }, orderBy: { createdAt: 'asc' }, take: 1 },
  } });
  if (!c) throw new HttpError(404, '客户不存在或无权查看');
  const entry = entryOf(c, timezone);
  const {firstOut,firstReply}=await journeyContacts(user,customerId,restricted,{
    now,skipTiming:true,groupMinutes:readConfig(settings.outreachConfig).groupMinutes,
    period:{start:entry.estimated?new Date(0):entry.at,end:new Date(+now+1)},
    calendar:policy.reply,contact:policy.contact,
  });
  const attribution = c.leadAttributions[0];
  const channel = entryChannel({ source: c.source, submissions: c.submissions.length, formEvents: c.metaLeadEvents.length, ctwa: attribution?.source === 'CTWA' });
  const sourceDetail=restricted?'':c.sourceDetail;
  const ad = attribution?.adName || attribution?.campaignName || attribution?.formName || sourceDetail;
  const zone = customerZone(countryCodeOf(c));
  const minutes = (from: Date, to: Date) => Math.max(0, (to.getTime() - from.getTime()) / MINUTE);
  const tone = (m: number) => m <= 30 ? 'fast' as const : m > 120 ? 'slow' as const : 'plain' as const;
  type Step = { title: string; detail: string; at: Date | null; gap?: string; tone?: 'fast' | 'slow' | 'plain'; open?: boolean };
  const steps: Step[] = [];

  const entryDetail = channel === 'FORM' ? `提交广告表单${ad ? ` · ${ad}` : ''}`
    : channel === 'CTWA' ? `点广告后发 WhatsApp${ad ? ` · ${ad}` : ''}`
      : channel === 'WHATSAPP' ? '客户直接发 WhatsApp' : `手动录入${sourceDetail ? ` · ${sourceDetail}` : ''}`;
  steps.push({ title: '进线', detail: entryDetail, at: entry.at });
  for (const again of c.submissions.slice(1)) steps.push({ title: `再次进线（第 ${again.ordinal} 次留资）`, detail: '进线时间仍按第一次算', at: again.occurredAt });
  if (c.leadGrade) steps.push({ title: `${c.leadGradeSource === 'AI' ? 'AI' : c.leadGradeSource === 'RULE' ? '按规则' : ''}评级 ${c.leadGrade}`, detail: restricted?'—':c.leadGradeReason.slice(0, 120) || '—', at: c.leadGradedAt });

  const contactAt = firstOut?.sentAt ?? c.manualContactAt ?? (restricted?null:c.firstContactAt??c.contactedAt);
  if (contactAt) {
    const waited = minutes(entry.at, contactAt);
    steps.push({ title: '第一条消息', detail: firstOut ? (firstOut.sentById ? '在 BOS 里发出' : '手机或历史消息') : '记录的首次联系', at: contactAt,
      gap: entry.estimated ? undefined : `${waited > 5 ? '等了 ' : ''}${waitText(waited)}`, tone: entry.estimated ? undefined : tone(waited) });
    if (firstOut?.readAt) steps.push({ title: '已读', detail: 'WhatsApp 已读回执', at: firstOut.readAt, gap: waitText(minutes(firstOut.sentAt, firstOut.readAt)), tone: 'plain' });
    else if (firstOut?.deliveredAt) steps.push({ title: '已送达', detail: '还没读', at: firstOut.deliveredAt });
  }
  if (firstReply) {
    const qualification=isQualified(c)?'当前已成为有效客户':c.stage==='INVALID'||c.isQualified===false?'当前为无效客户':'有效性尚未确认';
    steps.push({ title: '客户回复', detail: `同一会话已核实真人回复 · ${qualification}`, at: firstReply.at,
      gap: firstReply.minutes===undefined?undefined:waitText(firstReply.minutes), tone: 'plain' });
  }
  const quoteAt = c.quotations[0]?.sentAt ?? c.quotations[0]?.createdAt ?? c.quotedAt;
  if (quoteAt) steps.push({ title: '已报价', detail: '价格来自产品库的报价单', at: quoteAt });
  if (c.deals[0]) steps.push({ title: '成交', detail: `从进线到成交 ${Math.max(0, Math.round((c.deals[0].dealDate.getTime() - entry.at.getTime()) / DAY))} 天`, at: c.deals[0].dealDate });
  else if (['LOST', 'PAUSED', 'INVALID'].includes(c.stage)) steps.push({ title: stages[c.stage as keyof typeof stages], detail: c.invalidReason || '—', at: c.lostAt });
  else if (!contactAt) steps.push({ title: '还没联系', detail: `已经等了 ${waitText(minutes(entry.at, now))}`, at: null, open: true });
  else if (!firstReply) steps.push({ title: '等客户回复', detail: zone ? `客户那边现在是 ${entryLabel(now, zone)}` : '—', at: null, open: true });

  steps.sort((a, b) => (a.at && b.at ? a.at.getTime() - b.at.getTime() : a.at ? -1 : b.at ? 1 : 0));
  return {
    timezone, hours,
    entry: {
      at: entry.at, exact: entry.exact, estimated: entry.estimated,
      company: entryLabel(entry.at, timezone, entry.exact),
      local: zone && entry.exact ? { label: entryLabel(entry.at, zone), zone, offset: offsetLabel(entry.at, zone), country: c.country } : null,
      offHours: entry.exact && !inWorkHours(entry.at, timezone, hours),
      channel, channelLabel: ENTRY_CHANNELS[channel],
      source: entry.estimated ? '没有询盘时间，用录入系统的时间代替（估算），分析里按估算处理' : entry.exact ? ENTRY_TIME_SOURCE[channel] : '只有日期、没有钟点（手动选的日期或导入的表格），按小时的分析不算它',
    },
    steps: steps.map(s => ({ ...s, label: s.at ? entryLabel(s.at, timezone) : '现在' })),
  };
}
export type CustomerJourney = Awaited<ReturnType<typeof customerJourney>>;
