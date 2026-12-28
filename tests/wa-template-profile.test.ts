import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { db } from '../lib/db';
import { resolveTemplateProfile, templateProfile } from '../services/wa-template-profile';
import { deleteTestCustomers } from './identity-test-cleanup';

const customer = {
  purchaseType: 'OTHER',
  manualFields: null,
  productInterest: '',
  productModel: '',
  quantity: 0,
  source: 'FACEBOOK',
  sourceDetail: '',
  notes: '',
  country: '',
  countryCode: '',
};
const occurredAt = new Date('2026-01-01T00:00:00Z');
const submission = (raw: unknown, values: unknown = {}) => ({
  raw: JSON.stringify(raw),
  values: JSON.stringify(values),
  eventKey: 'lead-a',
  occurredAt,
});
const matched = {
  leadKey: 'lead-a',
  occurredAt,
  answers: null,
  platform: 'INSTAGRAM',
  adName: 'Mattress campaign',
};

test('模板资料：保留 Meta 选项原意、数量范围和平台，忽略联系方式和配柜问题', () => {
  const snapshot = submission(
    {
      platform: 'ig',
      field_data: [
        null,
        {
          name: 'what_type_of_business_are_you?',
          values: ['furniture_/_mattress_wholesaler_or_distributor'],
        },
        { name: 'how_many_pieces_for_your_first_order?', values: ['50–200_pcs'] },
        { name: 'would_you_like_to_combine_mattresses_and_sofas_in_one_container?', values: ['yes'] },
        { name: 'which_mattress_type_are_you_interested_in?', values: ['memory_foam_/_high-density_foam'] },
        { name: 'which_country_is_your_market?', values: ['Sweden'] },
        { name: 'email', values: ['private@example.test'] },
        { name: 'when_do_you_plan_to_order?', values: ['within_1_month'] },
      ],
    },
    { quantity: 50, purchaseType: 'WHOLESALE' },
  );
  assert.deepEqual(resolveTemplateProfile(customer, [], snapshot, matched), {
    buyer: 'furniture / mattress wholesaler or distributor',
    personal: false,
    market: 'Sweden',
    product: 'memory foam / high-density foam',
    quantity: '50–200 pcs',
    platform: 'ig',
    adName: 'Mattress campaign',
    source: 'FACEBOOK',
    sourceNote: '客户表单',
    quantityBlocked: false,
    productBlocked: false,
    buyerBlocked: false,
  });
});

test('模板资料：平台按明确信息识别，别名一致可用，冲突或非 Meta 来源不回落销售档案', () => {
  const platform = (raw: object, p: string | null = null) =>
    resolveTemplateProfile(customer, [], submission(raw), { ...matched, platform: p }).platform;
  assert.equal(platform({}), 'FACEBOOK');
  assert.equal(platform({ Platform: 'ig' }, 'INSTAGRAM'), 'ig');
  assert.equal(platform({ platform: 'ig' }, 'FACEBOOK'), '');
  assert.equal(platform({ platform: 'TikTok' }), '');
  assert.equal(platform({}, 'other'), '');
  assert.equal(platform({ platform: 'fb' }, 'Instagram'), '');
  assert.equal(platform({ 来源: 'INSTAGRAM' }), 'INSTAGRAM');
  assert.equal(
    resolveTemplateProfile(customer, [], submission({}, { source: 'INSTAGRAM' })).platform,
    'INSTAGRAM',
  );
});

test('模板资料：明确销售市场优先，排除运输地、多市场、模糊地区、人工清空及冲突国家码', () => {
  const profile = { ...customer, country: '澳大利亚', countryCode: 'AU' };
  const from = (raw: unknown) => resolveTemplateProfile(profile, [], submission(raw)).market;
  assert.equal(from({ which_market_or_country_are_you_mainly_selling_to: 'New_Zealand' }), 'New Zealand');
  assert.equal(from({ 目标市场: '美国' }), '美国');
  assert.equal(resolveTemplateProfile(profile, [], submission({}, { salesMarket: '法国' })).market, '法国');
  assert.equal(from({ market: 'Sweden', target_market: 'SE' }), 'SE');
  assert.equal(from({ shipping_country: 'Sweden', country: 'NZ', delivery_market: 'France' }), '澳大利亚');
  assert.equal(from({ market: 'Sweden', target_market: 'France' }), '');
  assert.equal(from({ market: 'Australia / New Zealand' }), '');
  assert.equal(from({ market: 'Europe' }), '');
  assert.equal(resolveTemplateProfile({ ...customer, countryCode: 'AU' }, []).market, 'AU');
  assert.equal(resolveTemplateProfile({ ...profile, countryCode: 'US' }, []).market, '');
  assert.equal(
    resolveTemplateProfile({ ...profile, country: '', manualFields: { country: { source: 'manual' } } }, [])
      .market,
    '',
  );
});

