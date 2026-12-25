import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { mapLeadFields } from '../lib/meta-lead-fields';
import { normalizeCustomerType } from '../services/meta-import-service';
import { adsAnalytics } from '../services/identity-analytics-service';
import { deleteTestCustomers } from './identity-test-cleanup';

const answers = {
  full_name: 'Casey Wu',
  'what_type_of_business_are_you?': 'buying_for_my_own_home',
  'what_matters_most_when_choosing_a_supplier?': 'best_price',
  'when_do_you_plan_to_place_your_order?': 'within_1_month',
  'which_mattress_type_are_you_interested_in?': 'memory_foam_/_high-density_foam',
  'would_you_like_to_combine_mattresses_and_sofas_in_one_container?': 'mattresses_only',
  'how_many_pieces_for_your_first_order?': '1–5_pcs_(sample)',
};
const lead = () => mapLeadFields(Object.entries(answers).map(([name, value]) => ({ name, label: name, value })));

test('自家购买的实时线索与历史导入识别为个人买家，采购区间不变成精确数', () => {
  assert.equal(lead().purchaseType, 'PERSONAL');
  assert.equal(lead().quantity, null);
  assert.equal(normalizeCustomerType('buying_for_my_own_home'), '个人买家');
  assert.equal(normalizeCustomerType('I am buying for personal use'), '个人买家');
  assert.equal(normalizeCustomerType('furniture_wholesaler'), '批发商');
});

test('广告账户前缀、相同账户日去重、已核实小计及完整周期成本', async (t) => {
  const user = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const key = String(Date.now()),
    alias = 'act_' + key,
    adId = randomUUID(),
    date = '2026-12-19';
  const where = { accountId: { in: [key, alias] } };
  const c = await db.customer.create({ data: { name: 'QA ' + adId, ownerId: user.id, isQualified: true } });
  t.after(async () => {
    await db.adDailyMetric.deleteMany({ where });
    await db.metaAdCoverage.deleteMany({ where });
    await db.adDimension.deleteMany({ where });
    await deleteTestCustomers({ where: { id: c.id } });
  });
  await db.adDimension.create({
    data: { accountId: key, adId, adName: 'QA', adsetId: adId, adsetName: 'QA', campaignId: adId, campaignName: 'QA' },
  });
  await db.customerLeadAttribution.create({
    data: {
      accountId: alias,
      leadKey: adId,
      adId,
      customerId: c.id,
      status: 'MATCHED',
      source: 'META_LEAD_ADS',
      occurredAt: new Date(date + 'T06:00:00Z'),
    },
  });
  const day = { accountId: key, metricDate: new Date(date), grain: 'AD' };
  const fact = { ...day, adId, spend: 10.62, currency: 'USD' };
  const coverage = { ...day, status: 'OK', runId: adId, rowCount: 1 };
  await db.adDailyMetric.create({ data: fact });
  await db.metaAdCoverage.create({ data: coverage });
  const report = async (accountId = alias, to = '2026-12-20') =>
    (await adsAnalytics({ accountId, preset: 'custom', from: date, to, adId }, user)).breakdown;
  const result = await report();
  assert.deepEqual([result.expected, result.confirmed, result.cohortCustomers], [2, 1, 1]);
  assert.equal(result.rows[0].verifiedSpend, '10.62');
  assert.equal(result.summaries[0].verifiedSpend, '10.62');
  assert.equal(result.summaries[0].spend, null);
  assert.equal(result.rows[0].cpql, null);
  await db.adDailyMetric.create({ data: { ...fact, accountId: alias } });
  await db.metaAdCoverage.create({ data: { ...coverage, accountId: alias } });
  const complete = await report(key, date);
  assert.deepEqual([complete.expected, complete.confirmed, complete.incomplete], [1, 1, false]);
  assert.equal(complete.summaries[0].spend, '10.62');
  assert.equal(complete.rows[0].cpql, 10.62);
  const next = new Date('2026-12-20');
  await db.adDailyMetric.create({ data: { ...fact, metricDate: next, spend: 77 } });
  await db.metaAdCoverage.create({ data: { ...coverage, metricDate: next, status: 'PARTIAL' } });
  const partial = await report();
  assert.equal(partial.summaries[0].verifiedSpend, '10.62');
  assert.equal(partial.summaries[0].roas, null);
  assert.equal(partial.daily['2026-12-20|USD'], undefined);
  assert.equal((await report('999' + key)).rows.length, 0);
});

import { displayNotes, effectivePurchase, leadNotes, purchaseLabel } from '../lib/lead-presentation';
import { personalBuyerAnswer } from '../lib/lead-answers';

test('客户资料中保留姓名，提取中文需求，不显示原始编号、重复答案及联系方式', () => {
  const c = lead();
  assert.equal(c.name, 'Casey Wu');
  const notes = '人工跟进第一行\n' + c.notes + '\n下周发报价';
  const shown = displayNotes(notes);
  for (const item of [
    '个人买家（自家使用）',
    '价格最优惠',
    '记忆棉 / 高密度海绵',
    '1–5 件（样品）',
    '1 个月内',
    '仅床垫',
    '人工跟进第一行',
    '下周发报价',
  ])
    assert.ok(shown.includes(item), item);
  assert.equal((shown.match(/价格最优惠/g) || []).length, 1);
  assert.doesNotMatch(shown, /FACEBOOK_LEAD_JSON|full_name|what_|buying_for|Casey Wu|leadgen|answers/);
  assert.equal(leadNotes(notes).archive, c.notes);
  assert.match(displayNotes(c.notes, 'INSTAGRAM'), /Instagram 广告表单/);
  assert.equal(purchaseLabel({ notes, purchaseType: 'OTHER' }), '个人买家');
  assert.equal(
    effectivePurchase({ notes, purchaseType: 'OTHER', manualFields: { purchaseType: { source: 'manual' } } }),
    'OTHER',
  );
  assert.equal(effectivePurchase({ notes, purchaseType: 'WHOLESALE' }), 'WHOLESALE');
});
test('无法识别时保留人工备注，损坏归档不显示技术字段，不以数量或否定回答判定个人', () => {
  assert.equal(displayNotes('人工留存 A_B\n价格参考 100'), '人工留存 A_B\n价格参考 100');
  const broken = lead().notes.split('FACEBOOK_LEAD_JSON:')[0] + 'FACEBOOK_LEAD_JSON:\n{"answers":bad';
  assert.equal(leadNotes(broken).damaged, true);
  assert.match(displayNotes(broken), /个人买家/);
  assert.doesNotMatch(displayNotes(broken), /answers|FACEBOOK_LEAD/);
  for (const input of [
    'not_for_my_own_home',
    'my_own_furniture_store',
    '1–5_pcs_(sample)',
    'wholesaler_for_personal_use',
    'personal_care_products',
    'price',
  ])
    assert.equal(personalBuyerAnswer(input), false);
  const onlyQty = mapLeadFields([{ name: 'quantity', label: 'quantity', value: '1–5_pcs_(sample)' }]);
  assert.equal(effectivePurchase(onlyQty), 'OTHER');
});
