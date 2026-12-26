import { HttpError, requireAdmin, scope, type Actor } from '@/lib/auth';
import { db } from '@/lib/db';
import { leadNotes } from '@/lib/lead-presentation';
import type { ReportPeriod } from '@/lib/report-contract';
import { dayKey } from '@/lib/time';
import { socialHref, socialThreadScope } from './social-policy';
import { blockedHistoryMessages } from './wa-metric-visibility';

export type ReportDemand = {
  topics: {
    label: string;
    count: number;
    visitors: number;
    links: { label: string; href: string }[];
  }[];
  sample: number;
  recognized: number;
  visitors: number;
  coverage: number | null;
  note: string;
};

// Count explicit mentions, never infer a need from an ad name, a form question,
// an automatic translation, a staff reply or an AI suggestion.
const themes = [
  {
    label: '运费',
    terms: [
      '运费',
      '运输费',
      '配送费',
      '海运费',
      'freight',
      'shipping cost',
      'shipping fee',
      'shipping price',
      'delivery fee',
      'delivery cost',
      'frais de port',
      'frais de livraison',
      'costo de envío',
      'تكلفة الشحن',
    ],
  },
  {
    label: '批发价',
    terms: [
      '批发价',
      '批量价格',
      '经销价',
      'wholesale price',
      'wholesale rate',
      'bulk price',
      'bulk pricing',
      'dealer price',
      'prix de gros',
      'precio al por mayor',
      'سعر الجملة',
    ],
  },
  { label: '样品', terms: ['样品', '打样', '样板', 'sample', 'échantillon', 'muestra', 'عينة'] },
  {
    label: '装柜量',
    terms: [
      '装柜',
      '装箱量',
      '装多少',
      '整柜',
      '混柜',
      'container',
      '40hq',
      '40hc',
      '20gp',
      'conteneur',
      'contenedor',
      'حاوية',
    ],
  },
  {
    label: '定制',
    terms: [
      '定制',
      '订制',
      '贴牌',
      'custom size',
      'custom made',
      'custom-made',
      'custom logo',
      'customiz',
      'customis',
      'private label',
      'oem',
      'sur mesure',
      'personnalis',
      'personaliz',
      'مخصص',
    ],
  },
];
type Link = ReportDemand['topics'][number]['links'][number];
type Mention = {
  id: string;
  visitor: boolean;
  at: Date;
  last?: Date;
  labels: string[];
  link: Link;
};
type Source = { rows: Mention[]; note?: string };
type Span = { gte: Date; lt: Date };
type Blocked = ReturnType<typeof blockedHistoryMessages>;
const formPage = 1000;
const customerHref = (id: string) => '/customers/' + encodeURIComponent(id);
const labelsFor = (value: string) => {
  const text = value.toLowerCase().replace(/_/g, ' ');
  return themes.filter((t) => t.terms.some((term) => text.includes(term))).map((t) => t.label);
};

export function formTopics(value: string) {
  let fields: Record<string, unknown>;
  try {
    fields = JSON.parse(value);
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return null;
  } catch {
    return null;
  }
  const answers = [
    'productInterest',
    'productModel',
    'quantity',
    'concerns',
    'message',
    'comments',
    'requirements',
  ]
    .map((key) => fields[key])
    .filter((x): x is string => typeof x === 'string' && !!x.trim());
  if (typeof fields.notes === 'string' && fields.notes.trim()) {
    const parsed = leadNotes(fields.notes);
    if (parsed.archive) {
      for (const row of parsed.rows) if (row.label !== '来源') answers.push(row.text);
    } else if (!fields.notes.includes('FACEBOOK_LEAD_JSON:')) {
      answers.push(fields.notes);
    }
  }
  return answers.length ? labelsFor(answers.join('\n')) : null;
}

