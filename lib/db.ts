import { PrismaClient } from '@prisma/client';
import { runtimeDatabaseUrl } from './db-runtime';

const globalDb = globalThis as typeof globalThis & { muyuanDb?: PrismaClient };
function createClient(): PrismaClient {
  const datasourceUrl = runtimeDatabaseUrl(process.env.DATABASE_URL, process.env.NODE_ENV === 'production');
  return new PrismaClient(datasourceUrl ? { datasourceUrl } : undefined);
}

// Next.js may load the same module through different route bundles in one Node process.
export const db = (globalDb.muyuanDb ??= createClient());
