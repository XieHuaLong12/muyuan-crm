import { Prisma } from '@prisma/client';
import { setTimeout as delay } from 'node:timers/promises';

// Only adjust a local production MySQL TCP connection. Keep the original credentials,
// escaping, database name, port and explicit pool settings byte-for-byte.
export function runtimeDatabaseUrl(raw: string | undefined, production: boolean) {
  if (!production || !raw || !raw.startsWith('mysql://')) return raw;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw; // Leave configuration errors to Prisma without logging the URL.
  }
  if (!['localhost', '127.0.0.1'].includes(url.hostname.toLowerCase()) ||
      url.searchParams.has('socket') || raw.includes('#')) return raw;
  const local = raw.replace(/^(mysql:\/\/(?:[^/?#]*@)?)localhost(?=[:/?]|$)/i, (_match, prefix: string) => prefix + '127.0.0.1');
  if (url.searchParams.has('connection_limit')) return local;
  // Five connections per process on the two-core plan, independent of host CPU detection.
  const separator = /[?&]$/.test(local) ? '' : local.includes('?') ? '&' : '?';
  return local + separator + 'connection_limit=5';
}

export function readConnectionFailure(error: unknown) {
  const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code
    : error instanceof Prisma.PrismaClientInitializationError ? error.errorCode : undefined;
  // The first real query in Prisma 6 can lose the engine's errorCode while
  // rewrapping the initialization error. Only accept its specific reachability line.
  if (!code && error instanceof Prisma.PrismaClientInitializationError &&
      /(?:^|\n)\s*Can't reach database server at `[^`\r\n]+`/.test(error.message)) return 'P1001';
  return code === 'P1001' || code === 'P1017' ? code : undefined;
}

// Only for explicitly audited, side-effect-free reads outside transactions.
// Never retry writes, network provider calls, pool exhaustion or already slow failures.
export async function retryDbRead<T>(
  name: string,
  read: () => Promise<T>,
  pause: (ms: number) => Promise<unknown> = delay,
): Promise<T> {
  const started = performance.now();
  try {
    return await read();
  } catch (error) {
    const code = readConnectionFailure(error);
    if (!code || performance.now() - started >= 2000) throw error;
    console.warn('[db-read] retry', name, code);
    await pause(150 + Math.floor(Math.random() * 150));
    return read();
  }
}
