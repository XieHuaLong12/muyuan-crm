import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WA02_IMAGE_URL, WA02_SENDER } from '../lib/wa02-image';
import {
  businessFacts,
  initialUnits,
  mattressFields,
  mattressImage,
  mattressSuggestion,
  providerValues,
} from '../services/wa-template-bindings';
import { resolveTemplateProfile } from '../services/wa-template-profile';
import { fillVariables, renderTemplate, type ApprovedTemplate } from '../services/whatsapp-template-service';

const client = {
  purchaseType: 'PERSONAL',
  manualFields: null,
  productInterest: 'not_sure_yet,_send_me_the_full_catalog',
  productModel: '',
  quantity: 0,
  source: 'FACEBOOK',
  sourceDetail: '悉尼-压缩床垫',
  notes: '',
  country: '澳大利亚',
  countryCode: 'AU',
};
const text: ApprovedTemplate = {
  id: '01',
  name: '01_pb_mattress_english',
  language: 'en',
  category: 'MARKETING',
  variables: 5,
  body: "Hi {{1}}, Jason here from LVANJU Furniture 👋\n\nThanks for your {{5}} inquiry about {{2}} for {{3}}.\n\nFor your initial order of around {{4}} units, I've picked a few popular models. Can I send you some photos?",
};
const image = {
  ...text,
  id: '02',
  name: '02_pb_mattress_english',
  imageUrl: 'https://cdn.example.test/mattress.jpg',
};
const retail = {
  ...text,
  id: 'c',
  name: 'pb_mattress_english_c',
  variables: 2,
  body: "Hi {{1}}, I'm Jason from LVANJU, a mattress supplier in Foshan, China 👋\n\nThanks for filling out the form in our {{2}} ad!\n\nEven if you buy just one mattress, you can get our wholesale price.\n\nWhat size are you looking for?",
};
const templates = [image, text, retail];

test('个人询盘即使未选款也能用零售话术，渠道跟随询盘，不从广告标题或 WhatsApp 猜测', () => {
  const details = businessFacts(resolveTemplateProfile(client, []));
  assert.equal(mattressSuggestion(templates, details, 'en')?.id, 'c');
  const fields = fillVariables(retail, { ...details, name: 'SAM LEE', owner: '', quote: null, order: null });
  assert.deepEqual(
    fields.map((f) => f.value),
    ['Sam', 'Facebook'],
  );
  assert.equal(
    businessFacts(resolveTemplateProfile({ ...client, source: 'WHATSAPP', sourceDetail: 'fb mattress' }, []))
      .platform,
    '',
  );
  assert.equal(mattressSuggestion(templates, { ...details, audience: '' }, ''), undefined);
  assert.equal(mattressSuggestion(templates, details, 'fr'), undefined);
  assert.equal(mattressSuggestion(templates, { ...details, productLine: 'compressed sofas' }, ''), undefined);
});

test('01 和 02 预览和发送均按变量编号取值，样例值不参与', () => {
  const p = resolveTemplateProfile({ ...client, purchaseType: 'WHOLESALE' }, [], {
    eventKey: 'example',
    occurredAt: new Date(),
    values: '{}',
    raw: JSON.stringify({
      platform: 'ig',
      field_data: [
        { name: 'which_market', values: ['UK'] },
        { name: 'product_type', values: ['memory_foam'] },
        { name: 'order_quantity', values: ['50–200_pcs'] },
      ],
    }),
  });
  const details = businessFacts(p);
  assert.equal(mattressSuggestion(templates, details, 'en')?.id, '01');
  assert.equal(mattressSuggestion([image], details, 'en')?.id, '02');
  assert.equal(mattressSuggestion([{ ...image, imageUrl: null }], details, 'en'), undefined);
  for (const t of [text, image]) {
    const fields = fillVariables(t, { ...details, name: 'Jordan Lee', owner: '', quote: null, order: null });
    const inputs = fields.map((f) => f.value);
    assert.deepEqual(
      fields.map((f) => f.label),
      ['客户名', '市场国家', '产品类型', '首单数量', '来源渠道'],
    );
    assert.deepEqual(inputs, ['Jordan', 'United Kingdom', 'memory foam mattresses', '50–200', 'Instagram']);
    assert.deepEqual(providerValues(t, inputs), inputs);
    assert.match(
      renderTemplate(t.body, inputs),
      /Instagram inquiry about United Kingdom for memory foam mattresses\.\n\nFor your initial order of around 50–200 units/,
    );
  }
});

