import { Prisma } from '@prisma/client';
import { formatInTimeZone } from 'date-fns-tz';
import { HttpError, requireAdmin, scope, type Actor } from '@/lib/auth';
import { addDays, within } from '@/lib/analytics-period';
import { adAccountKey } from '@/lib/ad-account';
import { sources } from '@/lib/constants';
import { contactTurns } from '@/lib/contact-turns';
import { policyFor } from '@/lib/crm-policy';
import { inquiryDate } from '@/lib/customer-date';
import { firstEvent } from '@/lib/customer-progress';
import { db } from '@/lib/db';
import { choiceText } from '@/lib/lead-presentation';
import { inquiryIn, isQualified } from '@/lib/metrics';
import { readConfig } from '@/lib/outreach';
import type { ReportPeriod, ReportWindow, ReportView } from '@/lib/report-contract';
import { localDate } from '@/lib/time';
import { loadContactEvents } from './contact-window-service';
import { resolveLeadOwners } from './ad-owner-service';
import { socialEvidence } from './crm-touch-service';
import { restrictedWaHistory } from './wa-metric-visibility';

export type ReportPerson = {
  id: string;
  name: string;
  country: string;
  product: string;
  channel: string;
  ad: string;
  adId: string | null;
  accountId: string | null;
  ownerStatus?: 'EXPLICIT' | 'INFERRED' | 'CORRECTED' | 'MISSING' | 'CONFLICT';
  touchAt: string | null;
  inquiryAt: string;
  estimated: boolean;
  qualified: boolean;
  contacted: boolean;
  replied: boolean;
  quoted: boolean;
  won: boolean;
  eligible: boolean;
  amount: number | null;
  days: number;
};
export type ReportDeal = {
  id: string;
  customerId: string;
  name: string;
  at: string;
  group: 'new' | 'old' | 'unknown';
  currency: string;
  amount: number;
  inquiryAt: string | null;
  actual: boolean;
  cohort: boolean;
  after: boolean;
  orderId: string | null;
  adId: string | null;
};
export type ReportTotals = {
  customers: number;
  count: number;
  amount: number | null;
  byCurrency: { currency: string; amount: number }[];
};
export type ReportSales = {
  sourceAvailable: boolean;
  people: ReportPerson[];
  deals: ReportDeal[];
  actual: ReportTotals & { new: ReportTotals; old: ReportTotals; unknown: ReportTotals };
  cohort: ReportTotals & {
    eligible: number;
    immature: number;
    estimated: number;
    atEnd: ReportTotals;
    latest: ReportTotals;
    after: ReportTotals;
    minDays: number;
    maxDays: number;
  };
  funnel: {
    leads: number;
    contacted: number | null;
    replied: number | null;
    qualified: number;
    quoted: number | null;
    won: number;
  };
  trend: { leads: number; qualified: number; customers: number | null; amount: number | null }[];
  currencies: string[];
  warnings: string[];
};

const personFields = {
  id: true,
  name: true,
  country: true,
  productInterest: true,
  source: true,
  stage: true,
  isQualified: true,
  createdAt: true,
  inquiryAt: true,
  firstContactAt: true,
  contactedAt: true,
  manualContactAt: true,
} as const;
const dealFields = {
  id: true,
  currency: true,
  dealDate: true,
  dealAmount: true,
  customer: { select: { id: true, name: true, inquiryAt: true } },
  order: {
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      attribution: { select: { status: true, adId: true, lastLeadKey: true } },
    },
  },
} as const;
export type SalesCustomer = Prisma.CustomerGetPayload<{ select: typeof personFields }>;
export type SalesDeal = Prisma.DealGetPayload<{ select: typeof dealFields }>;
type Touch = {
  occurredAt: Date | null;
  adId: string | null;
  adName: string | null;
  accountId: string | null;
  ownerStatus?: 'EXPLICIT' | 'INFERRED' | 'CORRECTED' | 'MISSING' | 'CONFLICT';
};
type Events = { contacted: Date | null; replied: Date | null };
type Evidence = {
  contacts?: Map<string, Events> | null;
  quotes?: Map<string, Date> | null;
  sources?: Map<string, Touch> | null;
};
type Context = {
  period: ReportPeriod;
  now: Date;
  timezone: string;
  currency: string;
  window: ReportWindow;
  view: ReportView;
};
// One Deal is an amount fact. An Order supplies validity and frozen attribution only.
function usableDeal(deal: SalesDeal) {
  const order = deal.order;
  return (
    !order ||
    (!['CANCELLED', 'VOID', 'VOIDED', 'REFUNDED'].includes(order.status) &&
      order.paymentStatus !== 'REFUNDED')
  );
}

