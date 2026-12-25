export const READ_TOOLS = {
 search_customers:'找客户', get_customer_detail:'客户详情', find_duplicate_customers:'查找重复客户',
 get_chat_history:'聊天记录', generate_reply:'回复草稿', summarize_conversation:'会话摘要',
 get_followup_history:'跟进记录', find_overdue_customers:'逾期客户', list_tasks:'查看任务',
 analyze_leads:'分析客资', analyze_ads:'广告效果', analyze_sales_funnel:'销售漏斗', analyze_outreach:'话术效果',
 search_products:'查产品', get_order_status:'订单进度', generate_daily_report:'生成日报', generate_weekly_report:'生成周报',
 analyze_objections:'客户异议', create_canvas:'新建画布'
} as const;
export const WRITE_TOOLS = {
 update_customer:'修改资料', add_customer_tags:'添加标签', update_customer_stage:'修改阶段', add_followup:'记录跟进',
 create_task:'创建任务', update_task:'修改任务', add_work_log:'记录工作', save_review_draft:'保存复盘草稿'
} as const;
export const OBJECTIONS:Record<string,string> = {
 PRICE_TOO_HIGH:'价格过高',MOQ_TOO_HIGH:'起订量过高',SHIPPING_TOO_HIGH:'运费过高',NO_REPLY:'未回复',
 JUST_INQUIRY:'仅询价',DROPSHIPPING:'一件代发',DELIVERY_TIME:'交期',PRODUCT_NOT_SUITABLE:'产品不合适',
 COMPETITOR:'竞品',NO_PURCHASE_PLAN:'无采购计划',INVALID_LEAD:'无效线索',OTHER:'其他',UNKNOWN:'待核实'
};
export type SnapshotRow = {
 id:string; name:string; city:string; country:string; source:string; purchaseType:string; stage:string; product:string;
 inquiryAt:string; qualified:boolean; sentQuote:boolean; highIntent:boolean; replied:boolean; won:boolean;
 evidence?:string; objections:string[]; owner:string; tags:string[]; forms:number;
};
export type SnapshotPage = {id:string; asOf:string; timezone:string; rows:SnapshotRow[]; total:number; page:number; pages:number; range:string; filters:string; scope:string};
export type AssistantLink={label:string;detail?:string;href?:string;customerId?:string;taskId?:string};
export type AssistantCard = {
 type:'answer'|'result'|'draft'|'preview'|'artifact'|'error'|'list'|'metrics';
 title:string; text?:string; source?:string; id?:string; customerId?:string; basedOnMessageId?:string|null;
 items?:AssistantLink[]; metrics?:{label:string;value:string;filter?:string}[];
};
export type AssistantTurnView={id:string;clientTurnId?:string;status:string;progress:string;question:string;cards:AssistantCard[];createdAt:string};
export type AssistantContext = {
 ids?:string[]; customerId?:string; messageId?:string; orderId?:string; productId?:string; quoteId?:string;
 taskId?:string; filters?:Record<string,string>; page?:string; selectedText?:string;
};
export type ThreadSummary={id:string;title:string;lastActiveAt:string};
export type CanvasPlan={artifactId:string;nodeId:string;revision:number;customerIds:string[];title:string;kind:'task'|'tag'|'inspect';sourceId:string|null};