test('01 和 02 的发送数组按编号还原后，1–5 出现在首单数量位置，Facebook 出现在渠道位置', () => {
  const inputs = ['Casey', 'Australia', 'memory foam / high-density foam mattresses', '1–5', 'Facebook'];
  const expected =
    "Hi Casey, Jason here from LVANJU Furniture 👋\n\nThanks for your Facebook inquiry about Australia for memory foam / high-density foam mattresses.\n\nFor your initial order of around 1–5 units, I've picked a few popular models. Can I send you some photos?";
  for (const t of [text, image]) {
    const wire = providerValues(t, inputs);
    const received = t.body.replace(/\{\{(\d+)\}\}/g, (_, n) => wire[Number(n) - 1]);
    assert.equal(received, expected);
    assert.equal(received, renderTemplate(t.body, inputs));
  }
});

test('个人版和其他模板保留原参数顺序', () => {
  const inputs = ['Casey', 'Facebook'];
  assert.deepEqual(providerValues(retail, inputs), inputs);
  assert.deepEqual(providerValues({ ...retail, name: 'legacy', body: '{{2}} {{1}}' }, inputs), inputs);
});

test('仅绑定已确认的版本和正文，不把改版或陌生模板按相同序号填入', () => {
  assert.equal(mattressFields({ ...text, name: '03_pb_mattress_english' }), null);
  assert.equal(mattressFields({ ...text, body: text.body.replace('about {{2}}', 'about {{3}}') }), null);
  assert.equal(mattressFields({ ...text, language: 'de' }), null);
  assert.equal(mattressFields({ ...text, body: text.body + ' {{1}}' }), null);
  assert.deepEqual(
    mattressFields({ ...text, body: text.body.replace('{{5}}', '{{ 5 }}') }),
    mattressFields(text),
  );
});

test('件数只取明确总数，不把其他单位或时间等误认作总件数', () => {
  for (const value of ['50 units', '50件', '50_pcs', '约 50 张']) assert.equal(initialUnits(value), '50');
  assert.equal(initialUnits('1,200 pieces'), '1200');
  assert.equal(initialUnits('10_to_30_pcs'), '10–30');
  assert.equal(initialUnits('100+ pcs'), '100+');
  for (const value of [
    '0',
    '10-5 pcs',
    '10 sets',
    '20 pcs per model',
    '1 container',
    '3 months',
    '2 × 20',
    'USD 100',
    '-25',
    '+61412345678',
    '50 or more',
    '20.5',
  ])
    assert.equal(initialUnits(value), '', value);
});

test('客户明确写出的工艺优先，普通产品不擅自加上压缩工艺或电动属性', () => {
  const product = (productInterest: string) =>
    businessFacts(resolveTemplateProfile({ ...client, productInterest }, [])).productLine;
  assert.equal(product('spring mattress'), 'spring mattresses');
  assert.equal(product('pocket spring mattress'), 'pocket spring mattresses');
  assert.equal(product('high_density_foam'), 'high-density foam mattresses');
  assert.equal(product('compressed sofas'), 'compressed sofas');
  assert.equal(product('electric sofa'), 'electric sofas');
  assert.equal(product('沙发'), 'sofas');
  assert.equal(product('mattresses only'), 'mattresses');
  assert.equal(product('mattresses and sofas'), '');
});

test('Gupshup 原图只绑定到 02 所属的业务号，保留有效的管理员配置', () => {
  const name = '02_pb_mattress_english';
  assert.equal(mattressImage(name, WA02_SENDER, ''), WA02_IMAGE_URL);
  assert.equal(mattressImage(name, '+61491570006', ''), null);
  assert.equal(mattressImage(name, '+61491570006', WA02_IMAGE_URL), null);
  assert.equal(mattressImage('01_pb_mattress_english', WA02_SENDER, ''), null);
  assert.equal(mattressImage('pb_mattress_english_c', WA02_SENDER, ''), null);
  assert.equal(mattressImage('02_pb_sofa_english', WA02_SENDER, ''), null);
  const override = 'https://cdn.example.test/mattress.jpg';
  assert.equal(mattressImage(name, WA02_SENDER, override), override);
  assert.equal(mattressImage(name, WA02_SENDER, 'invalid'), null);
  assert.equal(mattressImage(name, WA02_SENDER, override + '?token=secret'), null);
});
