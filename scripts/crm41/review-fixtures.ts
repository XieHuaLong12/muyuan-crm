/** Only for a fresh, offline acceptance database. Does not run on boot, tests or deploy. */
import { db } from '../../lib/db';
import { randomUUID } from 'node:crypto';
import { seedInboxFixture } from '../../tests/support/inbox-fixture';
import { createExpense, saveExpensePlan } from '../../services/expense-write-service';
import { uploadMaterial } from '../../services/sales-material-service';
import { strict as assert } from 'node:assert';
import path from 'node:path';

const uid = () => randomUUID();
const start = Date.UTC(2026, 11, 1);
const at = (d: number, h = 2, m = 0) => new Date(start + (d - 1) * 86400000 + h * 3600000 + m * 60000);
const accountId = '41991000';
async function run() {
  const admin = await db.user.findFirstOrThrow({
    where: { email: 'admin@example.com', role: 'ADMIN', isActive: true },
  });
  const sales = await db.user.findFirstOrThrow({
    where: { email: 'sales@example.com', role: 'SALES', isActive: true },
  });
  const [a, b] = await Promise.all(
    ['A', 'B'].map((letter) =>
      db.outreachScript.upsert({
        where: { code: 'T0-QA41' + letter },
        update: {},
        create: {
          code: 'T0-QA41' + letter,
          position: 'T0',
          grades: 'A',
          language: 'en',
          content: 'QA only · ' + letter,
          createdBy: admin.id,
        },
      }),
    ),
  );
  await db.metaAdAccount.upsert({
    where: { externalId: accountId },
    update: {},
    create: {
      externalId: accountId,
      name: '海外展厅 · 隔离验收',
      currency: 'USD',
      timezone: 'Asia/Tokyo',
      status: 1,
      syncedAt: at(20),
    },
  });
  const ads = ['压缩沙发 · 深度演示', '智能床垫 · 安装视频', '布艺样册 · 线索表单'].map((name, i) => ({
    accountId,
    adId: String(4100091 + i),
    adName: name,
    campaignId: '4100080',
    campaignName: '年末展厅 · 隔离验收',
    adsetId: String(4100070 + (i % 2)),
    adsetName: i % 2 ? '专业买家' : '渠道拓展',
    creativeId: String(4100030 + i),
    creativeName: ['沙发卷包', '起背展示', '面料系列'][i],
    syncedAt: at(20),
  }));
  await db.adDimension.createMany({ data: ads, skipDuplicates: true });
  const dates = Array.from({ length: 20 }, (_, i) => at(i + 1, 0));
  await db.adDailyMetric.createMany({
    skipDuplicates: true,
    data: dates.slice(0, 19).flatMap((metricDate, i) =>
      ads.map((ad, j) => ({
        accountId,
        adId: ad.adId,
        metricDate,
        currency: 'USD',
        spend: (((i + j * 7) % 5) + 3) * (j ? 1 : 4),
        impressions: 2200 + i * 23,
        clicks: 140 + i,
        leads: 4,
      })),
    ),
  });
  await db.metaAdCoverage.createMany({
    skipDuplicates: true,
    data: dates.map((metricDate, i) => ({
      metricDate,
      accountId,
      grain: 'AD',
      status: 'COMPLETE',
      rowCount: i === 19 ? 0 : 3,
      runId: 'QA-41',
    })),
  });
  const ownerId = sales.id;

  for (let i = 0; i < 53; i++) {
    const id = 'qaMetricsCustomer' + String(i).padStart(2, '0'),
      day = 1 + (i % 16),
      clock = (i * 7) % 20;

    if (await db.customer.count({ where: { id } })) continue;
    const ad = ads[i < 21 ? 0 : i < 43 ? 1 : 2],
      qualified = i < 21 ? i === 0 : i % 3 !== 0;
    const type = i < 21 ? '个人自用' : i % 3 ? '批发' : '零售',
      inquiry = at(day, clock),
      send = at(day, clock, 10),
      reply = at(day, clock, 30);
    const customer = await db.customer.create({
      data: {
        id,
        name: ['Avery', 'Sam', 'Noor', 'Kai', 'Ash', 'Dani', 'Toni', 'Riley'][i % 8] + ' · 测试 ' + (i + 1),
        ownerId,
        country: ['日本', '澳大利亚', '美国', '法国'][i % 4],
        countryCode: ['JP', 'AU', 'US', 'FR'][i % 4],
        city: ['Tokyo', 'Sydney', 'New York', 'Paris'][i % 4],
        productInterest: ['压缩沙发', '智能床垫', '家具面料'][i % 3],
        stage: qualified ? 'QUOTED' : i % 5 ? 'CONTACTED' : 'NEW',
        leadGrade: i % 3 ? 'A' : 'B',
        source: 'FACEBOOK',
        inquiryAt: inquiry,
        createdAt: inquiry,
        firstContactAt: i === 52 ? null : send,
        firstContactDueAt: at(day, clock, 12),
        assignedAt: inquiry,
        contactedAt: i === 52 ? null : send,
        demandFields:
          i % 7 || i === 0
            ? {
                create: {
                  source: 'HUMAN',
                  field: 'mode',
                  value: type,
                  confirmedById: ownerId,
                  confirmedAt: reply,
                  status: 'CONFIRMED',
                },
              }
            : undefined,
      },
    });
    await db.stageHistory.create({
      data: { customerId: id, toStage: customer.stage, fromStage: 'NEW', changedAt: reply, changedBy: ownerId },
    });
    const { syncedAt, ...dimension } = ad;
    void syncedAt;
    const lead = await db.customerLeadAttribution.create({
      data: {
        customerId: id,
        status: 'MATCHED',
        source: 'WEBHOOK',
        leadKey: uid(),
        occurredAt: inquiry,
        formId: '4100021',
        formName: '海外展厅询盘',
        platform: 'facebook',
        ...dimension,
      },
    });
    if (i === 52) continue;
    const script = i < 21 ? a : b;
    const message = await db.whatsAppMessage.create({
      data: {
        customerId: id,
        providerAccountId: '41990001',
        waId: id,
        raw: '{}',
        direction: 'OUTBOUND',
        content: script.content,
        status: 'SENT',
        sentAt: send,
      },
    });
    const answered = i < 21 || i % 2 === 0;
    if (answered)
      await db.whatsAppMessage.create({
        data: {
          customerId: id,
          providerAccountId: '41990001',
          waId: id,
          raw: '{}',
          direction: 'INBOUND',
          content: 'MOQ?',
          status: 'RECEIVED',
          sentAt: reply,
        },
      });
    if (answered && i % 4 === 0)
      await db.whatsAppMessage.create({
        data: {
          customerId: id,
          providerAccountId: '41990001',
          waId: id,
          raw: '{}',
          direction: 'OUTBOUND',
          content: 'QA only',
          status: 'SENT',
          sentAt: at(day, clock, 37),
        },
      });
    const touch = await db.outreachTouch.create({
      data: {
        customerId: id,
        groupKey: message.id,
        kind: 'ICEBREAK',
        code: 'T0',
        cycle: 0,
        scriptId: script.id,
        matchType: 'EXACT',
        judgeStatus: 'DONE',
        judgedBy: 'RULE',
        sentAt: send,
        channel: 'PHONE',
        language: 'en',
        grade: customer.leadGrade,
        replied24h: answered,
        replyQuality: answered ? 'HIGH' : '',
        text: script.content,
        contentHash: '0'.repeat(64),
      },
    });
    await db.outreachAssignment.create({
      data: {
        customerId: id,
        position: 'T0',
        scriptId: script.id,
        grade: customer.leadGrade,
        language: 'en',
        assignedAt: inquiry,
        touchId: touch.id,
      },
    });
    await db.outreachExposure.create({
      data: {
        customerId: id,
        groupKey: message.id,
        assignedScriptId: script.id,
        assignedCode: script.code,
        firstAt: send,
        assignedAt: inquiry,
        observedScriptId: script.id,
        observedCode: script.code,
        matchType: 'EXACT',
        grade: customer.leadGrade,
        language: 'en',
        channel: 'PHONE',
        country: customer.country,
        product: customer.productInterest,
        leadAttributionId: lead.id,
        adId: ad.adId,
        recordedAt: send,
      },
    });
    if (qualified)
      await db.quotation.create({
        data: {
          customerId: id,
          quoteNumber: 'QA-' + i,
          product: customer.productInterest,
          quantity: 20,
          unitPrice: 120,
          currency: 'USD',
          status: 'SENT',
          sentAt: at(day + 1),
          createdBy: ownerId,
          incoterm: 'FOB',
          notes: '',
        },
      });
    if (qualified && i % 2)
      await db.workflowEvent.create({
        data: {
          customerId: id,
          kind: 'SAMPLE_SENT',
          happenedAt: at(day + 2),
          requestId: uid(),
          description: '隔离验收寄样',
          createdBy: ownerId,
        },
      });
    if (qualified && i % 5 === 0) {
      const deal = await db.deal.create({
        data: {
          customerId: id,
          dealDate: at(day + 3),
          currency: 'USD',
          dealAmount: 420,
          productCost: 300,
          grossProfit: 120,
          grossMargin: 0.28,
        },
      });
      const order = await db.order.create({
        data: {
          customerId: id,
          orderNo: 'QA-ORD-' + i,
          orderDate: at(day + 3),
          createdBy: ownerId,
          amountRMB: 2940,
          currency: 'USD',
          notes: '',
          dealId: deal.id,
        },
      });
      await db.orderAttribution.create({
        data: {
          orderId: order.id,
          adId: ad.adId,
          status: 'ATTRIBUTED',
          campaignId: ad.campaignId,
          adsetId: ad.adsetId,
          creativeId: ad.creativeId,
          lastLeadKey: lead.leadKey,
          snapshot: { lastTouch: { accountId, platform: 'facebook', source: 'WEBHOOK' } },
        },
      });
    }
  }
}

