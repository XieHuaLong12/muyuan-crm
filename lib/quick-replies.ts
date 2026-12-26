/**
 * 常用回复 (quick replies): a Chinese text written once, with versions in the customers' languages. Clicking one
 * only fills the input box; {客户名} and {我的名字} are filled from the customer and the salesperson.
 */
export const QUICK_REPLY_CATEGORIES = {
  FIRST:'首联',QUALIFY:'资格确认',CATALOG:'目录',QUOTE:'报价',SHIPPING:'运费',SAMPLE:'样品',REORDER:'催复购',
  LEAD_TIME:'交期',MOQ:'起订量',PAYMENT:'付款',INFO:'要资料',OTHER:'其他',
} as const;
export type QuickReplyCategory = keyof typeof QUICK_REPLY_CATEGORIES;
export const REPLY_LANGUAGES = { fr: '法语', en: '英语', ar: '阿拉伯语' } as const;
export type ReplyLanguage = keyof typeof REPLY_LANGUAGES;
export const REPLY_VARIABLES = ['{客户名}', '{我的名字}'] as const;
/** How many of the most used replies are marked 最常用. */
export const TOP_REPLIES = 3;

/**
 * Prices never go into a quick reply: they change and must come from a quotation (PROJECT_RULES 业务红线).
 * Catches an amount with a currency next to it, e.g. "$120", "120 USD", "99,5 €", "每件 80 元".
 */
const PRICE = /[$€£¥]\s?\d|\b(?:usd|eur|rmb|cny|aed|sar)\s?\d|\d[\d.,]*\s?(?:[$€£¥]|(?:usd|eur|euros?|dollars?|rmb|cny|aed|sar|dhs?)(?![a-z])|美元|美金|欧元|元)/i;
export const containsPrice = (text: string) => PRICE.test(text);

export type ReplyBodies = Partial<Record<ReplyLanguage, string>>;
/**
 * The text to fill for a customer: their language's version; else English; else the Chinese, flagged so the
 * salesperson translates it before sending.
 */
export function replyFor(reply: { zh: string; bodies: ReplyBodies }, language: string) {
  const own = reply.bodies[language as ReplyLanguage]?.trim();
  if (own) return { text: own, language, missing: false };
  const english = reply.bodies.en?.trim();
  if (english) return { text: english, language: 'en', missing: language !== 'en' };
  return { text: reply.zh, language: 'zh', missing: true };
}

export function fillVariables(text: string, values: { customer: string; me: string }) {
  return text.replace(/\{客户名\}|\{我的名字\}/g,part=>(part==='{客户名}'?values.customer:values.me).trim()||part);
}

/** "/交期", "/运费 港口": every word must appear in the title, the Chinese or the category. */
export function matchesReply(reply: { title: string; zh: string; category: string; bodies?: ReplyBodies }, query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = `${reply.title} ${reply.zh} ${Object.values(reply.bodies||{}).join(" ")} ${QUICK_REPLY_CATEGORIES[reply.category as QuickReplyCategory] ?? ''}`.toLowerCase();
  return words.every(word => haystack.includes(word));
}

/** Optional writing aids. These are editable drafts only, never pre-seeded company replies. */
export const starterReplies:ReadonlyArray<{category:QuickReplyCategory;title:string;zh:string;en:string}>=[
  {category:'FIRST',title:'首次确认用途',zh:'您好，我是{我的名字}。请问这次采购是门店销售、工程配套，还是自用？',
    en:"Hello, I'm {我的名字}. Are you sourcing for a store, a project, or personal use?"},
  {category:'QUALIFY',title:'确认尺寸及数量',zh:'您需要哪些尺寸？每个尺寸预计采购多少件？',
    en:'Which sizes do you need, and how many units of each size are you considering?'},
  {category:'CATALOG',title:'发送目录',zh:'您想先看哪个品类的目录？我可以按您的需求整理相关款式。',
    en:'Which product category would you like to see first? I can put together a selection for you.'},
  {category:'SHIPPING',title:'询问目的地',zh:'为便于核对运费，请提供目的地邮编，并说明送到仓库还是门店。',
    en:'Could you share the delivery postcode and let me know whether the address is a warehouse or a store? I’ll check the freight.'},
  {category:'SAMPLE',title:'样品申请',zh:'您想先确认哪款样品？请发型号和收件城市，我再核实样品及寄送条件。',
    en:'Which model would you like to sample? Please share the model and destination city so I can check the sample and delivery options.'},
  {category:'QUOTE',title:'报价后跟进',zh:'您看过报价了吗？哪些规格或交货条件需要我再核对？',
    en:'Have you had a chance to review the quotation? Are there any specifications or delivery terms you would like me to check?'},
  {category:'LEAD_TIME',title:'交期确认',zh:'您希望什么时候收到货？我会按最终规格和数量核对可行的排期。',
    en:'When would you like to receive the goods? I’ll check the schedule against the final specifications and quantity.'},
  {category:'REORDER',title:'暂缓采购复联',zh:'您之前提到采购计划暂缓。现在方便讨论后续安排吗？如果时间不合适，您希望何时再联系？',
    en:'You mentioned that the purchase was on hold. Is this a good time to revisit it, or would you prefer I check back later?'},
];
export function replyVariableIssue(text:string){
  const clean=REPLY_VARIABLES.reduce((rest,item)=>rest.replaceAll(item,''),text);
  return /[{}]|\[\s*(?:待填|价格|填写|insert|price|TBD)|\b(?:TBD|TODO)\b/i.test(clean)?'还有不支持的占位符。可使用 {客户名} 和 {我的名字}。':'';
}
