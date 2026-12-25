import { purchases } from './constants';
import {
  BUYER_QUESTION,
  QUANTITY_QUESTION,
  TIMELINE_QUESTION,
  buyerTypeOf,
  personalBuyerAnswer,
  plainText,
} from './lead-answers';

type CustomerLike = { purchaseType: string; notes?: string | null; manualFields?: unknown; source?: string };
type Answer = { label: string; text: string };
const marker = 'FACEBOOK_LEAD_JSON:';
const clean = (s: string) =>
  plainText(s)
    .replace(/[‐‑–—]/g, '-')
    .replace(/\s*\/\s*/g, '/');
const choices = new Map(
  Object.entries({
    'best price': '价格最优惠',
    'competitive price': '价格有竞争力',
    'stable quality': '质量稳定',
    'quality consistency': '质量稳定',
    'product quality': '产品质量',
    'best quality': '品质优先',
    'fast delivery': '交货快',
    'low moq': '起订量低',
    'memory foam': '记忆棉',
    'high-density foam': '高密度海绵',
    'high density foam': '高密度海绵',
    'pocket spring': '独立袋装弹簧',
    'pocket spring mattress': '独立袋装弹簧床垫',
    'hybrid mattress': '混合结构床垫',
    'latex mattress': '乳胶床垫',
    'compressed mattresses': '压缩床垫',
    'compressed mattress': '压缩床垫',
    'compressed sofas': '压缩沙发',
    'compressed sofa': '压缩沙发',
    'mattresses only': '仅床垫',
    'sofas only': '仅沙发',
    'mattress only': '仅床垫',
    'sofa only': '仅沙发',
    'mattresses and sofas': '床垫和沙发混装',
    'mattresses + sofas': '床垫和沙发混装',
    both: '两者都需要',
    yes: '是',
    no: '否',
    'no, first time': '否，首次采购',
    'not sure': '尚未确定',
    'not sure yet': '尚未确定',
    'as soon as possible': '尽快',
    immediately: '立即下单',
    'just researching': '仅了解产品',
    'just exploring': '仅了解产品',
    'full container': '整柜',
    'one full container': '一个整柜',
    sample: '样品',
    other: '其他',
    'other business': '其他业务',
    australia: '澳大利亚',
    au: '澳大利亚',
    english: '英语',
    en: '英语',
    chinese: '中文',
    zh: '中文',
  }),
);
export function choiceText(value?: string | null): string {
  if (!value) return '';
  const k = clean(value);
  const known = choices.get(k);
  if (known) return known;
  const units = k.match(/^(\d+(?:\s*-\s*\d+)?\+?)\s*(pcs?|pieces?|sets?|units?)\s*(?:\((samples?)\))?$/);
  if (units)
    return (
      units[1].replace(/\s*-\s*/, '–') + ' ' + (units[2].startsWith('set') ? '套' : '件') + (units[3] ? '（样品）' : '')
    );
  const date = k.match(/^(within |in |next )?(\d+(?:\s*-\s*\d+)?)\s*(months?|weeks?|days?)$/);
  if (date)
    return (
      date[2].replace(/\s*-\s*/, '–') +
      ' ' +
      (date[3].startsWith('month') ? '个月' : date[3].startsWith('week') ? '周' : '天') +
      (date[1] ? '内' : '')
    );
  const parts = k.split('/');
  if (parts.length > 1 && parts.every((p) => choices.has(p))) return parts.map((p) => choices.get(p)).join(' / ');
  return value;
}

