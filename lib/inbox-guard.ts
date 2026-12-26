/** Checks are identical for typed, pasted, translated and model-produced drafts. */
export function templateHoles(text: string) {
  return /\{[^{}\n]{0,100}\}|\[\s*(?:待|请填|客户|数量|价格|姓名|时间|运费|地址|交期|[A-Z][A-Z_ ]+|insert|price|name|amount|TBD)[^\]\n]{0,64}\]|<\s*(?:name|price|placeholder|待填)[^>]*>|\b(?:TBD|TODO)\b/i.test(
    text,
  );
}
const terms =
  /[$£€¥₹]|\b(?:FOB|CIF|CFR|EXW|DDP|DAP|FCA|LCL|FCL|USD|AUD|CNY|RMB|EUR|GBP|CAD|AED|MOQ|QUEEN|KING|TWIN|FULL|SINGLE|DOUBLE|MM|CM|KG|CBM|INCH(?:ES)?|FT)\b|[A-Za-z]{1,12}[-_]?\d+[A-Za-z0-9_-]*|\d+(?:[.,:/-]\d+)*%?|人民币|美元|澳元|欧元|英镑|厘米|毫米|公斤|立方米|英寸/giu;
export function tradeTerms(text: string): string[] {
  const aliases: Record<string, string> = {
    人民币: 'CNY',
    美元: 'USD',
    澳元: 'AUD',
    欧元: 'EUR',
    英镑: 'GBP',
    厘米: 'CM',
    毫米: 'MM',
    公斤: 'KG',
    立方米: 'CBM',
    英寸: 'INCH',
    RMB: 'CNY',
  };
  return (text.normalize('NFKC').match(terms) || []).map((t) => aliases[t.toUpperCase()] || t.toUpperCase());
}
export function compareTerms(source: string, text: string) {
  const missing = tradeTerms(source),
    added: string[] = [];
  for (const term of tradeTerms(text)) {
    const index = missing.indexOf(term);
    if (index === -1) added.push(term);
    else missing.splice(index, 1);
  }
  return { missing, added, changed: !!(missing.length || added.length) };
}
export function unsafePublicText(text: string) {
  const normalized = text.normalize('NFKC').replace(/[\u200B-\u200F\uFEFF]/g, '');
  if (templateHoles(normalized)) return '还有未填写的变量';
  if (
    /(?:\d[\s.()\-+]*){7,}|\S+@\S+\.[a-z]{2,}|(?:https?:\/\/|wa\.me\/)|\b(?:phone|mobile|email|private address|postal code|postcode|wechat)\s*[:：=]|电话|微信号|邮箱|收件人/i.test(
      normalized,
    )
  )
    return '公开内容可能包含联系方式，请改为私信';
  if (
    /\b(?:\d{1,6}\s+.{1,48}\b(?:st|rd|ave|street|road|avenue|lane|boulevard|drive|suite|unit)\b|order\s*(?:no|#|id|number)|invoice\s*#)|\d+号(?:楼|室|院)?|收货地址|订单号|[街路巷道].{0,12}号/i.test(
      normalized,
    )
  )
    return '不能公开地址或订单资料';
  if (
    /[$£€¥₹]\s*\d|\b(?:usd|cny|rmb|aud|eur|gbp|internal|supplier cost|margin|wholesale price|discount|in stock|ready to ship|free shipping|freight (?:is|will be|costs?))\b|(?:shipping|delivery|stock|freight|price|quote).{0,16}\d|内部|底价|成本|采购价|折扣|毛利|现货|包邮|报价单|运费.{0,8}[0-9]|[0-9].{0,4}(?:元|美金|天送达)/i.test(
      normalized,
    )
  )
    return '请在私下核实价格、库存与配送承诺';
  return '';
}
export function languageHint(lines: string[], preferred = '') {
  const text = lines.join(' ').toLowerCase();
  if (/[\u0600-\u06ff]/.test(text)) return '阿拉伯语';
  if (/[\u3040-\u30ff]/.test(text)) return '日语';
  if (/[\uac00-\ud7af]/.test(text)) return '韩语';
  if (/[\u4e00-\u9fff]{2}/.test(text)) return '中文';
  if (/[\u0400-\u04FF]/.test(text)) return '俄语';
  if (/\b(bonjour|merci|combien|vous|devis|livraison|prix|matelas)\b/.test(text)) return '法语';
  if (/\b(hola|gracias|precio|cuánto|entrega|quisiera)\b/.test(text)) return '西班牙语';
  if (/\b(olá|obrigad[ao]|preço|você|vocês)\b/.test(text)) return '葡萄牙语';
  if (/\b(danke|hallo|bitte|lieferung|preis)\b/.test(text)) return '德语';
  if (
    /\b(please|thank|thanks|hi|hello|can|could|what|would|where|how|price|the|you|want|delivery|freight|mattress)\b/.test(text)
  )
    return '英语';
  return preferred;
}
