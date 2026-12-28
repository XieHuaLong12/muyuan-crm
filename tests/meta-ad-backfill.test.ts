import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { db } from '../lib/db';
import { syncConfiguredAds, syncAds } from '../services/meta-ads-service';
import { adHistoryCoverage, advertisingAccounts, syncAdHistory } from '../services/meta-ad-history-service';
import { defaultMetaRange } from '../services/meta-sync-rows';

test('多账户定时同步分别用账期与原币，保留断点，只补缺失的小时维度，隔离限流和错账', async t => {
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
  const seed = BigInt('0x' + randomUUID().slice(0, 8)) + 52000000000n;
  const [first, second, missing, retired] = [0, 1, 2, 3].map(n => String(seed + BigInt(n)));
  const env = {
    META_AD_ACCOUNT_ID: 'act_' + first, META_ADS_ACCESS_TOKEN: randomUUID(),
    META_AD_ACCOUNTS: [first, second, 'act_' + second, missing].join(','),
    ['META_ADS_ACCESS_TOKEN_' + second]: randomUUID(),
  };
  const old = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  const jobs: string[] = [], runs: string[] = [];
  const all = [first, second, missing, retired];
  const campaign = randomUUID(), ad = randomUUID();
  t.after(async () => {
    for (const [key, value] of old) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    const where = { accountId: { in: all } };
    await db.metaAdCoverage.deleteMany({ where });
    await db.adDailyMetric.deleteMany({ where });
    await db.adHourlyMetric.deleteMany({ where });
    await db.adSyncCheckpoint.deleteMany({ where });
    await db.adVerifiedDay.deleteMany({ where });
    await db.adDimension.deleteMany({ where });
    await db.campaign.deleteMany({ where: { externalId: campaign } });
    const accounts = { externalId: { in: all.map(id => 'act_' + id) } };
    await db.metaAdAccount.deleteMany({ where: accounts });
    await db.leadSource.deleteMany({ where: accounts });
    await db.metaSyncRun.deleteMany({ where: { id: { in: runs } } });
    await db.syncJob.deleteMany({ where: { id: { in: jobs } } });
  });
  const originalCursor = new Date('2021-01-01');
  await db.adSyncCheckpoint.create({ data: { accountId: first, status: 'FAILED', nextFrom: originalCursor } });
  await db.metaAdAccount.create({ data: { externalId: 'act_' + retired, name: retired, timezone: 'UTC', currency: 'CNY' } });
  const calls: { id:string; op:string; breakdown:string }[] = [];
  const zone = (id:string) => id === first ? 'Asia/Shanghai' : 'America/Los_Angeles';
  let fault = 'hourly';
  t.mock.method(globalThis,'fetch',async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input)), id = url.pathname.match(/act_(\d+)/)?.[1] ?? '';
    const op = url.pathname.split('/').at(-1)!, breakdown = url.searchParams.get('breakdowns') || '';
    calls.push({ id, op, breakdown });
    assert.ok([first,second].includes(id));
    assert.equal(init?.method ?? 'GET','GET');
    assert.equal(new Headers(init?.headers).get('Authorization'),
      'Bearer ' + (id === first ? env.META_ADS_ACCESS_TOKEN : env['META_ADS_ACCESS_TOKEN_' + id]));
    const currency = id === first ? 'CNY' : 'USD';
    if (op === 'act_' + id) return Response.json({ id:op, name:id, currency, timezone_name: fault === 'zone' ? 'UTC' : zone(id) });
    if (fault === 'throttle') return Response.json({ error: { code: 4 } }, { status: 429 });
    if (op === 'campaigns') return Response.json({ data: [{ id:campaign, name:id, account_id:id }] });
    if (op === 'ads') return Response.json({ data: [] });
    assert.equal(op,'insights');
    if (fault === 'hourly' && id === second && breakdown.startsWith('hourly')) {
      return Response.json({ error: { code: 2 } }, { status: 503 });
    }
    const range = JSON.parse(url.searchParams.get('time_range')!);
    const row = { date_start:range.until, date_stop:range.until, spend:'10.05', clicks:'1', impressions:'5',
      account_id: fault === 'foreign' ? retired : id, account_currency: fault === 'currency' ? 'EUR' : currency };
    if (url.searchParams.get('level') === 'campaign') return Response.json({ data: [{ ...row, campaign_id: campaign }] });
    const value = breakdown === 'country' ? 'AU' : breakdown === 'publisher_platform' ? 'instagram' : '01:00:00 - 01:59:59';
    return Response.json({ data: [{ ...row, ad_id:ad, ...(breakdown && { [breakdown]:value }) }] });
  });

  const batch = await syncConfiguredAds();
  runs.push(batch.runId);
  assert.ok('accounts' in batch, batch.error);
  for (const item of batch.accounts) {
    if ('runId' in item) runs.push(item.runId);
    if ('adFacts' in item) jobs.push(item.adFacts.runId);
  }
  assert.equal(batch.status,'PARTIAL');
  assert.deepEqual(batch.accounts.map(r => r.status), ['OK','PARTIAL','FAILED']);
  assert.ok(!JSON.stringify(batch).includes(env.META_ADS_ACCESS_TOKEN));
  assert.deepEqual([...new Set(calls.map(r => r.id))], [first,second]);
  assert.equal(await db.campaign.count({ where:{ externalId:campaign } }), 2);
  assert.deepEqual((await db.adSyncCheckpoint.findUniqueOrThrow({ where:{ accountId:first } })).nextFrom,originalCursor);
  const accounts = await advertisingAccounts(admin);
  assert.equal(accounts.find(a => a.accountId === retired)?.listed,false);
  assert.equal(accounts.find(a => a.accountId === second)?.hourlyCoverage?.confirmed,0);
  assert.equal(accounts.find(a => a.accountId === first)?.hourlyCoverage?.confirmed,30);
  for (const id of [first,second]) {
    const range = defaultMetaRange(zone(id));
    const report = await adHistoryCoverage(range,admin,id);
    assert.equal(report.incompleteDays,id === first ? 0 : 30);
    assert.equal(report.days[0].spend[0].amount,'0.00');
    assert.deepEqual(report.days.at(-1)?.spend,[{ currency:id === first ? 'CNY' : 'USD', amount:'10.05' }]);
  }
  fault = '';
  const original = await db.adDailyMetric.findMany({ where:{ accountId:second, grain:'AD' } });
  const range = defaultMetaRange(zone(second));
  const count = calls.length;
  const repaired = await syncAdHistory({ ...range, onlyGaps:true },admin,second);
  runs.push(repaired.data.runId);
  const repairedJob = await db.metaAdCoverage.findFirstOrThrow({ where:{ accountId:second, grain:'HOURLY' } });
  jobs.push(repairedJob.runId);
  assert.ok(repaired.success);
  assert.deepEqual(calls.slice(count).map(c => c.op),['act_' + second,'insights']);
  assert.deepEqual(repaired.data.grains,['HOURLY']);
  assert.equal((await adHistoryCoverage(range,admin,second)).incompleteDays,0);
  assert.deepEqual(await db.adDailyMetric.findMany({ where:{ accountId:second, grain:'AD' } }), original);
  await assert.rejects(syncAdHistory({ ...range, onlyGaps:true },admin,second), /已完整/);
  await db.adHourlyMetric.updateMany({ where: { accountId:second }, data: { spend: '10.04' } });
  const mismatch = await adHistoryCoverage(range,admin,second);
  assert.equal(mismatch.incompleteDays,1);
  assert.equal(mismatch.days.at(-1)?.results.find(r=>r.grain === 'HOURLY')?.unbalanced,true);
  const fixed = await syncAdHistory({ ...range, onlyGaps:true },admin,second);
  runs.push(fixed.data.runId);
  jobs.push((await db.metaAdCoverage.findFirstOrThrow({ where:{ accountId:second, grain:'HOURLY', metricDate:new Date(range.to) } })).runId);
  assert.deepEqual(fixed.data.grains,['HOURLY']);
  assert.equal(fixed.data.from,range.to);
  assert.equal((await adHistoryCoverage(range,admin,second)).incompleteDays,0);
  fault = 'zone';
  const changed = await syncAdHistory(range,admin,second);
  runs.push(changed.data.runId);
  assert.equal(changed.success,false);
  assert.match(changed.error ?? '',/时区或币种/);
  assert.equal((await adHistoryCoverage(range,admin,second)).timezone,zone(second));
  for (fault of ['foreign','currency','throttle']) {
    const before = calls.length;
    const result = await syncAds(range,second);
    runs.push(result.runId);
    assert.ok('adFacts' in result);
    jobs.push(result.adFacts.runId);
    assert.equal(result.ok,false);
    assert.deepEqual(await db.adDailyMetric.findMany({ where:{ accountId:second, grain:'AD' } }), original);
    assert.ok((await adHistoryCoverage(range,admin,second)).days.at(-1)?.retainedAt);
    if (fault === 'throttle') {
      assert.equal(calls.length - before,2);
      await assert.rejects(syncAds(range,second),/限流/);
      assert.equal(calls.length - before,2);
    }
  }
});