function totals(rows: ReportDeal[], currency: string): ReportTotals {
  const balances = new Map<string, Prisma.Decimal>();
  const buyers = new Set<string>();
  for (const row of rows) {
    buyers.add(row.customerId);
    balances.set(row.currency, (balances.get(row.currency) ?? new Prisma.Decimal(0)).plus(row.amount));
  }
  const byCurrency = [...balances]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, total]) => ({ currency, amount: Number(total.toFixed(2)) }));
  return {
    customers: buyers.size,
    count: rows.length,
    amount: byCurrency.find((item) => item.currency === currency)?.amount ?? (rows.length ? null : 0),
    byCurrency,
  };
}

function clockInZone(at: Date, timezone: string) {
  return formatInTimeZone(at, timezone, "yyyy-MM-dd'T'HH:mm:ss.SSS");
}

// Keep the same wall-clock time across DST. A missing local time rolls forward by the gap.
function addLocalDays(clock: string, days: number, timezone: string) {
  const target = addDays(clock.slice(0, 10), days) + clock.slice(10);
  const result = localDate(target, timezone);
  const actual = clockInZone(result, timezone);
  return actual < target ? new Date(+result + Date.parse(target + 'Z') - Date.parse(actual + 'Z')) : result;
}

function observations(person: SalesCustomer, ctx: Context, observed: string) {
  const start = inquiryDate(person);
  const { period, window, now, timezone } = ctx;
  const clock = clockInZone(start, timezone);
  const deadline = typeof window === 'number' ? addLocalDays(clock, window, timezone) : null;
  const eligible = !!person.inquiryAt && (!deadline || deadline <= now);
  const until = window === 'period' ? new Date(+period.end - 1) : new Date(+now - 1);
  const cutoff = deadline && deadline < until ? deadline : until;
  const clockEnd = window === 'period' ? clockInZone(until, timezone) : observed;
  const days = Math.max(0, Math.floor((Date.parse(clockEnd + 'Z') - Date.parse(clock + 'Z')) / 86400000));
  return { start, cutoff, eligible, days };
}

// Timestamps are projected into the exact half-open intervals supplied by the reporting calendar.
function bucketAt(at: Date, { buckets }: ReportPeriod) {
  let left = 0,
    right = buckets.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (at < buckets[mid].start) right = mid;
    else if (at >= buckets[mid].end) left = mid + 1;
    else return mid;
  }
  return -1;
}

