import { workspaceHome, activeWorkspace } from './role-workspace';
import { workspaceReturn } from './workspace-return';

export function loginDestination(role: string, next: string) {
  const href = workspaceReturn(next);
  if (!href || href === '/') return workspaceHome(role);
  if (role === 'SALES' && activeWorkspace(href, 'ADMIN') && !activeWorkspace(href, role))
    return workspaceHome(role);
  return href;
}

const overview = '/command-center';
const periodIndependent = (path: string) => path === '/outreach' || path === '/analytics/data-quality';
const datesByKey = (path: string) => path === '/command-center/messages' || path === '/analytics/social' || path === '/outreach/templates';
const legacyRange = (range: string) => ['today', 'week', 'month', 'quarter', 'year'].includes(range);
export type ReportDates = { startKey: string; endKey: string };
export function reportLink(path: string, dates: ReportDates, extras: Record<string, string> = {}) {
  const { startKey: from, endKey: to } = dates;
  // 话术使用独立的滚动天数，数据质量始终核对全部存量，两者都不支持自定义报告日期。
  const filters: Record<string, string> = periodIndependent(path)
    ? {}
    : path === '/analytics/ads' || path === '/analytics/ads/reconcile'
      ? { preset: 'custom', from, to }
      : datesByKey(path)
        ? { range: 'custom', from, to }
        : { range: 'custom', startDate: from, endDate: to };
  const params = new URLSearchParams({ ...filters, ...extras });
  return path + (params.size ? '?' + params : '');
}
export function analysisTabHref(path: string, target: string, params: URLSearchParams, dates?: ReportDates) {
  const selected = target + (params.size ? '?' + params : '');
  if (path === target) return selected;
  if (periodIndependent(target) || periodIndependent(path)) return target;
  if (path === overview && dates) return reportLink(target, dates);

  const range = params.get('range') || '';
  // Shared legacy selectors read "range" first, even if a bookmark still has stale custom dates.
  if (legacyRange(range) && !datesByKey(path)) {
    return target + '?range=' + range;
  }
  const preset = params.get('preset') || '';
  const useKeys = datesByKey(path) || range !== 'custom';
  const startKey = params.get(useKeys ? 'from' : 'startDate'),
    endKey = params.get(useKeys ? 'to' : 'endDate');
  if (startKey && endKey && (!preset || preset === 'custom' || range === 'custom'))
    return reportLink(target, { startKey, endKey });
  if (target === overview) {
    const translated: Record<string, string> = {
      today: 'today',
      yesterday: 'yesterday',
      this_month: 'month',
      last_month: 'lastMonth',
    };
    return Object.hasOwn(translated, preset) ? target + '?range=' + translated[preset] : target;
  }
  return selected;
}
