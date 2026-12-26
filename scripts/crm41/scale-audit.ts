/** Explicit offline load fixture and read-path checks. Never runs in builds, normal tests or migrations. */
import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { db } from '../../lib/db';
import { unifiedRooms, waStatsSql } from '../../services/inbox-rooms-service';
import { todayDesk } from '../../services/crm-today-service';
import { customerWorkspace } from '../../services/customer-list-service';
import { notificationFeed } from '../../services/notification-service';
import { salesQueue } from '../../services/bos-sales-service';
import { pendingReplies } from '../../services/crm-pending-reply-service';
import { writeFileSync, mkdirSync } from 'node:fs';

async function main() {
  const u = new URL(process.env.DATABASE_URL!);
  assert.equal(u.protocol, 'mysql:');
  assert.equal(u.hostname, '127.0.0.1');
  assert.match(u.pathname, /^\/crm41_bench\d+_test$/);
  assert(!u.search && !u.hash);
  assert.equal(process.env.META_APP_ID, '410000000012345');
  assert.equal(process.env.CRM_BLOCK_EXTERNAL, '1');
  assert.equal(process.env.CRM_ISOLATED, '1');
  const start = 'QA41Scale',
    n = 1200,
    depth = 30;
  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  const users = await Promise.all(
    ['admin', 'sales'].map((name) =>
      db.user.findFirstOrThrow({
        where: { email: name + '@example.com' },
        select: { id: true, name: true, email: true, role: true },
      }),
    ),
  );
  const at = (i: number, j: number) => new Date(Date.UTC(2026, 11, 18) + i * 360000 + j * 60000);
  const cid = (i: number) => start + 'C' + (i + '').padStart(5, '0');
  const stamp = (i: number, k: number) => start + 'R' + i + 'v' + k;
  const opts = [
    { provider: 'cloud_api', accountId: '411014100' },
    { provider: 'cloud_api', accountId: '411024100' },
  ];
  const c0 = await db.customer.count({ where: { sourceDetail: start } });
  if (!c0) {
    assert.equal(await db.customer.count(), 94);
    assert.equal(await db.whatsAppMessage.count(), 105);
    assert.equal(process.env.CRM_SCALE_FIXTURES, '1', '仅显式授权的专用负载库可追加样本');
    assert.equal(await db.customer.count({ where: { sourceDetail: 'V41-ISOLATED-4100' } }), 1);
    assert.equal(await db.socialAsset.count(), 4);
    assert.equal(await db.whatsAppContact.count({ where: { OR: opts } }), 2);
    for (let from = 0; from < n; from += 40) {
      const customers: Prisma.CustomerCreateManyInput[] = [],
        peers: Prisma.WhatsAppContactCreateManyInput[] = [],
        rooms: Prisma.WhatsAppConversationCreateManyInput[] = [],
        records: Prisma.WhatsAppMessageCreateManyInput[] = [],
        ledger: Prisma.CrmInboundCreateManyInput[] = [];
      for (let i = from; i < from + 40; i++) {
        const id = cid(i),
          owner = users[i % 2],
          code = 'QA41local' + (i + '').padStart(6, '0');
        customers.push({
          id,
          name: '隔离负载 ' + id,
          companyName: 'Synthetic wholesale store ' + i,
          country: i % 3 ? '澳大利亚' : '加拿大',
          ownerId: owner.id,
          sourceDetail: start,
          language: 'en',
          stage: 'CONTACTED',
          leadGrade: ['A', 'B', 'C'][i % 3],
          createdAt: at(i, -30),
          assignedAt: at(i, -29),
          inquiryAt: at(i, -25),
          firstContactAt: at(i, 1),
          lastInboundAt: at(i, 28),
          lastWhatsAppAt: at(i, 29),
        });
        for (let k = 0; k < (i % 5 === 0 ? 2 : 1); k++) {
          const label = stamp(i, k),
            waiting = (Math.floor(i / 2) + k) % 4 === 0,
            account = opts[k];
          peers.push({
            id: label + 'p',
            customerId: id,
            identityKey: hash('p' + label),
            ...account,
            peerId: code,
            status: 'MATCHED',
          });
          rooms.push({
            id: label,
            identityKey: hash(label),
            contactId: label + 'p',
            externalId: label,
            lastMessageAt: at(i, 29),
            lastInboundAt: at(i, waiting ? 29 : 28),
            lastCustomerMessageAt: at(i, waiting ? 29 : 28),
            lastOutboundAt: at(i, waiting ? 27 : 29),
          });
          for (let j = 0; j < depth; j++) {
            const mid = label + 'm' + j,
              incoming = j % 2 === 0 || (j === 29 && waiting);
            records.push({
              id: mid,
              customerId: id,
              conversationId: label,
              waId: code,
              source: account.provider,
              providerAccountId: account.accountId,
              content:
                'Isolated load run · ' +
                code +
                ' · ' +
                j +
                (j === 4 ? ' shipping probe ' + i : ' MOQ FOB 180 cm 50 sets 试算测试'),
              direction: incoming ? 'INBOUND' : 'OUTBOUND',
              sentById: incoming ? null : owner.id,
              sentAt: at(i, j),
              createdAt: at(i, j),
              status: incoming ? 'RECEIVED' : 'SENT',
              raw: '{}',
            });
            if (incoming)
              ledger.push({
                messageId: mid,
                customerId: id,
                conversationId: label,
                receivedAt: at(i, j),
                answeredBy: waiting && j >= 28 ? null : label + 'm' + (j + 1),
              });
          }
        }
      }
      await db.$transaction([
        db.customer.createMany({ data: customers }),
        db.whatsAppContact.createMany({ data: peers }),
        db.whatsAppConversation.createMany({ data: rooms }),
        db.whatsAppMessage.createMany({ data: records }),
        db.crmInbound.createMany({ data: ledger }),
      ]);
      if ((from + 40) % 200 === 0) console.log('Scale sample', from + 40);
    }
  }
  const count = await db.customer.count({ where: { sourceDetail: start } }),
    msgs = await db.whatsAppMessage.count({ where: { customer: { sourceDetail: start } } });
  assert.equal(count, n);
  assert.equal(msgs, 43200);
  const samples: { label: string; ms: number }[] = [];
  const checked: { role: string; round: number; whatsapp: number; inbox: number; badge: number }[] = [];
  const run = async <T>(label: string, fn: () => Promise<T>) => {
    const t = performance.now(),
      v = await fn(),
      ms = Math.round(performance.now() - t);
    samples.push({ label, ms });
    console.log(label, ms);
    return v;
  };
  for (const usr of users) {
    const prefix = usr.role + '-';
    const a = await run(prefix + 'pending', () =>
      pendingReplies({ sourceDetail: start, ...(usr.role === 'SALES' ? { ownerId: usr.id } : {}) }),
    );
    assert.equal([...a.values()].flat().length, usr.role === 'ADMIN' ? 360 : 180);
    const rooms = await unifiedRooms(usr, {});
    const readSet = async (onlyUnread: boolean) => {
      const stats = waStatsSql(usr, Prisma.empty, undefined, onlyUnread);
      return db.$queryRaw<
        {
          customerId: string;
          conversationId: string | null;
          newest: string;
          unread: bigint;
          ownerId: string | null;
        }[]
      >(Prisma.sql`
        SELECT r.customerId, r.conversationId, r.newest, r.unread, c.ownerId FROM (${stats}) r
        JOIN Customer c ON c.id=r.customerId WHERE r.unread>0 ORDER BY r.customerId,r.newest`);
    };
    for (let trail = 0; trail < 3; trail++) {
      const full = await run(prefix + 'unread-full', () => readSet(false));
      const limited = await run(prefix + 'unread-optimized', () => readSet(true));
      assert.deepEqual(limited, full);
      assert.ok(full.length >= (usr.role === 'ADMIN' ? 360 : 180));
      const input = { platform: 'WHATSAPP', limit: 60 };
      const list = await run(prefix + 'inbox', () => unifiedRooms(usr, input));
      const matches = await run(prefix + 'filter', () => unifiedRooms(usr, { ...input, q: 'QA41Scale' }));
      assert.equal(matches.counts.total, usr.role === 'ADMIN' ? 1440 : 720);
      assert.equal(matches.counts.pendingDm, usr.role === 'ADMIN' ? 360 : 180);
      assert.equal(matches.counts.customers, usr.role === 'ADMIN' ? 1200 : 600);
      assert.ok(list.counts.total >= matches.counts.total);
      assert.equal(matches.items.length, 60);
      const desk = await run(prefix + 'today', () => todayDesk(usr, {}));
      assert.equal(desk.rows.length, 20);
      await run(prefix + 'customers', () => customerWorkspace(usr, { filter: {} }));
      const feed = await run(prefix + 'notifications', () => notificationFeed(usr));
      assert.equal(feed.viewerId, usr.id);
      assert.ok(feed.counts.unreadConversations >= 180);
      assert.equal(feed.counts.unreadConversations, rooms.counts.unread);
      assert.equal(list.counts.unread, full.length);
      checked.push({
        role: usr.role,
        round: trail + 1,
        whatsapp: full.length,
        inbox: rooms.counts.unread,
        badge: feed.counts.unreadConversations,
      });
      if (usr.role === 'SALES' && trail === 0) {
        const queue = await run(prefix + 'queue', () => salesQueue(usr, { queue: 'today' }, new Date(feed.at)));
        assert.equal(feed.counts.today, queue.total);
        assert.ok(queue.total >= 180 && feed.counts.todayOverdue <= queue.total);
      }
    }
  }
  const f = await unifiedRooms(users[0], { platform: 'WHATSAPP', q: 'shipping probe 1195', limit: 1 });
  assert.equal(f.counts.total, 2);
  assert.equal(f.counts.customers, 1);
  assert.equal(f.items.length, 1);
  assert.ok(f.items[0].preview.includes('29 MOQ'));
  const next = await unifiedRooms(users[0], {
    platform: 'WHATSAPP',
    q: 'shipping probe 1195',
    limit: 1,
    ...f.next,
  });
  assert.notEqual(f.items[0].id, next.items[0].id);
  assert.equal(next.next, null);
  assert.equal((await unifiedRooms(users[1], { q: 'shipping probe 1194', platform: 'WHATSAPP' })).counts.total, 0);

  mkdirSync('.cache/crm41-audit', { recursive: true });
  writeFileSync('.cache/crm41-audit/scale.json', JSON.stringify({ count, msgs, samples, checked }));
  console.log('已验证两种角色的会话数、人数、待回复、检索和翻页，无外部调用。');
}
main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : '负载验证失败');
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