export function summarizeSales(
  ctx: Context,
  customers: SalesCustomer[],
  rawDeals: SalesDeal[],
  evidence: Evidence,
): ReportSales {
  const { period, now, currency, view, timezone } = ctx;
  const observed = clockInZone(now, timezone);
  const windows = new Map<string, ReturnType<typeof observations>>();
  const records = new Map<string, SalesCustomer>();
  for (const customer of customers) {
    if (records.has(customer.id) || !within(inquiryDate(customer), period) || inquiryDate(customer) >= now)
      continue;
    records.set(customer.id, customer);
    windows.set(customer.id, observations(customer, ctx, observed));
  }
  const buckets = period.buckets.map(() => ({
    leads: 0,
    qualified: 0,
    eligible: 0,
    transactions: [] as ReportDeal[],
  }));
  const unique = new Set<string>();
  const currencies = new Set([currency]);
  const deals: ReportDeal[] = [];
  const customerDeals = new Map<string, ReportDeal[]>();
  for (const raw of rawDeals) {
    const { dealDate, customer, order } = raw;
    if (!usableDeal(raw) || unique.has(raw.id) || dealDate >= now) continue;
    unique.add(raw.id);
    const actual = within(dealDate, period);
    const window = windows.get(customer.id);
    const first = customer.inquiryAt;
    const fromGroup = !!first && !!window && dealDate >= first;
    if (!actual && !fromGroup) continue;
    const group = !first || first > dealDate ? 'unknown' : within(first, period) ? 'new' : 'old';
    const cohort = fromGroup && !!window?.eligible && dealDate <= window.cutoff;
    const deal: ReportDeal = {
      id: raw.id,
      customerId: customer.id,
      name: customer.name || '未命名客户',
      at: dealDate.toISOString(),
      group,
      currency: raw.currency,
      amount: Number(raw.dealAmount.toFixed(2)),
      inquiryAt: first?.toISOString() ?? null,
      actual,
      cohort,
      after: dealDate >= period.end,
      orderId: order?.id ?? null,
      adId: order?.attribution?.status === 'ATTRIBUTED' ? order.attribution.adId : null,
    };
    deals.push(deal);
    currencies.add(deal.currency);
    if (cohort) {
      const previous = customerDeals.get(customer.id) ?? [];
      previous.push(deal);
      customerDeals.set(customer.id, previous);
    }
    if (view === 'actual' ? actual : cohort) {
      const bucket = buckets[bucketAt(view === 'cohort' ? first! : dealDate, period)];
      if (bucket) bucket.transactions.push(deal);
    }
  }

  const people: ReportPerson[] = [];
  const warnings: string[] = [];
  let minDays = Infinity,
    maxDays = 0;
  for (const [id, customer] of records) {
    const { start, cutoff, eligible, days } = windows.get(id)!;
    const bucket = buckets[bucketAt(start, period)];
    const qualified = isQualified(customer);
    if (bucket) {
      bucket.leads++;
      if (qualified) bucket.qualified++;
      if (eligible) bucket.eligible++;
    }
    const events = evidence.contacts?.get(id);
    const quote = evidence.quotes?.get(id);
    const first = evidence.sources?.get(id);
    // A later ad click, even on the same calendar day, is not proof of acquisition.
    // Meta forms and CTWA store the source instant as inquiryAt on first intake.
    const touch = customer.inquiryAt && first?.occurredAt && +first.occurredAt === +start ? first : null;
    const wins = customerDeals.get(id) ?? [];
    const reached = (at: Date | null | undefined) => !!at && at >= start && at <= cutoff;
    if (customer.inquiryAt) {
      minDays = Math.min(minDays, days);
      maxDays = Math.max(maxDays, days);
    }
    people.push({
      id,
      name: customer.name || '未命名客户',
      country: customer.country.trim() || '未知',
      product: choiceText(customer.productInterest.trim()) || '未填写',
      channel: sources[customer.source as keyof typeof sources] || customer.source || '未知',
      ad: touch?.adId ? touch.adName || touch.adId : '未归因',
      adId: touch?.adId ?? null,
      accountId: adAccountKey(touch?.accountId || '') || null,
      ownerStatus: touch?.ownerStatus,
      touchAt: touch?.occurredAt?.toISOString() ?? null,
      inquiryAt: start.toISOString(),
      estimated: !customer.inquiryAt,
      qualified,
      contacted: reached(events?.contacted),
      replied: reached(events?.replied),
      quoted: reached(quote),
      won: wins.length > 0,
      eligible,
      amount: eligible ? totals(wins, currency).amount : null,
      days,
    });
  }
  const actual = deals.filter((d) => d.actual);
  const latest = deals.filter((d) => d.group === 'new' && windows.has(d.customerId));
  const estimated = people.filter((p) => p.estimated).length;
  const eligible = people.filter((p) => p.eligible).length;
  if (people.length && period.end < now) warnings.push('有效客户按当前确认状态统计，历史资格无法完整还原。');
  if (estimated)
    warnings.push('有 ' + estimated + ' 位客户缺少首次询盘，按建档日计新增，不纳入可核实的获客成交。');
  if (evidence.contacts === null) warnings.push('沟通记录暂不可用，已联系和客户回复人数未知。');
  if (evidence.quotes === null) warnings.push('报价记录暂不可用，报价人数未知。');
  if (evidence.sources === null) warnings.push('广告归属暂不可用，无法核对首询来源。');
  if (currencies.size > 1) warnings.push('人数跨币种去重，金额按币种分列，不做换算。');
  return {
    sourceAvailable: evidence.sources !== null,
    people,
    deals,
    actual: {
      ...totals(actual, currency),
      new: totals(
        actual.filter((d) => d.group === 'new'),
        currency,
      ),
      old: totals(
        actual.filter((d) => d.group === 'old'),
        currency,
      ),
      unknown: totals(
        actual.filter((d) => d.group === 'unknown'),
        currency,
      ),
    },
    cohort: {
      ...totals(
        latest.filter((d) => d.cohort),
        currency,
      ),
      eligible,
      immature: people.length - estimated - eligible,
      estimated,
      atEnd: totals(
        latest.filter((d) => d.actual),
        currency,
      ),
      latest: totals(latest, currency),
      after: totals(
        latest.filter((d) => d.after),
        currency,
      ),
      minDays: Number.isFinite(minDays) ? minDays : 0,
      maxDays,
    },
    funnel: {
      leads: people.length,
      contacted: evidence.contacts === null ? null : people.filter((p) => p.contacted).length,
      replied: evidence.contacts === null ? null : people.filter((p) => p.replied).length,
      qualified: people.filter((p) => p.qualified).length,
      quoted: evidence.quotes === null ? null : people.filter((p) => p.quoted).length,
      won: people.filter((p) => p.won).length,
    },
    trend: buckets.map(({ leads, qualified, eligible, transactions }) => {
      const value = totals(transactions, currency);
      const missing = view === 'cohort' && !eligible;
      return {
        leads,
        qualified,
        customers: missing ? null : value.customers,
        amount: missing ? null : value.amount,
      };
    }),
    currencies: [...currencies].sort(),
    warnings,
  };
}
// Bound each fetch to the cohort, not all of the workspace's chat history.
// Feed the same contact and reply rules as the customer analysis into the report.
async function contactEvidence(user: Actor, rows: SalesCustomer[], { period, now, window }: Context) {
  const until = new Date(+(window === 'period' ? period.end : now) - 1);
  const contacts = new Map<string, Events>();
  if (!rows.length) return contacts;
  const settings = await db.setting.findUniqueOrThrow({
    where: { id: 'system' },
    select: { timezone: true, crmPolicy: true, workStartHour: true, workEndHour: true, outreachConfig: true },
  });
  const policy = policyFor(settings);
  const groupMinutes = readConfig(settings.outreachConfig).groupMinutes;
  for (let offset = 0; offset < rows.length; offset += 250) {
    const batch = rows.slice(offset, offset + 250);
    const ids = batch.map((c) => c.id);
    const restricted = await restrictedWaHistory(ids);
    const since = new Date(Math.min(...batch.map((c) => +inquiryDate(c))));
    const messages = await loadContactEvents(user, ids, until, { since, restricted });
    for (const c of batch) {
      const start = inquiryDate(c);
      const options = {
        now: until,
        skipTiming: true,
        period: { start, end: new Date(+until + 1) },
        calendar: policy.reply,
        contact: policy.contact,
        groupMinutes,
      };
      const turns = contactTurns({ ...messages(c.id), manualAt: c.manualContactAt }, options);
      const timestamps = restricted.has(c.id) ? [] : [c.firstContactAt, c.contactedAt];
      const contact = firstEvent(start, until, [
        ...timestamps,
        c.manualContactAt,
        turns.first?.at,
        ...turns.events.filter((event) => event.mode === 'outgoing').map((event) => event.at),
      ]);
      const reply = firstEvent(
        start,
        until,
        turns.events
          .filter((event) => event.mode === 'replies' && +event.at - (event.minutes || 0) * 60000 >= +start)
          .map((event) => event.at),
      );
      contacts.set(c.id, {
        contacted: contact === null ? null : new Date(contact),
        replied: reply === null ? null : new Date(reply),
      });
    }
  }
  return contacts;
}

