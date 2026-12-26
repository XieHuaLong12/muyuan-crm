import { identityKey } from '../lib/contact-identity';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import test from 'node:test';
import { db } from '../lib/db';
import { HttpError } from '../lib/auth';
import { classifyInvite, coverage } from '../lib/social-conversion';
import { socialAnalytics } from '../services/social-analytics-service';
import { requiredPermissions } from '../services/social-policy';
import { confirmedBuyer } from '../lib/analytics-buyer';

const key = () => createHash('sha256').update(randomUUID()).digest('hex');
const at = (day: number, h = 1, m = 0) => new Date(Date.UTC(2026, 3, day, h, m));
const now = at(18);
test('V4.1 X31 · 观察期重叠断档取并集，无法唯一匹配和重复回流不进入分子', () => {
  const v = {
    from: at(1),
    active: true,
    gaps: [
      { from: at(3), to: at(5) },
      { from: at(4), to: at(6) },
    ],
  };
  assert.deepEqual(coverage(v, at(1), at(11)), { complete: false, percent: 70 });
  const invite = { asset: 'A', sentAt: at(2), externalId: 'out', returnThreadId: 'dm', returnMessageId: 'in', returnAt: at(4) };
  const proof = { asset: 'A', at: at(4), thread: 'dm', id: 'in', human: true, replyTo: 'out' };
  const used = new Set<string>();
  assert.equal(classifyInvite(invite, now, v, proof, false, used), 'gap');
  v.gaps = [];
  assert.equal(classifyInvite(invite, now, v, { ...proof, asset: 'B' }, false, used), 'ambiguous');
  assert.equal(classifyInvite(invite, now, v, { ...proof, human: null }, false, used), 'ambiguous');
  assert.equal(classifyInvite(invite, now, v, proof, false, used), 'returned');
  assert.equal(classifyInvite(invite, now, v, proof, false, used), 'ambiguous');
  assert.equal(confirmedBuyer({ purchaseType: 'WHOLESALE', demandFields: [{ field: 'mode', value: '个人自用' }] }), 'PERSONAL');
  assert.equal(confirmedBuyer({ purchaseType: 'WHOLESALE' }), 'UNKNOWN');
});

