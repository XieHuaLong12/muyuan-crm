import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { db } from '../lib/db';
import { reportCalendar } from '../lib/report-period';
import { reportDemand } from '../services/report-demand';
import { reportAds } from '../services/report-ads';
import { requiredPermissions } from '../services/social-policy';
import { deleteTestCustomers } from './identity-test-cleanup';

test('R06/R08 · 账户别名、跨来源去重、撤权、撤回、错期和未关联访客在数据库端过滤', async (t) => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.ok(['localhost', '127.0.0.1', 'mysql'].includes(url.hostname) && url.pathname.endsWith('_test'));
  const actor = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const appId = Date.now().toString();
  const orig = process.env.META_APP_ID;
  process.env.META_APP_ID = appId;
  const id = randomUUID(),
    assetId = randomUUID(),
    accountId = randomUUID();
  const adId = randomUUID(),
    aliases = [appId, 'act_' + appId];
  t.after(async () => {
    if (orig === undefined) delete process.env.META_APP_ID;
    else process.env.META_APP_ID = orig;
    await db.socialMessage.deleteMany({ where: { thread: { assetId } } });
    await db.socialThread.deleteMany({ where: { assetId } });
    await db.socialVisitor.deleteMany({ where: { assetId } });
    await db.socialAsset.deleteMany({ where: { id: assetId } });
    await db.inboxBusinessPolicy.deleteMany({ where: { accountId } });
    await db.metaAdCoverage.deleteMany({ where: { accountId: { in: aliases } } });
    await db.adDailyMetric.deleteMany({ where: { accountId: { in: aliases } } });
    await db.metaAdAccount.deleteMany({ where: { externalId: appId } });
    await deleteTestCustomers({ where: { id } });
  });
  const now = new Date('2008-08-10T04:00Z');
  const timezone = 'Asia/Shanghai',
    at = new Date('2008-08-09T00:00Z');
  const { period } = reportCalendar({ range: 'yesterday' }, timezone, 'XTS', now);
  await db.customer.create({ data: { id, name: 'QA', ownerId: actor.id, isQualified: true, inquiryAt: at } });
  await db.metaAdAccount.create({ data: { externalId: appId, name: 'QA', timezone, currency: 'XTS' } });
  await db.metaAdCoverage.create({
    data: {
      grain: 'AD',
      accountId: appId,
      rowCount: 1,
      status: 'OK',
      runId: id,
      syncedAt: now,
      metricDate: at,
    },
  });
  await db.adDailyMetric.createMany({
    data: aliases.map((accountId) => ({
      accountId,
      metricDate: at,
      adId,
      grain: 'AD',
      currency: 'XTS',
      spend: 1000,
      syncedAt: now,
    })),
  });
  const ads = await reportAds(
    actor,
    period,
    timezone,
    now,
    'XTS',
    Array.from({ length: 50 }, (_, i) => ({
      id: String(i),
      qualified: true,
      estimated: false,
      accountId: i < 20 ? aliases[i % 2] : null,
      adId: i < 20 ? adId : null,
      inquiryAt: at.toISOString(),
      touchAt: i < 20 ? at.toISOString() : null,
    })),
  );
  assert.deepEqual([ads.spend, ads.qualified, ads.unattributed, ads.cost], [1000, 20, 30, 50]);

  const privateText = 'DO_NOT_SERIALIZE_123';
  await db.leadSubmission.create({
    data: {
      customerId: id,
      eventKey: randomUUID(),
      ordinal: 1,
      occurredAt: at,
      values: JSON.stringify({ concerns: '运费 ' + privateText }),
      raw: '',
      filename: 'qa',
      fileHash: '',
      translationPending: '[]',
    },
  });
  await db.customerDemandField.createMany({
    data: [
      {
        field: 'quantity',
        value: '整柜',
        source: 'HUMAN',
        customerId: id,
        status: 'CONFIRMED',
        confirmedAt: at,
      },
      { field: 'port', value: '定制', source: 'AI', customerId: id, status: 'SUGGESTED', confirmedAt: at },
    ],
  });
  const wa = { customerId: id, sentAt: at, direction: 'INBOUND', source: 'legacy', raw: '', content: '定制' };
  await db.whatsAppMessage.createMany({
    data: [
      { ...wa, content: '运费 ' + privateText },
      { ...wa, direction: 'OUTBOUND' },
      { ...wa, status: 'REVOKED' },
      { ...wa, sentAt: period.end },
      { ...wa, providerAccountId: accountId },
    ],
  });
  await db.inboxBusinessPolicy.create({
    data: {
      provider: 'legacy',
      accountId,
      key: randomUUID(),
      mode: 'REVOKED',
      updatedBy: actor.id,
      brand: 'qa',
      alias: 'qa',
    },
  });
  await db.socialAsset.create({
    data: {
      id: assetId,
      platform: 'FACEBOOK',
      appId,
      externalId: randomUUID(),
      pageId: randomUUID(),
      brand: 'qa',
      name: 'qa',
      apiVersion: 'v26.0',
      principal: actor.id,
      grantedBy: actor.id,
      enabled: true,
      permissions: [...requiredPermissions('FACEBOOK', 'DM'), ...requiredPermissions('FACEBOOK', 'COMMENT')],
      tasks: [],
      subscriptions: [],
      state: 'ACTIVE',
      encryptedToken: 'isolated-test-only',
    },
  });
  for (const kind of ['DM', 'COMMENT']) {
    const linked = kind === 'DM';
    const visitor = await db.socialVisitor.create({
      data: {
        key: randomUUID(),
        assetId,
        externalId: randomUUID(),
        name: 'qa',
        status: linked ? 'LINKED' : 'UNMATCHED',
        customerId: linked ? id : null,
      },
    });
    const thread = await db.socialThread.create({
      data: {
        key: randomUUID(),
        assetId,
        visitorId: visitor.id,
        kind,
        externalId: randomUUID(),
        lastAt: at,
      },
    });
    const base = {
      threadId: thread.id,
      direction: 'INBOUND',
      origin: 'WEBHOOK',
      status: 'RECEIVED',
      sentAt: at,
      changedAt: at,
    };
    await db.socialMessage.createMany({
      data: [
        {
          ...base,
          externalId: randomUUID(),
          key: randomUUID(),
          text: (linked ? 'Wholesale price ' : 'sample ') + privateText,
        },
        { ...base, externalId: randomUUID(), key: randomUUID(), text: '定制', deletedAt: at },
      ],
    });
  }
  const demand = await reportDemand(actor, period, timezone);
  assert.doesNotMatch(demand.note, /暂不可用/);
  assert.match(demand.note, /1 个社交账号只读/);
  await db.socialAsset.update({ where: { id: assetId }, data: { gapSince: at } });
  assert.match((await reportDemand(actor, period, timezone)).note, /社交同步中断/);
  assert.deepEqual([demand.sample, demand.visitors, demand.recognized, demand.coverage], [1, 1, 1, 100]);
  const byLabel = Object.fromEntries(demand.topics.map((row) => [row.label, [row.count, row.visitors]]));
  assert.deepEqual(byLabel, { 运费: [1, 0], 装柜量: [1, 0], 批发价: [1, 0], 样品: [0, 1] });
  assert.ok(!JSON.stringify(demand).includes(privateText));
  await db.socialAsset.update({ where: { id: assetId }, data: { state: 'REVOKED' } });
  const restricted = await reportDemand(actor, period, timezone);
  assert.equal(restricted.visitors, 0);
  assert.ok(restricted.topics.every((row) => !['样品', '批发价', '定制'].includes(row.label)));
});
