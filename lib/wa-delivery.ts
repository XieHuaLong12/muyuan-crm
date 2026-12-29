/** A pending receipt never starts a service window or proves a successful contact. */
export const receiptDelayMs = 15 * 60 * 1000;
export type DeliveryDiagnostic = {
  status: string; label: string; submittedAt: string; sentAt: string | null; deliveredAt: string | null;
  readAt: string | null; failedAt: string | null; lastReceiptAt: string | null; overdue: boolean;
  providerMessageId: string | null; waMessageId: string | null; failureCode: string | null;
  failureReason: string | null; advice: string | null;
};
const labels: Record<string,string> = {
  PENDING:'提交中', UNKNOWN:'提交结果未知', ENQUEUED:'已受理，等待回执', SENT:'已发送',
  DELIVERED:'已送达', READ:'已读', FAILED:'发送失败',
};
const checkTemplate='核对模板状态、语言、参数的数量和顺序。';
const checkConsent='确认客户已同意接收 WhatsApp 消息后再联系。';
const errors: Record<string,[string,string]> = {
  LOCAL_CHANGED:['提交前客户资料、发件身份或联系许可发生变化，未向平台提交。','刷新会话后核实客户资料及业务号权限。'],
  '1001':['应用与发件人配置不匹配', '请管理员核对应用名称和业务号。'],
  '1002':['该号码未注册 WhatsApp','核实国家码和客户提供的 WhatsApp 号码。'],
  '1003':['Gupshup 钱包余额不足','请管理员核对钱包余额。'],
  '1004':['模板发送已禁用',checkTemplate],
  '1005':['消息与模板不匹配',checkTemplate],
  '1006':['缺少模板消息订阅许可',checkConsent],
  '1007':['订阅许可和模板匹配检查未通过',checkConsent],
  '1008':['客户未订阅且当前无有效窗口',checkConsent],
  '1009':['缺少必填参数',checkTemplate],
  '1010':['媒体链接无效','检查媒体链接能否由平台访问。'],
  '1011':['媒体大小不符合要求','检查附件格式与大小。'],
  '1012':['客户已退订','停止主动联系。'],
  '4001':['Gupshup 接口限流','暂停发送，请管理员核对通道限额。'],
  '4002':['WhatsApp 返回异常','请管理员凭平台消息编号核查投递记录。'],
  '4003':['发送内容与已审批模板不匹配',checkTemplate],
  '4004':['此消息仅支持 Meta Cloud API','核对业务号和消息类型。'],
  '4005':['模板已暂停',checkTemplate],
  '131026':['WhatsApp 无法投递此消息','核实接收号码及 WhatsApp 可用性。此代码无法确定单一原因。'],
  '131047':['客户服务窗口已关闭','在取得联系许可后选择获批模板。'],
  '131049':['Meta 限制了这次营销消息的投递','请勿立即重复发送，核对营销联系频率。'],
  '131031':['WhatsApp 商业账号已锁定','请管理员检查商业账号状态。'],
  '131042':['业务账号付款资格异常','请管理员检查 WhatsApp 账单与付款方式。'],
  '132000':['模板参数数量不符',checkTemplate],
  '132001':['找不到对应语言的已批准模板',checkTemplate],
  '132012':['模板参数格式不符',checkTemplate],
  '132015':['模板已暂停',checkTemplate],
  '132016':['模板已禁用',checkTemplate],
};
export type DeliveryMessage = {
  id:string; source:string; providerAccountId:string|null; providerMessageId:string|null; waMessageId:string|null;
  status:string; sentAt:Date; failedAt:Date|null; deliveredAt:Date|null; readAt:Date|null;
};
export type ReceiptFact = {
  receiptKey:string; provider:string; accountId:string; messageId:string; gsId:string|null; status:string;
  failureCode:string|null; occurredAt:Date|null; createdAt:Date; appliedAt:Date|null;
};
export type FailureFact = {failureCode:string|null;failureReason:string|null};

/** A provider id takes precedence over a secondary platform id. Never match by phone/time. */
export function matchesReceipt(m:DeliveryMessage, r:Pick<ReceiptFact,'provider'|'accountId'|'messageId'|'gsId'>){
  if(r.provider!==m.source||!m.providerAccountId||r.accountId!==m.providerAccountId)return false;
  if(r.provider==='gupshup' && r.gsId && m.providerMessageId && r.gsId!==r.messageId)
    return r.gsId===m.providerMessageId && (!m.waMessageId || m.waMessageId===m.providerMessageId || r.messageId===m.waMessageId);
  return !!r.messageId && (r.messageId===m.providerMessageId||r.messageId===m.waMessageId);
}

export function describeDelivery(m:DeliveryMessage, receipts:ReceiptFact[], detail?:FailureFact, now=Date.now()):DeliveryDiagnostic{
  const rows=receipts.filter(r=>matchesReceipt(m,r)).sort((a,b)=>+b.createdAt-+a.createdAt);
  const status=m.status.toUpperCase(), failed=status==='FAILED';
  const overdue=['ENQUEUED','PENDING','UNKNOWN'].includes(status)&&now-m.sentAt.getTime()>=receiptDelayMs;
  const actual=(kind:string)=>rows.find(r=>r.status===kind&&r.occurredAt&&r.appliedAt)?.occurredAt?.toISOString()??null;
  const failureCode=failed?(rows.find(r=>r.status==='FAILED'&&r.failureCode)?.failureCode||detail?.failureCode||null):null;
  const known=failureCode&&Object.hasOwn(errors,failureCode)?errors[failureCode]:null;
  const failureReason=failed?[known?.[0],detail?.failureReason].filter(Boolean).join(' · ')||'未记录具体错误原因':null;
  const advice=failed?known?.[1]||'请管理员用消息编号核对平台回执，避免重复发送。'
    :overdue||status==='UNKNOWN'?'尚未确认发送结果。请先核对回执，避免重复发送。':null;
  return {status,label:overdue?'回执超时，结果待核对':Object.hasOwn(labels,status)?labels[status]:'状态待核对',
    submittedAt:m.sentAt.toISOString(),sentAt:['SENT','DELIVERED','READ','FAILED'].includes(status)?actual('SENT'):null,
    deliveredAt:['DELIVERED','READ'].includes(status)?actual('DELIVERED')??(status==='DELIVERED'?m.deliveredAt?.toISOString()??null:null):null,
    readAt:status==='READ'?actual('READ')??m.readAt?.toISOString()??null:null,
    failedAt:failed?(actual('FAILED')??m.failedAt?.toISOString()??null):null,
    lastReceiptAt:rows[0]?.createdAt.toISOString()??null,overdue,providerMessageId:m.providerMessageId,
    waMessageId:m.source==='gupshup'&&m.waMessageId===m.providerMessageId?null:m.waMessageId,
    failureCode,failureReason,advice};
}
