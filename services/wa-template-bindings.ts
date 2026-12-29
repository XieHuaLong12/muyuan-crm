import { buyerTypeOf, plainText } from '@/lib/lead-answers';
import { WA02_IMAGE_URL, WA02_SENDER } from '@/lib/wa02-image';
import { mattressKind } from '@/lib/wa-template';
import { countryIn } from '@/lib/outreach';
import { marketCode, type templateProfile } from './wa-template-profile';
import type { ApprovedTemplate, VariableSource } from './whatsapp-template-service';

/** Words in the ad name or form answers that name a product line; electric is checked before mattress. */
const PRODUCT_LINE_WORDS: [string, RegExp][] = [
  [
    'smart electric mattresses',
    /electric|smart[\s-]*(bed|mattress)|adjustable[\s-]*(bed|base|mattress)|massage|电动|智能床/i,
  ],
  ['vacuum-packed mattresses', /mattress|matelas|colch[oó]n|床垫|مرتبة|فرشة/i],
  ['compressed sofas', /sofa|couch|canap[eé]|sof[aá]|沙发|كنب/i],
];

/** The product line an ad name or form answer names, in the English the templates use; '' when it names none. */
export function productLineOf(...texts: string[]) {
  const text = texts.join(' ').replace(/_+/g, ' ');
  return PRODUCT_LINE_WORDS.find(([, words]) => words.test(text))?.[0] ?? '';
}

type Profile = Awaited<ReturnType<typeof templateProfile>>;
export function mattressFields(t: ApprovedTemplate): VariableSource[] | null {
  const kind = mattressKind(t.name);
  if (!kind || (t.language && !/^en(?:[-_]|$)/i.test(t.language))) return null;
  const body = t.body.replace(/\{\{\s*(\d+)\s*\}\}/g, '{{$1}}').replace(/\s+/g, ' ');
  // A provider can reapprove a changed template under the same name. Do not bind a new
  // question, an extra header variable or a changed sequence to old customer facts.
  if (
    body.match(/\{\{\d+\}\}/g)?.length !== t.variables ||
    !/\b(?:hi|hello|hey|dear)\s+\{\{1\}\}/i.test(body)
  )
    return null;
  if (kind === 'personal' && t.variables === 2 && /our \{\{2\}\} ad\b/i.test(body))
    return ['firstName', 'platform'];
  if (
    kind === 'business' &&
    t.variables === 5 &&
    /\{\{5\}\} inquiry about \{\{2\}\} for \{\{3\}\}/i.test(body) &&
    /initial order of around \{\{4\}\} units\b/i.test(body)
  )
    return ['firstName', 'productLine', 'market', 'quantity', 'platform'];
  return null;
}

// The 01/02 templates mention {{5}} before {{2}}, but Gupshup binds {{n}} to params[n - 1].
// Keep the numbered CRM inputs intact. Preserve the legacy personal template binding.
export function providerValues(template: ApprovedTemplate, values: string[]) {
  if (mattressKind(template.name) !== 'personal' || !mattressFields(template)) return values;
  return Array.from(template.body.matchAll(/\{\{\s*(\d+)\s*\}\}/g), (match) => values[Number(match[1]) - 1]);
}

// Called for a verified IMAGE header only. Bind the confirmed public PNG to
// its sender and name, never to the first available image or an approval handle.
// An explicit operator override still takes precedence, failing closed if invalid.
export function mattressImage(name: string, sender: string, value: string) {
  if (mattressKind(name) !== 'business') return null;
  const useOriginal = name === '02_pb_mattress_english' && sender === WA02_SENDER;
  if (!value) return useOriginal ? WA02_IMAGE_URL : null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      !/\.(?:jpe?g|png)$/i.test(url.pathname) ||
      !url.hostname.includes('.') ||
      /(?:\.local(?:host)?|\.internal|\.localhost|\.\d+)$/i.test(url.hostname)
    )
      return null;
    if (url.href === WA02_IMAGE_URL && !useOriginal) return null;
    return url.href;
  } catch {
    return null;
  }
}