test('模板资料：明确自用识别为零售，否定和自用无关的问题不能触发', () => {
  assert.equal(resolveTemplateProfile({ ...customer, purchaseType: 'PERSONAL' }, []).personal, true);
  const personal = resolveTemplateProfile(
    customer,
    [],
    submission({
      what_type_of_business_are_you: 'i_am_buying_for_personal_use',
      how_many_sets: '6–19',
      country: 'private',
    }),
  );
  assert.equal(personal.personal, true);
  assert.equal(personal.quantity, '6–19 sets');
  assert.equal(personal.market, '');
  const use = resolveTemplateProfile(customer, [], submission({ purchase_purpose: 'for_my_home' }));
  assert.equal(use.market, '');
  assert.equal(use.personal, true);
  assert.equal(
    resolveTemplateProfile(customer, [], submission({ buyer_type: 'not for personal use' })).personal,
    false,
  );
  assert.equal(resolveTemplateProfile(customer, [], submission({ notes: 'personal use' })).personal, false);
});

test('模板资料：明确人工修改和清空优先，其余只接受已确认需求，不能从广告或旧值回填已清空的字段', () => {
  const form = submission({
    buyer_type: 'personal',
    type_of_mattress: 'memory foam',
    quantity: '50-100 pcs',
  });
  const confirmed = [
    { status: 'CONFIRMED', field: 'category', value: 'spring mattress' },
    { status: 'CONFIRMED', field: 'buyer', value: 'retailer' },
    { status: 'SUGGESTED', field: 'quantity', value: '12' },
  ];
  const profile = resolveTemplateProfile(customer, confirmed, form);
  assert.equal(profile.product, 'spring mattress');
  assert.equal(profile.buyer, 'retailer');
  assert.equal(profile.personal, false);
  assert.equal(profile.quantity, '50-100 pcs');
  const manual = { source: 'manual' };
  const locked = {
    ...customer,
    productModel: 'old',
    manualFields: { purchaseType: manual, productInterest: manual, quantity: manual },
  };
  const empty = resolveTemplateProfile(locked, confirmed, form, matched);
  assert.deepEqual([empty.buyer, empty.product, empty.quantity], ['', '', '']);
  assert.ok(empty.buyerBlocked && empty.productBlocked && empty.quantityBlocked && !empty.personal);
  const corrected = resolveTemplateProfile(
    { ...locked, purchaseType: 'PERSONAL', productInterest: 'sofas', quantity: 4 },
    confirmed,
    form,
  );
  assert.ok(corrected.personal);
  assert.deepEqual([corrected.product, corrected.quantity], ['sofas', '4']);
});

test('模板资料：每款、多个不同答案和无效数量均不回退为数字下限', () => {
  for (const raw of [
    { estimated_order_quantity_per_model: '50–100 pcs' },
    { quantity: '20 per model' },
    { 每款采购量: '8' },
    { '采购数量（套）': '40' },
    { '首单数量（柜）': '2' },
    { quantity: '0' },
    { quantity: '5', order_volume: '20' },
    { quantity: '2 weeks' },
    { quantity: 'not decided' },
  ]) {
    const profile = resolveTemplateProfile(
      { ...customer, quantity: 50 },
      [],
      submission(raw, { quantity: 50 }),
    );
    assert.equal(profile.quantityBlocked, true);
    assert.equal(profile.quantity, '');
  }
  const extra = submission(
    {},
    { extras: [{ label: 'Estimated order quantity per model', value: '30 pcs' }], quantity: 30 },
  );
  assert.equal(resolveTemplateProfile(customer, [], extra).quantityBlocked, true);
});