async function quoteEvidence(customers: SalesCustomer[], ctx: Context) {
  const quotes = new Map<string, Date>();
  for (let offset = 0; offset < customers.length; offset += 2500) {
    const batch = customers.slice(offset, offset + 2500);
    const starts = new Map(batch.map((c) => [c.id, inquiryDate(c)]));
    const rows = await db.quotation.findMany({
      where: {
        customerId: { in: [...starts.keys()] },
        status: 'SENT',
        sentAt: { gte: ctx.period.start, lte: ctx.now },
      },
      orderBy: { sentAt: 'asc' },
      select: { customerId: true, sentAt: true },
    });
    for (const { customerId, sentAt } of rows) {
      if (sentAt && sentAt >= starts.get(customerId)! && !quotes.has(customerId))
        quotes.set(customerId, sentAt);
    }
  }
  return quotes;
}

async function firstTouches(user: Actor, customers: SalesCustomer[], deals: SalesDeal[], ctx: Context) {
  const sources = new Map<string, Touch>();
  const locked = new Map<string, string>();
  const cohort = new Set(customers.map((customer) => customer.id));
  const ids = [
    ...new Set([...cohort, ...deals.filter((d) => d.order?.attribution?.adId).map((d) => d.customer.id)]),
  ];
  const leadKeys = new Map<string, Set<string>>();
  for (const d of deals) {
    const key = d.order?.attribution?.lastLeadKey;
    if (!key) continue;
    const keys = leadKeys.get(d.customer.id) ?? new Set<string>();
    keys.add(key);
    leadKeys.set(d.customer.id, keys);
  }
  for (let offset = 0; offset < ids.length; offset += 1000) {
    const batch = ids.slice(offset, offset + 1000);
    const keys = batch.flatMap((id) => [...(leadKeys.get(id) ?? [])]);
    const evidence = await socialEvidence(user, batch);
    const touches = await db.customerLeadAttribution.findMany({
      where: {
        AND: [
          evidence.leads,
          {
            customerId: { in: batch },
            status: 'MATCHED',
            OR: [
              { occurredAt: { gte: ctx.period.start, lt: ctx.period.end } },
              ...(keys.length ? [{ leadKey: { in: keys } }] : []),
            ],
          },
        ],
      },
      orderBy: [{ occurredAt: 'asc' }, { leadKey: 'asc' }],
      select: {
        customerId: true,
        accountId: true,
        source: true,
        answers: true,
        adId: true,
        adName: true,
        leadKey: true,
        occurredAt: true,
      },
    });
    for (const t of await resolveLeadOwners(db, touches)) {
      if (!t.customerId) continue;
      locked.set(t.leadKey, t.customerId);
      if (
        cohort.has(t.customerId) &&
        !sources.has(t.customerId) &&
        t.occurredAt &&
        within(t.occurredAt, ctx.period)
      )
        sources.set(t.customerId, t);
    }
  }
  // A revoked/disconnected lead must not reveal the frozen identifier, but
  // still contributes its actual transaction. Never alter the stored snapshot.
  for (const d of deals) {
    const attribution = d.order?.attribution;
    if (attribution && (!attribution.lastLeadKey || locked.get(attribution.lastLeadKey) !== d.customer.id))
      attribution.adId = null;
  }
  return sources;
}

