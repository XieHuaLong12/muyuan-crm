export const intakeGroups = {
  all: '全部',
  created: '自动建档',
  linked: '已关联',
  pending: '待确认',
  duplicate: '重复事件',
  failed: '失败',
  ignored: '已忽略',
} as const;
export type IntakeGroup = keyof typeof intakeGroups;
export const intakeChannels = {
  all: '全部渠道',
  form: 'Meta 表单',
  wa: 'WhatsApp',
  csv: '批量导入',
  manual: '人工渠道',
  review: '身份核对',
} as const;
export type IntakeChannel = keyof typeof intakeChannels;
export const feedbackStates = {
  PENDING: '待处理',
  PROCESSING: '处理中',
  SENT: '平台已接受',
  FAILED: '失败',
  NOT_CONNECTED: '不可用',
  BUSINESS_CANCELLED: '业务已取消',
  STALE: '超出回传窗口',
} as const;
export const feedbackTypes: Record<string, string> = {
  Lead: '线索',
  LeadQualified: '有效线索',
  Contacted: '已联系',
  QuoteSent: '登记报价',
  Purchase: '成交',
};
