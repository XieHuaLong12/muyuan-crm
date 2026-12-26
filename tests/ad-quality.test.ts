import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { db } from '../lib/db';
import { accountCoverage, historyRange } from '../lib/ad-quality';
import { checkedDays } from '../lib/ad-account';
import { localDate } from '../lib/time';
import { adsAnalytics } from '../services/identity-analytics-service';
import { adOptions } from '../services/crm-report-service';
import { deleteTestCustomers } from './identity-test-cleanup';

test('广告核对区分无记录、失败和不完整，别名重复以最新一次为准，同时间优先保留缺口', () => {
  const result = (day: number, status: string, accountId = '321', minute = 1) => ({
    accountId, metricDate: new Date(Date.UTC(2026, 9, day)), status, syncedAt: new Date(minute * 60000),
  });
  const rows = [
    result(1, 'OK'), result(1, 'FAILED', 'act_321'), result(2, 'FAILED'),
    result(3, 'PARTIAL'), result(3, 'COMPLETE', 'act_321', 2),
    result(4, 'FAILED'), result(5, 'PARTIAL'), result(8, 'RUNNING'),
  ];
  const checks = accountCoverage(['321', 'act_321'], rows, '2026-10-01', 8);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].confirmed, checkedDays(rows).size);
  assert.equal(checks[0].confirmed, 1);
  assert.deepEqual(checks[0].gaps, [
    { from: '2026-10-01', to: '2026-10-02', status: 'FAILED' },
    { from: '2026-10-04', to: '2026-10-04', status: 'FAILED' },
    { from: '2026-10-05', to: '2026-10-05', status: 'PARTIAL' },
    { from: '2026-10-06', to: '2026-10-07', status: 'MISSING' },
    { from: '2026-10-08', to: '2026-10-08', status: 'UNKNOWN' },
  ]);
});

test('只给已配置账户的已结束自然日提供核对入口，闰日仍能正确选中', () => {
  const range = { from: '2024-02-28', to: '2024-03-02' };
  const configured = { accountId: '1234', today: '2024-03-01' };
  assert.deepEqual(historyRange('act_1234', range, configured), { from: '2024-02-28', to: '2024-02-29' });
  assert.equal(historyRange('4321', range, configured), null);
  assert.equal(historyRange('1234', range, null), null);
  assert.equal(historyRange('1234', { ...range, from: configured.today }, configured), null);
});

test('广告系列按账户筛选缺口，首次末次可切换，重复询盘可追溯，销售员无法看到跨人数据或账户花费', async t => {
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const sales = await db.user.findFirstOrThrow({ where: { role: 'SALES', isActive: true } });
  const { timezone } = await db.setting.findUniqueOrThrow({ where: { id: 'system' } });
  const [accountId, other, campaignId, id1, id2] = Array.from({ length: 5 }, () => randomUUID());
  const date = '2026-03-21', metricDate = new Date(date);
  const customer = await db.customer.create({ data: {
    ownerId: admin.id, name: randomUUID(), purchaseType: 'WHOLESALE', stage: 'QUOTED', firstContactAt: metricDate,
  } });
  const where = { accountId: { in: [accountId, other] } };
  t.after(async () => {
    await db.adDailyMetric.deleteMany({ where });
    await db.metaAdCoverage.deleteMany({ where });
    await db.adDimension.deleteMany({ where });
    await deleteTestCustomers({ where: { id: customer.id } });
  });
  for (const [i, adId] of [id1, id2].entries()) {
    await db.adDimension.create({ data: { accountId, adId, adName: adId, adsetId: campaignId, adsetName: 'QA', campaignId, campaignName: 'QA' } });
    await db.adDailyMetric.create({ data: { accountId, adId, metricDate, grain: 'AD', currency: 'USD', spend: 10 } });
    await db.customerLeadAttribution.create({ data: { customerId: customer.id, leadKey: randomUUID(), status: 'MATCHED',
      occurredAt: localDate(date + (i ? 'T11:00:00' : 'T09:00:00'), timezone),
      source: i ? 'CTWA' : 'META_LEAD_ADS', platform: 'instagram', adId, campaignId, accountId,
    } });
  }
  await db.adDailyMetric.create({ data: { accountId: other, adId: other, metricDate, grain: 'AD', currency: 'USD', spend: 199 } });
  await db.metaAdCoverage.createMany({ data: [
    { accountId, metricDate, grain: 'AD', status: 'OK', rowCount: 2, runId: campaignId },
    { accountId: other, metricDate, grain: 'AD', status: 'FAILED', rowCount: 0, runId: campaignId },
  ] });
  const input = { preset: 'custom', from: date, to: date, campaignId };
  for (const model of ['first', 'last']) {
    const r = (await adsAnalytics({ ...input, model }, admin)).breakdown;
    assert.deepEqual([r.incomplete, r.expected, r.confirmed], [false, 1, 1]);
    assert.equal(r.summaries[0].spend, '20.00');
    assert.deepEqual([r.summaries[0].customers, r.summaries[0].leads, r.summaries[0].qualified], [1, 2, 1]);
    const { history, wholesale, contacted, qualified } = r.people[0].acquisition;
    assert.deepEqual([wholesale, contacted, qualified], [true, true, true]);
    assert.deepEqual(history.map(h => h.channel), ['Instagram', 'WhatsApp']);
    assert.deepEqual(history.filter(h => h.selected).map(h => h.ad), [model === 'first' ? id1 : id2]);
    assert.equal(r.rows.find(row => row.customerIds.includes(customer.id))?.id, model === 'first' ? id1 : id2);
  }
  const restricted = (await adsAnalytics(input, sales)).breakdown;
  assert.deepEqual([restricted.coverageByAccount, restricted.people, restricted.spendStatus], [[], [], 'RESTRICTED']);
  await assert.rejects(adOptions(sales), /管理员/);
});
