import test from 'node:test';
import assert from 'node:assert/strict';
import { Prisma, PrismaClient } from '@prisma/client';
import { runtimeDatabaseUrl, retryDbRead, readConnectionFailure } from '../lib/db-runtime';
import { HttpError } from '../lib/auth';

test('local production MySQL uses IPv4, preserves escaped values and honors configured limits', () => {
  const raw = 'mysql://app:p%40ss%2F%2B@localhost:3306/tenant?connect_timeout=6&x=a%20b';
  assert.equal(runtimeDatabaseUrl(raw, true), raw.replace('@localhost', '@127.0.0.1') + '&connection_limit=5');
  const explicit = raw + '&connection_limit=3';
  assert.equal(runtimeDatabaseUrl(explicit, true), explicit.replace('@localhost', '@127.0.0.1'));
  assert.equal(runtimeDatabaseUrl(raw, false), raw);
  const direct = 'mysql://127.0.0.1/crm?connection_limit=8';
  assert.equal(runtimeDatabaseUrl(direct, true), direct);
  assert.equal(runtimeDatabaseUrl('mysql://localhost/crm', true), 'mysql://127.0.0.1/crm?connection_limit=5');
  for (const value of [undefined, '', 'mysql://%', 'mysql://localhost/db?socket=%2Ftmp%2Fa',
    'mysql://localhost:pass@db.example:3306/db?host=localhost', 'mysql://localhost.example/db', 'postgres://localhost/db']) {
    assert.equal(runtimeDatabaseUrl(value, true), value);
  }
});

const dbError = (code: string) => new Prisma.PrismaClientKnownRequestError('test', { clientVersion: '6.19.0', code });

test('transient query and initial connection failures get one fresh read', async () => {
  for (const error of [dbError('P1001'), dbError('P1017'), new Prisma.PrismaClientInitializationError('test', '6.19.0', 'P1001')]) {
    let calls = 0;
    const waits: number[] = [];
    const value = await retryDbRead('test', async () => {
      if (++calls === 1) throw error;
      return 42;
    }, async ms => waits.push(ms));
    assert.equal(value, 42);
    assert.equal(calls, 2);
    assert.equal(waits.length, 1);
    assert.ok(waits[0] >= 150 && waits[0] < 300);
  }
});

test('a persistent disconnect stops after two attempts and preserves the last error', async () => {
  const last = dbError('P1001');
  let attempts = 0;
  await assert.rejects(retryDbRead('test', async () => {
    if (++attempts === 1) throw dbError('P1017');
    throw last;
  }, async () => {}), e => e === last);
  assert.equal(attempts, 2);
});

test('permission, validation, capacity and transaction errors are not replayed', async () => {
  for (const e of [new HttpError(403, 'denied'), new Error('P1001'), { code: 'P1001' },
    ...['P1000', 'P2002', 'P2024', 'P2034', 'P2037'].map(dbError)]) {
    let calls = 0;
    assert.equal(readConnectionFailure(e), undefined);
    await assert.rejects(retryDbRead('test', async () => { calls++; throw e; }, async () => assert.fail()), err => err === e);
    assert.equal(calls, 1);
  }
});

test('a real Prisma first query to a closed local port is classified without relying on errorCode', async () => {
  const offline = new PrismaClient({ datasourceUrl: 'mysql://offline:offline@127.0.0.1:1/isolated_test?connect_timeout=1' });
  try {
    await assert.rejects(offline.user.findFirst({ select: { id: true } }).then(value => value),
      err => readConnectionFailure(err) === 'P1001');
  } finally {
    await offline.$disconnect();
  }
});

test('only the specific unnumbered Prisma initialization error is eligible', () => {
  const failed = "Can't reach database server at `127.0.0.1:3306`";
  assert.equal(readConnectionFailure(new Prisma.PrismaClientInitializationError(failed, '6.19.0')), 'P1001');
  assert.equal(readConnectionFailure(new Prisma.PrismaClientInitializationError(failed, '6.19.0', 'P1000')), undefined);
  assert.equal(readConnectionFailure(new Prisma.PrismaClientInitializationError('Authentication failed', '6.19.0')), undefined);
  assert.equal(readConnectionFailure(new Error(failed)), undefined);
});
