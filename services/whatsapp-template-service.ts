import { rejectedSend } from './wa-failure-service';
import { mattressKind, mattressInputError } from '@/lib/wa-template';
import { businessFacts, mattressFields, mattressImage, mattressSuggestion, providerValues } from './wa-template-bindings';
import { templateProfile } from './wa-template-profile';
import {waRoomRevision} from './wa-message-events';
import { assertExplicitBusiness,assertWaSend, businessKey } from './wa-business-service';
import { templateHoles } from '@/lib/inbox-guard';
import { bindSend } from './crm-reply-service';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/lib/db';
import { Actor, HttpError } from '@/lib/auth';
import { gupshupSource } from '@/lib/gupshup';
import { canonicalPhone,identityKey } from '@/lib/contact-identity';
import { normalizeWhatsApp } from '@/lib/whatsapp';
import { accessible } from './customer-service';
import { gupshupReady, recipientNumber, recordAcceptedOutbound } from './whatsapp-message-service';
export { productLineOf } from './wa-template-bindings';

/**
 * Outside the 24-hour window WhatsApp only delivers templates Meta approved. The approved list is read live from
 * Gupshup (never invented locally). A person previews and sends the template, never automatically.
 */
export type ApprovedTemplate = { id: string; name: string; language: string; category: string; body: string; variables: number; imageUrl?: string | null };

const providerTemplate = z.object({ id: z.string().min(1).max(100), elementName: z.string().max(200).default(''), languageCode: z.string().max(20).default(''),
  category: z.string().max(40).default(''), status: z.string().max(40).default(''), templateType: z.string().max(40).optional(), data: z.string().max(4096).default('') }).passthrough();
const imageOverride = () => process.env.GUPSHUP_MATTRESS_TEMPLATE_IMAGE_URL?.trim() ?? '';
const CACHE_MS = 5 * 60_000;
let cache: { at: number; key: string; templates: ApprovedTemplate[] } | null = null;

export const templatesConfigured = () => process.env.CRM_BLOCK_EXTERNAL!=='1' && gupshupReady() && !!process.env.GUPSHUP_APP_ID?.trim();
/** Highest {{n}} in the body indexes the editable CRM fields. See providerValues for transport order. */
export const templateVariables = (body: string) => Math.max(0, ...[...body.matchAll(/\{\{\s*(\d{1,2})\s*\}\}/g)].map(match => Number(match[1])));
export const renderTemplate = (body: string, params: string[]) => body.replace(/\{\{\s*(\d{1,2})\s*\}\}/g, (whole, n) => params[Number(n) - 1] ?? whole);