// The approved sentence already says "around ... units". Keep an entire range, never its
// lower bound alone. Sets, containers, per-model quantities and prose are not unit counts.
export function initialUnits(input: string) {
  const text = plainText(input.normalize('NFKC')).replace(/(\d),(?=\d{3}\b)/g, '$1');
  const match =
    /^(?:about\s+|around\s+|约\s*)?([1-9]\d{0,5})(?:\s*(?:-|–|—|~|to|至|到)\s*([1-9]\d{0,5})|\s*(\+))?\s*(?:pcs?\.?|pieces?|units?|件|张|个)?(?:\s*\(samples?\))?$/.exec(
      text,
    );
  if (!match) return '';
  const [, min, max, plus] = match;
  if (max) return Number(max) > Number(min) ? min + '–' + max : '';
  return min + (plus || '');
}

// A specific customer choice takes precedence over the broad campaign vocabulary.
function customerProduct(item: string) {
  const sofa = /sofa|couch|沙发|canap[eé]|كنب/.test(item);
  const mattress = /mattress|床垫|matelas|colch[oó]n|مرتبة|فرشة/.test(item);
  if (sofa) {
    if (mattress) return '';
    if (/electric|电动/.test(item)) return 'electric sofas';
    return /compress|vacuum|压缩/.test(item) ? 'compressed sofas' : 'sofas';
  }
  const choices = [
    ['memory foam mattresses', /memory foam|记忆棉/],
    ['high-density foam mattresses', /high[- ]density foam|高密度海绵/],
    ['hybrid mattresses', /hybrid|混合(?:结构)?床垫/],
    ['pocket spring mattresses', /pocket(?:ed)? spring|独立(?:袋装)?弹簧/],
    ['latex mattresses', /latex|乳胶床垫/],
  ] as const;
  const matches = choices.filter(([, pattern]) => pattern.test(item));
  if (matches.length === 2 && matches[0] === choices[0] && matches[1] === choices[1])
    return 'memory foam / high-density foam mattresses';
  if (matches.length > 1) return '';
  if (matches.length) return matches[0][0];
  if (/spring mattress|弹簧床垫/.test(item)) return 'spring mattresses';
  if (/foam mattress|海绵床垫/.test(item)) return 'foam mattresses';
  if (/electric|adjustable|smart bed|电动|智能床/.test(item) && (mattress || /bed|床/.test(item)))
    return 'smart electric mattresses';
  if (!mattress) return '';
  return /vacuum|compressed|roll[- ]packed|真空|压缩/.test(item) ? 'vacuum-packed mattresses' : 'mattresses';
}

export function businessFacts(p: Profile) {
  const platform = /^(fb|facebook)$/i.test(p.platform)
    ? 'Facebook'
    : /^(ig|instagram)$/i.test(p.platform)
      ? 'Instagram'
      : '';
  const item = plainText(p.product);
  const fromAd = !item || /not sure|catalog|未确定|不确定/.test(item);
  const productLine = p.productBlocked ? '' : customerProduct(fromAd ? plainText(p.adName) : item);
  return {
    platform,
    market: countryIn(marketCode(p.market), 'en'),
    quantity: p.quantityBlocked ? '' : initialUnits(p.quantity),
    productLine,
    legacyLine: p.productBlocked ? '' : productLineOf(fromAd ? p.adName : item),
    productNote: fromAd ? '来自关联广告的产品类别' : '来自产品意向或已确认需求',
    audience: p.buyerBlocked ? '' : p.personal ? 'personal' : buyerTypeOf(p.buyer) ? 'business' : '',
  };
}

export function mattressSuggestion(
  templates: ApprovedTemplate[],
  facts: ReturnType<typeof businessFacts>,
  language: string,
) {
  if (
    !facts.audience ||
    !facts.platform ||
    (language && !/^(?:en(?:glish)?(?:[-_].*)?|英语|英文)$/i.test(language.trim()))
  )
    return;
  if (facts.productLine.includes('sofas')) return;
  const eligible = templates.filter(
    (t) => t.imageUrl !== null && mattressKind(t.name) === facts.audience && mattressFields(t),
  );
  return eligible.find((t) => !t.imageUrl) ?? eligible[0];
}
