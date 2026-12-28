/** Do not copy free text, OAuth codes, credentials, or unrelated keys into a login URL. */
const allowed = new Set(
  (
    'customer customerId conversation message businessKey archive social assetId ownerId platform brand postId group filter kind category status grades tagId highIntent ' +
    'page sort order direction board period year month from to range view tab account accountId adId currency model reply new section ' +
    'queue mine legacy queueId thread artifact submission stage salesId source language waAfter socialAfter startDate endDate preset grain cohort window compare dimension groupBy attribution currencyCode experiment'
  ).split(' '),
);

export function workspaceReturn(input: string) {
  if (input.length > 4096 || !/^\/(?!\/)/.test(input) || /[\\\r\n\t]/.test(input)) return '';
  try {
    const url = new URL(input, 'https://crm.invalid');
    if (
      url.origin !== 'https://crm.invalid' ||
      url.pathname.startsWith('//') ||
      /^\/(?:api|login|_next|media)(?:\/|$)/i.test(url.pathname) ||
      /\.(?:js|css|webmanifest|png|svg|ico)$/i.test(url.pathname)
    )
      return '';
    const clean = new URLSearchParams();
    for (const [key, value] of url.searchParams) {
      const templateGrade = url.pathname === '/outreach/templates' && key === 'grade' && ['A', 'B', 'C', 'ALL'].includes(value);
      if ((allowed.has(key) || templateGrade) && value.length <= 191 && value && !clean.has(key)) clean.set(key, value);
    }
    return url.pathname + (clean.size ? '?' + clean : '');
  } catch {
    return '';
  }
}
export function loginHref(path: string) {
  const next = workspaceReturn(path);
  return next && next !== '/' ? '/login?next=' + encodeURIComponent(next) : '/login';
}
