/** Keep only a displayable provider error, never a raw response, request, or trace. */
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function clean(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.slice(0, 3000)
    .replace(/\s+/gu, ' ')
    .replace(/https?:\/\/\S+|\S+@\S+|<[^>]*>/giu, '[已隐藏]')
    .replace(/\b(?:authorization|bearer|token|access[_ -]?token|api[_ -]?key|password|secret|signature|app[_ -]?secret)\b["']?\s*(?:[:=]\s*)?(?:bearer\s+)?["']?[^\s,;"']+/giu, '[已隐藏]')
    .replace(/\+?\d(?:[\s().-]*\d){6,}/gu, '[号码已隐藏]')
    .replace(/[A-Za-z0-9_+./=-]{28,}/gu, '[已隐藏]')
    .trim();
  return text ? text.slice(0, 500).replace(/[\uD800-\uDBFF]$/u, '') : null;
}

/** V3 statuses[].errors[], V2 payload.payload, and synchronous Cloud/Gupshup errors. */
export function receiptError(input: unknown): { failureCode: string | null; failureReason: string | null } {
  const root = record(input) || {};
  const body = record(root.payload) || root;
  const error = (Array.isArray(body.errors) ? body.errors.map(record).find(Boolean) : undefined)
    || record(body.error) || body;
  const code = error.code ?? error.errorCode ?? error.error_code ?? body.code;
  const raw = typeof code === 'number' || typeof code === 'string' ? String(code).trim() : '';
  const failureCode = /^(?:-?\d{1,8}|[A-Z][A-Z0-9_-]{0,31})$/i.test(raw) ? raw : null;
  const details = record(error.error_data)?.details ?? error.details;
  const failureReason = clean(details) || clean(error.reason) || clean(error.message) || clean(error.title)
    || clean(body.error) || clean(body.message) || clean(root.message);
  return { failureCode, failureReason };
}
