import { visibleLegacyFollowUps } from './wa-legacy-visibility';
import { customerRedactions } from './legacy-customer-service';
import { manualChanges } from './crm-fields-service';
import { identityKey } from '@/lib/contact-identity';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { Actor, HttpError, scope, requireAdmin } from '@/lib/auth';
import { canonicalPhone, canonicalEmail } from '@/lib/contact-identity';
import { withPhoneCountry } from '@/lib/phone-country';
import { customerSchema, dealSchema, followSchema, dealPatchSchema, reasonSchema, followPatchSchema, reasonRequiredStages } from '@/lib/validation';
import { localDate, dayKey } from '@/lib/time';
import { dealTimeInput, inquiryDate, parseInquiryDate } from '@/lib/customer-date';
import type { DealTimeSource } from './order-attribution-service';
import { normalizeWhatsApp } from '@/lib/whatsapp';
import { retryTransaction } from '@/lib/transaction-retry';
import { qualifiedFeedback } from './advertising-feedback-service';
import { stageQualifies, stages } from '@/lib/constants';
import { ensureOrderForDeal, syncOrderForDeal, cancelOrderInTx } from './order-service';
import { lockCustomer, lockIdentity, rememberCustomerContacts } from './contact-identity-service';

export const normalizePhone = normalizeWhatsApp;

type Tx = Prisma.TransactionClient;
type ContactInput = { email?: string | null; phone?: string | null; whatsapp?: string | null; countryCode?: string | null };
export type DuplicateCustomer = {
  id: string; name: string; email: string; phone: string; whatsapp: string;
  ownerId: string; ownerName: string; pendingAssignment: boolean;
};

const workflow = () => import('./workflow-service');

function contactKeys(input: ContactInput) {
  const email = canonicalEmail(input.email);
  const phones = [canonicalPhone(input.phone, input.countryCode), canonicalPhone(input.whatsapp, input.countryCode, true)]
    .filter((value): value is string => !!value);
  return { email, phones };
}

/**
 * Possible duplicates by canonical email or phone, including historical aliases.
 * Uses the indexed keys; only customers whose keys were never computed are compared in memory.
 */
