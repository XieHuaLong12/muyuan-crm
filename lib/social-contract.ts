/** Browser-safe projections only. External participant IDs, tokens, messages from other customers and raw callbacks never travel here. */
export type SocialPlatform = 'FACEBOOK' | 'INSTAGRAM';
export type SocialKind = 'DM' | 'COMMENT';
export type SocialAudience = 'PUBLIC' | 'INVITE' | 'DM';
export type SocialCategory = 'INQUIRY' | 'COMPLAINT' | 'SPAM' | 'OTHER' | 'UNSORTED';
export type SocialState = 'ACTIVE' | 'READ_ONLY' | 'REAUTH' | 'INTERRUPTED' | 'LIMITED' | 'REVOKED' | 'PENDING';
export type SocialHealth = {
  id: string;
  name: string;
  brand: string;
  platform: SocialPlatform;
  state: SocialState;
  reason: string;
  gapSince: string | null;
  lastSyncAt: string | null;
};
export type SocialStatus = 'PENDING' | 'UNREAD' | 'VISITOR' | 'DONE' | 'IGNORED';
export type SocialThreadRow = {
  id: string;
  kind: SocialKind;
  assetId: string;
  assetName: string;
  brand: string;
  platform: SocialPlatform;
  assetState: SocialState;
  visitorId: string;
  name: string;
  customerId: string | null;
  postId: string | null;
  postTitle: string | null;
  postCount?: number;
  pendingCount?: number;
  category: SocialCategory;
  version: number;
  authVersion: number;
  preview: string;
  unread: boolean;
  pendingSince: string | null;
  lastAt: string;
  expiresAt: string | null;
  ignored: boolean;
  visitorStatus: string;
  threadIgnored: boolean;
  invited: boolean;
  adId: string | null;
  href: string;
};
export type SocialList = {
  assets: SocialHealth[];
  items: SocialThreadRow[];
  nextCursor: string | null;
  counts: {
    total: number;
    dm: number;
    comments: number;
    pendingDm: number;
    pendingComments: number;
    visitors: number;
    customers: number;
    unread: number;
  };
};
export type SocialMessage = {
  id: string;
  version: number;
  text: string;
  direction: 'INBOUND' | 'OUTBOUND';
  sentAt: string;
  status: string;
  deleted: boolean;
  reference: string | null;
  source?: string | null;
  adId?: string | null;
  adName?: string | null;
  media: { kind: string; available: boolean; reason: string; url: string | null } | null;
};
export type SocialActionKind =
  SocialAudience | 'VERIFY' | 'READ' | 'SKIP' | 'RESTORE' | 'CATEGORIZE' | 'HIDE' | 'UNHIDE' | 'LIKE';
export type SocialActionInput = {
  threadId: string;
  version: number;
  authVersion: number;
  requestId: string;
  kind: SocialActionKind;
  text?: string;
  reason?: string;
  category?: SocialCategory;
  confirmed?: boolean;
  sendKind?: 'manual' | 'quick' | 'draft';
};
export type SocialActionResult = {
  id: string;
  kind: SocialActionKind;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'UNKNOWN' | 'DONE';
  reason: string;
};
export type SocialCapability = { allowed: boolean; reason: string; expiresAt: string | null };
export type SocialReference = { id: string; name: string; text: string; href: string; sentAt: string | null; pending: boolean };
export type SocialCommentGroup = 'REPLIES' | 'OTHER';
export type SocialCommentPage = {
  items: SocialReference[];
  nextCursor: string | null;
  count: number;
  version: number;
  authVersion: number;
};
export type SocialPostPreview = {
  kind: string;
  title: string;
  text: string;
  url: string | null;
  publishedAt: string | null;
  image: string | null;
  reason: string;
  changed: boolean;
};
export type SocialThread = SocialThreadRow & {
  messages: SocialMessage[];
  nextCursor: string | null;
  capabilities: Record<SocialActionKind, SocialCapability>;
  post: {
    externalId: string;
    kind: string;
    title: string;
    text: string;
    url: string | null;
    publishedAt: string | null;
    deleted: boolean;
    adCandidates: string[];
  } | null;
  commentId: string | null;
  contextVersion: string;
  handledAt: string | null;
  currentComment: SocialReference | null;
  hasParent: boolean;
  postPreviewAllowed: boolean;
  replyCount: number;
  repliesNextCursor: string | null;
  otherCount: number;
  parent: SocialReference | null;
  replies: SocialReference[];
  related: SocialReference | null;
  actions: (SocialActionResult & { at: string; text: string | null })[];
  source: string;
  gapSince: string | null;
  hidden: boolean;
  canIdentify: boolean;
  inquiryId: string | null;
};
export type SocialIdentityInput = {
  threadId: string;
  version: number;
  authVersion: number;
  kind: 'LINK' | 'CREATE' | 'UNLINK' | 'IGNORE' | 'RESTORE' | 'DEFER' | 'INQUIRY';
  customerId?: string;
  messageId?: string;
  name?: string;
  phone?: string;
  inquiry?: boolean;
  inquiryId?: string;
  reason?: string;
  /** Omit to request the preview. Send the returned proof to confirm precisely that preview. */
  proof?: string;
};
export type SocialIdentityResult = {
  proof: string;
  confirmed: boolean;
  customerId: string | null;
  name: string;
  threads: number;
  from: string;
  to: string;
  message: string;
};
export const socialCategories: Record<SocialCategory, string> = {
  INQUIRY: '询价',
  COMPLAINT: '投诉',
  SPAM: '疑似垃圾',
  OTHER: '无关',
  UNSORTED: '未分类',
};
export const socialStates: Record<SocialState, string> = {
  ACTIVE: '已启用',
  READ_ONLY: '只读',
  REAUTH: '需重新授权',
  INTERRUPTED: '订阅中断',
  LIMITED: '部分受限',
  REVOKED: '已撤权',
  PENDING: '待核验',
};
