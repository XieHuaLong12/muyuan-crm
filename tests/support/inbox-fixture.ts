import { authorizeTestNumbers } from './wa-integration';
import { db } from '../../lib/db';
import { businessKey } from '../../services/wa-business-service';
import { ingestWhatsAppWebhook } from '../../services/whatsapp-webhook-service';
import { seedSocialFixture } from './social-fixture';

/** Local, opt-in acceptance fixture. These inbound payloads pass the normal parsers.
 * No provider token is issued and there is no outbound path in this helper. */
export function isolatedInbox() {
  const dbUrl = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  if (
    !['localhost', '127.0.0.1', 'mysql'].includes(dbUrl.hostname) ||
    !dbUrl.pathname.endsWith('_test') ||
    process.env.CRM_ISOLATED !== '1' ||
    process.env.SOCIAL_GRAPH_ENABLED === 'true' ||
    process.env.SOCIAL_SEND_ENABLED === 'true'
  )
    throw new Error('仅可在已禁止真实收发的本地验收数据库使用');
}

export async function acceptWaTest(input: { phone: string; account: string; id: string; text: string; at: number }) {
  isolatedInbox();
  const { id, phone, account, text, at } = input;
  const fixture = await authorizeTestNumbers(account);
  try {
    return await ingestWhatsAppWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: account },
                messages: [
                  { id, from: phone.slice(1), type: 'text', text: { body: text }, timestamp: String(Math.floor(at / 1000)) },
                ],
              },
            },
          ],
        },
      ],
    });
  } finally {
    await fixture.cleanup();
  }
}

export async function seedInboxFixture(tag: string, phone: string) {
  isolatedInbox();
  const [admin, sales] = await Promise.all(
    (['ADMIN', 'SALES'] as const).map((role) =>
      db.user.findFirstOrThrow({
        where: { role, isActive: true },
        select: { id: true, name: true, email: true, role: true },
        orderBy: { createdAt: 'asc' },
      }),
    ),
  );
  const accounts = ['41101' + tag, '41102' + tag];
  const existing = await db.customer.findFirst({ where: { phoneE164: phone } });
  if (existing && existing.sourceDetail !== 'V41-ISOLATED-' + tag) throw new Error('测试号码已被其他验收任务占用');
  const customer =
    existing ||
    (await db.customer.create({
      data: {
        ownerId: sales.id,
        phoneE164: phone,
        phone,
        whatsapp: phone,
        name: 'Alex · 隔离验收',
        companyName: 'Sydney Test Furnishings',
        country: '澳大利亚',
        countryCode: 'AU',
        contactTimezone: 'Australia/Sydney',
        productInterest: '卷包床垫',
        quantity: 50,
        leadGrade: 'A',
        language: '英语',
        sourceDetail: 'V41-ISOLATED-' + tag,
        inquiryAt: new Date(Date.now() - 86400000),
        autoTranslate: false,
      },
    }));
  const keys = accounts.map((a) => businessKey('cloud_api', a));
  for (const [i, accountId] of accounts.entries()) {
    await db.inboxBusinessPolicy.upsert({
      where: { key: keys[i] },
      create: {
        key: keys[i],
        provider: 'cloud_api',
        accountId,
        brand: '木远 · 隔离验收',
        alias: i ? '样品与售后' : '澳洲批发咨询',
        mode: i ? 'READ_ONLY' : 'NORMAL',
        updatedBy: admin.id,
      },
      update: {},
    });
  }
  const at = Date.now();
  const lines = [
    'Hello, we run two furniture stores in Sydney.',
    'We need roll-packed mattresses.',
    'Could you quote delivery to Sydney for 50 queen mattresses?',
    'Bonjour, avez-vous un catalogue de canapés ?',
  ];
  for (const [i, text] of lines.entries())
    await acceptWaTest({
      phone,
      account: accounts[i === 3 ? 1 : 0],
      text,
      id: 'room-' + tag + '-' + i,
      at: at - 60000 * [36, 23, 2, 10][i],
    });
  const rooms = await Promise.all(
    accounts.map((accountId) =>
      db.whatsAppConversation.findFirstOrThrow({
        where: { contact: { customerId: customer.id, accountId } },
        select: { id: true },
      }),
    ),
  );
  const social = await seedSocialFixture({ adminId: admin.id, salesId: sales.id, customerId: customer.id });
  return { admin, sales, customer, accounts, keys, rooms, social };
}
