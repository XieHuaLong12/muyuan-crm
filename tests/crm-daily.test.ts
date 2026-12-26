import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { db } from '../lib/db';
import { compareWork, dailyQuery, todayDesk } from '../services/crm-today-service';
import { middleware } from '../middleware';
import { deleteTestCustomers } from './identity-test-cleanup';
import { dayKey, localDate } from '../lib/time';

test('preview hosts cannot load pages, cron, customer data or webhooks, even over forwarded hosts', () => {
  for (const path of ['/','/workbench','/api/crm/today','/api/cron/meta-sync','/api/whatsapp/webhook']) {
    for (const method of ['GET','POST']) {
      const url = 'https://avenlee.online'+path;
      assert.equal(middleware(new NextRequest('https://branch.hostingersite.com'+path,{method})).status,403);
      assert.equal(middleware(new NextRequest(url,{method,headers:{'x-forwarded-host':'branch.HOSTINGERSITE.com.:443, proxy'}})).status,403);
      assert.equal(middleware(new NextRequest(url,{method,headers:{host:'avenlee.online',origin:'https://avenlee.online'}})).status,200);
    }
  }
  assert.equal(middleware(new NextRequest('https://avenlee.online/api/crm/work',{method:'POST',headers:{host:'avenlee.online',origin:'https://other.example'}})).status,403);
});

test('queue rejects out-of-scope filters, assigns the earliest waiting room before a due plan and retains stable order', () => {
  for (const q of [{ownerId:'someone-else'},{queue:'bad'},{group:'any'},{page:'-1'},{mine:'owner'}]) {
    assert.equal(dailyQuery.safeParse(q).success,false);
  }
  const now=new Date('2026-12-26T05:00:00Z');
  const base = {createdAt:new Date(+now-100000)};
  const ranked=[{id:'contact',...base},{id:'follow',...base,due:now},{id:'overdue',...base,due:new Date(+now-1)},
    {id:'late',...base,waiting:now},{id:'first',...base,waiting:new Date(+now-3000)}];
  assert.deepEqual(ranked.sort((a,b)=>compareWork(a,b,'priority',now)).map(r=>r.id),['first','late','overdue','follow','contact']);
});

test('daily desk persists due plans, only shows authorized customers and separately totals customers, rooms and tasks', async t => {
  const tag = randomUUID();
  const seller=await db.user.create({data:{name:tag,email:tag+'@example.test',role:'SALES',passwordHash:'test'}});
  const admin=await db.user.findFirstOrThrow({where:{role:'ADMIN'}});
  const setting=await db.setting.findUniqueOrThrow({where:{id:'system'}});
  const now=localDate('2026-12-26T10:00',setting.timezone);
  const today=localDate('2026-12-26T00:00',setting.timezone);
  const end=localDate('2026-12-27T00:00',setting.timezone);
  const make=(name:string,ownerId=seller.id,createdAt=today)=>db.customer.create({data:{ownerId,name:tag+name,createdAt,inquiryAt:createdAt}});
  t.after(async()=>{
    await db.task.deleteMany({where:{createdBy:seller.id}});
    await deleteTestCustomers({where:{name:{startsWith:tag}}});
    await db.user.delete({where:{id:seller.id}});
  });
  const [reply,lead,old]=await Promise.all([make('reply'),make('lead'),make('old',seller.id,new Date('2026-03-04'))]);
  await make('foreign',admin.id);
  const archived = await make('deleted');
  await db.customer.update({where:{id:archived.id},data:{deletedAt:now}});
  await db.whatsAppMessage.create({data:{customerId:reply.id,sentAt:today,direction:'INBOUND',status:'RECEIVED',content:'fixture',raw:'{}',waId:tag}});
  const plan=(id:string,dueDate:Date)=>db.task.create({data:{customerId:id,createdBy:seller.id,title:tag,description:'fixture',dueDate}});
  await Promise.all([plan(reply.id,new Date(+today-1)),plan(reply.id,now),plan(lead.id,end),plan(old.id,today)]);
  const d=await todayDesk(seller,{},now);
  assert.deepEqual([d.counts.today,d.counts.contact,d.counts.reply,d.counts.follow,d.counts.todo],[2,1,1,2,3]);
  // Two plans for reply, one plan for old, one conversation and one first contact.
  assert.equal(d.counts.tasks,5);
  assert.equal(d.counts.tasks,d.rows.reduce((n,r)=>n+r.work.follow+r.work.reply+Number(r.work.contact),0));
  assert.equal(d.date,dayKey(now,setting.timezone));
  assert.deepEqual(d.rows.map(c=>c.id),[reply.id,old.id,lead.id]);
  assert.equal(d.rows[0].work.follow,2);
  assert.ok(d.rows[0].plan?.overdue);
  assert.equal(d.rows[1].plan?.overdue,true,'a plan due earlier today is overdue');
  const atDeadline = await todayDesk(seller,{queue:'follow',group:'legacy'},today);
  assert.equal(atDeadline.rows[0].plan?.overdue,false,'the exact deadline has not passed');
  assert.equal(d.rows[0].work.historicalIncoming,1);
  assert.equal(d.rows[2].plan,null);
  assert.equal((await todayDesk(seller,{queue:'follow',group:'legacy'},now)).counts.todo,1);
  const page=await todayDesk(seller,{queue:'contact',page:33,mine:'1'},now);
  assert.equal(page.query.page,1);
  assert.deepEqual(page.rows.map(c=>c.id),[lead.id]);
});
