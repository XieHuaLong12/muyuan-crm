// 在 33 → 34 后写入合成配置，在 35 部署后只读核对。限独立升级测试库。
import './test-database-guard.mjs';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {db}=require('../lib/db.ts');
const {initialRouting,routesOf}=require('../services/ai/config.ts');
assert.equal(new URL(process.env.DATABASE_URL).pathname,'/muyuan_upgrade_test');
assert.ok(!process.env.DEEPSEEK_API_KEY&&!process.env.OPENAI_API_KEY);
const seed=process.argv[2]==='seed';
const [row]=await db.$queryRaw`SELECT COUNT(*) AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
assert.equal(Number(row.n),seed?34:35);
const routing=initialRouting();
routing.scenes=routing.scenes.slice(0,12);
routing.scenes[2].maxOutputTokens=1234;
if(seed)await db.$transaction(async tx=>{
  await tx.aiConfig.create({data:{version:7,routing,paused:true,managed:true,updatedBy:'synthetic'}});
  const period=await tx.aiBudgetPeriod.create({data:{provider:'deepseek',currency:'CNY',timezone:'Asia/Shanghai',
    startAt:new Date('2026-12-01'),endAt:new Date('2027-01-01'),limitUnits:35,spentUnits:2,heldUnits:1}});
  await tx.aiUsageLog.create({data:{operationId:'upgrade-test',step:'draft',inputDigest:'sample',actorId:'synthetic',
    scene:routing.scenes[2].scene,configVersion:7,provider:'deepseek',model:'deepseek-flash',effort:'none',routing,rate:{},
    currency:'CNY',periodId:period.id,reservedUnits:1,status:'PENDING',settlement:'HELD'}});
});
const cfg=await db.aiConfig.findUniqueOrThrow({where:{scope:'system'}});
assert.equal(cfg.version,7);
assert.ok(cfg.paused&&cfg.managed);
assert.deepEqual(cfg.routing,routing);
assert.equal(routesOf(cfg).scenes.length,16);
assert.ok(routesOf(cfg).scenes.slice(12).every(s=>!s.enabled));
const b=await db.aiBudgetPeriod.findFirstOrThrow();
assert.equal(b.limitUnits.minus(b.spentUnits).minus(b.heldUnits).toString(),'32');
assert.equal(await db.aiUsageLog.count({where:{operationId:'upgrade-test',step:'draft',periodId:b.id,configVersion:7}}),1);
assert.equal(await db.customer.count(),40);
console.log('PASS',Number(row.n),'migrations, 40 customers, v7 paused, 12 retained, 4 off, 32 ledger units available, 1 pending operation');
await db.$disconnect();