export async function duplicates(input: ContactInput, exclude?: string, client: Tx = db): Promise<DuplicateCustomer[]> {
  const { email, phones } = contactKeys(input);
  if (!email && !phones.length) return [];
  const identityFilters: Prisma.ContactIdentityWhereInput[] = [
    ...(email ? [{ kind: 'EMAIL', normalized: email }] : []),
    ...(phones.length ? [{ kind: 'PHONE', normalized: { in: phones } }] : []),
  ];
  const keyFilters: Prisma.CustomerWhereInput[] = [
    ...(email ? [{ emailNormalized: email }] : []),
    ...(phones.length ? [{ phoneE164: { in: phones } }] : []),
  ];
  const aliases = await client.contactIdentity.findMany({ where: { OR: identityFilters }, select: { customerId: true } });
  const keyed = await client.customer.findMany({ where: { OR: keyFilters }, select: { id: true } });
  const legacy = await client.customer.findMany({
    where: { contactKeysAt: null, deletedAt: null, OR: [{ phone: { not: '' } }, { whatsapp: { not: '' } }, { email: { not: '' } }] },
    select: { id: true, email: true, phone: true, whatsapp: true, countryCode: true },
  });
  const legacyMatches = legacy.filter(c => {
    const keys = contactKeys(c);
    return (email && keys.email === email) || keys.phones.some(phone => phones.includes(phone));
  });
  const ids = new Set([...aliases.map(a => a.customerId), ...keyed.map(c => c.id), ...legacyMatches.map(c => c.id)]);
  if (exclude) ids.delete(exclude);
  if (!ids.size) return [];
  const rows = await client.customer.findMany({
    where: { id: { in: [...ids] }, deletedAt: null },
    select: { id: true, name: true, email: true, phone: true, whatsapp: true, ownerId: true, pendingAssignment: true, owner: { select: { name: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map(({ owner, ...row }) => ({ ...row, ownerName: owner.name }));
}

/**
 * Administrators see the matching customers and may deliberately keep both records.
 * Salespeople only see their own matches and who holds the others, so a conflict can be escalated.
 */
function duplicateError(dup: DuplicateCustomer[], user: Actor) {
  if (user.role === 'ADMIN') return new HttpError(409, '发现可能重复客户', { potentialDuplicate: true, canForce: true, customers: dup });
  const own = dup.filter(d => d.ownerId === user.id && !d.pendingAssignment);
  return new HttpError(409,own.length?'请使用自己负责的已有档案':'联系方式需要管理员确认归属',{potentialDuplicate:true,canForce:false,customers:own});
}

export async function accessible(id: string, user: Actor) {
  const c = await db.customer.findFirst({ where: { id, ...scope(user) }, include: { deals: true } });
  if (!c) throw new HttpError(404, '客户不存在或无访问权限');
  return c;
}

type SaveOptions = {
  onSaved?: (tx: Tx, customerId: string) => Promise<void>;
  /** Automatically received lead: the owner comes from the assignment rules, not from the input. */
  intake?: { channel: string; preferredOwnerEmail?: string | null };
};

export async function saveCustomer(input: unknown, user: Actor, id?: string, options: SaveOptions = {}) {
  // A blank country follows the WhatsApp number's calling code (86… is China).
  const v = withPhoneCountry(customerSchema.parse(input));
  const admin = user.role === 'ADMIN';
  const old = id ? await accessible(id, user) : null;
  if (old && v.expectedUpdatedAt && old.updatedAt.getTime() !== new Date(v.expectedUpdatedAt).getTime()) {
    throw new HttpError(409, '客户资料已被其他人修改，请刷新后再保存');
  }
  if (v.stage === 'WON' && !old?.deals.length) throw new HttpError(400, '请先保存客户，再通过新增成交订单进入已成交');
  if (old?.deals.length && v.stage !== 'WON') throw new HttpError(400, '已有成交订单的客户保留已成交阶段');
  if (!admin && v.ownerId !== user.id) throw new HttpError(403, '只能管理自己的客户');
  // A redacted source is not an instruction to erase the original attribution.
  if (old && admin && old.sourceDetail && !v.sourceDetail && old.source === v.source &&
      (await customerRedactions(user,[old.id])).has(old.id)) v.sourceDetail = old.sourceDetail;
  if (old && !admin) {
    // Where and when a lead came from drives attribution and the salesperson's own metrics.
    v.inquiryAt = undefined;
    v.source = old.source as typeof v.source;
    v.sourceDetail = old.sourceDetail;
  }
  if (!await db.user.findFirst({ where: { id: v.ownerId, ...(old?.ownerId === v.ownerId ? {} : { isActive: true }) } })) {
    throw new HttpError(400, '负责人不存在或账号已停用');
  }
  const stageChanged = !old || old.stage !== v.stage;
  if (stageChanged && reasonRequiredStages.includes(v.stage) && !v.invalidReason.trim()) {
    throw new HttpError(400, '标记为暂不需要、已流失或无效客户时，请填写原因');
  }

  // Duplicate checks only look at contact keys this save introduces, so legacy duplicates never block editing other fields.
  const before = old ? contactKeys(old) : { email: null, phones: [] as string[] };
  const phoneKey = canonicalPhone(v.phone, v.countryCode), whatsappKey = canonicalPhone(v.whatsapp, v.countryCode, true);
  if(!old&&!phoneKey&&!whatsappKey&&!canonicalEmail(v.email)){
    const key='invalid:'+identityKey(user.id,v.name,v.phone,v.whatsapp);
    await db.crmReview.upsert({where:{key},create:{key,actorId:user.id,reason:'无可核对的联系方式',payload:{name:v.name,phone:v.phone,whatsapp:v.whatsapp,companyName:v.companyName}},update:{}});
    throw new HttpError(400,'联系方式待确认，已加入异常列表。请填写带区号的号码或有效邮箱');
  }
  const newContacts: ContactInput = {
    email: contactKeys({ email: v.email }).email && contactKeys({ email: v.email }).email !== before.email ? v.email : '',
    phone: phoneKey && !before.phones.includes(phoneKey) ? v.phone : '',
    whatsapp: whatsappKey && !before.phones.includes(whatsappKey) ? v.whatsapp : '',
    countryCode: v.countryCode,
  };
  const contactsChanged = !old || old.phone.trim() !== v.phone.trim() || old.whatsapp.trim() !== v.whatsapp.trim()
    || old.email.trim().toLowerCase() !== v.email.trim().toLowerCase() || old.countryCode.trim() !== v.countryCode.trim();
  const identityChange = contactsChanged || !old?.contactKeysAt;
  const forced = admin && v.forceDuplicate === true;
  const dup = await duplicates(newContacts, id);
  if (dup.length && !forced) throw duplicateError(dup, user);

  const settings = await db.setting.findUniqueOrThrow({ where: { id: 'system' } });
  let effectiveInquiry: Date;
  try {
    effectiveInquiry = v.inquiryAt === undefined ? (old ? inquiryDate(old) : new Date()) : parseInquiryDate(v.inquiryAt, settings.timezone);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  // A date-only edit of the same day preserves legacy precision and attribution.
  if (old && v.inquiryAt === dayKey(inquiryDate(old), settings.timezone)) effectiveInquiry = inquiryDate(old);
  // 进线时间: a customer entered by hand today came in now; an earlier date has no clock time (lib/entry-time).
  const now = new Date();
  if (!old && v.inquiryAt === dayKey(now, settings.timezone)) effectiveInquiry = now;
  if (old && effectiveInquiry.getTime() !== inquiryDate(old).getTime()) {
    const earliestFollow = await db.followUp.findFirst({ where: { customerId: old.id }, orderBy: { followUpAt: 'asc' } });
    const events = [old.contactedAt, old.firstReplyAt, old.needsConfirmedAt, old.quotedAt, old.wonAt, earliestFollow?.followUpAt, ...old.deals.map(d => d.dealDate)]
      .filter((d): d is Date => !!d);
    if (events.some(d => dayKey(effectiveInquiry, settings.timezone) > dayKey(d, settings.timezone))) {
      throw new HttpError(400, '询盘日期不能晚于已有联系、报价、跟进或成交日期，请先核对历史记录');
    }
  }

  const { forceDuplicate: ignoredForce, expectedUpdatedAt: ignoredVersion, nextFollowUpAt, inquiryAt: ignoredInquiry, ...fields } = v;
  void ignoredForce; void ignoredVersion; void ignoredInquiry;
  const data: Prisma.CustomerUncheckedCreateInput = {
    ...fields,
    ...(!options.intake?{manualFields:manualChanges(old,fields,user.id)}:{}),
    stageSource: 'HUMAN',
    whatsappNormalized: normalizeWhatsApp(v.whatsapp),
    inquiryAt: effectiveInquiry,
    email: v.email.trim().toLowerCase(),
    isQualified: v.stage === 'INVALID' ? false : stageQualifies(v.stage) ? true : v.isQualified,
    nextFollowUpAt: nextFollowUpAt ? localDate(nextFollowUpAt, settings.timezone) : null,
  };
  const stamp = { CONTACTED: 'contactedAt', REPLIED: 'firstReplyAt', NEEDS_CONFIRMED: 'needsConfirmedAt', QUOTED: 'quotedAt', LOST: 'lostAt' } as const;
  const field = stamp[v.stage as keyof typeof stamp];
  if (field && !old?.[field]) data[field] = new Date();

  const saved = await retryTransaction(() => db.$transaction(async tx => {
    // Only saves that add or change contact identities need the global identity lock.
    if (identityChange) await lockIdentity(tx); else await lockCustomer(tx, old!.id);
    if (old) {
      const fresh = await tx.customer.findFirst({ where: { id: old.id, ...scope(user) } });
      if (!fresh || fresh.updatedAt.getTime() !== old.updatedAt.getTime()) throw new HttpError(409, '客户已被修改，请刷新后重试');
    }
    if (identityChange) {
      if(!forced){
        const keys=contactKeys(newContacts);
        const match=await (await import('./contact-identity-service')).resolveContact({phones:keys.phones,email:keys.email||undefined},tx);
        const ids=match.status==='MATCHED'?[match.customerId]:match.customerIds;
        if(ids.length&&await tx.customer.count({where:{id:{in:ids},deletedAt:{not:null}}}))throw new HttpError(409,'联系方式需要管理员确认归属');
      }
      const rechecked = await duplicates(newContacts, id, tx);
      if (rechecked.length && !forced) throw duplicateError(rechecked, user);
      if (id) await rememberCustomerContacts(tx, id, 'CUSTOMER_EDIT');
    }
    const lead = !old && options.intake;
    const intake = lead ? await (await import('./lead-assignment-service')).resolveIntakeOwner(tx, options.intake!.preferredOwnerEmail) : null;
    if (intake) data.ownerId = intake.ownerId;
    const c = id ? await tx.customer.update({ where: { id }, data }) : await tx.customer.create({ data });
    if (stageChanged) {
      const note = reasonRequiredStages.includes(v.stage) ? v.invalidReason.trim().slice(0, 190) : '';
      await tx.stageHistory.create({ data: { customerId: c.id, fromStage: old?.stage, toStage: v.stage, changedBy: user.id, note } });
    }
    if (identityChange) await rememberCustomerContacts(tx, c.id, 'CUSTOMER_EDIT');
    const flow = await workflow();
    if (intake) await (await import('./lead-assignment-service')).enterIntake(tx, c.id, user.id, intake, options.intake!.channel);
    else if (!old) {
      await flow.initializeFirstContact(tx,c.id,user.id,null);
      await tx.leadAlert.create({data:{customerId:c.id,kind:'MANUAL_NEW',recipientId:c.ownerId,sentAt:new Date()}});
    }
    else if (old.ownerId !== c.ownerId) {
      await flow.initializeFirstContact(tx, c.id, user.id, old.ownerId, old.pendingAssignment ? '管理员从待分配池分配' : '管理员转交客户');
    }
    if (v.stage === 'CONTACTED' && !old?.contactedAt) await flow.recordFirstContact(tx, c.id, c.contactedAt || new Date(), user.id);
    if (options.onSaved) await options.onSaved(tx, c.id);
    if (c.isQualified === true) await qualifiedFeedback(tx, c.id, new Date());
    return c;
  }));
  await (await workflow()).syncCustomerWorkflow(saved.id);
  return saved;
}

const qualificationPatch = z.object({
  from: z.boolean({ invalid_type_error: '有效性格式不正确' }).nullable(),
  to: z.boolean({ invalid_type_error: '有效性格式不正确' }).nullable(),
  reason: z.string().trim().max(190, '原因最多 190 个字').default(''),
});

/**
 * 有效 / 无效 / 待判断 changed straight from the customer list, with the customer form's rules: 无效 needs a reason, a won
 * customer is always valid, and an 「无效客户」 stage keeps the customer invalid. Compare-and-swap on the value the list
 * showed, so a stale page never overwrites a newer judgement.
 */
export async function setQualification(id: string, input: unknown, user: Actor) {
  const v = qualificationPatch.parse(input);
  if (v.to === false && v.reason.length < 2) throw new HttpError(400, '标记为无效客户时，请填写原因');
  if (v.from === v.to) return { isQualified: v.to };
  return retryTransaction(() => db.$transaction(async tx => {
    const c = await tx.customer.findFirst({ where: { id, ...scope(user) }, select: { stage: true, isQualified: true, deals: { select: { id: true }, take: 1 } } });
    if (!c) throw new HttpError(404, '客户不存在或无访问权限');
    if (c.isQualified !== v.from) throw new HttpError(409, '有效性已被其他人修改，请刷新后再改');
    if (c.deals.length || c.stage === 'WON') throw new HttpError(400, '已成交客户一定是有效客户，不能修改有效性');
    if (c.stage === 'INVALID') throw new HttpError(400, '客户阶段是「无效客户」，请先把阶段改回其他阶段');
    if (stageQualifies(c.stage) && v.to !== true) throw new HttpError(400, `客户在「${stages[c.stage as keyof typeof stages]}」阶段，自动算有效客户；如果确实无效，请把阶段改为「无效客户」`);
    const updated = await tx.customer.updateMany({
      where: { id, ...scope(user), isQualified: v.from },
      data: { isQualified: v.to, ...(v.to === false ? { invalidReason: v.reason } : {}) },
    });
    if (updated.count !== 1) throw new HttpError(409, '有效性已被其他人修改，请刷新后再改');
    if (v.to === true) await qualifiedFeedback(tx, id, new Date());
    return { isQualified: v.to };
  }));
}

/** Soft delete. Customers with deals stay: their revenue would silently disappear from every statistic. */
export async function deleteCustomer(id: string, user: Actor) {
  requireAdmin(user);
  const c = await accessible(id, user);
  if (c.deals.length || c.stage === 'WON') throw new HttpError(409, '已成交客户不能删除。如成交录入有误，请先在客户档案中作废成交。');
  await db.customer.update({ where: { id }, data: { deletedAt: new Date() } });
  await (await workflow()).syncCustomerWorkflow(id);
  return { deleted: true };
}

/** Latest follow-up drives the customer's last / next follow-up dates. */
async function refreshFollowUpFacts(tx: Tx, customerId: string) {
  const latest = await tx.followUp.findFirst({ where: { customerId }, orderBy: [{ followUpAt: 'desc' }, { createdAt: 'desc' }] });
  await tx.customer.update({
    where: { id: customerId },
    data: latest ? { lastFollowUpAt: latest.followUpAt, nextFollowUpAt: latest.nextFollowUpAt } : { lastFollowUpAt: null },
  });
}

export async function addFollowUp(id: string, input: unknown, user: Actor) {
  const c = await accessible(id, user);
  const v = followSchema.parse(input);
  const s = await db.setting.findUniqueOrThrow({ where: { id: 'system' } });
  const followUpAt = localDate(v.followUpAt, s.timezone);
  const nextFollowUpAt = v.nextFollowUpAt ? localDate(v.nextFollowUpAt, s.timezone) : null;
  if (followUpAt > new Date()) throw new HttpError(400, '跟进时间不能晚于当前时间');
  if (dayKey(followUpAt, s.timezone) < dayKey(inquiryDate(c), s.timezone)) {
    throw new HttpError(400, '跟进日期不能早于询盘日期，请先核对客户的实际询盘日期');
  }
  const saved = await retryTransaction(() => db.$transaction(async tx => {
    await lockCustomer(tx, id);
    return addFollowUpInTx(tx,id,v,user,followUpAt,nextFollowUpAt);
  }));
  await (await workflow()).syncCustomerWorkflow(id);
  return saved;
}

export async function addFollowUpInTx(tx:Tx,id:string,input:unknown,user:Actor,followUpAt:Date,nextFollowUpAt:Date|null) {
    const v = followSchema.parse(input);
    if (!await tx.customer.findFirst({where:{id,...scope(user)},select:{id:true}})) throw new HttpError(404,'客户不存在或无访问权限');
    const f = await tx.followUp.create({ data: { ...v, customerId: id, createdBy: user.id, followUpAt, nextFollowUpAt } });
    await refreshFollowUpFacts(tx, id);
    // A recorded follow-up is a real contact, even when the conversation happened outside the system.
    await tx.customer.updateMany({ where: { id, OR: [{ lastContactAt: null }, { lastContactAt: { lt: followUpAt } }] }, data: { lastContactAt: followUpAt } });
    const flow = await workflow();
    await flow.recordFirstContact(tx, id, followUpAt, user.id);
    await flow.resolveContactRequests(tx, id);
    return f;
}

/** 已持有客户行锁。仅更新白名单列，不覆盖来源、联系标识、报价、阶段和未传入字段。 */
export async function patchCustomerFactsInTx(tx:Tx,id:string,user:Actor,version:Date,input:unknown) {
  const text=z.string().trim().max(191);
  const data=z.object({
    purchaseType:text, quantity:z.number().int().min(0).nullable(), purchaseTimeline:text, productInterest:text, productModel:text,
    language:text,country:text,city:text,notes:z.string().max(65535),
  }).partial().strict().parse(input);
  if (!Object.keys(data).length) throw new HttpError(400,'请选择要修改的字段');
  if (data.notes !== undefined && Buffer.byteLength(data.notes,'utf8')>65535) throw new HttpError(400,'备注太长，请缩短后重试');
  const changed=await tx.customer.updateMany({where:{id,...scope(user),updatedAt:version},data});
  if (changed.count!==1) throw new HttpError(409,'客户已变动，请重新预览');
  return tx.customer.findUniqueOrThrow({where:{id},select:{updatedAt:true}});
}

async function followUpFor(customerId: string, followUpId: string, user: Actor, tx: Tx = db) {
  const where = { AND: [{ id: followUpId, customerId, customer: scope(user) }, await visibleLegacyFollowUps(user,tx)] };
  const follow = await tx.followUp.findFirst({ where });
  if (!follow) throw new HttpError(404, '跟进记录不存在');
  return follow;
}

/** The author or an administrator corrects the wording; the contact time stays a fact. */
export async function updateFollowUp(customerId: string, followUpId: string, input: unknown, user: Actor) {
  const follow = await followUpFor(customerId, followUpId, user);
  if (user.role !== 'ADMIN' && follow.createdBy !== user.id) throw new HttpError(403, '只能修改自己记录的跟进');
  const v = followPatchSchema.parse(input);
  return db.$transaction(async tx => {
    await lockCustomer(tx, customerId);
    const follow = await followUpFor(customerId, followUpId, user, tx);
    if (user.role !== 'ADMIN' && follow.createdBy !== user.id) throw new HttpError(403, '只能修改自己记录的跟进');
    const updated = await tx.followUp.update({ where: { id: followUpId, customerId }, data: v });
    await tx.identityAudit.create({ data: { entityType: 'FOLLOW_UP', entityId: followUpId, fromCustomerId: customerId, toCustomerId: customerId, actorId: user.id,
      reason: '更正跟进内容', detail: { before: { type: follow.type, content: follow.content } } } });
    return updated;
  });
}

export async function deleteFollowUp(customerId: string, followUpId: string, input: unknown, user: Actor) {
  requireAdmin(user, '只有管理员可以删除跟进记录');
  await followUpFor(customerId, followUpId, user);
  const { reason } = reasonSchema.parse(input);
  await retryTransaction(() => db.$transaction(async tx => {
    await lockCustomer(tx, customerId);
    const follow = await followUpFor(customerId, followUpId, user, tx);
    await tx.followUp.delete({ where: { id: followUpId, customerId } });
    await refreshFollowUpFacts(tx, customerId);
    await tx.identityAudit.create({ data: { entityType: 'FOLLOW_UP', entityId: followUpId, fromCustomerId: customerId, actorId: user.id, reason,
      detail: { action: 'DELETED', before: { ...follow, followUpAt: follow.followUpAt.toISOString(), nextFollowUpAt: follow.nextFollowUpAt?.toISOString() ?? null, createdAt: follow.createdAt.toISOString() } } } });
  }));
  await (await workflow()).syncCustomerWorkflow(customerId);
  return { deleted: true };
}

async function validDealDate(tx: Tx, value: string, customer: { id: string; inquiryAt: Date | null; createdAt: Date }, previous?: Date):
  Promise<{dealDate: Date; timeSource: DealTimeSource}> {
  const { timezone } = await tx.setting.findUniqueOrThrow({ where: { id: 'system' }, select: { timezone: true } });
  const now = new Date();
  const dealDate = localDate(value, timezone);
  if (!Number.isFinite(dealDate.getTime()) || (!/(Z|[+-]\d{2}:\d{2})$/.test(value)
    && !dealTimeInput(dealDate, timezone).startsWith(value.slice(0, 19)))) {
    throw new HttpError(400, '成交时间在公司时区不存在，请重新选择');
  }
  if (dealDate > now) throw new HttpError(400, '成交日期不能在未来');
  if (dayKey(dealDate, timezone) < dayKey(inquiryDate(customer), timezone)) {
    throw new HttpError(400, '成交日期不能早于询盘日期，请先核对客户的实际询盘日期');
  }
  if (value.length > 10) return { dealDate, timeSource: 'EXACT' };
  // Older clients send only a calendar date. Keep the original instant on a price-only edit.
  if (previous && dayKey(previous, timezone) === value) return { dealDate: previous, timeSource: 'EXACT' };
  if (value === dayKey(now, timezone)) return { dealDate: now, timeSource: 'RECORDED_AT' };
  // Never guess midnight or end-of-day when it would decide which ad receives credit.
  const nextDay = new Date(Date.parse(value) + 86_400_000).toISOString().slice(0, 10);
  const touch = await tx.customerLeadAttribution.findFirst({ where: {
    customerId: customer.id, status: 'MATCHED', adId: { not: null },
    occurredAt: { gte: dealDate, lt: localDate(nextDay, timezone) },
  }, select: { id: true } });
  if (touch) throw new HttpError(400, '当天有广告留资，请填写具体成交时间以确认广告归属');
  return { dealDate, timeSource: 'DATE_ONLY' };
}

export async function addDeal(id: string, input: unknown, user: Actor) {
  const v = dealSchema.parse(input);
  const revenue = new Prisma.Decimal(v.dealAmount), cost = new Prisma.Decimal(v.productCost), profit = revenue.minus(cost);
  const deal = await retryTransaction(() => db.$transaction(async tx => {
    // Order numbers are sequential per day, so deal creation keeps the global lock.
    await lockIdentity(tx);
    const c = await tx.customer.findFirst({ where: { id, ...scope(user) } });
    if (!c) throw new HttpError(404, '客户不存在或无访问权限');
    const { dealDate, timeSource } = await validDealDate(tx, v.dealDate, c);
    const deal = await tx.deal.create({ data: { ...v, customerId: id, salespersonId: c.ownerId, dealDate, grossProfit: profit, grossMargin: profit.div(revenue) } });
    await tx.customer.update({ where: { id }, data: { stage: 'WON', stageSource: 'SYSTEM', isQualified: true, invalidReason: '', wonAt: c.wonAt ?? dealDate } });
    if (c.stage !== 'WON') await tx.stageHistory.create({ data: { customerId: id, fromStage: c.stage, toStage: 'WON', changedBy: user.id, note: '新增成交订单' } });
    // 客户成交即产生订单：同一事务内建单，按 dealId 幂等，复购会生成新订单
    await qualifiedFeedback(tx, id, dealDate);
    await ensureOrderForDeal(tx, { dealId: deal.id, customerId: id, amount: revenue, currency: v.currency, orderDate: dealDate, timeSource, createdBy: user.id });
    return deal;
  }));
  await (await workflow()).syncCustomerWorkflow(id);
  return deal;
}

const dealSnapshot = (deal: { dealAmount: Prisma.Decimal; productCost: Prisma.Decimal; currency: string; dealDate: Date; orderNumber: string; product: string; quantity: number; notes: string }) => ({
  dealAmount: deal.dealAmount.toFixed(2), productCost: deal.productCost.toFixed(2), currency: deal.currency, dealDate: deal.dealDate.toISOString(),
  orderNumber: deal.orderNumber, product: deal.product, quantity: deal.quantity, notes: deal.notes,
});

async function refreshWonAt(tx: Tx, customerId: string) {
  const first = await tx.deal.findFirst({ where: { customerId }, orderBy: { dealDate: 'asc' }, select: { dealDate: true } });
  await tx.customer.update({ where: { id: customerId }, data: { wonAt: first?.dealDate ?? null } });
}

/** Administrators correct amount, cost, date or currency; profit and the linked order follow. */
export async function updateDeal(customerId: string, dealId: string, input: unknown, user: Actor) {
  requireAdmin(user, '只有管理员可以修改成交');
  const customer = await accessible(customerId, user);
  const { expectedUpdatedAt, ...v } = dealPatchSchema.parse(input);
  const revenue = new Prisma.Decimal(v.dealAmount), cost = new Prisma.Decimal(v.productCost), profit = revenue.minus(cost);
  return retryTransaction(() => db.$transaction(async tx => {
    await lockCustomer(tx, customerId);
    const before = await tx.deal.findFirst({ where: { id: dealId, customerId } });
    if (!before) throw new HttpError(404, '成交记录不存在');
    if (before.updatedAt.getTime() !== new Date(expectedUpdatedAt).getTime()) throw new HttpError(409, '成交记录已被其他人修改，请刷新后重试');
    const { dealDate } = await validDealDate(tx, v.dealDate, customer, before.dealDate);
    const deal = await tx.deal.update({ where: { id: dealId }, data: { ...v, dealDate, grossProfit: profit, grossMargin: profit.div(revenue) } });
    await syncOrderForDeal(tx, deal);
    await refreshWonAt(tx, customerId);
    await tx.identityAudit.create({ data: { entityType: 'DEAL', entityId: dealId, fromCustomerId: customerId, toCustomerId: customerId, actorId: user.id,
      reason: '更正成交信息', detail: { before: dealSnapshot(before), after: dealSnapshot(deal) } } });
    return deal;
  }));
}

/**
 * Voiding removes a mistaken or cancelled deal from revenue: the linked order is cancelled (its ad Purchase
 * event is then never sent) and a customer without other deals returns to the stage before it was won.
 */
export async function voidDeal(customerId: string, dealId: string, input: unknown, user: Actor) {
  requireAdmin(user, '只有管理员可以作废成交');
  await accessible(customerId, user);
  const { reason } = reasonSchema.parse(input);
  await retryTransaction(() => db.$transaction(async tx => {
    await lockCustomer(tx, customerId);
    const deal = await tx.deal.findFirst({ where: { id: dealId, customerId } });
    if (!deal) throw new HttpError(404, '成交记录不存在');
    const order = await tx.order.findUnique({ where: { dealId }, select: { id: true, orderNo: true, status: true } });
    if (order && order.status !== 'CANCELLED') await cancelOrderInTx(tx, order.id);
    await tx.deal.delete({ where: { id: dealId } });
    const remaining = await tx.deal.count({ where: { customerId } });
    const c = await tx.customer.findUniqueOrThrow({ where: { id: customerId } });
    if (!remaining && c.stage === 'WON') {
      const won = await tx.stageHistory.findFirst({ where: { customerId, toStage: 'WON' }, orderBy: { changedAt: 'desc' } });
      const back = won?.fromStage && won.fromStage !== 'WON' ? won.fromStage : 'ORDER';
      await tx.customer.update({ where: { id: customerId }, data: { stage: back, stageSource: 'HUMAN' } });
      await tx.stageHistory.create({ data: { customerId, fromStage: 'WON', toStage: back, changedBy: user.id, note: `作废成交：${reason}`.slice(0, 190) } });
    }
    await refreshWonAt(tx, customerId);
    await tx.identityAudit.create({ data: { entityType: 'DEAL', entityId: dealId, fromCustomerId: customerId, actorId: user.id, reason,
      detail: { action: 'VOIDED', orderNo: order?.orderNo ?? null, before: dealSnapshot(deal) } } });
  }));
  await (await workflow()).syncCustomerWorkflow(customerId);
  return { voided: true };
}