async function forms(user: Actor, span: Span): Promise<Source> {
  const rows: Mention[] = [];
  // A year can contain many long form archives. Page through all in scope,
  // releasing answers immediately after extracting the fixed labels.
  let cursor: string | undefined;
  for (;;) {
    const records = await db.leadSubmission.findMany({
      where: { customer: scope(user), occurredAt: span },
      select: { id: true, customerId: true, occurredAt: true, values: true },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: formPage,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const f of records) {
      const labels = formTopics(f.values);
      if (labels === null) continue;
      const token = encodeURIComponent(f.id);
      rows.push({
        id: f.customerId,
        at: f.occurredAt,
        visitor: false,
        labels,
        link: {
          label: '询盘表单',
          href: customerHref(f.customerId) + '?tab=records&submission=' + token + '#submission-' + token,
        },
      });
    }
    if (records.length < formPage) break;
    cursor = records[records.length - 1].id;
  }
  return { rows };
}

async function confirmed(user: Actor, span: Span, blocked: Blocked): Promise<Source> {
  const records = await db.customerDemandField.findMany({
    where: {
      customer: scope(user),
      status: 'CONFIRMED',
      confirmedAt: span,
      value: { not: '' },
      OR: [{ source: 'HUMAN' }, { customer: { whatsappMessages: { none: await blocked } } }],
    },
    select: { customerId: true, confirmedAt: true, value: true },
    orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
  });
  return {
    rows: records.flatMap((r) =>
      r.confirmedAt
        ? [
            {
              id: r.customerId,
              visitor: false,
              at: r.confirmedAt,
              labels: labelsFor(r.value),
              link: { label: '已确认需求', href: customerHref(r.customerId) + '?tab=demand' },
            },
          ]
        : [],
    ),
  };
}

// Aggregate inside MySQL for each fixed topic, independent of the number of
// customers and messages. Even a year report never loads chat bodies into Node.
type Theme = (typeof themes)[number];
async function whatsapp(user: Actor, span: Span, blocked: Blocked): Promise<Source> {
  const denied = await blocked;
  const read = (theme?: Theme) =>
    db.whatsAppMessage.groupBy({
      by: ['customerId', 'conversationId'],
      where: {
        NOT: denied,
        customer: scope(user),
        sentAt: span,
        direction: 'INBOUND',
        status: { notIn: ['FAILED', 'PENDING', 'ENQUEUED', 'UNKNOWN'] },
        ...(theme
          ? { OR: theme.terms.map((contains) => ({ content: { contains } })) }
          : { content: { not: '' } }),
      },
      _min: { id: true, sentAt: true },
      _max: { sentAt: true },
      orderBy: [{ customerId: 'asc' }, { conversationId: 'asc' }],
    });
  const sample = await read();
  if (!sample.length) return { rows: [] };
  const matches = await Promise.all(themes.map((theme) => read(theme)));
  const rows: Mention[] = [];
  for (const [i, group] of [sample, ...matches].entries()) {
    for (const m of group) {
      const id = m._min.id;
      if (!id || !m._min.sentAt) continue;
      const query = new URLSearchParams({ customer: m.customerId });
      if (m.conversationId) query.set('conversation', m.conversationId);
      else query.set('archive', id);
      rows.push({
        id: m.customerId,
        visitor: false,
        at: m._min.sentAt,
        last: m._max.sentAt ?? undefined,
        labels: i ? [themes[i - 1].label] : [],
        link: { label: 'WhatsApp', href: '/messages?' + query },
      });
    }
  }
  return { rows };
}

async function social(user: Actor, span: Span): Promise<Source> {
  const thread = {
    AND: [socialThreadScope(user), { hidden: false, purgePending: false, asset: { purgePending: false } }],
  };
  const read = (theme?: Theme) =>
    db.socialMessage.groupBy({
      by: ['threadId'],
      where: {
        thread,
        sentAt: span,
        direction: 'INBOUND',
        deletedAt: null,
        status: { notIn: ['DELETED', 'FAILED', 'REVOKED'] },
        ...(theme ? { OR: theme.terms.map((contains) => ({ text: { contains } })) } : { text: { not: '' } }),
      },
      _min: { sentAt: true },
      _max: { sentAt: true },
      orderBy: { threadId: 'asc' },
    });
  const sample = await read();
  if (!sample.length) return { rows: [] };
  const refs = [];
  for (let i = 0; i < sample.length; i += 2000) {
    refs.push(
      ...(await db.socialThread.findMany({
        where: { ...thread, id: { in: sample.slice(i, i + 2000).map((m) => m.threadId) } },
        select: {
          id: true,
          kind: true,
          assetId: true,
          asset: { select: { writeEnabled: true, gapSince: true } },
          visitor: { select: { id: true, assetId: true, customerId: true, status: true } },
        },
      })),
    );
  }
  const byId = new Map(refs.map((r) => [r.id, r]));
  const matches = await Promise.all(themes.map((theme) => read(theme)));
  const rows: Mention[] = [];
  for (const [i, group] of [sample, ...matches].entries()) {
    for (const m of group) {
      const t = byId.get(m.threadId);
      if (!t || !m._min.sentAt || t.assetId !== t.visitor.assetId) continue;
      if (t.visitor.customerId && t.visitor.status !== 'LINKED') continue;
      rows.push({
        id: t.visitor.customerId || t.visitor.id,
        visitor: !t.visitor.customerId,
        at: m._min.sentAt,
        last: m._max.sentAt ?? undefined,
        labels: i ? [themes[i - 1].label] : [],
        link: { label: t.kind === 'COMMENT' ? '评论' : '私信', href: socialHref(t.id) },
      });
    }
  }
  const readOnly = new Set(refs.filter((t) => !t.asset.writeEnabled).map((t) => t.assetId));
  const missing = refs.some((t) => t.asset.gapSince && t.asset.gapSince < span.lt);
  const note = [
    readOnly.size ? readOnly.size + ' 个社交账号只读，仅统计可见的历史消息' : '',
    missing ? '社交同步中断，需求变化暂不可比' : '',
  ]
    .filter(Boolean)
    .join('。');
  return { rows, note };
}

export function summarizeDemand(sources: Source[], timezone: string): ReportDemand {
  const customers = new Set<string>(),
    visitors = new Set<string>(),
    recognized = new Set<string>();
  const groups = new Map<string, Map<string, Mention>>();
  let first = Infinity,
    last = -Infinity;
  for (const source of sources) {
    for (const item of source.rows) {
      first = Math.min(first, +item.at);
      last = Math.max(last, +(item.last ?? item.at));
      (item.visitor ? visitors : customers).add(item.id);
      if (!item.visitor && item.labels.length) recognized.add(item.id);
      for (const label of item.labels) {
        const key = (item.visitor ? 'v:' : 'c:') + item.id;
        const group = groups.get(label) ?? new Map<string, Mention>();
        if (!group.has(key) || item.at < group.get(key)!.at) group.set(key, item);
        groups.set(label, group);
      }
    }
  }
  const topics = [...groups]
    .map(([label, group]) => {
      const hits = [...group.values()].sort((a, b) => Number(a.visitor) - Number(b.visitor) || +a.at - +b.at);
      const count = hits.filter((h) => !h.visitor).length;
      return {
        label,
        count,
        visitors: group.size - count,
        links: hits.map((h, index) => ({
          label:
            (h.visitor ? '访客' : '客户') +
            ' ' +
            (index + 1) +
            ' · ' +
            h.link.label +
            ' · ' +
            dayKey(h.at, timezone),
          href: h.link.href,
        })),
      };
    })
    .sort((a, b) => b.count - a.count || b.visitors - a.visitors || a.label.localeCompare(b.label, 'zh'));
  const note = [
    Number.isFinite(first)
      ? '可见样本 ' + dayKey(new Date(first), timezone) + ' 至 ' + dayKey(new Date(last), timezone)
      : '本期没有可见文本样本',
    '按客户去重，访客单列。关键词仅说明提及，未推断采购意愿',
    ...sources.map((s) => s.note),
  ]
    .filter(Boolean)
    .join('。');
  return {
    topics,
    visitors: visitors.size,
    sample: customers.size,
    recognized: recognized.size,
    note,
    coverage: customers.size ? Math.round((1000 * recognized.size) / customers.size) / 10 : null,
  };
}

export async function reportDemand(
  user: Actor,
  period: ReportPeriod,
  timezone = 'Asia/Shanghai',
): Promise<ReportDemand> {
  requireAdmin(user);
  const span = { gte: period.start, lt: period.end };
  const partial =
    (name: string) =>
    (error: unknown): Source => {
      if (error instanceof HttpError && (error.status === 401 || error.status === 403)) throw error;
      return { rows: [], note: name + '暂不可用' };
    };
  // Use the same revocation/reassignment check for the transcript and any
  // combined non-human demand summaries. This is one visibility read per period.
  const blocked = blockedHistoryMessages();
  const sources = await Promise.all([
    forms(user, span).catch(partial('表单')),
    confirmed(user, span, blocked).catch(partial('已确认需求')),
    whatsapp(user, span, blocked).catch(partial('WhatsApp ')),
    social(user, span).catch(partial('社交数据')),
  ]);
  return summarizeDemand(sources, timezone);
}