function answerRow(question: string, value: string): Answer | null {
  const q = plainText(question),
    text = choiceText(value);
  if (BUYER_QUESTION.test(q)) {
    const type = buyerTypeOf(value);
    return {
      label: '采购身份',
      text: personalBuyerAnswer(value)
        ? '个人买家（自家使用）'
        : type === 'PROJECT'
          ? '设计或工程客户'
          : purchases[type as keyof typeof purchases] || text,
    };
  }
  if (/combine|one container|混装/.test(q)) return { label: '装柜需求', text };
  if (/matters most|choosing a supplier|main concern|优先考虑|顾虑/.test(q)) return { label: '选商首要因素', text };
  if (QUANTITY_QUESTION.test(q)) return { label: /first order|首单/.test(q) ? '首单数量' : '采购数量', text };
  if (TIMELINE_QUESTION.test(q)) return { label: '计划下单', text };
  if (/mattress type|床垫类型/.test(q)) return { label: '意向床垫', text };
  if (/product|interested in|产品/.test(q)) return { label: '意向产品', text };
  if (/import.+china|是否进口/.test(q)) return { label: '是否从中国进口', text };
  if (/market|市场/.test(q)) return { label: '销售市场', text };
  if (
    /^(?:full name|first name|last name|name|your name|company name|business name|phone number|phone|mobile|whatsapp(?: number)?|e-?mail(?: address)?|country|city|姓名|电话|邮箱|公司名)$/.test(
      q,
    )
  )
    return null;
  return { label: /[\u4e00-\u9fff]/.test(question) ? question : '其他回答', text };
}

// Parse only the original documented archive. Keep staff notes before and after it intact.
export function leadNotes(notes = '', source?: string) {
  const lines = notes.split(/\r?\n/);
  const start = lines.findIndex((s) => /^来源[：:]\s*(?:Facebook|Instagram) Lead Ads\s*$/i.test(s.trim()));
  const empty = { rows: [] as Answer[], manual: notes, archive: '', personal: false, damaged: false };
  if (start < 0) return empty;
  const mark = lines.findIndex((s, i) => i > start && s.trimStart().startsWith(marker));
  const jsonLine = mark < 0 ? '' : lines[mark].trimStart().slice(marker.length).trim();
  const end = mark < 0 ? start : jsonLine ? mark : mark + 1;
  const rows: Answer[] = [];
  let personal = false,
    damaged = false;
  const add = (key: string, value: string) => {
    if (!value.trim()) return;
    if (BUYER_QUESTION.test(plainText(key)) && personalBuyerAnswer(value)) personal = true;
    const row = answerRow(key, value);
    if (row && !rows.some((r) => r.label === row.label && r.text === row.text)) rows.push(row);
  };
  const manual = lines.slice(0, start);
  const pairs = new Set<string>();
  if (mark >= 0) {
    try {
      const data = JSON.parse(jsonLine || lines[end] || '').answers;
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('invalid answers');
      for (const [q, v] of Object.entries(data)) {
        if (typeof v !== 'string') continue;
        pairs.add(q + '：' + v);
        add(q, v);
      }
    } catch {
      damaged = true;
    }
  }
  const stored = [lines[start]];
  for (const line of lines.slice(start + 1, mark < 0 ? undefined : mark)) {
    const matched = line.match(/^(.{1,300}?)[：:]\s*(.+)$/);
    if (pairs.has(line)) stored.push(line);
    else if (
      matched &&
      (/^(?:是否从中国进口|销售市场（不推断客户所在国）|采购主要顾虑)$/.test(matched[1]) ||
        ((damaged || mark < 0) && /[_?]|业务类型|客户类型/.test(matched[1])))
    ) {
      add(matched[1], matched[2]);
      stored.push(line);
    } else if (line.trim()) manual.push(line);
  }
  if (mark >= 0) {
    stored.push('', ...lines.slice(mark, end + 1));
    manual.push(...lines.slice(end + 1));
  }
  const platform = source === 'INSTAGRAM' || /Instagram/i.test(lines[start]) ? 'Instagram' : 'Facebook';
  rows.unshift({ label: '来源', text: platform + ' 广告表单' });
  return { rows, manual: manual.join('\n').trim(), archive: stored.join('\n'), personal, damaged };
}

export function manualPurchase(fields: unknown) {
  return (fields as { purchaseType?: { source?: string } } | null)?.purchaseType?.source === 'manual';
}
export function effectivePurchase(c: CustomerLike) {
  if (
    (c.purchaseType === 'OTHER' || !c.purchaseType) &&
    !manualPurchase(c.manualFields) &&
    leadNotes(c.notes || '').personal
  )
    return 'PERSONAL';
  return c.purchaseType;
}
export function purchaseLabel(c: CustomerLike) {
  return purchases[effectivePurchase(c) as keyof typeof purchases] || '未填写';
}
export function displayNotes(notes: string, source?: string) {
  const { rows, manual } = leadNotes(notes, source);
  return [...rows.map((r) => r.label + '：' + r.text), manual].filter(Boolean).join('\n');
}
