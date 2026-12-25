// 仅在本机专用升级演练库，用已构建的旧版 Next 制品做只读回退。无初始化或迁移操作。
import './test-database-guard.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile,readdir,realpath} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const require=createRequire(import.meta.url);
const {db}=require('../lib/db.ts');
const {readConfig}=require('../services/ai/admin-service.ts');
const {assistantFlags}=require('../services/assistant/guard-service.ts');
const url=new URL(process.env.DATABASE_URL);
assert.ok(['127.0.0.1','localhost'].includes(url.hostname)&&url.pathname==='/muyuan_upgrade_test');
assert.ok(process.env.SEED_ADMIN_PASSWORD&&process.env.AUTH_SECRET);
assert.ok(!process.env.DEEPSEEK_API_KEY&&!process.env.OPENAI_API_KEY);
const root=await realpath(process.argv[2]);
const envFile=await realpath(process.argv[3]);
assert.ok(root.endsWith('/baseline')&&envFile.endsWith('/upgrade.env'));
assert.equal((await readdir(resolve(root,'prisma/migrations'),{withFileTypes:true})).filter(d=>d.isDirectory()).length,33);
assert.ok((await readFile(resolve(root,'.next/BUILD_ID'),'utf8')).trim());
for(const f of (await readdir(root)).filter(v=>/^\.env(?:$|\.(?:local|production(?:\.local)?))$/.test(v))){
  const keys=(await readFile(resolve(root,f),'utf8')).split('\n').filter(v=>v.trim()&&!v.startsWith('#')).map(v=>v.split('=')[0].trim());
  assert.ok(keys.every(k=>['DATABASE_URL','AUTH_SECRET','SEED_ADMIN_PASSWORD','WEBHOOK_SECRET','DEFAULT_TIMEZONE','DEFAULT_CURRENCY'].includes(k)&&process.env[k]));
}
Object.assign(process.env,{AI_MODEL_MANAGEMENT_ENABLED:'true',AI_ASSISTANT_ENABLED:'false',AI_ASSISTANT_WRITES_ENABLED:'false',AI_ASSISTANT_CANVAS_ENABLED:'false'});
const flags=assistantFlags();
assert.ok(!flags.enabled&&!flags.writes&&!flags.canvas);
const admin=await db.user.findUniqueOrThrow({where:{email:'admin@example.com'}});
const capture=async()=>({
  customers:await db.customer.findMany({select:{id:true,updatedAt:true},orderBy:{id:'asc'}}),
  tasks:await db.task.count(),followups:await db.followUp.count(),messages:await db.whatsAppMessage.count(),
  actions:await db.assistantAction.count(),entries:await db.assistantActionItem.count(),
  usage:await db.aiUsageLog.count(),audit:await db.aiConfigAudit.count(),
});
const before=await capture(),initial=await readConfig(admin);
assert.equal(before.customers.length,40);assert.equal(initial.version,7);assert.ok(initial.paused);
assert.ok(initial.scenes.length===16&&initial.scenes.slice(12).every(s=>!s.enabled));
assert.equal(initial.connections[1].budget?.available,'0.0000032');
const base='http://127.0.0.1:38422';
const probe=()=>fetch(base+'/login',{redirect:'manual',signal:AbortSignal.timeout(1500)}).catch(()=>null);
assert.equal(await probe(),null,'本机演练端口已占用');
const proc=spawn(process.execPath,['--env-file='+envFile,'--import','./scripts/test-database-guard.mjs','node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','38422'],
  {cwd:root,stdio:'ignore',env:{HOME:process.env.HOME,PATH:process.env.PATH,NEXT_TELEMETRY_DISABLED:'1'}});
const stopped=once(proc,'exit');
console.log('已关闭写入与助手，已暂停模型，35 个迁移库保留 v7 配置及预占。旧制品目录含 33 个迁移。');
try{
  for(let i=0;i<90;++i){
    if(proc.exitCode!==null)throw new Error('旧制品本地启动失败');
    if((await probe())?.ok)break;
    await sleep(350);
  }
  assert.equal(proc.exitCode,null);
  const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',
    body:JSON.stringify({email:'admin@example.com',password:process.env.SEED_ADMIN_PASSWORD}),signal:AbortSignal.timeout(10000)});
  assert.equal(login.status,200);
  assert.equal((await login.json()).data.role,'ADMIN');
  const cookie=login.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie?.startsWith('crm_session='));
  const read=async path=>{
    const res=await fetch(base+'/api/'+path,{headers:{cookie},redirect:'error',signal:AbortSignal.timeout(10000)});
    assert.equal(res.status,200);
    const body=await res.json();assert.ok(body.success);return body.data;
  };
  const boot=await read('bootstrap');
  assert.ok(boot.settings.companyName&&!boot.deepseekConfigured&&!Object.hasOwn(boot,'assistant')&&!Object.hasOwn(boot,'aiManagement'));
  const current=await read('customers?group=current'),legacy=await read('customers?group=legacy');
  const page=await read('customers?group=all');
  assert.equal(page.total,40);assert.equal(current.total+legacy.total,page.total);
  console.log('旧版按原规则分开显示新客户',current.total,'、老客户',legacy.total);
  assert.ok(page.rows.length>0);
  const c=await read('customers/'+encodeURIComponent(page.rows[0].id));assert.equal(c.id,page.rows[0].id);
  assert.ok(before.customers.some(v=>v.id===c.id));
  console.log('旧制品 Next 登录、原设置、客户列表 40 人、详情身份匹配，未启用推理。');
}finally{
  proc.kill('SIGTERM');
  await stopped;
}
assert.equal(await probe(),null);
const after=await capture(),restored=await readConfig(admin);
assert.deepEqual(after,before);assert.equal(restored.version,7);assert.ok(restored.paused);
assert.deepEqual(restored.connections.map(c=>c.budget),initial.connections.map(c=>c.budget));
assert.deepEqual(restored.scenes,initial.scenes);
console.log('旧制品已停止，现版服务读取配置、预算、调用、审计及合成客户版本完全一致；任务、跟进、消息、助手动作和明细数量不变。');
await db.$disconnect();
