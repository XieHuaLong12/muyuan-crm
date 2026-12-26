/** 客户端与费用服务共同使用的选项。金额透传十进制字符串，避免浏览器浮点计算。 */
export const expenseCategories = ['投流', '素材拍摄', '样品', '快递', 'AI/API', '软件订阅', '服务器', '手续费', '广告服务费', '其他'] as const;
export const expenseKinds = {
  EXPENSE: '业务费用', ESTIMATE: '投流暂估', TOPUP: '资金充值', REFUND: '费用退款', REVERSAL: '冲销', MEDIA: '平台投流',
} as const;
export const expenseStatuses = {
  CONFIRMED: '已确认', PENDING: '待核对', MATCHED: '已核销', ARCHIVED: '已归档', REVERSED: '已冲销', VERIFIED: '已核实',
} as const;
export const expenseActions = {
  CREATE: '新建', UPDATE: '修改', ARCHIVE: '归档', RESTORE: '恢复', REVERSE: '冲销', REFUND: '退款',
  MATCH: '核销', UNMATCH: '撤销核销', RECEIPT: '添加凭证', CONFIRM_PLAN: '确认固定费用',
} as const;
export const expenseCurrencies = ['CNY', 'USD', 'EUR', 'AUD', 'GBP', 'CAD', 'NZD', 'AED', 'HKD', 'SGD', 'JPY'];
export const expenseReceiptSize = 4 * 1024 * 1024;
export const expensePageSize = 30;
export const expenseLabel = (values: Record<string, string>, key: string) => values[key] ?? key;
export const expenseMoney = (value: string | null) => value === null ? '—' : value.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