async function sample() {
  const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@example.com' } });
  const customer = await db.customer.findFirstOrThrow({ where: { name: 'Alex · 隔离验收' } });
  const customerId = customer.id,
    accountId = '41991000',
    adId = '4100092';
  const ad = await db.adDimension.findFirstOrThrow({ where: { accountId, adId } });
  const occurredAt = new Date('2026-12-15T06:38:00Z'),
    leadKey = 'QA41-DF-ALEX';
  const details = { product: '智能床垫', spec: 'Queen', quantity: '50', city: 'Sydney' };
  await db.customerLeadAttribution.upsert({
    where: { leadKey },
    update: {},
    create: {
      customerId,
      accountId,
      adId,
      adName: ad.adName,
      adsetId: ad.adsetId,
      adsetName: ad.adsetName,
      campaignId: ad.campaignId,
      campaignName: ad.campaignName,
      creativeId: ad.creativeId,
      creativeName: ad.creativeName,
      leadKey,
      formId: '4100021',
      formName: '澳洲批发咨询 · 隔离验收',
      platform: 'facebook',
      status: 'MATCHED',
      source: 'WEBHOOK',
      occurredAt,
      answers: details,
    },
  });
  if (!(await db.leadSubmission.count({ where: { customerId } })))
    await db.leadSubmission.create({
      data: {
        customerId,
        ordinal: 1,
        eventKey: leadKey,
        occurredAt,
        values: JSON.stringify(details),
        raw: JSON.stringify(details),
        filename: '隔离验收.csv',
        fileHash: 'local-test-only',
        translationPending: '',
      },
    });
  await createExpense(
    {
      category: '样品',
      amount: '285.6',
      currency: 'CNY',
      businessLine: '智能床垫',
      project: '隔离验收 · 澳洲展厅',
      customerId,
      occurredOn: '2026-12-16',
      requestId: 'onboarding-sample-41',
    },
    admin,
  );
  await createExpense(
    {
      category: '快递',
      amount: '55.00',
      currency: 'USD',
      project: '隔离验收 · 澳洲展厅',
      customerId,
      occurredOn: '2026-12-17',
      requestId: 'onboarding-freight-41',
    },
    admin,
  );
  await saveExpensePlan(
    {
      title: '十二月样品 · 隔离验收',
      category: '样品',
      kind: 'BUDGET',
      currency: 'CNY',
      amount: '500',
      startsOn: '2026-12-01',
      requestId: 'onboarding-41-plan',
    },
    admin,
  );
  if (!(await db.salesMaterial.count({ where: { deletedAt: null } }))) {
    const file = new File(
      [
        'Isolated CRM 4.1 exercise only.\nQuantity: 50\nSize: Queen\nDestination: Sydney\nPackaging and freight: to be confirmed.\nThis is a preview file, not a quotation.',
      ],
      'Queen-50-sample.txt',
      { type: 'text/plain' },
    );
    await uploadMaterial(admin, file, { title: '澳洲样品需求 · 隔离预览', category: 'CATALOG' });
  }
  console.log('已在独立 demo 库校验样品、预算、询盘关联和资料。');
}
async function main() {
  const url = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  assert(
    url.protocol === 'mysql:' &&
      url.hostname === '127.0.0.1' &&
      /^[/]crm41_[a-z0-9]+_test$/.test(url.pathname) &&
      process.env.CRM_ISOLATED === '1' &&
      process.env.CRM_BLOCK_EXTERNAL === '1' &&
      process.env.META_APP_ID === '410000000012345',
    '只接受专用本地测试库以及隔离应用号',
  );
  const target = path.resolve(process.env.MEDIA_STORAGE_DIR || '');
  assert(target.startsWith(path.resolve('.cache') + path.sep), '需在 .cache 子目录单独存档');
  for (const key of [
    'META_APP_SECRET',
    'META_ADS_ACCESS_TOKEN',
    'GUPSHUP_API_KEY',
    'OPENAI_API_KEY',
    'DEEPSEEK_API_KEY',
  ])
    assert(!process.env[key], '不得为验收脚本配置线上密钥');
  assert(
    (await db.customer.count({ where: { sourceDetail: 'V41-ISOLATED-4100' } })) === 0 &&
      (await db.customer.count({ where: { id: { startsWith: 'qaMetricsCustomer' } } })) === 0 &&
      (await db.socialAsset.count()) === 0 &&
      (await db.whatsAppIntegration.count()) === 0,
    '需要新建并仅加载基础测试种子的数据库，不覆盖已有验收数据',
  );
  await seedInboxFixture('4100', '+61491570006');
  await run();
  await sample();
}
main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
