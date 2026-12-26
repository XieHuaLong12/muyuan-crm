/** Synthetic incoming callbacks only. Never imported by application code or deploy scripts. */
import { db } from '../../lib/db';
import { sealSecret } from '../../lib/secret';
import { graphVersion } from '../../lib/meta-graph';
import { enqueueSocialWebhook, processSocialEvents } from '../../services/social-events-service';
import { visitorKey, threadKey, currentAppId, requiredPermissions, socialBasePermissions } from '../../services/social-policy';

export async function seedSocialFixture({
  adminId,
  salesId,
  customerId,
}: {
  adminId: string;
  salesId: string;
  customerId?: string;
}) {
  const url = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
  if (
    url.protocol !== 'mysql:' ||
    !['localhost', '127.0.0.1', 'mysql'].includes(url.hostname) ||
    !url.pathname.endsWith('_test') ||
    process.env.CRM_ISOLATED !== '1' ||
    process.env.SOCIAL_GRAPH_ENABLED === 'true' ||
    process.env.SOCIAL_SEND_ENABLED === 'true'
  ) {
    throw new Error('仅可在已关闭外发的本机隔离测试库注入验收回调');
  }
  const appId = currentAppId();
  if (!appId) throw new Error('请提供本地验收应用编号');
  if (customerId && !(await db.customer.count({ where: { id: customerId, ownerId: salesId, deletedAt: null } })))
    throw new Error('需提供当前销售名下的验收客户');
  const now = Date.now();
  const assets: string[] = [];
  const ids = ['410000000001', '410000000002', '410000000003', '410000000004'] as const;
  for (const [index, externalId] of ids.entries()) {
    const fb = index % 2 === 0;
    const platform = fb ? 'FACEBOOK' : 'INSTAGRAM',
      restricted = index === 3;
    const asset = await db.socialAsset.upsert({
      where: { workspaceId_appId_platform_externalId: { workspaceId: 'system', appId, platform, externalId } },
      create: {
        appId,
        platform,
        externalId,
        pageId: ids[index - (index % 2)],
        brand: index < 2 ? '木远 · 隔离验收' : '海外展厅 · 隔离验收',
        name: ['家居主页', '专业账号', '展厅主页', '展厅精选'][index],
        apiVersion: graphVersion(),
        principal: 'isolated',
        grantedBy: adminId,
        permissions: [
          ...new Set([
            ...socialBasePermissions,
            ...requiredPermissions(platform, 'COMMENT'),
            ...requiredPermissions(platform, 'DM'),
          ]),
        ],
        tasks: ['MODERATE', 'MESSAGING'],
        subscriptions: [fb ? 'feed' : 'comments', 'messages'],
        state: 'READ_ONLY',
        enabled: true,
        writeEnabled: false,
        encryptedToken: sealSecret('isolated-fixture-no-external-token'),
        reason: '隔离验收记录，无真实连接或发件凭据',
        ...(restricted ? {} : { grants: { create: { userId: salesId, canWrite: true, canReviewVisitors: true } } }),
      },
      update: {},
    });
    assets.push(asset.id);
  }
  const page = [ids[0], ids[2]],
    ig = [ids[1], ids[3]];
  const at = (min: number) => Math.floor((now - 60_000 * min) / 1000);
  const batches = [
    {
      object: 'page',
      entry: [
        {
          id: page[0],
          time: at(31),
          changes: [
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                comment_id: '41001_100',
                post_id: '41001_1',
                created_time: at(33),
                post: {
                  message: '卷包床垫 · 包装与装柜演示',
                  type: 'PROMOTED',
                  created_time: at(1440),
                  ad_ids: ['4100091', '4100092'],
                },
                from: { id: '4100101', name: 'Alex · 验收' },
                message: 'How many units can we fit in a 40 ft container?',
              },
            },
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                comment_id: '41001_101',
                post_id: '41001_1',
                parent_id: '41001_100',
                created_time: at(31),
                from: { id: '4100102', name: 'Riley · 验收' },
                message: 'Would the same packaging work for 160 × 200 cm?',
              },
            },
          ],
          messaging: [
            {
              timestamp: now - 24 * 60_000,
              sender: { id: '4100101', name: 'Alex · 验收' },
              recipient: { id: page[0] },
              message: { mid: 'isolated-fb-1', text: 'Please send the size chart. We are considering 36 pieces.' },
            },
          ],
        },
        {
          id: page[1],
          time: at(13),
          messaging: [
            {
              timestamp: now - 13 * 60_000,
              sender: { id: '4100101', name: 'Alex · 验收' },
              recipient: { id: page[1] },
              message: { mid: 'isolated-fb-2', text: 'Are sample covers available for your modular sofas?' },
            },
          ],
        },
      ],
    },
    {
      object: 'instagram',
      entry: [
        {
          id: ig[0],
          time: at(4),
          changes: [
            {
              field: 'comments',
              value: {
                id: '4100201',
                from: { id: '4100202', username: 'studio.qa' },
                media: { id: '4100203', caption: '智能床垫 · 背部升降', media_product_type: 'REELS', timestamp: at(300) },
                ad_id: '4100093',
                ad_title: '智能床垫 · 验收广告',
                text: 'Is a king size available for display in our store?',
              },
            },
          ],
          messaging: [
            {
              timestamp: now - 19 * 60_000,
              sender: { id: '4100204', name: 'Jo · 验收' },
              recipient: { id: ig[0] },
              message: { mid: 'isolated-ig-1', text: 'Ciao, avete il catalogo in inglese?' },
            },
            {
              timestamp: now - 15 * 60_000,
              sender: { id: '4100204', name: 'Jo · 验收' },
              recipient: { id: ig[0] },
              message: { mid: 'isolated-ig-2', text: 'Ci interessano i materassi.' },
            },
          ],
        },
        {
          id: ig[1],
          time: at(8),
          changes: [
            {
              field: 'comments',
              value: {
                id: '4100205',
                from: { id: '4100206', username: 'review.qa' },
                media: { id: '4100207', caption: '展厅 · 客厅系列', media_product_type: 'FEED', timestamp: at(330) },
                text: 'Can the fabric be changed?',
              },
            },
          ],
        },
      ],
    },
  ];
  for (const batch of batches) {
    const queue = await enqueueSocialWebhook(batch);
    const result = await processSocialEvents(queue.ids);
    if (result.failed) throw new Error('隔离回调处理失败，请检查验收数据库');
  }
  const lookup = async (assetId: string, kind: 'DM' | 'COMMENT', externalId: string) =>
    (await db.socialThread.findUniqueOrThrow({ where: { key: threadKey(assetId, kind, externalId) } })).id;
  const [facebookId, instagramId] = assets;
  const commentId = await lookup(facebookId, 'COMMENT', '41001_100');
  const replyId = await lookup(facebookId, 'COMMENT', '41001_101');
  const dmId = await lookup(facebookId, 'DM', '4100101');
  if (customerId) {
    await db.socialVisitor.updateMany({
      where: { key: visitorKey(facebookId, '4100101'), customerId: null },
      data: { customerId, status: 'LINKED' },
    });
  }
  return { facebookId, instagramId, commentId, dmId, replyId, assets };
}
