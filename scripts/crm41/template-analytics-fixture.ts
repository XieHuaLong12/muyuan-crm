/** Manually run once after the CRM seed in an offline desktop acceptance database.
 * No outbound API, session changes, watched templates or edits to existing records.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { db } from '../../lib/db';
import { identityKey } from '../../lib/contact-identity';
import { NEW_CUSTOMERS_FROM } from '../../lib/customer-group';

const sourceDetail = 'V41-ISOLATED-TEMPLATE-ANALYTICS';
const account = '+12025550188';
const provider = 'gupshup';
const hour = 3_600_000;
const templates = [
  '01_pb_mattress_english',
  '02_pb_mattress_english',
  'pb_mattress_english_c',
  'qa_long_mattress_international_retail_and_wholesale_collection_for_distributors_and_independent_furniture_stores_in_the_australian_and_new_zealand_markets_with_a_long_label_for_desktop_review',
];
type Sample = {
  name: string;
  template: 0 | 1 | 2 | 3;
  hoursAgo: number;
  sales: boolean;
  status: 'READ' | 'DELIVERED' | 'SENT' | 'ENQUEUED';
  reply?: 'price' | 'thanks';
  retry?: boolean;
  order?: boolean;
};

// A/B/C respectively have 4/3/3 mature and 1/1/1 observing. Only two replies are buying signals.
const samples: Sample[] = [
  { name: 'Ava Stone', template: 0, hoursAgo: 288, sales: false, status: 'DELIVERED' },
  { name: 'Oliver Hart', template: 0, hoursAgo: 192, sales: false, status: 'SENT' },
  { name: 'Maya Brooks', template: 0, hoursAgo: 96, sales: true, status: 'READ', reply: 'price' },
  { name: 'Noah Lin', template: 0, hoursAgo: 48, sales: true, status: 'READ', retry: true },
  { name: 'Zoe Reed', template: 0, hoursAgo: 5, sales: true, status: 'DELIVERED' },
  { name: 'Ethan Lee', template: 1, hoursAgo: 240, sales: false, status: 'READ', reply: 'thanks' },
  { name: 'Sophie Bell', template: 1, hoursAgo: 120, sales: true, status: 'READ', reply: 'price', order: true },
  { name: 'Leo Adams', template: 1, hoursAgo: 72, sales: true, status: 'DELIVERED' },
  { name: 'Iris Chen', template: 1, hoursAgo: 3, sales: true, status: 'READ' },
  { name: 'Lily West', template: 2, hoursAgo: 264, sales: false, status: 'SENT' },
  { name: 'Finn Davis', template: 2, hoursAgo: 99, sales: true, status: 'READ', reply: 'thanks' },
  { name: 'Mia Scott', template: 2, hoursAgo: 51, sales: true, status: 'DELIVERED' },
  { name: 'Grace Wood', template: 2, hoursAgo: 1, sales: true, status: 'SENT' },
  { name: 'Lucas Gray', template: 2, hoursAgo: 4, sales: false, status: 'ENQUEUED' },
  { name: 'Rowan Hall', template: 3, hoursAgo: 336, sales: false, status: 'READ' },
];

function assertOffline() {
  const url = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  assert(
    url.protocol === 'mysql:' && url.hostname === '127.0.0.1' && /^\/crm41_[a-z0-9]+_test$/.test(url.pathname) &&
      !url.hash && [...url.searchParams.keys()].every(k => ['connection_limit', 'pool_timeout', 'connect_timeout'].includes(k)) &&
      process.env.CRM_ISOLATED === '1' && process.env.CRM_BLOCK_EXTERNAL === '1' &&
      process.env.SOCIAL_GRAPH_ENABLED !== 'true' && process.env.SOCIAL_SEND_ENABLED !== 'true' &&
      process.env.META_APP_ID === '410000000012345',
    '只允许在本机关闭外发的 CRM 隔离测试库运行',
  );
  const storage = path.resolve(process.env.MEDIA_STORAGE_DIR || '');
  assert(storage.startsWith(path.resolve('.cache') + path.sep), '请使用 .cache 下的独立验收目录');
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(META|GUPSHUP|WHATSAPP|OPENAI|DEEPSEEK|SOCIAL|VAPID)_.*(TOKEN|SECRET|PRIVATE_KEY|API_KEY)$/i.test(name))
      assert(!value, '隔离验收环境不得带有第三方访问凭据');
  }
}

async function run() {
  assertOffline();
  const now = Date.now();
  assert(now - 337 * hour >= +NEW_CUSTOMERS_FROM, '最早的验收询盘需要在新客户统计期内');
  await db.$transaction(async tx => {
    const admin = await tx.user.findFirstOrThrow({
      where: { email: 'admin@example.com', role: 'ADMIN', isActive: true }, select: { id: true },
    });
    const sales = await tx.user.findFirstOrThrow({
      where: { email: 'sales@example.com', role: 'SALES', isActive: true }, select: { id: true },
    });
    // The reserved 555-01xx identifiers and deterministic keys make an accidental second run fail closed.
    const phones = samples.map((_, i) => '+120255501' + (10 + i));
    assert(!(await tx.customer.count({ where: { OR: [
      { sourceDetail }, { phoneE164: { in: phones } }, { phone: { in: phones } }, { whatsapp: { in: phones } },
    ] } })), '验收样本或号码已存在，请勿覆盖');
    assert(!(await tx.whatsAppContact.count({ where: { provider, accountId: account } })), '验收业务号已有会话');
    assert(!(await tx.whatsAppIntegration.count()), '验收库不得连接 WhatsApp');
    await tx.inboxBusinessPolicy.create({ data: {
      key: identityKey(provider, account), provider, accountId: account, brand: '木远 · 隔离验收',
      alias: 'Gupshup · 破冰模板测试', mode: 'READ_ONLY', updatedBy: admin.id,
    } });

    for (const [i, sample] of samples.entries()) {
      const id = 'qa-template-' + String(i + 1).padStart(2, '0');
      const phone = phones[i], waId = phone.slice(1);
      const ownerId = sample.sales ? sales.id : admin.id;
      const sentAt = new Date(now - sample.hoursAgo * hour);
      const at = (minutes: number) => new Date(+sentAt + minutes * 60_000);
      const inquiryAt = at(-60), repliedAt = sample.reply ? at(15 + i) : null;
      const quotedAt = sample.reply === 'price' ? at(120) : null;
      const orderDate = sample.order ? at(1440) : null;
      const confirmed = sample.status !== 'ENQUEUED';
      const grade = ['A', 'B', 'C', 'A'][sample.template];
      const quantity = grade === 'C' ? 1 : 50;
      const country = ['澳大利亚', '加拿大', '新西兰', '美国'][i % 4];
      const name = sample.name + ' · 测试';
      const firstName = sample.name.split(' ')[0];
      const product = '卷包床垫';
      await tx.customer.create({ data: {
        id, name, ownerId, sourceDetail, country, countryCode: ['AU', 'CA', 'NZ', 'US'][i % 4],
        source: i % 2 ? 'FACEBOOK' : 'INSTAGRAM', leadGrade: grade, language: '英语', productInterest: product,
        phone, phoneE164: phone, whatsapp: phone, whatsappNormalized: waId, waId, autoTranslate: false,
        quantity, assignedAt: inquiryAt, createdAt: inquiryAt, inquiryAt, firstReplyAt: repliedAt, quotedAt,
        stage: quotedAt ? 'QUOTED' : repliedAt ? 'REPLIED' : confirmed ? 'CONTACTED' : 'NEW',
        ...(confirmed ? { firstContactAt: sentAt, contactedAt: sentAt, lastOutboundAt: sentAt } : {}),
        lastInboundAt: repliedAt, lastWhatsAppAt: repliedAt ?? sentAt, notes: '隔离验收样本，不对外发送。',
      } });
      const conversationId = id + '-room';
      await tx.whatsAppContact.create({ data: {
        identityKey: identityKey(provider, account, phone), provider, accountId: account, peerId: phone, customerId: id,
        phoneRaw: phone, phoneE164: phone, name, status: 'MATCHED', matchMethod: 'PHONE', confidence: 100,
        conversations: { create: {
          id: conversationId, identityKey: identityKey(provider, account, waId), externalId: waId,
          lastMessageAt: repliedAt ?? sentAt, lastOutboundAt: sentAt, lastInboundAt: repliedAt,
          lastCustomerMessageAt: repliedAt,
        } },
      } });
      const template = {
        id: 'qa-ice-template-' + sample.template, name: templates[sample.template],
        language: 'en', type: sample.template === 1 ? 'IMAGE' : 'TEXT',
      };
      const room = { customerId: id, conversationId, source: provider, providerAccountId: account, waId };
      const outgoing = {
        ...room, direction: 'OUTBOUND', sentById: ownerId, sender: account, sendKind: 'manual',
        countsContact: true, countsReply: true, messageType: 'TEMPLATE', sendTemplateId: template.id,
        content: `Hi ${firstName}, thanks for your mattress inquiry. Can I send you some photos?`,
        raw: JSON.stringify({ template }),
      };
      const groupKey = id + '-out';
      if (sample.retry) await tx.whatsAppMessage.create({ data: {
        ...outgoing, id: id + '-failed', requestId: id + '-failed', status: 'FAILED', sentAt: at(-30), failedAt: at(-29),
      } });
      await tx.whatsAppMessage.create({ data: {
        ...outgoing, id: groupKey, requestId: groupKey, providerMessageId: groupKey, status: sample.status,
        sentAt, confirmedAt: confirmed ? sentAt : null, readAt: sample.status === 'READ' ? at(2) : null,
        deliveredAt: ['DELIVERED', 'READ'].includes(sample.status) ? at(1) : null,
      } });
      if (confirmed) await tx.outreachExposure.create({ data: {
        customerId: id, groupKey, firstAt: sentAt, recordedAt: sentAt, matchType: 'EXACT',
        grade, language: 'en', channel: 'BOS_TEMPLATE', country, product,
      } });
      if (repliedAt) {
        const messageId = id + '-in';
        await tx.whatsAppMessage.create({ data: {
          ...room, id: messageId, direction: 'INBOUND', sender: phone, status: 'RECEIVED',
          content: sample.reply === 'thanks' ? 'Thanks!' : 'What is your price for 50 units?',
          messageType: 'TEXT', raw: '{}', sentAt: repliedAt,
        } });
        await tx.crmInbound.create({ data: { messageId, customerId: id, conversationId, receivedAt: repliedAt } });
      }
      if (quotedAt) await tx.quotation.create({ data: {
        customerId: id, quoteNumber: 'QA-ICE-Q-' + i, status: 'SENT', sentAt: quotedAt, createdAt: quotedAt,
        createdBy: ownerId, product, quantity, unitPrice: 400, currency: 'CNY', incoterm: 'FOB', notes: sourceDetail,
      } });
      if (orderDate) await tx.order.create({ data: {
        customerId: id, orderNo: 'QA-ICE-O-' + i, orderDate, createdAt: orderDate, createdBy: ownerId,
        amountRMB: 400 * quantity, currency: 'CNY', notes: sourceDetail,
      } });
    }
  }, { timeout: 30_000 });
  console.log('已新增 15 个隔离客户和独立会话，未修改关注偏好。请在页面勾选三款床垫模板。');
}

run().catch(error => {
  console.error(error instanceof assert.AssertionError ? error.message : '样本写入失败，事务已回滚。请核对种子数据与隔离环境。');
  process.exitCode = 1;
}).finally(() => db.$disconnect());
