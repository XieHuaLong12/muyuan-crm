import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { z } from 'zod';
import { pagedGraphGet } from '../lib/meta-graph';
import { adsEnv, configuredAdIds } from '../services/meta-ads-service';
import { nextAdRepair } from '../services/meta-ad-history-service';
import { accountRow, adRateLimited, readMetaRows, type AdReadScope } from '../services/meta-sync-rows';

test('仅配置多账户时按清单去重，未列入的账户不能复用主凭据', t => {
  const accounts = {
    META_AD_ACCOUNT_ID: '', META_AD_ACCOUNTS: 'act_123,123, act_456,wrong/path',
    META_ADS_ACCESS_TOKEN: randomUUID(), META_ADS_ACCESS_TOKEN_123: randomUUID(), META_ADS_ACCESS_TOKEN_456: '',
    META_ADS_ACCESS_TOKEN_777: randomUUID(),
  };
  const old = Object.keys(accounts).map(k => [k, process.env[k]] as const);
  t.after(() => {
    for (const [key, value] of old) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  Object.assign(process.env, accounts);
  assert.deepEqual(configuredAdIds(), ['123', '456']);
  assert.equal(adsEnv().token, accounts.META_ADS_ACCESS_TOKEN_123);
  assert.equal(adsEnv('act_456').token, '');
  assert.equal(adsEnv('777').token, '');
  assert.ok(accountRow({ accountId: '123', currency: 'USD' }).safeParse('act_123').success);
  assert.ok(!accountRow({ accountId: '123', currency: 'USD' }).safeParse('456').success);
});

test('补拉按缺口合并连续日期，跳过完整日，不覆盖已核实的其他维度', () => {
  const day = (date: string, ad: string, hourly: string) => ({ date, results: [
    { grain: 'AD' as const, status: ad }, { grain: 'HOURLY' as const, status: hourly },
  ] });
  const days = [
    day('2024-02-27', 'OK', 'OK'), day('2024-02-28', 'OK', 'FAILED'),
    day('2024-02-29', 'OK', 'UNKNOWN'), day('2024-03-01', 'OK', 'OK'),
    day('2024-03-02', 'PARTIAL', 'FAILED'),
  ];
  assert.deepEqual(nextAdRepair(days), { from: '2024-02-28', to: '2024-02-29', next: '2024-03-02', grains: ['HOURLY'] });
  assert.deepEqual(nextAdRepair(days.slice(-1)), { from: '2024-03-02', to: '2024-03-02', next: null, grains: ['AD', 'HOURLY'] });
  assert.equal(nextAdRepair([days[0]]), null);
  const long = Array.from({ length: 31 }, (_, i) => day('2024-01-' + String(i+1).padStart(2,'0'), 'FAILED', 'OK'));
  assert.deepEqual(nextAdRepair(long), { from: '2024-01-01', to: '2024-01-30', next: '2024-01-31', grains: ['AD'] });
});

test('广告分页不跟随跨账户路径，限流后该账户本轮停止发起外调', async t => {
  const network = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ data: [], paging: { next: 'https://graph.facebook.com/v26.0/act_456/insights?after=cursor' } }));
  const page = await pagedGraphGet('act_123/insights',randomUUID(),{});
  assert.equal(page.error, 'GRAPH_AD_ACCOUNT_PAGE_MISMATCH');
  assert.equal(network.mock.callCount(), 1);
  network.mock.mockImplementation(async () => new Response('Slow down', { status: 429 }));
  const account: AdReadScope = { accountId:'123', currency:'USD' };
  for (const grain of ['AD','COUNTRY','HOURLY']) {
    const result = await readMetaRows(grain, 'act_123/insights', randomUUID(), {}, z.object({}), account);
    assert.equal(result.ok, false);
  }
  assert.equal(network.mock.callCount(), 2);
  assert.equal(adRateLimited(account.blocked), true);
  assert.equal(adRateLimited('GRAPH_ERROR HTTP 403 code 200 subcode 4'), false);
});
