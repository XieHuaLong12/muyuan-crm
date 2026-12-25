import { z } from 'zod';

export const providers = ['openai','deepseek'] as const;
export type Provider = typeof providers[number];
export const models = {
  'gpt-6-luna': {provider:'openai', efforts:['none','low','medium','high','xhigh','max']},
  'gpt-6.2-sol': {provider:'openai', efforts:['low','medium','high','xhigh','max']},
  'gpt-6.3-astra': {provider:'openai', efforts:['low','medium','high','xhigh','max']},
  'deepseek-flash': {provider:'deepseek', efforts:['none','low','high','max']},
  'deepseek-v4-pro': {provider:'deepseek', efforts:['none','low','high','max']},
} as const;
export type Model = keyof typeof models;
export const modelIds = Object.keys(models) as [Model,...Model[]];
export const sceneInfo = {
  translate_in:['入站翻译','消息中心 · 自动或手动，仅 AI 备用步骤',20000],
  translate_out:['译成客户语言','消息中心 · 手动',20000],
  quick_reply_translate:['常用回复翻译','话术管理 · 手动',30000],
  reply_draft:['智能回复','消息中心 · 手动，含产品目录和修正稿',45000],
  reply_polish:['优化话术','消息中心 · 手动',40000],
  customer_intelligence:['客户智能分析','客户详情与消息中心 · 手动或后台增量',45000],
  demand_extract:['客户需求提取','消息中心 · 按需提取原话',40000],
  lead_grade:['线索评级','表单导入与补扫 · 后台',12000],
  outreach_match:['触达话术识别','触达记录 · 后台匹配',30000],
  outreach_quality:['客户回复判定','触达记录 · 后台判断质量',30000],
  boss_brief:['经营简报','驾驶舱 · 后台汇总',30000],
  ad_insight:['广告洞察','广告报表 · 管理员',45000],
  assistant_plan:['助手规划','智能助手 · 用户指令',45000],
  assistant_analyze:['助手分析','智能助手 · 聚合证据',45000],
  assistant_canvas:['画布创作','智能助手 · 局部编辑',45000],
  assistant_report:['助手报告','智能助手 · 工作记录与指标',45000],
} as const;
export type SceneId=keyof typeof sceneInfo;
export const sceneIds=Object.keys(sceneInfo) as [SceneId,...SceneId[]];
export const routeSchema=z.object({
  scene:z.enum(sceneIds),enabled:z.boolean(),provider:z.enum(providers),
  model:z.enum(modelIds),effort:z.enum(['none','low','medium','high','xhigh','max']),
  maxOutputTokens:z.number().int().min(64).max(8192),timeoutMs:z.number().int().min(1000).max(45000)
}).strict().superRefine((r,ctx)=>{
  const m=models[r.model];
  if(m.provider!==r.provider || !(m.efforts as readonly string[]).includes(r.effort))
    ctx.addIssue({code:'custom',message:sceneInfo[r.scene][0]+'的模型或推理强度不受支持'});
  if(r.timeoutMs>sceneInfo[r.scene][2])
    ctx.addIssue({code:'custom',message:sceneInfo[r.scene][0]+'超出场景超时上限'});
});
export type AiRoute=z.infer<typeof routeSchema>;
export type SceneStates=Record<SceneId,boolean>;
export const testScene='connection_test';
export const sceneName=(key:string)=>sceneInfo[key as SceneId]?.[0]??'连接测试';