export async function approvedTemplates(force = false): Promise<ApprovedTemplate[]> {
  if (!templatesConfigured()) return [];
  const appId = process.env.GUPSHUP_APP_ID!.trim(), apiKey = process.env.GUPSHUP_API_KEY!.trim();
  const sender = gupshupSource()!, override = imageOverride();
  const key = identityKey(appId, apiKey, sender, process.env.GUPSHUP_APP_NAME?.trim() || '', override);
  if (!force && cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.templates;
  let body: { status?: string; templates?: unknown[] };
  try {
    const response = await fetch(`https://api.gupshup.io/wa/app/${encodeURIComponent(appId)}/template`, { headers: { apikey: apiKey }, cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    body = await response.json().catch(() => ({}));
    if (!response.ok || body.status !== 'success' || !Array.isArray(body.templates)) throw new Error('TEMPLATE_LIST_REJECTED');
  } catch {
    throw new HttpError(502, '暂时无法从 Gupshup 读取已审核模板，请稍后重试');
  }
  const templates = body.templates!.flatMap<ApprovedTemplate>(entry => {
    const parsed = providerTemplate.safeParse(entry);
    if (!parsed.success || parsed.data.status.toUpperCase() !== 'APPROVED' || !parsed.data.data) return [];
    const t = parsed.data;
    const item = { id: t.id, name: t.elementName || t.id, language: t.languageCode, category: t.category, body: t.data, variables: templateVariables(t.data) };
    const type = (t.templateType ?? 'TEXT').toUpperCase();
    if (mattressKind(item.name) && (!t.templateType || !mattressFields(item))) return [];
    if (type === 'TEXT') return [item];
    if (type !== 'IMAGE' || mattressKind(item.name) !== 'business') return [];
    return [{ ...item, imageUrl: mattressImage(item.name, sender, override) }];
  });
  cache = { at: Date.now(), key, templates };
  return templates;
}

/**
 * First-touch templates by lead source, best first: the v2 greeting, then the first version already approved in
 * Gupshup. Names are matched with any language suffix (lvanju_hi_fb_en, lvanju_hi_fb_fr…).
 */
export const FIRST_TOUCH_TEMPLATES: Record<string, string[]> = {
  FACEBOOK: ['lvanju_hi_fb', 'lvanju_first_fb'],
  INSTAGRAM: ['lvanju_hi_ig', 'lvanju_first_ig'],
};
/**
 * What a template variable stands for, read from the words around it ("___" is the variable, other variables "…").
 * Checked in order; a variable none of them describes is left for the salesperson.
 */
export type VariableSource = 'firstName' | 'owner' | 'quoteNo' | 'orderNo' | 'eta' | 'productLine' | 'market' | 'platform' | 'quantity';
const VARIABLE_PATTERNS: [VariableSource, RegExp][] = [
  ['owner', /\b(it'?s|it’s|this is|i am|i'?m|i’m|c'?est|c’est|je suis|soy)\s+___|___\s+(here|ici|aquí|from (lvanju|our)|de lvanju)/i],
  ['firstName', /(^|[\s,.!?])(hi|hello|hey|dear|bonjour|salut|hola|ciao|ol[aá]|مرحبا)\s*,?\s*___/i],
  ['quoteNo', /\b(quotation|quote|devis|cotizaci[oó]n|proforma|\bpi)\s*(no\.?|number|#)?\s*___/i],
  ['orderNo', /\b(order|commande|pedido|po)\s*(no\.?|number|#)?\s*___/i],
  ['eta', /(delivery date|arrival date|\beta|arrive[sd]?|be delivered|livraison|entrega)\s+(date\s+)?(is|on|by|around|:|le|el)?\s*___/i],
  ['productLine', /((\bads?|\badvert\S*|\bpublicit\S*|\banuncio)\s+(\w+\s+)?(for|about|on|pour|sur|de|para)|(quotation|quote|catalog(ue)?|price sheet|prices|samples?|devis)\s+(…\s+)?(for|of|on|pour|de)|interested in|looking for)\s+___/i],
];
const SOURCE_LABELS: Record<VariableSource, string> = { firstName: '客户名', owner: '负责销售', quoteNo: '报价单号', orderNo: '订单号', eta: '预计送达日期', productLine: '产品线', market: '市场国家', platform: '来源渠道', quantity: '首单数量' };

/** A few whole words either side of the variable ("___"), shown so the salesperson sees where it goes. */
function contextAround(text: string, index: number) {
  let start = Math.max(0, index - 20), end = Math.min(text.length, index + 3 + 16);
  if (start > 0 && !/\s/.test(text[start - 1])) start = text.indexOf(' ', start) + 1 || index;
  if (end < text.length && !/\s/.test(text[end])) end = Math.max(index + 3, text.lastIndexOf(' ', end));
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

/** For each variable {{1}}…{{n}}: what it stands for (null when the words around it do not say) and that context. */
export function variableSources(body: string, variables: number) {
  return Array.from({ length: variables }, (_, i) => {
    const marker = new RegExp(`\\{\\{\\s*${i + 1}\\s*\\}\\}`);
    const at = body.search(marker);
    if (at < 0) return { source: null, context: '' };
    const blank = body.replace(marker, '___').replace(/\{\{\s*\d{1,2}\s*\}\}/g, '…');
    const index = blank.indexOf('___');
    const window = blank.slice(Math.max(0, index - 48), index + 33).replace(/\s+/g, ' ');
    const source = VARIABLE_PATTERNS.find(([, pattern]) => pattern.test(window))?.[0] ?? null;
    return { source, context: contextAround(blank, index) };
  });
}

/** "MUHAMMAD ANAS" → "Muhammad"; '' when the name is a number or empty, so the salesperson types it. */
export function firstNameOf(name: string) {
  const word = name.trim().split(/\s+/)[0] ?? '';
  if (/@|https?:|[{}<>]/i.test(name) || /^(?:unknown|n\/?a|facebook|instagram|whatsapp|访客|客户|未命名|未知)$/i.test(word) || !/\p{L}/u.test(word)) return '';
  const cased = word.toLowerCase() !== word.toUpperCase();
  return cased && (word === word.toUpperCase() || word === word.toLowerCase()) ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : word;
}

/** What the customer record says, for filling variables. Quotation and order are the latest sent / not cancelled. */
export type TemplateFacts = Partial<ReturnType<typeof businessFacts>> & { name: string; owner: string; productLine: string; quote: { number: string; sentAt: string } | null;
  order: { number: string; eta: string } | null };
export type VariableFill = { source: VariableSource | null; label: string; context: string; value: string; note: string };

/**
 * Each variable of a template filled from the customer record, with where the value came from or why it is empty.
 * Product lines are English names, so other-language templates leave that variable to the salesperson.
 */
export function fillVariables(template: ApprovedTemplate, facts: TemplateFacts): VariableFill[] {
  const english = !template.language || template.language.toLowerCase().startsWith('en');
  const fields = mattressFields(template);
  return variableSources(template.body, template.variables).map(({ source: inferred, context }, index) => {
    const source = fields?.[index] ?? inferred;
    if (!source) return { source, label: '未识别', context, value: '', note: '模板这个位置看不出要填什么，请手动填写。' };
    const fill = (value: string, from: string, missing: string) => ({ source, label: fields && source === 'productLine' ? '产品类型' : SOURCE_LABELS[source], context, value, note: value ? from : missing });
    switch (source) {
      case 'firstName': return fill(firstNameOf(facts.name), `取自客户姓名「${facts.name}」的第一个词`, '客户姓名里没有可用的名字，请手动填写。');
      case 'owner': return fill(facts.owner, '取自负责人', '这位客户没有负责人，请手动填写。');
      case 'platform': return fill(facts.platform ?? '', '来自询盘平台或客户来源', '来源不明确，请核对 Facebook 或 Instagram。');
      case 'market': return fill(facts.market ?? '', '优先使用表单市场，其次使用客户国家', '市场国家缺失或有冲突，请核实后填写英文国名。');
      case 'quantity': return fill(facts.quantity ?? '', '来自首单件数，已保留原数量范围', '首单总件数不明确，请核实后填写，不用加 units。');
      case 'productLine': return english ? fill(fields ? facts.productLine : facts.legacyLine ?? facts.productLine, facts.productNote ?? '按广告名和表单答案判断', '请核实客户意向，选择或填写英文产品类型。')
        : fill('', '', '产品线名称是英文，这个模板请手动填写。');
      case 'quoteNo': return fill(facts.quote?.number ?? '', `取自最近一份已发出的报价单（${facts.quote?.sentAt ?? ''}）`, '这位客户还没有发出过报价单，请手动填写。');
      case 'orderNo': return fill(facts.order?.number ?? '', '取自最近的订单', '这位客户还没有订单，请手动填写，或先在客户档案里建订单。');
      case 'eta': return fill(facts.order?.eta ?? '', `取自订单 ${facts.order?.number ?? ''} 的预计送达日期`,
        facts.order ? `订单 ${facts.order.number} 还没有填预计送达日期，请手动填写。` : '这位客户还没有订单，请手动填写。');
    }
  });
}

/** The greeting a never-contacted Facebook or Instagram lead should get first; the customer's language goes first. */
export function firstTouchTemplate(customer: { source: string; language: string }, templates: ApprovedTemplate[]) {
  const prefixes = FIRST_TOUCH_TEMPLATES[customer.source];
  if (!prefixes) return null;
  const language = /^[a-z]{2}/i.test(customer.language.trim()) ? customer.language.trim().slice(0, 2).toLowerCase() : 'en';
  const languageRank = (template: ApprovedTemplate) => template.language.toLowerCase().startsWith(language) ? 0 : template.language.toLowerCase().startsWith('en') ? 1 : 2;
  for (const prefix of prefixes) {
    const match = templates.filter(t => t.name === prefix || t.name.startsWith(`${prefix}_`)).sort((a, b) => languageRank(a) - languageRank(b))[0];
    if (match) return match;
  }
  return null;
}

async function loadTemplateFacts(customerId: string, user: Actor) {
  const [profile, customer, setting] = await Promise.all([templateProfile(customerId,user), db.customer.findUniqueOrThrow({ where: { id: customerId },
    select: { id: true, name: true, source: true, ownerId: true, pendingAssignment: true, language: true, firstContactAt: true, lastOutboundAt: true, outreachNext: true,
      owner: { select: { name: true } },
      quotations: { where: { sentAt: { not: null } }, orderBy: { sentAt: 'desc' }, take: 1, select: { quoteNumber: true, sentAt: true } },
      orders: { where: { status: { not: 'CANCELLED' } }, orderBy: { orderDate: 'desc' }, take: 1, select: { orderNo: true, estimatedDelivery: true } } } }),
    db.setting.findUnique({ where: { id: 'system' }, select: { timezone: true } })]);
  // Dates go to the customer, so they are written in English ("November 20, 2026") in the business time zone.
  const english = (date: Date) => new Intl.DateTimeFormat('en-US', { timeZone: setting?.timezone ?? 'Asia/Shanghai', month: 'long', day: 'numeric', year: 'numeric' }).format(date);
  const quote = customer.quotations[0], order = customer.orders[0];
  const details = businessFacts(profile);
  const facts: TemplateFacts = { name: customer.name, owner: customer.pendingAssignment ? '' : customer.owner.name.trim(), ...details,
    quote: quote ? { number: quote.quoteNumber, sentAt: new Intl.DateTimeFormat('zh-CN', { timeZone: setting?.timezone ?? 'Asia/Shanghai', month: 'numeric', day: 'numeric' }).format(quote.sentAt!) + ' 发出' } : null,
    order: order ? { number: order.orderNo, eta: order.estimatedDelivery ? english(order.estimatedDelivery) : '' } : null };
  return { customer, facts, details };
}

type Snapshot = Awaited<ReturnType<typeof loadTemplateFacts>>;
function previewKey(loaded: Snapshot, template: ApprovedTemplate, connection: TemplateIdentity, destination: string, room?: string) {
  const { customer, facts } = loaded;
  return identityKey(
    customer.id, customer.ownerId, customer.name, customer.language, facts.audience || '', room ?? '', destination,
    connection.stamp, String(connection.version), JSON.stringify(template), facts.platform ?? '',
    JSON.stringify(fillVariables(template, facts).map(v => [v.source, v.value])),
  );
}

export async function listTemplates(user: Actor, input: unknown) {
  const { customerId, refresh,conversationId,businessKey:selected } = z.object({conversationId:z.string().min(1).max(191).optional(),businessKey:z.string().length(64).optional(), customerId: z.string().trim().min(1).max(191), refresh: z.enum(['1']).optional() }).parse(input);
  await accessible(customerId, user);
  if (!templatesConfigured()) return { status: 'NOT_CONNECTED' as const, templates: [], suggestion: null, fills: {} as Record<string, VariableFill[]> };
  const connection=await checkTemplateAccount(customerId,conversationId,selected);
  const [approved, loaded] = await Promise.all([approvedTemplates(!!refresh), loadTemplateFacts(customerId, user)]);
  // Older mobile clients do not select a business or preview an image header.
  const templates = selected ? approved : approved.filter(t => t.imageUrl === undefined);
  const {customer, facts, details} = loaded;
  const fills = Object.fromEntries(templates.map(t => [t.id, fillVariables(t, facts)]));
  // Respect the registered rotation unless the template lacks its image or is for a different audience.
  // Only first contacts receive automatic greeting suggestions.
  const assigned = customer.outreachNext ? await db.outreachAssignment.findFirst({ where: { customerId, position: customer.outreachNext, touchId: null },
    orderBy: { assignedAt: 'desc' }, select: { script: { select: { code: true, templateName: true } } } }) : null;
  const source = details.platform.toUpperCase();
  const rotated = assigned?.script.templateName ? templates.find(t => {
    if (t.name !== assigned.script.templateName) return false;
    if (mattressKind(t.name)) return !!mattressSuggestion([t], details, customer.language);
    return !Object.entries(FIRST_TOUCH_TEMPLATES).some(([channel,names]) =>
      channel !== source && names.some(name => t.name === name || t.name.startsWith(name + '_')));
  }) : undefined;
  const matching = mattressSuggestion(templates, details, customer.language);
  const greeting = rotated ?? (!customer.firstContactAt && !customer.lastOutboundAt ? matching ?? firstTouchTemplate({source,language:customer.language}, templates) : null);
  const current = await accessible(customerId,user);
  const destination = await recipientNumber(current,'gupshup',connection.accountId,conversationId);
  const previews = Object.fromEntries(templates.map(t => [t.id,previewKey(loaded,t,connection,destination,conversationId)]));
  await checkTemplateAccount(customerId,conversationId,selected,connection.version,connection);
  return { status: 'CONNECTED' as const, templates, previews, recipient: '+' + destination, suggestion: greeting ? { templateId: greeting.id } : null, fills,
    outreach: assigned ? { position: customer.outreachNext, scriptCode: assigned.script.code, templateId: rotated?.id ?? null } : null };
}

type TemplateIdentity={accountId:string;stamp:string;version:number};
function templateIdentity(){
  if(!templatesConfigured())throw new HttpError(409,'模板授权已变化，请重新选择业务号');
  const accountId=gupshupSource()!;
  const stamp=identityKey(accountId,process.env.GUPSHUP_APP_ID!.trim(),process.env.GUPSHUP_APP_NAME!.trim(),process.env.GUPSHUP_API_KEY!.trim());
  return {accountId,stamp};
}

async function checkTemplateAccount(customerId:string,conversationId?:string,selected?:string,version?:number,expected?:TemplateIdentity){
  const {accountId,stamp}=expected??templateIdentity();
  const pinned=version??(await db.inboxBusinessPolicy.findUnique({where:{key:businessKey('gupshup',accountId)},select:{version:true}}))?.version??0;
  if(selected&&selected!==businessKey('gupshup',accountId))throw new HttpError(409,'当前业务号不支持模板发送，不会切换到其他业务号');
  if(conversationId&&!await db.whatsAppConversation.findFirst({where:{id:conversationId,contact:{provider:'gupshup',accountId,customerId,status:{in:['MATCHED','MANUAL']}}},select:{id:true}}))throw new HttpError(409,'模板与当前业务号码不匹配');
  await assertExplicitBusiness(customerId,'gupshup',accountId,selected,conversationId);
  await assertWaSend('gupshup',accountId,pinned);
  if(templateIdentity().stamp!==stamp)throw new HttpError(409,'发送身份或模板授权已变化，请重新核对');
  return {accountId,stamp,version:pinned};
}

export const templateSendSchema = z.object({previewKey:z.string().length(64).optional(),revision:z.number().int().nonnegative().optional(),expectedText:z.string().max(20000).optional(),businessKey:z.string().length(64).optional(),businessVersion:z.number().int().optional(),basedOnMessageId:z.string().min(1).max(191).nullable().optional(), conversationId:z.string().min(1).max(191).optional(), customerId: z.string().trim().min(1).max(191), templateId: z.string().trim().min(1).max(100),
  params: z.array(z.string().trim().min(1, '请填写模板中的每个变量').max(1000)).max(20).default([]), requestId: z.string().uuid() });

export async function sendTemplateMessage(input: unknown, user: Actor) {
  const v = templateSendSchema.parse(input);
  await accessible(v.customerId, user);
  if (!templatesConfigured()) throw new HttpError(503, '尚未配置 Gupshup 模板发送（需要 GUPSHUP_APP_ID 等配置）');
  const connection=await checkTemplateAccount(v.customerId,v.conversationId,v.businessKey,v.businessVersion);
  const template = (await approvedTemplates(v.expectedText!==undefined || !!v.previewKey)).find(item => item.id === v.templateId);
  const customer=await accessible(v.customerId,user);
  await checkTemplateAccount(v.customerId,v.conversationId,v.businessKey,connection.version,connection);
  if (!template) throw new HttpError(404, '模板不存在或尚未审核通过');
  if (v.params.length !== template.variables) throw new HttpError(400, `这个模板需要填写 ${template.variables} 个变量`);
  const numbered = mattressKind(template.name) === 'business';
  const params = providerValues(template, v.params);
  const content = renderTemplate(template.body, v.params);
  if (numbered && renderTemplate(template.body, params) !== content)
    throw new HttpError(409, '模板发送参数与预览不一致，请重新核对');
  if(v.expectedText!==undefined&&content!==v.expectedText)throw new HttpError(409,'平台模板内容已变化，请重新预览');
  if(templateHoles(content))throw new HttpError(409,'模板仍有未填写的变量');
  const existing = await db.whatsAppMessage.findUnique({ where: { requestId: v.requestId } });
  if (existing) {
    if (existing.source!=='gupshup'||existing.providerAccountId!==connection.accountId||existing.sentById!==user.id||(v.conversationId&&existing.conversationId!==v.conversationId)||existing.sendTemplateId!==v.templateId || existing.customerId !== v.customerId || existing.content !== content) throw new HttpError(409, '发送请求编号已使用');
    return { message: existing };
  }
  const provider = 'gupshup', providerAccountId = connection.accountId, source = normalizeWhatsApp(providerAccountId);
  const destination = await recipientNumber(customer, provider, providerAccountId,v.conversationId);
  if (template.imageUrl === null) throw new HttpError(409, '图片模板缺少正式配图，请联系管理员或选择文字版');
  const inputError = mattressInputError(template.name,v.params);
  if (inputError) throw new HttpError(400, inputError);
  if (template.imageUrl && !v.businessKey) throw new HttpError(409, '图片模板需要明确选择业务号');
  if ((template.imageUrl || (v.businessKey && mattressKind(template.name))) && !v.previewKey)
    throw new HttpError(409, '请重新打开模板，核对客户资料后再发送');
  async function checkPreview() {
    if (!v.previewKey || !template) return;
    const loaded = await loadTemplateFacts(v.customerId,user);
    if (v.expectedText === undefined || previewKey(loaded,template,connection,destination,v.conversationId) !== v.previewKey)
      throw new HttpError(409, '客户资料、收件号码或模板已变化，请重新读取并核对');
  }
  await checkPreview();
  if (customer.whatsappOptInStatus === 'OPTED_OUT' || customer.whatsappOptOutAt) throw new HttpError(409, '客户已明确退订，请先人工核对后续沟通许可');
  // Outside the window a template is a touch: 24 hours apart, at most two before the customer answers, none after a stop.
  await (await import('./outreach-engine-service')).outreachSendGuard(v.customerId, 'TEMPLATE');

  let message;
  try {
    message = await bindSend(user,{ customerId: v.customerId, requestId: v.requestId, waId: destination, source: provider, providerAccountId,
      sourcePhone: canonicalPhone(source, undefined, true), destinationPhone: canonicalPhone(destination, undefined, true), direction: 'OUTBOUND', sender: source, sentById: user.id, content,
      messageType: 'TEMPLATE', status: 'PENDING', sentAt: new Date(), raw: JSON.stringify({ template: {
        id: template.id, name: template.name, language: template.language, imageUrl: template.imageUrl,
        ...(numbered ? { parameterBinding: 'numbered-v2' } : {}),
      } }) },'manual',v.conversationId,v.templateId,v.basedOnMessageId,v.revision);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const duplicate = await db.whatsAppMessage.findUniqueOrThrow({ where: { requestId: v.requestId } });
      if (duplicate.source!=='gupshup'||duplicate.providerAccountId!==connection.accountId||duplicate.sentById!==user.id||(v.conversationId&&duplicate.conversationId!==v.conversationId)||duplicate.sendTemplateId!==v.templateId || duplicate.customerId !== v.customerId || duplicate.content !== content) throw new HttpError(409, '发送请求编号已使用');
      return { message: duplicate };
    }
    throw error;
  }

  // A provider lookup or waiting on the contact lock can outlive a grant.
  // Re-read the exact owner, destination, opt-out and chosen business version
  // immediately before the POST. Never convert a local denial to UNKNOWN.
  try{
    await checkPreview();
    const current=await accessible(v.customerId,user);
    if ((template.imageUrl && template.imageUrl !== mattressImage(template.name, connection.accountId, imageOverride())) ||
      current.whatsappOptInStatus === 'OPTED_OUT' || current.whatsappOptOutAt ||
      await recipientNumber(current,provider,providerAccountId,v.conversationId)!==destination)
      throw new HttpError(409,'收件身份或许可已更改');
    await checkTemplateAccount(v.customerId,v.conversationId,v.businessKey,connection.version,connection);
    if((v.revision??0)!==await waRoomRevision(message.conversationId))throw new HttpError(409,'消息已编辑或撤回');
  }catch{
    return rejectedSend(message.id,'客户资料、业务号或联系许可已变化，模板消息未提交。');
  }

  let providerMessageId = '';
  try {
    const response = await fetch('https://api.gupshup.io/wa/api/v1/template/msg', { method: 'POST',redirect:'error',
      headers: { apikey: process.env.GUPSHUP_API_KEY!.trim(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ channel: 'whatsapp', source, destination, 'src.name': process.env.GUPSHUP_APP_NAME!.trim(),
        template: JSON.stringify({ id: template.id, params }),
        ...(template.imageUrl ? { message: JSON.stringify({ type: 'image', image: { link: template.imageUrl } }) } : {}) }),
      signal: AbortSignal.timeout(20_000) });
    const body = await response.json().catch(() => ({})) as { status?: string; messageId?: string };
    const accepted = body.status === 'submitted' || (response.status === 202 && body.status === 'success');
    if (!response.ok || !accepted || typeof body.messageId !== 'string' || !body.messageId.trim()) {
      return rejectedSend(message.id,'Gupshup 未接受此模板消息，请检查模板状态与变量。',body,response.status);
    }
    providerMessageId = body.messageId;
  } catch {
    // A timeout cannot prove rejection: keep a durable record and never auto-resend.
    return { message: await db.whatsAppMessage.update({ where: { id: message.id }, data: { status: 'UNKNOWN' } }),
      error: '发送结果未知，请核对 WhatsApp 后再操作；系统不会自动重复发送。' };
  }
  return { message: await recordAcceptedOutbound({ messageId: message.id, customerId: v.customerId, provider, providerAccountId, destination, providerMessageId, user }) };
}
