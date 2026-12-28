import { NextResponse } from 'next/server';
import { requireUser, type Actor } from './auth';
import { readConnectionFailure, retryDbRead } from './db-runtime';
import { handle, ok } from './http';

// An explicit allowlist of read-only operations. Recheck the session on each attempt.
type ReadName = 'notifications' | 'inbox.rooms' | 'inbox.thread' | 'inbox.conversations' | 'crm.today' | 'crm.day-review';
export function readEndpoint(name: ReadName, read: (user: Actor) => Promise<unknown>) {
  return handle(async () => {
    const started = performance.now();
    let response: NextResponse;
    try {
      response = ok(await retryDbRead(name, async () => read(await requireUser())));
    } catch (error) {
      const code = readConnectionFailure(error);
      if (!code) throw error;
      console.error('[db-read] unavailable', name, code);
      response = NextResponse.json({ success: false, error: '数据库连接暂时中断，请稍后重试' },
        { status: 503, headers: { 'Retry-After': '3' } });
    }
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('Server-Timing', 'app;dur=' + (performance.now() - started).toFixed(1));
    return response;
  });
}

// The two inbox searches use POST for filters, but only query data. Read the body
// once, after authentication. A second attempt must not consume the stream again.
export function inboxSearch(
  name: 'inbox.rooms' | 'inbox.conversations',
  request: Request,
  search: (user: Actor, filters: unknown) => Promise<unknown>,
) {
  let body: Promise<unknown> | undefined;
  return readEndpoint(name, async user => search(user, await (body ??= request.json())));
}
