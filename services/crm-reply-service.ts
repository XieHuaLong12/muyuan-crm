import { bindDraftFile } from './inbox-file-service';
import {waRoomRevision} from './wa-message-events';
import { Prisma, type WhatsAppMessage } from '@prisma/client';
import { db } from '@/lib/db';
import { type Actor, scope, HttpError } from '@/lib/auth';
import { canonicalPhone } from '@/lib/contact-identity';
import { policyFor, type SendKind } from '@/lib/crm-policy';
import { retryTransaction } from '@/lib/transaction-retry';
import { lockCustomer, lockIdentity, resolveActiveContact } from './contact-identity-service';
import { messageFacts } from './conversation-identity-service';
import { recordFirstContact, resolveRule } from './workflow-service';
import { serviceWindow } from './whatsapp-window-service';

type Tx = Prisma.TransactionClient;
export const confirmedStates = ['SENT', 'DELIVERED', 'READ'];
export async function bindSend(
  user: Actor,
  data: Prisma.WhatsAppMessageUncheckedCreateInput,
  kind: SendKind,
  conversationId?: string,
  templateId?: string,
  basedOnMessageId?: string | null,
  revision=0,
) {
  return retryTransaction(() =>
    db.$transaction(async (tx) => {
      await lockIdentity(tx);
      await lockCustomer(tx, data.customerId);
      const c = await tx.customer.findFirst({ where: { id: data.customerId, ...scope(user) } });
      if (!c) throw new HttpError(404, '客户不可用');
      const phone = canonicalPhone(data.waId, undefined, true);
      if (
        !phone ||
        c.whatsappOptInStatus === 'OPTED_OUT' ||
        (await tx.crmChannel.count({
          where: {
            customerId: c.id,
            normalized: phone,
            OR: [{ blocked: true }, { valid: false }, { available: false }],
          },
        }))
      )
        throw new HttpError(409, '客户已退订或该号码不可用');
      const channel = await tx.whatsAppConversation.findFirst({
        where: {
          id: conversationId,
          contact: {
            provider: data.source,
            accountId: data.providerAccountId!,
            phoneE164: phone,
            customerId: c.id,
            status: { in: ['MATCHED', 'MANUAL'] },
          },
        },
        include: { contact: true },
        orderBy: { lastCustomerMessageAt: 'desc' },
      });
      if (conversationId && !channel) throw new HttpError(409, '业务号或收件号码已变化，请重新打开会话');
      const match = await resolveActiveContact({ phones: [phone] }, tx);
      if (channel?.contact.status !== 'MANUAL' && (match.status !== 'MATCHED' || match.customerId !== c.id))
        throw new HttpError(409, '号码归属待核对');
      if (!templateId && serviceWindow(channel?.lastCustomerMessageAt ?? null).conversationWindowStatus !== 'OPEN')
        throw new HttpError(409, '该会话窗口未开启，请使用已审核模板');
      if(revision!==await waRoomRevision(channel?.id,tx))
        throw new HttpError(409,'原会话中有消息编辑或撤回，已保留草稿，请刷新后重新核对');
      if (basedOnMessageId !== undefined) {
        const latest=channel?await tx.whatsAppMessage.findFirst({where:{customerId:c.id,conversationId:channel.id},
          orderBy:[{sentAt:'desc'},{id:'desc'}],select:{id:true}}):null;
        if ((latest?.id??null)!==basedOnMessageId) throw new HttpError(409,'会话有新消息，已保留草稿，请重新核对后发送');
      }
      // A new browser UUID must not silently re-send an unresolved request.
      const outstanding = await tx.whatsAppMessage.findFirst({
        where: {
          customerId: c.id,
          providerAccountId: data.providerAccountId,
          source: data.source,
          waId: data.waId,
          status: { in: ['UNKNOWN', 'PENDING', 'ENQUEUED'] },
          direction: 'OUTBOUND',
          content: data.content,
          mediaUrl: data.mediaUrl ?? null,
          sendTemplateId: templateId ?? null,
          ...(data.requestId ? { OR: [{ requestId: null }, { requestId: { not: data.requestId } }] } : {}),
        },
        select: { id: true },
      });
      if (outstanding) throw new HttpError(409, '相同消息仍在等待回执，请核对发送结果，避免重复发送');
      const rule = policyFor(await tx.setting.findUniqueOrThrow({ where: { id: 'system' } })).messages[kind]!;
      const last = channel
        ? await tx.crmInbound.aggregate({
            where: { customerId: c.id, conversationId: channel.id },
            _max: { seq: true },
          })
        : null;
      const message = await tx.whatsAppMessage.create({
        data: {
          ...data,
          conversationId: channel?.id,
          sendTemplateId: templateId,
          sendKind: kind,
          countsContact: rule.contact,
          countsReply: rule.reply,
          coversThrough: last?._max.seq ?? 0,
        },
      });
      await bindDraftFile(tx,user,message);
      return message;
    }),
  );
}

export async function trackInbound(
  tx: Tx,
  messageId: string,
  customerId: string,
  conversationId: string,
  receivedAt: Date,
) {
  await tx.crmInbound.upsert({
    where: { messageId },
    create: { customerId, messageId, conversationId, receivedAt },
    update: {},
  });
  // Suppress the first-contact reminder without marking the customer as contacted.
  await resolveRule(tx, customerId, 'first-contact:' + customerId + ':');
}

export async function settleConfirmed(tx: Tx, m: WhatsAppMessage) {
  if (
    m.confirmedAt ||
    !confirmedStates.includes(m.status.toUpperCase()) ||
    m.direction.toUpperCase() !== 'OUTBOUND'
  )
    return false;
  if (!m.sendKind && !m.sentById) return false;
  const won = await tx.whatsAppMessage.updateMany({
    where: { id: m.id, confirmedAt: null },
    data: { confirmedAt: new Date() },
  });
  if (!won.count) return false;
  const customerId = m.customerId;
  if (m.countsContact !== false) {
    await messageFacts(tx, customerId, m.sentAt, 'OUTBOUND');
    await recordFirstContact(tx, customerId, m.sentAt, m.sentById || 'SYSTEM');
  }
  if (m.countsReply !== false && m.conversationId && m.coversThrough) {
    await tx.crmInbound.updateMany({
      where: { customerId, conversationId: m.conversationId, seq: { lte: m.coversThrough }, answeredBy: null },
      data: { answeredBy: m.id },
    });
  }
  return true;
}

// Mobile echoes are authenticated sent events. Historic local sync cannot cover a newer live conversation.
export async function recordChannelMessage(tx: Tx, m: WhatsAppMessage) {
  if (m.direction.toUpperCase() === 'INBOUND') {
    await messageFacts(tx, m.customerId, m.sentAt, 'INBOUND');
    if (m.conversationId) await trackInbound(tx, m.id, m.customerId, m.conversationId, m.sentAt);
  } else if (m.conversationId && confirmedStates.includes(m.status.toUpperCase())) {
    const rule = policyFor(await tx.setting.findUniqueOrThrow({ where: { id: 'system' } })).messages.manual!;
    const { _max } = await tx.crmInbound.aggregate({
      where: { customerId: m.customerId, conversationId: m.conversationId, receivedAt: { lte: m.sentAt } },
      _max: { seq: true },
    });
    const saved = await tx.whatsAppMessage.update({
      where: { id: m.id },
      data: {
        sendKind: 'manual',
        countsContact: rule.contact,
        countsReply: rule.reply,
        coversThrough: _max.seq ?? 0,
      },
    });
    await settleConfirmed(tx, saved);
  }
}
