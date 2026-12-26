import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { db } from '../../lib/db';

/** Only a local ingestion prerequisite. This placeholder cannot be decrypted
 * or used for provider requests. Cleanup touches IDs issued by this helper. */
export async function authorizeTestNumbers(...numbers: string[]) {
  const url = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  if (
    url.protocol !== 'mysql:' ||
    !['127.0.0.1', 'localhost', 'mysql'].includes(url.hostname) ||
    !url.pathname.endsWith('_test')
  )
    throw new Error('Only isolated MySQL test databases may register synthetic numbers');
  const ids = numbers.map(() => 'qa-' + randomUUID());
  const wabaId = 'wa-fixture-' + randomUUID();
  await db.whatsAppIntegration.createMany({
    data: numbers.map((phoneNumberId, i) => ({
      id: ids[i],
      phoneNumberId,
      wabaId,
      status: 'CONNECTED',
      encryptedAccessToken: 'NOT_A_TOKEN',
      scopes: '',
      lastError: '',
    })),
  });
  return {
    wabaId,
    ids,
    async cleanup() {
      await db.whatsAppIntegration.deleteMany({ where: { id: { in: ids }, wabaId } });
    },
  };
}
export async function registerWa(t: TestContext, ...numbers: string[]) {
  const fixture = await authorizeTestNumbers(...numbers);
  t.after(fixture.cleanup);
  return fixture;
}
