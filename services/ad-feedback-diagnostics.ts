import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { feedbackEvents, feedbackStates } from '@/lib/ad-feedback';
import { type Actor, HttpError, requireAdmin, scope } from '@/lib/auth';
import { db } from '@/lib/db';
import { graphVersion } from '@/lib/meta-graph';
import { feedbackConnection, retryFailedFeedback } from './advertising-feedback-service';

const querySchema = z.object({
  status: z.enum(feedbackStates).optional(),
  eventName: z.enum(feedbackEvents).optional(),
  orderId: z.string().trim().min(1).max(191).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
}).strict();

const receipt = z.object({
  httpStatus: z.number().int().optional(),
  eventsReceived: z.number().int().optional(),
  code: z.number().int().nullish(),
  error: z.enum(['CTWA_PAGE_ID_MISSING', 'CTWA_CLICK_ID_MISSING', 'CTWA_LEAD_MISMATCH', 'CTWA_TIME_MISMATCH',
    'CTWA_NOT_AD', 'CTWA_IDENTIFIERS_CHANGED', 'LEAD_MISMATCH', 'LEAD_TIME_MISMATCH', 'EVENT_ID_MISMATCH',
    'NETWORK_OR_RESPONSE_ERROR']).optional(),
});

// Only expose transport diagnostics. Raw Graph replies, user_data, click IDs and tokens must stay private.
function safeReceipt(value: unknown) {
  const parsed = receipt.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function testConfig() {
  const dataset = process.env.META_CAPI_TEST_DATASET_ID?.trim();
  const accessToken = process.env.META_CAPI_TEST_ACCESS_TOKEN?.trim() || process.env.META_CAPI_ACCESS_TOKEN?.trim();
  if (!dataset || !/^\d{1,30}$/.test(dataset) || dataset === process.env.META_DATASET_ID?.trim() || !accessToken) return null;
  return { dataset, accessToken };
}

export async function feedbackDiagnostics(input: unknown, user: Actor) {
  requireAdmin(user);
  const { page, ...filter } = querySchema.parse(input);
  const pageSize = 25;
  const base = { customer: scope(user) };
  const where = { ...base, ...filter };
  const now = Date.now();
  const [counts, total, events, stalled] = await Promise.all([
    db.advertisingFeedback.groupBy({ by: ['status'], where: base, _count: { _all: true }, _min: { createdAt: true } }),
    db.advertisingFeedback.count({ where }),
    db.advertisingFeedback.findMany({
      where, select: {
        id: true, eventName: true, orderId: true, status: true, value: true, currency: true, eventTime: true,
        retryCount: true, nextAttemptAt: true, sentAt: true, response: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize,
    }),
    db.advertisingFeedback.count({ where: { ...base, status: 'PROCESSING', processingStartedAt: { lt: new Date(now - 300_000) } } }),
  ]);
  const outstanding = counts.filter(r => ['PENDING', 'FAILED', 'PROCESSING', 'NOT_CONNECTED'].includes(r.status));
  const oldest = Math.min(...outstanding.map(r => r._min.createdAt?.getTime() ?? now));
  return {
    configured: feedbackConnection(), testConfigured: !!testConfig(), pageIdConfigured: !!process.env.META_PAGE_ID?.trim(),
    queue: {
      counts: Object.fromEntries(counts.map(r => [r.status, r._count._all])),
      pending: outstanding.reduce((n, r) => n + r._count._all, 0), stalled,
      oldestMinutes: Number.isFinite(oldest) ? Math.max(0, Math.floor((now - oldest) / 60_000)) : null,
    },
    page, pageSize, total,
    rows: events.map(({ response, eventTime, sentAt, nextAttemptAt, value, ...row }) => ({
      ...row, eventTime: eventTime.toISOString(), sentAt: sentAt?.toISOString() ?? null,
      nextAttemptAt: nextAttemptAt?.toISOString() ?? null, value: value?.toFixed(2) ?? null, receipt: safeReceipt(response),
    })),
  };
}
export type FeedbackDiagnostics = Awaited<ReturnType<typeof feedbackDiagnostics>>;

export function retryAdFeedback(input: unknown, user: Actor) {
  requireAdmin(user);
  const { id } = z.object({ id: z.string().trim().min(1).max(191) }).strict().parse(input);
  return retryFailedFeedback(id, user);
}

const testSchema = z.object({
  testEventCode: z.string().trim().regex(/^TEST[A-Za-z0-9_-]{1,60}$/, '请填写 Meta 测试事件代码'),
  eventName: z.enum(['Lead', 'QualifiedLead', 'Purchase']).default('Lead'),
}).strict();

// A test never loads customer data, writes to the outbox, or targets the configured production dataset.
export async function testAdFeedback(input: unknown, user: Actor) {
  requireAdmin(user);
  const { testEventCode, eventName } = testSchema.parse(input);
  const settings = testConfig();
  if (!settings) throw new HttpError(409, '请配置独立的 Meta 测试数据集及其写入权限');
  const eventId = 'crm-test-' + randomUUID();
  const event = {
    event_name: eventName, event_time: Math.floor(Date.now() / 1000), event_id: eventId, action_source: 'system_generated',
    user_data: { em: [createHash('sha256').update(eventId + '@example.invalid').digest('hex')] },
    ...(eventName === 'Purchase' && { custom_data: { value: 1, currency: 'USD', order_id: eventId } }),
  };
  let result;
  try {
    const response = await fetch(`https://graph.facebook.com/${graphVersion()}/${settings.dataset}/events`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { Authorization: 'Bearer ' + settings.accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: [event], test_event_code: testEventCode }),
    });
    const body = await response.json();
    result = { accepted: response.ok && !body?.error && body?.events_received === 1, httpStatus: response.status,
      code: typeof body?.error?.code === 'number' ? body.error.code : null };
  } catch {
    throw new HttpError(502, '请求 Meta 测试数据集失败，请检查连接与授权');
  }
  if (!result.accepted) throw new HttpError(502, 'Meta 未确认接收测试事件', result);
  return { ...result, eventId, eventName };
}
