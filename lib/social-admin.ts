import type { SocialHealth, SocialPlatform } from './social-contract';

export type SocialPurpose = 'MESSAGES' | 'COMMENTS' | 'REPLIES' | 'INVITES';
export type SocialCandidate = {
  id: string;
  name: string;
  platform: SocialPlatform;
  maskedId: string;
  page: string;
  tasks: string[];
};
export type SocialAccount = SocialHealth & {
  enabled: boolean;
  writeEnabled: boolean;
  version: number;
  external: string;
  page: string;
  app: string;
  principal: string;
  apiVersion: string;
  level: string;
  review: { time: string; published: boolean; reference: string } | null;
  restrictions: { action: string; reason: string; until: string | null }[];
  gaps: { from: string; to: string }[];
  permissions: string[];
  required: string[];
  tasks: string[];
  subscriptions: string[];
  checkedAt: string | null;
  callbackAt: string | null;
  expiresAt: string | null;
  eligible: boolean;
  permissionsByAction: { label: string; missing: string[]; evidence: string; restriction: string }[];
  members: { userId: string; canWrite: boolean; canReviewVisitors: boolean }[];
  checks: { label: string; state: string; time: string | null }[];
  issues: { id: string; kind: string; status: string; time: string; reason: string }[];
  cursors: { kind: 'DM' | 'COMMENT'; more: boolean; reason: string; time: string | null }[];
  unresolved: { id: string; kind: string; status: string; href: string; time: string; reason: string }[];
};
export type SocialAdminData = {
  accounts: SocialAccount[];
  members: { id: string; name: string }[];
  authorization: { id: string; expiresAt: string; assets: SocialCandidate[] } | null;
  missing: string[];
  canConnect: boolean;
  isolated: boolean;
  graph: boolean;
  send: boolean;
  apiVersion: string;
  callback: string;
};
export type SocialAdminResult = { message: string; loginUrl?: string };
export const socialPlatforms: Record<SocialPlatform, string> = { FACEBOOK: 'Facebook 主页', INSTAGRAM: 'Instagram 专业账号' };
export const socialPurposes: Record<SocialPurpose, string> = {
  MESSAGES: '私信',
  COMMENTS: '读取评论',
  REPLIES: '公开回复与评论管理',
  INVITES: '评论私下邀请',
};

export const accessLevels = { UNVERIFIED: '待核实', DEVELOPER: '开发者测试', STANDARD: '标准访问', ADVANCED: '高级访问' };
export const channelActions: Record<string, string> = {
  VERIFY: '核验资格',
  PUBLIC: '公开回复',
  INVITE: '私下邀请',
  DM: '私信',
  HIDE: '隐藏',
  UNHIDE: '恢复',
  LIKE: '点赞',
  PROBE: '核对权限',
  SUBSCRIBE: '订阅',
  POST_PREVIEW: '原帖预览',
  SYNC_DM: '私信历史',
  SYNC_COMMENT: '评论历史',
  RECONCILE: '回执核对',
};
