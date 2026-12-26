import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { loginHref, workspaceReturn } from '../lib/workspace-return';
import { starterReplies, fillVariables, replyFor, replyVariableIssue, matchesReply } from '../lib/quick-replies';
import { templateHoles } from '../lib/inbox-guard';
import {
  createQuickReply,
  updateQuickReply,
  deleteQuickReply,
  quickReplyList,
  countReplyUse,
  favoriteQuickReply,
} from '../services/quick-reply-service';

const status = (expected: number) => (error: unknown) => (error as { status: number }).status === expected;
test('X01 X02 X32 · 登录只保留同站工作路径和定位参数，丢弃关键字及 OAuth 凭证', () => {
  const target = '/messages?assetId=example&kind=COMMENT&social=s1&postId=p&page=2';
  assert.equal(workspaceReturn(target + '&q=phone&state=test&code=123&token=hidden'), target);
  assert.equal(loginHref(target), '/login?next=' + encodeURIComponent(target));
  for (const path of [
    '//example.org',
    '/a/..//example.org',
    '/\\example.org',
    'https://example.org',
    '/api/leads',
    '/login',
    '/x/../api/admin',
    '/login?next=/login',
  ])
    assert.equal(loginHref(path), '/login');
  assert.equal(workspaceReturn('/customers/c1?board=1&sort=latest&search=a'), '/customers/c1?board=1&sort=latest');
});

test('M06 X11 · 八个自选草稿、缺姓名和异常占位符、分类与多语言检索', () => {
  assert.equal(starterReplies.length, 8);
  assert.equal(new Set(starterReplies.map((r) => r.title)).size, 8);
  for (const r of starterReplies) assert.equal(replyVariableIssue(r.zh + r.en), '');
  assert.ok(replyVariableIssue('Hello {姓名}'));
  assert.ok(replyVariableIssue('[[待填写]]'));
  const source = 'Hi {客户名}, this is {我的名字}.';
  assert.equal(fillVariables(source, { customer: '$&', me: 'Sales' }), 'Hi $&, this is Sales.');
  assert.ok(templateHoles(fillVariables(source, { customer: '', me: 'S' })));
  assert.ok(matchesReply({ title: '目录', category: 'CATALOG', zh: '欢迎', bodies: { en: 'Catalogue' } }, '目录 catalogue'));
  assert.equal(replyFor({ zh: '原稿', bodies: { en: 'Draft' } }, 'fr').missing, true);
});

test('M06 X02 X11 · 个人收藏、公司共用、乐观编辑和冲突保护，计数不改内容版本', async (t) => {
  const [admin, sales] = await Promise.all(
    ['ADMIN', 'SALES'].map((role) =>
      db.user.findFirstOrThrow({ where: { role, isActive: true }, select: { name: true, id: true, role: true, email: true } }),
    ),
  );
  const marker = randomUUID(),
    input = {
      scope: 'SHARED',
      title: marker,
      category: 'FIRST',
      zh: '您需要哪个尺寸？',
      bodies: { en: 'Which size do you need?' },
    };
  const view = 'quick-reply-favorites',
    userId = sales.id;
  const pref = await db.userViewPreference.findUnique({ where: { userId_view: { userId, view } } });
  t.after(async () => {
    await db.quickReply.deleteMany({ where: { title: { startsWith: marker } } });
    if (pref) await db.userViewPreference.update({ where: { id: pref.id }, data: { columns: pref.columns as string[] } });
    else await db.userViewPreference.deleteMany({ where: { userId, view } });
  });
  const shared = await createQuickReply(admin, input),
    mine = await createQuickReply(admin, { ...input, scope: 'MINE', category: 'SAMPLE' });
  await assert.rejects(createQuickReply(sales, { ...input, scope: 'MINE', zh: '{内部报价}' }), status(400));
  await assert.rejects(favoriteQuickReply(sales, mine.id, { action: 'favorite', favorite: true }), status(404));
  const get = async (actor: typeof admin) => (await quickReplyList(actor)).replies.find((r) => r.id === shared.id)!;
  const original = await get(sales);
  assert.equal(original.favorite, false);
  await Promise.all([1, 2].map(() => favoriteQuickReply(sales, shared.id, { action: 'favorite', favorite: true })));
  assert.equal((await get(sales)).favorite, true);
  assert.equal((await get(admin)).favorite, false);
  await countReplyUse(sales, shared.id);
  const expectedUpdatedAt = original.updatedAt.toISOString();
  assert.equal((await get(sales)).updatedAt.toISOString(), expectedUpdatedAt);
  const changes = await Promise.allSettled(
    ['a', 'b'].map((v) => updateQuickReply(admin, shared.id, { ...input, title: marker + v, expectedUpdatedAt })),
  );
  assert.equal(changes.filter((c) => c.status === 'fulfilled').length, 1);
  const rejected = changes.find((c) => c.status === 'rejected');
  assert.equal(rejected?.reason.status, 409);
  await assert.rejects(deleteQuickReply(admin, shared.id, expectedUpdatedAt), status(409));
  await assert.rejects(updateQuickReply(sales, shared.id, input), status(403));
  await deleteQuickReply(admin, shared.id, (await get(admin)).updatedAt.toISOString());
  await assert.rejects(favoriteQuickReply(sales, shared.id, { action: 'favorite', favorite: true }), status(404));
});