test('模板资料：仅使用最近一份表单，历史归属和自由备注不作为答案', () => {
  const archive =
    '来源：Facebook Lead Ads\n\nFACEBOOK_LEAD_JSON:\n' +
    JSON.stringify({ answers: { buyer_type: 'personal', quantity: '2', email: 'private@example.test' } }) +
    '\n私密备注';
  const archived = { ...customer, notes: archive };
  assert.equal(resolveTemplateProfile(archived, []).personal, true);
  const current = resolveTemplateProfile(archived, [], submission({ intended_use: 'hotel project' }), {
    ...matched,
    leadKey: 'other',
    occurredAt: new Date(0),
    platform: 'ig',
    answers: { quantity: '10' },
  });
  assert.equal(current.market, '');
  assert.deepEqual([current.adName, current.quantity, current.buyer], ['', '', '']);
  assert.equal(current.personal, false);
  const latest = resolveTemplateProfile(archived, [], submission({ buyer_type: 'personal' }), {
    ...matched,
    leadKey: 'newer',
    occurredAt: new Date(+occurredAt + 1),
    answers: { quantity: '10–30 sets' },
  });
  assert.equal(latest.quantity, '10–30 sets');
  assert.equal(latest.buyer, '');
  const broken = {
    ...archived,
    notes: '来源：Facebook Lead Ads\nFACEBOOK_LEAD_JSON:\ninvalid\nbuyer_type: personal',
  };
  assert.equal(resolveTemplateProfile(broken, []).personal, false);
});

test('模板资料：不能把敏感内容、链接或模板占位符作为结构化证据', () => {
  const p = resolveTemplateProfile(
    customer,
    [],
    submission({
      buyer_type: 'private@example.test',
      product: 'https://example.test/private',
      quantity: '+123456789012',
      purchase_purpose: '{{private}}',
      notes: 'private',
    }),
  );
  assert.deepEqual([p.buyer, p.product, p.quantity, p.market], ['', '', '', '']);
  assert.doesNotMatch(JSON.stringify(p), /private|example|123456789/);
});

test('模板资料数据库：仅限可见客户，按发生时间选择有效来源，忽略无权和未确认的数据', async (t) => {
  const target = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  assert.ok(
    target.protocol === 'mysql:' &&
      ['127.0.0.1', 'localhost', 'mysql'].includes(target.hostname) &&
      target.pathname.endsWith('_test'),
    '仅允许本机或 CI 测试数据库',
  );
  const sales = await db.user.findUniqueOrThrow({ where: { email: 'sales@example.com' } });
  const id = randomUUID();
  const key = randomUUID();
  t.after(async () => {
    await db.customerLeadAttribution.deleteMany({ where: { leadKey: key } });
    await deleteTestCustomers({ where: { id } });
  });
  await db.customer.create({
    data: {
      id,
      name: 'Template profile test',
      ownerId: sales.id,
      source: 'FACEBOOK',
      country: 'Australia',
      shippingCountry: 'Canada',
    },
  });
  const entry = {
    customerId: id,
    filename: 'synthetic',
    fileHash: '',
    translationPending: '[]',
    values: '{}',
  };
  await db.leadSubmission.createMany({
    data: [
      {
        ...entry,
        eventKey: key,
        occurredAt,
        ordinal: 1,
        raw: JSON.stringify({ buyer_type: 'personal', quantity: '5-10 pcs' }),
      },
      {
        ...entry,
        eventKey: randomUUID(),
        occurredAt: new Date(+occurredAt - 1000),
        ordinal: 2,
        raw: JSON.stringify({ quantity: '20' }),
      },
    ],
  });
  const source = {
    customerId: id,
    status: 'MATCHED',
    source: 'CSV',
    occurredAt: new Date(+occurredAt + 1000),
  };
  await db.customerLeadAttribution.createMany({
    data: [
      { ...source, leadKey: key, occurredAt, platform: 'ig', adName: 'Mattress campaign' },
      { ...source, leadKey: randomUUID(), status: 'UNMATCHED', platform: 'fb', adName: 'hidden' },
      { ...source, leadKey: randomUUID(), source: 'SOCIAL', adName: 'hidden' },
    ],
  });
  await db.customerDemandField.createMany({
    data: [
      { customerId: id, field: 'quantity', value: '55', source: 'AI', status: 'SUGGESTED' },
      { customerId: id, field: 'category', value: 'spring mattresses', source: 'HUMAN', status: 'CONFIRMED' },
    ],
  });
  const p = await templateProfile(id, sales);
  assert.deepEqual(
    [p.quantity, p.product, p.platform, p.adName, p.personal],
    ['5-10 pcs', 'spring mattresses', 'ig', 'Mattress campaign', true],
  );
  assert.equal(p.market, 'Australia');
  await assert.rejects(templateProfile(id, { ...sales, id: randomUUID() }), { status: 404 });
  await db.customerLeadAttribution.update({
    where: { leadKey: key },
    data: { status: 'UNMATCHED', customerId: null },
  });
  const revoked = await templateProfile(id, sales);
  assert.deepEqual([revoked.buyer, revoked.quantity, revoked.personal, revoked.adName], ['', '', false, '']);
  await db.customer.update({ where: { id }, data: { deletedAt: new Date() } });
  await assert.rejects(templateProfile(id, sales), { status: 404 });
});
