/** Supplies a distinct frozen CTWA referral for ad-journey-audit. Only a disposable, offline copy is eligible. */
import assert from 'node:assert/strict';
import { db } from '../../lib/db';
import { ingestWhatsAppWebhook } from '../../services/whatsapp-webhook-service';
import { authorizeTestNumbers } from '../../tests/support/wa-integration';
import { isolatedInbox } from '../../tests/support/inbox-fixture';
import { identityKey } from '../../lib/contact-identity';

async function main() {
  isolatedInbox();
  const url = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  assert(
    url.protocol === 'mysql:' &&
      url.hostname === '127.0.0.1' &&
      /^\/crm41_journey\d+_test$/.test(url.pathname) &&
      !url.search &&
      !url.hash,
  );
  assert(process.env.CRM_BLOCK_EXTERNAL === '1' && process.env.META_APP_ID === '410000000012345');
  for (const key of [
    'META_APP_SECRET',
    'META_ADS_ACCESS_TOKEN',
    'GUPSHUP_API_KEY',
    'OPENAI_API_KEY',
    'DEEPSEEK_API_KEY',
  ])
    assert(!process.env[key]);
  const account = '411024100',
    phone = '+61491570006',
    adId = '4100091',
    id = 'qa-journey-ctwa-4100';
  const person = await db.customer.findFirstOrThrow({
    where: { phoneE164: phone, sourceDetail: 'V41-ISOLATED-4100' },
  });
  assert.equal(
    (await db.inboxBusinessPolicy.findFirstOrThrow({ where: { accountId: account, provider: 'cloud_api' } })).mode,
    'READ_ONLY',
  );
  assert.equal(await db.whatsAppIntegration.count(), 0);
  const fixture = await authorizeTestNumbers(account);
  try {
    const event = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: fixture.wabaId,
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: account },
                messages: [
                  {
                    id,
                    from: phone.slice(1),
                    type: 'text',
                    text: { body: 'Can you show the fabric samples?' },
                    timestamp: String(Math.floor(Date.now() / 1000) - 300),
                    referral: {
                      source_type: 'ad',
                      source_id: adId,
                      headline: 'Isolated QA',
                      ctwa_clid: 'qa-unexported-click',
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    await ingestWhatsAppWebhook(event);
    const repeat = await ingestWhatsAppWebhook(event);
    assert.equal(repeat.duplicateMessages, 1);
    const linked = await db.customerLeadAttribution.findUniqueOrThrow({
      where: { leadKey: 'ctwa:' + identityKey('cloud_api', account, id) },
    });
    assert.deepEqual([linked.customerId, linked.adId, linked.accountId], [person.id, adId, '41991000']);
    console.log('已在独立验收库验证双业务号广告点击与重复事件');
  } finally {
    await fixture.cleanup();
  }
}
main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
