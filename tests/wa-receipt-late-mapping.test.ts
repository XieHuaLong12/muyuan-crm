import assert from 'node:assert/strict';
import test from 'node:test';

const account = { provider: 'gupshup', accountId: '+12025550123' };
const gsId = 'fixture-GS', native = 'wamid.fixture';
const sentAt = new Date('2026-12-28T12:00:00Z');
const readAt = new Date('2026-12-28T12:02:00Z');

test('late Gupshup enqueue can recover an ID without changing delivery evidence', async t => {
  // Isolated Node test process. Install the in-memory client before importing lib/db.
  const globals = globalThis as unknown as { prisma?: unknown };
  const original = globals.prisma;
  t.after(() => { globals.prisma = original; });
  const message = {
    id: 'outbound', customerId: 'customer', direction: 'OUTBOUND', sendKind: 'TEMPLATE',
    providerMessageId: gsId, providerAccountId: account.accountId, waMessageId: gsId,
    status: 'SENT', confirmedAt: sentAt as Date | null, readAt: null, deliveredAt: null,
  };
  const pending = { ...account, id: 'early-read', messageId: native, status: 'READ', occurredAt: readAt };
  let earlyRead = false, ambiguous = false, revoked = false;
  const writes: object[] = [], claimed = new Set<string>();
  const inboxBusinessPolicy = { findFirst: async () => revoked ? { key: 'revoked' } : null };
  const tx = {
    $queryRaw: async () => [],
    inboxBusinessPolicy,
    whatsAppMessage: {
      findMany: async () => ambiguous ? [message, { ...message, id: 'collision' }] : [message],
      update: async ({ data }: { data: object }) => {
        writes.push(data);
        return Object.assign(message, data);
      },
      updateMany: async () => assert.fail('a mapping must not settle the send again'),
    },
    whatsAppStatusReceipt: {
      updateMany: async ({ where }: { where: { id: string } }) => {
        if (claimed.has(where.id)) return { count: 0 };
        claimed.add(where.id);
        return { count: 1 };
      },
    },
  };
  let replays = 0;
  globals.prisma = {
    $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
    inboxBusinessPolicy,
    whatsAppStatusReceipt: {
      findMany: async ({ where }: { where: object }) => {
        assert.deepEqual(where, { ...account, appliedAt: null, OR: [{ messageId: native }, { gsId: native }] });
        assert.equal(message.waMessageId, native);
        replays++;
        return earlyRead && !claimed.has(pending.id) ? [pending] : [];
      },
      upsert: async () => pending,
    },
  };
  const { applyWhatsAppStatus } = await import('../services/whatsapp-webhook-service');
  const enqueue = (id = native, providerId = gsId) => applyWhatsAppStatus(id, 'ENQUEUED', providerId,
    account, { id: 'late-enqueue', occurredAt: sentAt });

  await t.test('only a unique, same-account, exact and unbound native mapping is eligible', async () => {
    ambiguous = true;
    assert.equal(await enqueue(), 0);
    ambiguous = false;
    revoked = true;
    assert.equal(await enqueue(), 0);
    revoked = false;
    message.providerAccountId = '+12025550124';
    assert.equal(await enqueue(), 0);
    message.providerAccountId = account.accountId;
    message.waMessageId = 'wamid.other';
    assert.equal(await enqueue(), 0);
    message.waMessageId = gsId;
    assert.equal(await enqueue(native, gsId.toLowerCase()), 0);
    assert.equal(claimed.size, 0);
    for (const invalid of [gsId, 'opaque', 'wamid.']) {
      claimed.clear();
      assert.equal(await enqueue(invalid), 0);
    }
    assert.equal(writes.length, 0);
    assert.equal(replays, 0);
  });

  for (const status of ['SENT', 'DELIVERED', 'READ']) {
    await t.test(status + ' stays intact and repeated enqueue does not trigger another replay', async () => {
      claimed.clear();
      writes.length = 0;
      replays = 0;
      Object.assign(message, { status, waMessageId: gsId, confirmedAt: null });
      assert.equal(await enqueue(), 1);
      assert.equal(await enqueue(), 0);
      assert.deepEqual(writes, [{ waMessageId: native }]);
      assert.equal(message.status, status);
      assert.equal(replays, 1);
    });
  }

  await t.test('a parked native-only READ advances SENT after the mapping commits', async () => {
    claimed.clear();
    writes.length = 0;
    replays = 0;
    Object.assign(message, { status: 'SENT', waMessageId: gsId, confirmedAt: sentAt });
    assert.equal(await applyWhatsAppStatus(native, 'READ', undefined, account, pending), 0);
    assert.equal(claimed.size, 0);
    earlyRead = true;
    assert.equal(await enqueue(), 1);
    assert.equal(replays, 1);
    assert.deepEqual([...claimed], ['late-enqueue', 'early-read']);
    assert.deepEqual(writes, [{ waMessageId: native }, { status: 'READ', readAt, deliveredAt: readAt }]);
    assert.equal(message.confirmedAt, sentAt);
  });
});
