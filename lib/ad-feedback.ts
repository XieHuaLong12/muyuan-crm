export const feedbackStates = ['FAILED', 'NOT_CONNECTED', 'PENDING', 'PROCESSING', 'SENT', 'STALE', 'BUSINESS_CANCELLED'] as const;
export const feedbackEvents = ['Lead', 'Contacted', 'LeadQualified', 'HighIntentLead', 'QuoteSent', 'Purchase'] as const;

const labels = new Map<string, string>([
  ['FAILED', '失败'], ['NOT_CONNECTED', '未连接'], ['PENDING', '待发送'], ['PROCESSING', '投递中'],
  ['SENT', '平台已接收'], ['STALE', '超出时间范围'], ['BUSINESS_CANCELLED', '业务已取消'], ['MISSING', '未生成'],
  ['Lead', '留资'], ['Contacted', '已联系'], ['LeadQualified', '有效客户'], ['HighIntentLead', '高意向'], ['OTHER', '其他'],
  ['QuoteSent', '已报价'], ['Purchase', '成交'],
]);
export const feedbackLabel = (key: string) => labels.get(key) ?? key;
