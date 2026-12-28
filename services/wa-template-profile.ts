import { isSupportedCountry } from 'libphonenumber-js';
import type { Customer, CustomerDemandField, CustomerLeadAttribution, LeadSubmission } from '@prisma/client';
import { HttpError, requireUser, scope, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import { templateHoles } from '@/lib/inbox-guard';
import { BUYER_QUESTION, QUANTITY_QUESTION, personalBuyerAnswer, plainText } from '@/lib/lead-answers';
import { formAnswers } from '@/lib/lead-grade';
import { leadNotes } from '@/lib/lead-presentation';
import { identifyHeader } from '@/lib/meta-import';
import { countryCodeOf } from '@/lib/phone-country';
import { customerRedactions } from './legacy-customer-service';
import { visibleDemandFields } from './wa-legacy-visibility';

type Submission = Pick<LeadSubmission, 'eventKey' | 'raw' | 'values' | 'occurredAt'>;
type Attribution = Pick<
  CustomerLeadAttribution,
  'leadKey' | 'answers' | 'adName' | 'platform' | 'occurredAt'
>;
type Demand = Pick<CustomerDemandField, 'field' | 'value' | 'status'>;
type Profile = Pick<
  Customer,
  | 'purchaseType'
  | 'manualFields'
  | 'productInterest'
  | 'productModel'
  | 'quantity'
  | 'source'
  | 'sourceDetail'
  | 'notes'
  | 'country'
  | 'countryCode'
>;
type Field = 'buyer' | 'product' | 'quantity' | 'purpose' | 'market';
type Answer = { value: string; blocked: boolean };
type Answers = Partial<Record<Field, Answer>>;
type Row = Record<string, unknown>;
const row = (value: unknown): Row =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {};
function parse(value: unknown): Row {
  try {
    return row(typeof value === 'string' ? JSON.parse(value) : value);
  } catch {
    return {};
  }
}

// Only short answers are candidates. Keep contact details, private notes, links and unresolved placeholders out.
function clean(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value).trim();
  if (
    text.length > 160 ||
    /[\r\n\t@{}]|https?:|www\.|\d{7,}|\+\d[\d ()-]{7,}\d/i.test(text) ||
    templateHoles(text)
  )
    return '';
  return text.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Use the CRM's country dictionary with only the explicit answer, never a shipping address or a phone prefix.
export function marketCode(value: string): string {
  const aliases: Record<string, string> = {
    uk: 'GB',
    usa: 'US',
    uae: 'AE',
    'united states of america': 'US',
  };
  const code = aliases[value.trim().toLowerCase().replace(/\./g, '')] ?? countryCodeOf({ country: value });
  return isSupportedCountry(code) ? code : '';
}

const perModel =
  /\b(?:per|each|for each)\s+(?:model|item|design|style|product|sku|size|variant)|\/\s*(?:model|sku)|par mod|por mod|每(?:个)?(?:款|型号|尺寸|品种)|单款/i;
const intent =
  /purchase purpose|purpose of|intended use|buying for|what (?:will|would|do) you use|how (?:will|would|do) you use|^purpose$|用途|采购目的/;
const product =
  /(?:mattress|sofa|product) (?:type|interest|category)|type of (?:mattress|sofa|product)|interested in|(?:which|what) products?\b|^products?$|产品意向|意向产品|床垫类型|产品类型|感兴趣的产品/;

function fieldOf(q: string): Field | undefined {
  if (
    /shipping|delivery|deliver to|address|phone|e-?mail|contact|name|budget|price|time ?line|when |how soon|日期|收货|送货|运输|预算|价格|联系方式/.test(
      q,
    )
  )
    return;
  if (
    identifyHeader(q) === 'salesMarket' ||
    /\bmarkets?\b|(?:country|countries).*(?:sell|target)|(?:sell|target).*(?:country|countries)|市场|销售国家|目标国家/.test(
      q,
    )
  )
    return 'market';
  if (/country|region|国家/.test(q)) return;
  if (QUANTITY_QUESTION.test(q) || perModel.test(q)) return 'quantity';
  if (intent.test(q)) return 'purpose';
  if (product.test(q)) return 'product';
  if (BUYER_QUESTION.test(q) || /^(?:purchase|customer|buyer) ?type$|采购身份/.test(q)) return 'buyer';
}

function candidate(field: Field, raw: unknown, question = ''): Answer {
  let value = clean(raw);
  if (/^(?:other|unknown|null|undefined|n\/?a|未填写|其他|[-—]+)$/i.test(value)) value = '';
  if (field === 'market' && !marketCode(value)) value = '';
  if (field === 'quantity') {
    // Never use the lower bound of a range as an order count, or mistake a per-model quantity for a total.
    if (
      perModel.test(question + ' ' + value) ||
      /套|柜|箱|托盘|\b(?:cartons?|boxes|pallets?|cbm|kg|usd)\b/i.test(question) ||
      /how many models|years?|months?|weeks?|days?|天|月|年/i.test(question + ' ' + value) ||
      (!/[1-9]/.test(value) && !/container|整柜|货柜|集装箱/i.test(value))
    )
      value = '';
    const unit = question.match(/\b(sets?|pcs|pieces?|units?|containers?)\b/i)?.[1];
    if (unit && /^[\d,.+\s–—~-]+$/.test(value)) value += ' ' + unit;
  }
  return { value, blocked: !value };
}

function collect(raw: Row, mapped: Row): Answers {
  const answers: Answers = {};
  function add(question: string, answer: unknown) {
    const q = plainText(question);
    const key = fieldOf(q);
    if (!key) return;
    const next = candidate(key, answer, q);
    const prev = answers[key];
    // A total and an unrelated quantity or two conflicting choices need a human decision.
    const sameMarket = key === 'market' && prev && marketCode(prev.value) === marketCode(next.value);
    answers[key] = prev && prev.value !== next.value && !sameMarket ? { value: '', blocked: true } : next;
  }
  // Old Graph snapshots can contain null field entries. Ignore malformed entries without losing valid siblings.
  const data = Array.isArray(raw.field_data) ? { field_data: raw.field_data.filter(Boolean) } : raw;
  for (const { question, answer } of formAnswers(JSON.stringify(data))) add(question, answer);
  if (Array.isArray(mapped.extras)) {
    const rawFields = new Set(Object.keys(answers));
    for (const extra of mapped.extras) {
      const { label, value } = row(extra);
      if (typeof label !== 'string' || typeof value !== 'string' || !value.trim()) continue;
      const field = fieldOf(plainText(label));
      if (field && !rawFields.has(field)) add(label, value);
    }
  }
  const fallback = {
    buyer: mapped.purchaseType ?? mapped.customerType,
    product: mapped.productInterest,
    quantity: mapped.quantity,
    purpose: mapped.purpose,
    market: mapped.salesMarket || mapped.market,
  };
  for (const key of Object.keys(fallback) as Field[]) {
    if (!answers[key] && clean(fallback[key]) && fallback[key] !== 'OTHER')
      answers[key] = candidate(key, fallback[key]);
  }
  return answers;
}

function archive(c: Profile) {
  if (!c.notes.includes('FACEBOOK_LEAD_JSON:')) return {};
  const { archive, damaged } = leadNotes(c.notes, c.source);
  if (damaged || !archive) return {};
  return row(parse(archive.split('FACEBOOK_LEAD_JSON:').at(-1)).answers);
}

// A Webhook stores 'fb' or 'ig'. CSV may store their full names. A generic customer source only
// supplies a missing platform. Never let it override an explicit unsupported or conflicting platform.
function channel(raw: Row, attributed: string | null | undefined, mapped: unknown, source: string) {
  const platformFields = Object.entries(raw)
    .filter(([key]) => identifyHeader(key) === 'source')
    .map(([, value]) => value);
  const values = [...platformFields, attributed, mapped].filter(
    (value) => value != null && String(value).trim() !== '',
  );
  if (!values.length) values.push(source);
  const names = values.map((value) => (typeof value === 'string' ? value.trim() : ''));
  const types = names.map((value) =>
    /^(ig|instagram)$/i.test(value) ? 'ig' : /^(fb|facebook)$/i.test(value) ? 'fb' : '',
  );
  return types[0] && types.every((type) => type === types[0]) ? names[0] : '';
}

/** Internal evidence only. Never expose this object, the form or the ad name directly to the browser. */
export function resolveTemplateProfile(
  c: Profile,
  confirmed: Demand[],
  submission?: Submission,
  attribution?: Attribution,
) {
  // Repeated leads belong to one customer but may describe different purchases. Never splice their answers.
  if (submission && attribution && submission.eventKey !== attribution.leadKey) {
    if (attribution.occurredAt && attribution.occurredAt > submission.occurredAt) submission = undefined;
    else attribution = undefined;
  }
  const mapped = parse(submission?.values);
  const raw =
    submission || attribution ? { ...parse(attribution?.answers), ...parse(submission?.raw) } : archive(c);
  const form = collect(raw, mapped);
  const manual = (field: string) => row(row(c.manualFields)[field]).source === 'manual';
  const origins = new Set<string>();
  function take(
    key: Exclude<Field, 'purpose' | 'market'>,
    locked: boolean,
    current: unknown,
    demandField: string,
  ) {
    const demand = confirmed.find((d) => d.status === 'CONFIRMED' && d.field === demandField);
    if (locked) {
      origins.add('人工维护');
      return candidate(key, current);
    }
    if (demand) {
      origins.add('已确认需求');
      return candidate(key, demand.value);
    }
    if (form[key]) {
      origins.add('客户表单');
      return form[key];
    }
    const value = candidate(key, current).value;
    if (value) origins.add('客户档案');
    return { value, blocked: false };
  }
  const buyer = take('buyer', manual('purchaseType'), c.purchaseType, 'buyer');
  const item = take(
    'product',
    manual('productInterest') || manual('productModel'),
    manual('productInterest')
      ? c.productInterest
      : manual('productModel')
        ? c.productModel
        : c.productInterest || c.productModel,
    'category',
  );
  const quantity = take('quantity', manual('quantity'), c.quantity, 'quantity');
  const purpose =
    buyer.blocked ||
    manual('purchaseType') ||
    confirmed.some((d) => d.status === 'CONFIRMED' && d.field === 'buyer')
      ? ''
      : form.purpose?.value || '';
  if (purpose || form.market?.value) origins.add('客户表单');
  const country = clean(c.country),
    code = clean(c.countryCode);
  // Explicit sales market and country of residence need not be the same. An ambiguous sales market is not
  // a blank answer: don't replace it with the customer's location. Likewise respect manual country removal.
  const conflict = country && code && marketCode(country) !== marketCode(code);
  const fallback = manual('country') ? country : conflict ? '' : country || code;
  const market = form.market ? form.market.value : candidate('market', fallback).value;
  if (market && !form.market) origins.add(manual('country') ? '人工维护' : '客户档案');
  const personal = personalBuyerAnswer(buyer.value) || (!buyer.value && personalBuyerAnswer(purpose));
  const platform = channel(raw, attribution?.platform, mapped.source, c.source);
  const adName =
    clean(attribution?.adName) || clean(raw.ad_name) || clean(mapped.adName) || clean(c.sourceDetail);
  return {
    buyer: buyer.value,
    product: item.value,
    quantity: quantity.value,
    platform,
    adName,
    source: c.source,
    personal,
    market,
    sourceNote: [...origins].join('、') || '客户档案',
    quantityBlocked: quantity.blocked,
    productBlocked: item.blocked,
    buyerBlocked: buyer.blocked,
  };
}

export async function templateProfile(customerId: string, actor?: Actor) {
  const user = actor ?? (await requireUser());
  const c = await db.customer.findFirst({
    where: { id: customerId, ...scope(user) },
    select: {
      source: true,
      sourceDetail: true,
      productInterest: true,
      productModel: true,
      purchaseType: true,
      notes: true,
      manualFields: true,
      quantity: true,
      country: true,
      countryCode: true,
      submissions: {
        orderBy: [{ occurredAt: 'desc' }, { ordinal: 'desc' }],
        take: 1,
        select: { eventKey: true, occurredAt: true, raw: true, values: true },
      },
      leadAttributions: {
        where: {
          status: 'MATCHED',
          source: { in: ['CSV', 'WEBHOOK'] },
          NOT: [{ leadKey: { startsWith: 'social:' } }, { leadKey: { startsWith: 'ctwa:' } }],
        },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: 1,
        select: { leadKey: true, occurredAt: true, platform: true, adName: true, answers: true },
      },
    },
  });
  if (!c) throw new HttpError(404, '客户不存在或无访问权限');
  const submission = c.submissions[0],
    lead = c.leadAttributions[0];
  // A legacy submission can predate attribution. If a matching key now exists, respect its current owner/status.
  const [hidden, demands, invalid] = await Promise.all([
    customerRedactions(user, [customerId]),
    visibleDemandFields(customerId),
    submission && submission.eventKey !== lead?.leadKey
      ? db.customerLeadAttribution.findFirst({
          where: {
            leadKey: submission.eventKey,
            OR: [
              { customerId: null },
              { customerId: { not: customerId } },
              { status: { not: 'MATCHED' } },
              { source: { notIn: ['CSV', 'WEBHOOK'] } },
            ],
          },
          select: { id: true },
        })
      : null,
  ]);
  if (hidden.has(customerId) || invalid) c.sourceDetail = '';
  if (invalid) c.notes = '';
  return resolveTemplateProfile(c, demands, invalid ? undefined : submission, lead);
}