function optionalUnavailable(error: unknown) {
  if (error instanceof HttpError && (error.status === 401 || error.status === 403)) throw error;
  return null;
}

export async function salesForReport(
  user: Actor,
  period: ReportPeriod,
  now: Date,
  timezone: string,
  currency: string,
  window: ReportWindow,
  view: ReportView,
): Promise<ReportSales> {
  requireAdmin(user);
  const ctx = { period, now, timezone, currency, window, view };
  const base = scope(user);
  const acquired: Prisma.CustomerWhereInput = {
    AND: [base, inquiryIn(period), { OR: [{ inquiryAt: { not: null } }, { historyState: null }] }],
  };
  // Read both cohorts from a consistent pair of projections. Fetch Deal directly
  // (including prior customers), never join against every touch, order or quote.
  const [customers, deals] = await db.$transaction([
    db.customer.findMany({
      where: acquired,
      select: personFields,
      orderBy: [{ inquiryAt: 'asc' }, { id: 'asc' }],
    }),
    db.deal.findMany({
      where: {
        dealDate: { gte: period.start, lt: now },
        OR: [
          { customer: base, dealDate: { lt: period.end } },
          { customer: { ...base, inquiryAt: { gte: period.start, lt: period.end } } },
        ],
      },
      select: dealFields,
      orderBy: [{ dealDate: 'asc' }, { id: 'asc' }],
    }),
  ]);
  const [contacts, quotes, sources] = await Promise.all([
    contactEvidence(user, customers, ctx).catch(optionalUnavailable),
    quoteEvidence(customers, ctx).catch(optionalUnavailable),
    firstTouches(user, customers, deals, ctx).catch(optionalUnavailable),
  ]);
  if (!sources) {
    for (const d of deals) if (d.order?.attribution) d.order.attribution.adId = null;
  }
  return summarizeSales(ctx, customers, deals, { contacts, quotes, sources });
}
