import { z } from 'zod';
import { followTypes, purchases, stages } from './constants';
import { TAG_NAME_MAX } from './customer-tags';

export const actionLabels = {
  update_customer: '修改客户资料', add_customer_tags: '添加标签', update_customer_stage: '调整阶段',
  add_followup: '登记真实跟进', create_task: '创建任务', update_task: '修改手工任务',
  add_work_log: '工作日志', save_review_draft: '保存今日复盘草稿',
} as const;
export const statusLabels: Record<string, string> = {
  PREVIEW: '等待确认', RUNNING: '执行中', SUCCEEDED: '已完成', PARTIAL: '部分完成', FAILED: '未完成',
  CONFLICT: '记录已变动', CANCELLED: '已取消', EXPIRED: '已过期', SKIPPED: '保持不变', READY: '待执行',
};
export const fieldLabels: Record<string, string> = {
  purchaseType: '采购身份', quantity: '采购数量', purchaseTimeline: '采购时间', productInterest: '产品偏好',
  productModel: '型号', language: '语言', country: '国家', city: '城市', notes: '备注', appendNotes: '追加备注',
  stage: '客户阶段', reason: '原因', type: '方式', content: '内容', followUpAt: '实际跟进', nextFollowUpAt: '下次跟进',
  tagName: '标签', title: '任务标题', dueDate: '截止', reminderMinutes: '提前分钟', remindAt: '提醒',
  priority: '优先级', status: '状态', category: '类型', occurredAt: '发生时间', assignee: '执行人',
  wins: '做得好的', problems: '遇到的问题', improvement: '明日改进', archived: '归档', date: '日期',
};
export const priorityLabels = { HIGH: '高', MEDIUM: '中', LOW: '低' };
export const taskLabels = { TODO: '待办', DOING: '进行中', DONE: '完成' };
const choice = <K extends string>(o: Record<K, unknown>) => z.enum(Object.keys(o) as [K, ...K[]]);
const txt = (max: number) => z.string().trim().min(1, '请填写完整内容').max(max, '内容过长，请缩短后重试');
const stamp = z.string().trim().max(40).datetime({offset:true,message:'请填写带时区的日期时间'});
export const actionId = txt(191);
const ids = z.array(actionId).min(1,'未选中记录').max(100,'每次最多处理 100 条，请分批确认');
const fields = z.object({
  quantity: z.number().int().min(0).max(2147483647).optional(), purchaseType: choice(purchases).optional(),
  purchaseTimeline: txt(191).optional(), productInterest: txt(191).optional(), productModel: txt(191).optional(),
  language: txt(100).optional(), country: txt(100).optional(), city: txt(100).optional(), appendNotes: txt(6000).optional(),
}).strict().refine(v => Object.keys(v).length > 0,'请选择要修改的字段');
const taskFields = {
  title: txt(180), dueDate: stamp, reminderMinutes: z.number().int().min(0).max(10080).optional(),
  priority: choice(priorityLabels).optional(),
};
export const actionSchema = z.discriminatedUnion('tool', [
  z.object({tool:z.literal('update_customer'),fields}).strict(),
  z.object({tool:z.literal('add_customer_tags'),tagName:txt(TAG_NAME_MAX)}).strict(),
  z.object({tool:z.literal('update_customer_stage'),stage:choice(stages),reason:txt(190).optional()}).strict(),
  z.object({tool:z.literal('add_followup'),type:choice(followTypes),content:txt(6000),followUpAt:stamp,nextFollowUpAt:stamp.optional()}).strict(),
  z.object({tool:z.literal('create_task'),...taskFields,personal:z.boolean().optional()}).strict(),
  z.object({tool:z.literal('update_task'),...taskFields,title:taskFields.title.optional(),dueDate:stamp.optional(),
    taskIds:ids,status:choice(taskLabels).optional()}).strict(),
  z.object({tool:z.literal('add_work_log'),content:txt(6000),occurredAt:stamp.optional(),category:txt(40).optional(),logId:actionId.optional()}).strict(),
  z.object({tool:z.literal('save_review_draft'),wins:txt(1000).optional(),problems:txt(1000).optional(),improvement:txt(200).optional()}).strict(),
]);
export type ActionInput = z.infer<typeof actionSchema>;
export const requestSchema = z.object({
  threadId:actionId, turnId:actionId.optional(), selectionRef:actionId.optional(), customerIds:ids.optional(),
  artifactId:actionId.optional(),nodeId:actionId.optional(),revision:z.number().int().positive().optional(),
  actions:z.array(actionSchema).min(1,'请至少保留一项操作').max(8),
}).strict().superRefine((v,ctx) => {
  if (new Set(v.actions.map(a=>a.tool)).size !== v.actions.length)
    ctx.addIssue({code:'custom',message:'同类操作请分批预览'});
  if ((v.nodeId || v.artifactId || v.revision) && !(v.nodeId && v.artifactId && v.revision))
    ctx.addIssue({code:'custom',message:'请重新选择画布节点'});
});
export type ActionRequest = z.infer<typeof requestSchema>;
export type Values = Record<string,string|number|boolean|null>;
export type RowView = {
  id:string; tool:ActionInput['tool']; status:string; label:string; before:Values; after:Values; note:string;
  error:string|null; customerId:string|null; taskId:string|null; reversible:boolean; syncPending:boolean;
};
export type ActionView = {
  id:string; threadId:string; version:number; token?:string; status:string; createdAt:string; expiresAt:string;
  timezone:string; actor:string; inverseOf:string|null; rows:RowView[]; input?:ActionRequest;
};