test('V4.1 X31 · 10 条评论，成熟私邀 3/6，观察中 1，有效客户 2，订单与投流各一次', async (t) => {
  const [admin, sales] = await Promise.all(
    ['ADMIN', 'SALES'].map((role) => db.user.findFirstOrThrow({ where: { role, isActive: true } })),
  );
  await assert.rejects(socialAnalytics(sales), (e) => e instanceof HttpError && e.status === 403);
  const old = process.env.META_APP_ID;
  const adId = key(),
    account = String(Date.now()),
    appId = account;
  process.env.META_APP_ID = appId;
  const customers: string[] = [];
  const visibility = {
    authorizedAt: at(1).toISOString(),
    callbacks: { DM: at(9).toISOString(), COMMENT: at(8).toISOString() },
    probe: { identity: true, subscription: true, dm: true, comments: true },
  };
  const a = await db.socialAsset.create({
    data: {
      platform: 'FACEBOOK',
      appId,
      externalId: key(),
      pageId: key(),
      name: '隔离验收主页',
      brand: '隔离',
      principal: 'test',
      grantedBy: admin.id,
      apiVersion: 'v-test',
      permissions: [...requiredPermissions('FACEBOOK', 'COMMENT'), ...requiredPermissions('FACEBOOK', 'DM')],
      tasks: [],
      subscriptions: ['feed', 'messages'],
      state: 'READ_ONLY',
      enabled: true,
      lastVerifiedAt: at(1),
      evidence: visibility,
      encryptedToken: 'private-fixture-value',
    },
  });
  const assetId = a.id;
  t.after(async () => {
    if (old === undefined) delete process.env.META_APP_ID;
    else process.env.META_APP_ID = old;
    const owned = { customerId: { in: customers } };
    await db.socialAction.deleteMany({ where: { assetId } });
    await db.socialMessage.deleteMany({ where: { thread: { assetId } } });
    await db.socialThread.deleteMany({ where: { assetId } });
    await db.socialPost.deleteMany({ where: { assetId } });
    await db.socialVisitor.deleteMany({ where: { assetId } });
    await db.socialAsset.delete({ where: { id: assetId } });
    await db.adDailyMetric.deleteMany({ where: { adId } });
    await db.metaAdCoverage.deleteMany({ where: { accountId: account } });
    await db.orderAttribution.deleteMany({ where: { order: owned } });
    await db.order.deleteMany({ where: owned });
    await db.customerLeadAttribution.deleteMany({ where: owned });
    await db.quotation.deleteMany({ where: owned });
    await db.customer.deleteMany({ where: { id: { in: customers } } });
  });
  const post = await db.socialPost.create({
    data: { assetId, key: key(), externalId: key(), text: 'private-post-body', title: '验收帖子', adCandidates: [adId, key()] },
  });
  const origin: { id: string; reference: string; threadId: string }[] = [];
  for (let i = 0; i < 11; i++) {
    const threadId = randomUUID(),
      reference = randomUUID();
    let customerId: string | undefined, inquiryId: string | undefined;
    if (i < 2) {
      const customer = await db.customer.create({
        data: {
          name: 'X31 ' + i,
          stage: 'QUOTED',
          ownerId: admin.id,
          productInterest: '卷包床垫',
          country: '澳大利亚',
          city: 'Sydney',
          countryCode: 'AU',
          purchaseType: i ? 'PERSONAL' : 'WHOLESALE',
          manualFields: { purchaseType: { source: 'manual' } },
        },
      });
      customerId = customer.id;
      customers.push(customer.id);
      const lead = await db.customerLeadAttribution.create({
        data: {
          leadKey: 'social:' + identityKey(assetId, threadId, reference),
          answers: { interaction: 'COMMENT', reference },
          status: 'MATCHED',
          source: 'SOCIAL',
          occurredAt: at(4),
          customerId,
          adId,
          accountId: account,
        },
      });
      inquiryId = lead.id;
      origin.push({ id: inquiryId, reference, threadId });
      await db.quotation.create({
        data: {
          customerId,
          quoteNumber: key(),
          product: '样品',
          quantity: 1,
          unitPrice: 99,
          currency: 'USD',
          incoterm: 'FOB',
          notes: '',
          createdBy: admin.id,
          status: i === 0 ? 'SENT' : 'DRAFT',
          sentAt: i === 0 ? at(6) : null,
        },
      });
      if (!i) {
        const order = await db.order.create({
          data: { orderNo: randomUUID(), customerId, amountRMB: 1000, orderDate: at(10), notes: '', createdBy: admin.id },
        });
        await db.orderAttribution.create({
          data: { orderId: order.id, lastLeadKey: lead.leadKey, adId, status: 'ATTRIBUTED', snapshot: {} },
        });
      }
    }
    const visitor = await db.socialVisitor.create({
      data: { assetId, key: key(), externalId: key(), name: '访客 ' + i, customerId },
    });
    const visitorId = visitor.id;
    const comment = await db.socialThread.create({
      data: {
        id: threadId,
        key: key(),
        assetId,
        externalId: key(),
        visitorId,
        kind: 'COMMENT',
        postId: post.id,
        lastAt: at(4),
        inquiryId,
        pendingSince: i < 3 ? null : at(4),
        category: i === 10 ? 'SPAM' : 'INQUIRY',
      },
    });
    await db.socialMessage.create({
      data: {
        id: reference,
        threadId: comment.id,
        key: key(),
        externalId: key(),
        direction: 'INBOUND',
        origin: 'WEBHOOK',
        text: 'private-comment-body',
        human: true,
        source: i < 2 ? 'AD' : 'UNATTRIBUTED',
        adId: i < 2 ? adId : null,
        status: 'RECEIVED',
        sentAt: at(4),
        changedAt: at(4),
      },
    });
    if (i >= 7) continue;
    const externalId = key();
    let returnThreadId: string | undefined, returnMessageId: string | undefined;
    if (i < 3) {
      await db.socialMessage.create({
        data: {
          threadId: comment.id,
          key: key(),
          externalId: key(),
          direction: 'OUTBOUND',
          origin: 'CRM',
          text: '',
          human: true,
          countsReply: true,
          status: 'SENT',
          sentAt: at(4, 1, 30),
          changedAt: at(4, 1, 30),
        },
      });
      const dm = await db.socialThread.create({
        data: { key: key(), assetId, externalId: key(), visitorId, kind: 'DM', lastAt: at(6), pendingSince: at(6) },
      });
      const reply = await db.socialMessage.create({
        data: {
          threadId: dm.id,
          key: key(),
          externalId: key(),
          direction: 'INBOUND',
          origin: 'WEBHOOK',
          human: true,
          text: 'private-direct-body',
          status: 'RECEIVED',
          sentAt: at(6),
          changedAt: at(6),
          replyTo: externalId,
        },
      });
      returnThreadId = dm.id;
      returnMessageId = reply.id;
    }
    await db.socialAction.create({
      data: {
        requestKey: key(),
        inputHash: key(),
        actorId: admin.id,
        assetId,
        threadId: comment.id,
        authVersion: 1,
        version: 1,
        kind: 'INVITE',
        status: 'SENT',
        externalId,
        sentAt: i === 6 ? at(15) : at(5),
        returnThreadId,
        returnMessageId,
        returnAt: i < 3 ? at(6) : null,
      },
    });
  }
  const metricDate = new Date('2026-04-04');
  await db.adDailyMetric.create({ data: { accountId: account, adId, metricDate, currency: 'USD', spend: 100 } });
  await db.metaAdCoverage.create({
    data: { accountId: account, grain: 'AD', metricDate, rowCount: 1, runId: key(), status: 'OK' },
  });
  const query = { from: '2026-04-03', to: '2026-04-17', group: 'ad', metric: 'returned' };
  const r = await socialAnalytics(admin, query, now);
  const totals = r.summary.totals;
  assert.equal(totals.comments, 10);
  assert.equal(totals.invites, 7);
  assert.equal(totals.watching, 1);
  assert.deepEqual(r.summary.ratio, { numerator: 3, denominator: 6, rate: 50 });
  assert.deepEqual([totals.customers, totals.qualified, totals.wholesale, totals.quoted, totals.orders], [2, 2, 1, 1, 1]);
  assert.deepEqual([totals.dm, totals.replies, totals.public, totals.pendingComment, totals.pendingDm], [3, 0, 3, 7, 3]);
  assert.equal(r.excluded.spam, 1);
  assert.equal(r.total, 3);
  assert.equal(r.summary.publicTime.p90, 30);
  assert.deepEqual(
    r.breakdown.flatMap((x) => x.spend),
    [{ currency: 'USD', amount: '100.00' }],
  );
  assert.ok(!JSON.stringify(r).includes('private-'));
  const evidence = origin[0];
  const correct = { interaction: 'COMMENT', reference: evidence.reference };
  // A matching customer alone must not grant an inquiry to a missing, mismatched or deleted message.
  for (const answers of [
    { interaction: 'COMMENT' },
    { ...correct, reference: origin[1].reference },
    { ...correct, interaction: 'DM' },
  ]) {
    await db.customerLeadAttribution.update({ where: { id: evidence.id }, data: { answers } });
    const hidden = (await socialAnalytics(admin, query, now)).summary.totals;
    assert.deepEqual([hidden.inquiries, hidden.qualified, hidden.orders, hidden.quoted], [1, 1, 0, 0]);
  }
  await db.customerLeadAttribution.update({ where: { id: evidence.id }, data: { answers: correct } });
  await db.socialMessage.update({ where: { id: evidence.reference }, data: { deletedAt: at(10) } });
  assert.equal((await socialAnalytics(admin, query, now)).summary.totals.orders, 0);
  await db.socialMessage.update({ where: { id: evidence.reference }, data: { deletedAt: null } });
  const paid = await socialAnalytics(admin, { ...query, metric: 'comments', traffic: 'paid' }, now);
  assert.equal(paid.total, 2);
  const narrow = await socialAnalytics(admin, { ...query, metric: 'orders', product: '卷包床垫' }, now);
  assert.equal(narrow.total, 1);
  assert.equal(narrow.breakdown.flatMap((x) => x.spend).length, 0);
  await db.socialAsset.update({
    where: { id: assetId },
    data: { evidence: { ...visibility, gaps: [{ from: at(7).toISOString(), to: at(8).toISOString() }] } },
  });
  const interrupted = await socialAnalytics(admin, query, now);
  assert.equal(interrupted.summary.totals.gap, 6);
  assert.equal(interrupted.summary.ratio.rate, null);
  await db.socialAsset.update({
    where: { id: assetId },
    data: { evidence: { ...visibility, gaps: [{ from: at(7).toISOString(), to: at(8).toISOString(), kind: 'COMMENT' }] } },
  });
  const publicGap = await socialAnalytics(admin, query, now);
  assert.equal(publicGap.summary.ratio.denominator, 6);
  await db.socialAsset.update({
    where: { id: assetId },
    data: { evidence: { ...visibility, readGaps: { DM: at(7).toISOString() } } },
  });
  assert.equal((await socialAnalytics(admin, query, now)).summary.totals.gap, 6);
  await db.socialAsset.update({ where: { id: assetId }, data: { lastVerifiedAt: null, evidence: visibility } });
  assert.equal((await socialAnalytics(admin, query, now)).summary.ratio.rate, null);
  await db.socialAsset.update({ where: { id: assetId }, data: { state: 'REAUTH' } });
  const revoked = await socialAnalytics(admin, query, now);
  assert.equal(revoked.total, 0);
  assert.equal(revoked.summary.totals.comments, 0);
});
