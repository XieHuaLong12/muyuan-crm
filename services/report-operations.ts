import { requireAdmin, scope, type Actor } from '@/lib/auth';
import { TERMINAL_STAGES } from '@/lib/constants';
import { db } from '@/lib/db';
import { isNamedMarket } from '@/lib/report-brief';
import { markets, marketDimensions, type MarketDimension } from '@/lib/report-values';
import type { ReportGroup } from '@/lib/report-contract';
import { queueFilters } from './bos-sales-service';
import { followWhere } from './crm-work-service';
import type { ReportSales } from './report-sales';
import { visibleLegacyTasks } from './wa-legacy-visibility';

type Membership = Record<ReportGroup, string[] | null>;
type LiveGroups = Pick<Membership, 'highGrade' | 'unassigned' | 'firstContact' | 'overdue' | 'promises'>;

// Current queues, always restricted to the report's acquisition cohort. These
// are outstanding today, not a reconstruction of the queue on a historical date.
export async function reportOperations(user: Actor, sales: ReportSales, now: Date): Promise<LiveGroups> {
  requireAdmin(user);
  const highGrade: string[] = [],
    unassigned: string[] = [],
    firstContact: string[] = [];
  const overdue = new Set<string>(),
    promises = new Set<string>();
  const tasks = sales.people.length ? await visibleLegacyTasks(user) : {};
  for (let offset = 0; offset < sales.people.length; offset += 2000) {
    const cohort = {
      ...scope(user),
      id: { in: sales.people.slice(offset, offset + 2000).map((p) => p.id) },
    };
    const [leads, late, plans] = await Promise.all([
      db.customer.findMany({
        where: cohort,
        select: { id: true, leadGrade: true, pendingAssignment: true, stage: true },
      }),
      db.customer.findMany({
        where: { AND: [cohort, queueFilters(now).new, { firstContactDueAt: { lt: now } }] },
        select: { id: true },
      }),
      db.task.groupBy({
        by: ['customerId', 'source'],
        where: { AND: [tasks, followWhere, { customer: cohort, dueDate: { lt: now } }] },
      }),
    ]);
    for (const lead of leads) {
      if (['A', 'B'].includes(lead.leadGrade)) highGrade.push(lead.id);
      if (lead.pendingAssignment && !TERMINAL_STAGES.some((stage) => stage === lead.stage))
        unassigned.push(lead.id);
    }
    for (const row of late) firstContact.push(row.id);
    for (const row of plans) {
      if (!row.customerId) continue;
      overdue.add(row.customerId);
      if (row.source === 'PROMISE') promises.add(row.customerId);
    }
  }
  return {
    highGrade: highGrade.sort(),
    unassigned: unassigned.sort(),
    firstContact: firstContact.sort(),
    overdue: [...overdue].sort(),
    promises: [...promises].sort(),
  };
}

export function reportMarkets(sales: Pick<ReportSales, 'people' | 'sourceAvailable'> | null) {
  return Object.fromEntries(
    (Object.keys(marketDimensions) as MarketDimension[]).map((key) => [
      key,
      key === 'ad' && !sales?.sourceAvailable ? [] : markets(sales?.people ?? [], key),
    ]),
  ) as Record<MarketDimension, ReturnType<typeof markets>>;
}

export const marketGroups = {
  country: 'marketCountry',
  channel: 'marketChannel',
  product: 'marketProduct',
} as const;
// Window-specific overlaps use observed facts per customer. Subtracting the
// funnel totals is incorrect because a stage can be skipped or unavailable.
export function reportGroups(
  sales: Pick<ReportSales, 'people' | 'funnel'> | null,
  live: LiveGroups | null,
  ranks = reportMarkets(sales && { people: sales.people, sourceAvailable: false }),
): Membership {
  const { people, funnel } = sales ?? {};
  const ids = (matches: (p: ReportSales['people'][number]) => boolean) =>
    people?.filter(matches).map((p) => p.id) ?? null;
  const leading = (key: keyof typeof marketGroups) => {
    const first = ranks[key].find(isNamedMarket);
    return first ? ids((p) => p.qualified && p[key] === first.name) : null;
  };
  return {
    marketCountry: leading('country'),
    marketChannel: leading('channel'),
    marketProduct: leading('product'),
    highGrade: live?.highGrade ?? null,
    unassigned: live?.unassigned ?? null,
    firstContact: live?.firstContact ?? null,
    overdue: live?.overdue ?? null,
    promises: live?.promises ?? null,
    missingDate: ids((p) => p.estimated),
    uncontacted: funnel?.contacted == null ? null : ids((p) => !p.contacted),
    noReply:
      funnel?.contacted == null || funnel.replied == null ? null : ids((p) => p.contacted && !p.replied),
    unquoted: funnel?.quoted == null ? null : ids((p) => p.qualified && !p.quoted && p.eligible && !p.won),
    quotedOpen: funnel?.quoted == null ? null : ids((p) => p.quoted && p.eligible && !p.won),
  };
}

export function groupCounts(groups: Membership) {
  return Object.fromEntries(Object.entries(groups).map(([key, ids]) => [key, ids?.length ?? null])) as Record<
    ReportGroup,
    number | null
  >;
}
