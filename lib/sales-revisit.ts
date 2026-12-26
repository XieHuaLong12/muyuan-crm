export const revisitGroups = {
  quote: { name: '报价后沉默', action: '确认客户是否收到报价，询问规格与运费疑问。' },
  sample: { name: '样品后未反馈', action: '确认样品签收情况，询问测试结果。' },
  stock: { name: '等待补货', action: '核对现有库存和下一轮采购日期。' },
  repeat: { name: '老客复购', action: '回顾上次采购型号，确认是否有新一轮采购计划。' },
} as const;
export type RevisitKey = keyof typeof revisitGroups;
export type RevisitItem = { group: RevisitKey; basis: string; at: string; lastPromise: string; action: string };
export const REPEAT_DAYS = 90;
