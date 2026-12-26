import { Prisma, type Customer } from '@prisma/client';
import { contactFields } from '@/lib/crm-policy';
import { canonicalEmail, canonicalPhone } from '@/lib/contact-identity';
import { rememberCustomerContacts, resolveContact } from './contact-identity-service';
import { HttpError } from '@/lib/auth';

type Tx = Prisma.TransactionClient;
type Managed = Record<string, { by: string; at: string; source: string }>;
const managed = (c: Customer) => ({ ...((c.manualFields ?? {}) as Managed) });
export function manualChanges(c: Customer | null, input: Record<string, unknown>, actorId: string) {
  const fields = c ? managed(c) : {};
  for (const key of [...contactFields, 'purchaseType'] as const)
    if (key in input && (c ? input[key] !== c[key] : !!input[key]))
      fields[key] = { by: actorId, at: new Date().toISOString(), source: 'manual' };
  return fields;
}
export async function enrichLead(
  tx: Tx,
  customerId: string,
  values: Record<string, unknown>,
  eventKey: string,
  occurredAt: Date,
) {
  const c = await tx.customer.findUniqueOrThrow({ where: { id: customerId } });
  const fields = managed(c);
  const patch: Record<string, string> = {};
  for (const key of contactFields) {
    const raw = values[key];
    if (typeof raw !== 'string' || !raw.trim() || raw.trim() === c[key]) continue;
    const next = raw.trim();
    if (
      ['phone', 'whatsapp'].includes(key) &&
      canonicalPhone(c[key], c.countryCode, true) === canonicalPhone(next, c.countryCode, true)
    )
      continue;
    const protectedField =
      fields[key]?.source === 'manual' || (fields[key] && Date.parse(fields[key].at) > +occurredAt);
    if (
      !c[key] &&
      !protectedField &&
      next.length <= 191 &&
      (key !== 'email' || !!canonicalEmail(next)) &&
      (!['phone', 'whatsapp'].includes(key) || !!canonicalPhone(next, c.countryCode, true))
    ) {
      patch[key] = next;
      fields[key] = { by: 'SYSTEM', at: occurredAt.toISOString(), source: eventKey };
    } else {
      await tx.crmConflict.upsert({
        where: { customerId_eventKey_field: { customerId, eventKey, field: key } },
        create: { customerId, eventKey, field: key, before: c[key], incoming: next, occurredAt },
        update: {},
      });
    }
  }
  if (Object.keys(patch).length) {
    await tx.customer.update({
      where: { id: customerId },
      data: {
        ...patch,
        manualFields: fields,
        ...(patch.whatsapp
          ? { whatsappNormalized: canonicalPhone(patch.whatsapp, c.countryCode, true)?.slice(1) }
          : {}),
      },
    });
    await rememberCustomerContacts(tx, customerId, 'ENRICH');
  }
}
export async function decideField(
  tx: Tx,
  c: Customer,
  id: string,
  decision: 'keep' | 'take' | 'extra',
  actorId: string,
) {
  const conflict = await tx.crmConflict.findFirst({ where: { customerId: c.id, id, resolution: null } });
  if (!conflict || !contactFields.includes(conflict.field as (typeof contactFields)[number]))
    throw new HttpError(409, '该冲突已处理或不再可用');
  const key = conflict.field as (typeof contactFields)[number],
    value = conflict.incoming;
  if (conflict.before !== c[key]) throw new HttpError(409, '该字段已变化，请重新核对');
  if (decision !== 'keep' && value.length > 191) throw new HttpError(400, '字段过长，请在完整档案编辑');
  if (decision !== 'keep' && ['phone', 'whatsapp', 'email'].includes(key)) {
    await addChannel(tx, c, {
      kind: key === 'phone' ? '手机' : key === 'email' ? '邮箱' : 'WhatsApp',
      value,
      valid: true,
      blocked: false,
      primaryContact: false,
      source: conflict.eventKey,
    });
  } else if (decision === 'extra') throw new HttpError(400, '仅联系方式可以另存');
  if (decision !== 'extra') {
    await tx.customer.update({
      where: { id: c.id },
      data: {
        ...(decision === 'take' ? { [key]: value } : {}),
        ...(decision === 'take' && key === 'whatsapp'
          ? { whatsappNormalized: canonicalPhone(value, c.countryCode, true)?.slice(1), waId: null }
          : {}),
        manualFields: { ...managed(c), [key]: { by: actorId, at: new Date().toISOString(), source: 'manual' } },
      },
    });
    await rememberCustomerContacts(tx, c.id, 'FIELD_REVIEW');
  }
  await tx.crmConflict.update({ where: { id }, data: { resolution: decision, decidedBy: actorId } });
}
export async function addChannel(
  tx: Tx,
  c: Customer,
  data: {
    kind: string;
    value: string;
    primaryContact: boolean;
    valid: boolean;
    available?: boolean | null;
    blocked: boolean;
    source: string;
    note?: string;
  },
  channelId?:string,
) {
  const { kind, value } = data;
  const phone = ['WhatsApp', '手机', '固定电话'].includes(kind),
    email = kind === '邮箱';
  const normalized = phone
    ? canonicalPhone(value, c.countryCode, kind === 'WhatsApp')
    : email
      ? canonicalEmail(value)
      : value.trim();
  if (!normalized) throw new HttpError(400, '联系方式格式无效，请使用含区号的完整号码或合法邮箱');
  // Re-adding an alias or accepting a lead conflict must never clear a refusal.
  const existing=await tx.crmChannel.findUnique({where:{customerId_kind_normalized:{customerId:c.id,kind,normalized}}});
  if(existing&&existing.id!==channelId&&(existing.blocked||!existing.valid||existing.available===false))
    throw new HttpError(409,'原渠道禁联或不可用。如需纠错请打开原记录并填写原因');
  if(channelId&&existing&&existing.id!==channelId)throw new HttpError(409,'更正后的联系方式已有记录，请核对原条目');
  if (phone || email) {
    const r = await resolveContact(phone ? { phones: [normalized] } : { email: normalized }, tx);
    if ((r.status === 'MATCHED' ? [r.customerId] : r.customerIds).some((id) => id !== c.id))
      throw new HttpError(409, '联系方式需人工确认归属，请交管理员处理');
    if (data.valid)
      await tx.contactIdentity.upsert({
        where: { customerId_kind_normalized: { customerId: c.id, kind: phone ? 'PHONE' : 'EMAIL', normalized } },
        create: {
          customerId: c.id,
          kind: phone ? 'PHONE' : 'EMAIL',
          normalized,
          rawValue: value,
          source: 'MANUAL',
        },
        update: {},
      });
  }
  if (data.primaryContact) {
    if (!data.valid || data.blocked) throw new HttpError(400, '禁用的渠道不能设为主要联系方式');
    await tx.crmChannel.updateMany({ where: { customerId: c.id, kind }, data: { primaryContact: false } });
    await rememberCustomerContacts(tx, c.id, 'SWITCH_PRIMARY');
    await tx.customer.update({
      where: { id: c.id },
      data:
        kind === 'WhatsApp'
          ? { whatsapp: value, waId: normalized.slice(1), whatsappNormalized: normalized.slice(1) }
          : email
            ? { email: normalized }
            : kind === '手机'
              ? { phone: value }
              : {},
    });
    await rememberCustomerContacts(tx, c.id, 'SWITCH_PRIMARY');
  }
  return tx.crmChannel.upsert({
    where: { customerId_kind_normalized: { customerId: c.id, kind, normalized } },
    create: { customerId: c.id, ...data, normalized },
    update: data,
  });
}
