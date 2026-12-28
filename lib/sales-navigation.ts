/** Same-tab V4.1 navigation. Store only stable identifiers and named filters.
 * Text searches, message bodies, user names, recipient numbers and secrets are omitted.
 * Re-validate even persisted values before exposing them as client navigation targets. */
export const MAX_RETURN_AGE = 30 * 60 * 1000;
export const validId = (s: string | null | undefined): s is string => !!s && /^[a-z0-9_-][a-z0-9._-]{0,190}$/i.test(s);
const sourcePaths = {
  ad: /^\/analytics\/ads\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,190}$/,
  analytics: /^\/(?:command-center|analytics)(?:\/(?:customers|ads|messages|contact-windows|social))?$/,
  chat: /^\/messages$/,
  catalog: /^\/products$/,
  quotes: /^\/products\/quotes$/,
  orders: /^\/orders$/,
} as const;
export type SalesOrigin = keyof typeof sourcePaths;
export type SalesLocation = { kind: SalesOrigin; path: string; at: number; top: number };
export type SalesItem = { type: 'customer' | 'quote' | 'order' | 'product'; id: string };
export const salesLabels: Record<SalesOrigin, string> = {
  ad: '返回来源广告',
  analytics: '返回分析',
  chat: '返回原会话',
  catalog: '返回产品筛选',
  quotes: '返回报价筛选',
  orders: '返回订单筛选',
};
const allowed: Record<SalesOrigin, string[]> = {
  ad: ['accountId', 'from', 'to', 'page', 'calendar'],
  analytics: [
    'accountId',
    'from',
    'to',
    'page',
    'preset',
    'channel',
    'ownerId',
    'productId',
    'adId',
    'platform',
    'group',
    'stage',
    'tab',
    'sort',
    'dir',
    'range',
    'metric',
    'assetId',
  ],
  chat: [
    'social',
    'customer',
    'conversation',
    'archive',
    'businessKey',
    'message',
    'kind',
    'filter',
    'sort',
    'platform',
    'assetId',
    'category',
    'status',
    'ownerId',
    'tagId',
    'group',
    'postId',
    'highIntent',
    'page',
  ],
  catalog: ['q', 'lang', 'category', 'series', 'sort', 'dir', 'page', 'review', 'status', 'listing', 'quality', 'view'],
  quotes: ['page', 'status', 'customerId'],
  orders: ['page', 'status', 'payment', 'from', 'to', 'sort', 'dir', 'ownerId'],
};
export function salesItem(target: URL): SalesItem | null {
  const path = target.pathname;
  const parts = [
    ['customer', /^\/customers\/([a-z0-9_.-]+)$/i],
    ['order', /^\/orders\/detail\/([a-z0-9_.-]+)$/i],
    ['quote', /^\/products\/quotes\/([a-z0-9_.-]+)$/i],
    ['product', /^\/products\/([a-z0-9_.-]+)$/i],
  ] as const;
  for (const [type, pattern] of parts) {
    const id = pattern.exec(path)?.[1];
    if (validId(id) && !['new', 'settings', 'materials', 'freight', 'quotes', 'margin', 'legacy'].includes(id))
      return { type, id };
  }
  const id =
    path === '/messages'
      ? target.searchParams.get('customer')
      : path === '/products/quotes/new'
        ? target.searchParams.get('customerId')
        : null;
  return validId(id) ? { type: 'customer', id } : null;
}
export function salesLocation(source: URL, top = 0, now = Date.now()): SalesLocation | null {
  const kind = (Object.keys(sourcePaths) as SalesOrigin[]).find((key) => sourcePaths[key].test(source.pathname));
  if (!kind || (kind === 'ad' && source.pathname.endsWith('/reconcile'))) return null;
  const params = new URLSearchParams();
  for (const k of allowed[kind]) {
    const value = source.searchParams.get(k);
    if (!validId(value)) continue;
    if (k === 'calendar' && value !== 'account') continue;
    // Only catalog model codes are safe to preserve as a search term.
    if (k === 'q' && !/^[a-z]{1,6}-?\d{1,5}[a-z0-9-]{0,12}$/i.test(value)) continue;
    if (['from', 'to'].includes(k) && !/^\d{4}-\d{2}-\d{2}$/.test(value)) continue;
    if (k === 'page' && !/^[1-9]\d{0,5}$/.test(value)) continue;
    params.set(k, value);
  }
  if (kind === 'chat' && !params.has('customer') && !params.has('social')) return null;
  return {
    kind,
    path: source.pathname + (params.size ? '?' + params : ''),
    at: now,
    top: Number.isFinite(top) ? Math.max(0, Math.min(Math.floor(top), 1e7)) : 0,
  };
}
export function validatedLocation(value: unknown, now = Date.now()) {
  const row = value as Partial<SalesLocation> | null;
  if (
    !row ||
    typeof row.at !== 'number' ||
    !Number.isSafeInteger(row.at) ||
    now < row.at ||
    now - row.at >= MAX_RETURN_AGE ||
    typeof row.path !== 'string' ||
    row.path.length > 4096 ||
    !/^\/[a-z]/.test(row.path)
  )
    return null;
  try {
    const parsed = salesLocation(new URL(row.path, 'https://crm.invalid'), row.top, row.at);
    return parsed?.path === row.path && parsed.kind === row.kind ? parsed : null;
  } catch {
    return null;
  }
}
