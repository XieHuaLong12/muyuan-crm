# 木远 CRM 智能工作助手 V1.3 合并开发影响分析

2026-12-25 · 编码前基线核查 · 影响级别 L3

## 1　交付目标与基线选择

目标是让销售在同一会话完成客户筛选、分析、编辑导图、分支选人、人工确认、任务与日志、导出和选择性撤销。管理员负责指定模型、预算和暂停。原客户、原任务和原有人工编辑流程继续可用。

| 核查对象 | 实际发现 | 建议处理 |
| --- | --- | --- |
| 远端 XieHuaLong12/muyuan-crm | 默认分支 main 为 ffba70e，对应 PR #96 | 保留为已合并基线 |
| [开放 PR #97](https://github.com/XieHuaLong12/muyuan-crm/pull/97) | codex/meta-attribution-p0-interfaces 为 de83bd54db4309cdd898353c9b640d2eed482111，含 main 全部提交并多出 3 个提交 | 新建本地 codex/ai-assistant-v13 工作树，保留广告对账与第 33 条迁移。依赖 PR #97 的改动需要在合入时明确 |
| 已有本地工作树 | 主目录 codex/sales-role-workspaces 为 59158b1，另有 meta-review-readiness 和 whatsapp-local-sync。存在未跟踪审计资料 | 保持原状，不复用旧环境文件 |
| 技术栈 | Node 22+、pnpm 11.27.0、Next 15、React 19、Prisma 6.19.0、MySQL；未发现适用的 AGENTS.md | 按锁文件安装，沿用现有组件、会话和鉴权 |
| V1.0 | 全分支历史检索未发现已提交的 V1.0 账本、按场景发布、OpenAI Responses 适配器和管理入口。实际有 DeepSeek 服务与独立翻译 | 在原服务上统一模型调用与配置。仅对受控业务增加工具计划，不在旧场景增加任意工具 |

## 2　对 BOS 的影响

- 销售和沟通继续依赖同一客户。销售范围由登录用户和未删除条件决定。客户转交后重新验证会话中的结果、节点、操作项、作品版本和下载权限。
- 复用 CRM 业务数据。私有工作日志不能替代跟进，私人报告不计入正式复盘。管理员仅可经确认保存本人今天的草稿。销售无法借工具绕过复盘权限。
- 经营和增长继续按询盘日期归属、按实际成交日期核算。带真实发送时间的 SENT 报价才计发送。Meta 点击到 WhatsApp 与 Facebook 表单分别核对。跨币种、缺花费、不可分摊时保留未知值。
- 工具只处理已授权数据。模型无权确认、发送、删除、合并客户、修改负责人或资金。对可能回传外部平台的状态变更，必须在预览中提示并保留原人工办理路径。

## 3　真实入口与复用点

基线检索见 [按路径和行号列出的调用点](AI_ASSISTANT_CALLERS.txt)。以下路径相对仓库根目录。

| 现有入口 | 依赖与变更边界 |
| --- | --- |
| app/api/[...path]/route.ts、app/api/bos/crm-stage、app/api/inbox/customer-tags | services/customer-service.ts、bos-crm-service.ts、customer-tag-service.ts 和 customer-list-service.ts。提取授权查询与事务内核，避免整表单默认值覆盖旧字段；查重结果必须先按权限过滤 |
| app/api/tasks、app/api/workflows/sync、app/api/workbench/review | task-service、workflow-service、action-center-service、daily-review-service。在同一事务内处理改动证明；任务按现有 taskScope、taskReminders 和冲突检测执行 |
| app/api/whatsapp、app/api/customer-intelligence、app/api/quick-replies、Webhook 与补扫 | 维持草稿、翻译缓存、人工覆盖、游标、消息幂等和规则降级。禁止从查看摘要触发原分析队列 |
| app/analytics、app/outreach、app/(command-center)、app/(bos)/products、app/(bos)/orders | identity-analytics-service、outreach-analytics-service、product-service、order-service、lib/metrics.ts。原 outreachDashboard 是团队视图，不直接把全量结果用于销售个人下钻 |
| components/bos/BOSShell.tsx、components/ideas/QuickCapture.tsx、components/customer-list.tsx、components/messages/ChatThread.tsx | 保留随手贴、N 快捷键、原消息框和客户选择，响应来源与客户及消息 ID 双绑定 |
| components/management.tsx、services/workspace-page.ts、lib/auth.ts、middleware.ts | 复用管理员页面守卫、请求鉴权、同源保护和业务作用域 |
| lib/quote-export.ts、lib/quote-pdf.ts、app/api/orders/export | 复用通用下载与渲染能力，保留报价专有分页。导图按全图边界导出，Office 保留可编辑结构 |

### 原 12 个场景及 4 个助手场景

| 场景 | 现有服务或新职责 | 保持的限制 |
| --- | --- | --- |
| translate_in | message-translation-service、sales-copilot-service | 译文缓存和独立翻译优先，保留原文 |
| translate_out | sales-copilot-service | 保留原文及人工编辑 |
| quick_reply_translate | quick-reply-service | 人工保存多语草稿 |
| reply_draft | whatsapp-ai-service | 客户权限、原消息引用、产品库与修正稿校验 |
| reply_polish | reply-polish-service | 保留多版本与原文 |
| customer_intelligence | customer-intelligence-service、deepseek-customer-service | 增量游标、人工覆盖、无新消息跳过 |
| demand_extract | demand-profile-service | 原话证据和已确认字段优先 |
| lead_grade | lead-grade-service | 人工等级优先、补扫限制 |
| outreach_match | outreach-ai-service | 规则未命中才判断话术 |
| outreach_quality | outreach-ai-service | 回复质量独立停用 |
| boss_brief | boss-brief-service | 规则回退和原简报去重 |
| ad_insight | identity-analytics-service | 广告只读，真实模型和分币种证据 |
| assistant_plan、assistant_analyze、assistant_canvas、assistant_report | 受限计划、聚合解释、作品局部操作、工作报告 | 默认停用。按场景发布后经过同一网关，按操作和步骤去重，不跨服务商自动重试 |

## 4　数据变化与保护

计划由 Prisma 生成增量迁移，先覆盖模型配置、预算周期、调用与审计，再覆盖私有会话与轮次、授权快照、操作预览与执行明细、标签创建证据、工作日志、作品与修订、节点任务和导出记录。独立归属、过期和版本索引必须与查询匹配。计费精度须覆盖亚美分固定向量。管理页面只显示脱敏配置和原币十进制字符串。

| 现有约束 | 检查原则 |
| --- | --- |
| Task.automationKey、Reminder(taskId,kind) | 保留唯一键和已删任务标记，验证重开与 409。按 Customer 行锁、Task、Reminder 顺序处理 |
| waMessageId、requestId、providerMessageId、WhatsAppMessage.content 映射 | 不改列名、映射或去重键，不从助手调用外发接口 |
| LeadSubmission.eventKey 和 (customerId, ordinal) | 保留重复留资事实，按客户 ID 去重 |
| MarketingMetric(campaignId,metricDate)、MediaAsset.storageKey | 不修改日汇总键和附件定位，不将私有导出放到公共目录 |
| Setting.system、WhatsAppIntegration.primary、TranslationSetting.meta | 沿用现有单例，不新增平行公司或登录体系 |
| Customer.deletedAt、Task.deletedAt | 读取、确认、撤销与导出再校验 |
| inquiryAt、dealDate、stage、source、purchaseType | 沿用 lib/constants.ts 和 lib/metrics.ts，不追加无字典依据的枚举 |

## 5　API 与确认协议

- /api/settings/ai 管理配置、连接测试、预算、明细、变更审计和人工对账。仅管理员可用。浏览器无法指定任意主机或密钥。
- /api/assistant 下的 threads、turns、results、previews、actions、work-logs、artifacts、exports、views 使用现有会话与 Zod；下载使用授权私有响应。其余保留 success、data 或 error、details 信封。
- 计划只允许澄清、查询、提案、创作和解释。用户文字不能充当执行凭证。行级差异、对象版本、操作者和有效期由服务端固定。修订后旧凭证失效，确认只接收版本、一次性凭证和幂等键。
- 组合修改事务失败则整体回滚，大批次按对象保留提交证据。提交后联动失败只能补联动。撤销需新预览及确认，只处理本次实际新增且未被重建的标签关联等可核实事项。不能删除共享标签、已经发生的跟进或后续任务。

## 6　界面与可访问性

登录后提供快捷窗、可调侧栏和 /assistant 工作台，统一会话、草稿、结果和作品。/settings/ai 仅供管理员。使用 components/ui/bos.tsx、既有 .bos 颜色与间距、Lucide 和可见焦点。移动端一次显示对话、画布或操作中的一栏。登录、打印和导出不加载悬浮入口。原消息草稿非空或消息来源变化时拒绝回填。

## 7　实施、验收与回退

1. 先用独立 MySQL 8.4 测试原分支。项目 build 和 start 都会执行 production-init.mjs，只有通过主机、端口、专用账号和 _test 库名检查后才运行。旧 CI 写死 13 → 32 → 33 条迁移，新增迁移需调整升级演练。
2. 补齐 V1.0 并测试 12 个原场景和预算。再贯通客户查询、预览、确认与逆操作，扩展所有工具、画布和文件输出。
3. 按验收包固定时钟对照 S1、S2、A1。S1 应看到 6 位澳大利亚表单客户，5 位批发商，4 位未发报价；运费分支 2 位，实际新增标签关联 1 条、任务 2 条。撤销后两项任务和原有标签仍在。这些是验收期望，尚待产品运行验证。
4. 检查迁移、原测试、48 项矩阵、lint、严格类型、构建、桌面与手机交互及文件内部结构。供应商只允许合成传输，禁止真实扣费、外发和生产部署。
5. 写入、助手、画布和推理暂停开关分离。回退前先冻结新写入，核对在途业务与账务，停助手并回退代码，保留新增表和所有证据。旧 DeepSeek 路径没有新预算保护，回退时需同步隔离旧凭证。

## 附录一　24 项业务工具的现有依赖及验收边界

下表记录接入依据，状态为编码前评估。「查」只能读取，「草稿」只可生成私人内容，「提案」需要服务器预览和人工点击。所有路径均以当前登录态为准。

| 编号 | 工具 | 范围 | 复用点与必须补齐的内容 | 对应检查 |
| --- | --- | --- | --- | --- |
| 01 | search_customers | 查 | customer-list-service 的 listWhere 目前是私有函数，需复用筛选，加入身份、报价、标签与表单证据，完整集合排序后分页 | B07、B10 |
| 02 | get_customer_detail | 查 | customer-service.accessible 先授权，customerPreview 按需投影，过滤删除记录及未授权字段 | B08 |
| 03 | update_customer | 提案 | saveCustomer 是完整表单入口，改用受限差异和 expectedUpdatedAt。数量和追加备注不能重置报价或来源 | B13、B16 |
| 04 | add_customer_tags | 提案 | tagCustomer 目前使用 skipDuplicates，撤销另需本次创建证明及关联存续证据 | B17–B19 |
| 05 | update_customer_stage | 提案 | bos-crm-service.moveCustomerStage、setQualification。直接成交、跳过原因或将触发未授权反馈均拒绝 | B14 |
| 06 | find_duplicate_customers | 查 | customer-service.duplicates 内部查全库，必须再次过滤候选和总数，不能执行合并 | B07、B08 |
| 07 | get_chat_history | 查 | 按授权 WhatsAppMessage 只读投影，区分方向、发送状态、时间和渠道，不标已读 | B06、B09 |
| 08 | generate_reply | 草稿 | generateWhatsAppReply、draftProblems 和产品库。保留 basedOnMessageId，原聊天框有内容时拒绝覆盖 | A12、B06、B09 |
| 09 | summarize_conversation | 草稿 | finalIntelligence 合并人工覆盖，不能调用带游标写回的 analyzeIncrementalCustomer 充当只读摘要 | A13、B06 |
| 10 | add_followup | 提案 | addFollowUp 包含首联和工作流联动，需验证实际时间、提醒安排及旧版本 | B20、B29 |
| 11 | get_followup_history | 查 | FollowUp、WhatsAppMessage 和 Task 区分事实与计划，分别授权 | B08、B20 |
| 12 | find_overdue_customers | 查 | staleQuotes、overdueTasks 和待首联队列分别统计，明确时间范围 | B10、B11 |
| 13 | create_task | 提案 | createTask、taskScope、taskReminders。个人分配与客户归属分别验证，节点唯一关联 | B17、B20、B25 |
| 14 | update_task | 提案 | updateTask 的字段限制、乐观锁及提醒刷新，禁止完成自动任务或间接改业务 | B21 |
| 15 | list_tasks | 查 | listTasks、taskInsight 和 taskScope，补充日期与本人范围下钻 | B08、B25 |
| 16 | analyze_leads | 查 | inquiryIn、isQualified、finalIntelligence。按快照 ID 去重，明确分母与上期 | B10、B11 |
| 17 | analyze_ads | 查 | identity-analytics-service.adsAnalytics。按授权取原币、归因依据和同步时间；无法分摊时留空 | B12 |
| 18 | analyze_sales_funnel | 查 | lib/metrics.ts、客户阶段历史、已发送报价和成交。历史到达与当前阶段分开 | B11 |
| 19 | analyze_outreach | 查 | outreach-analytics-service 的 tally、touchWhere 与原分组，补上用户范围。未满观察窗且无回复的不进入分母 | B11 |
| 20 | search_products | 查 | productList、productDetail、productMoq、resolveQuotePrice。白名单输出，销售不见成本 | B08、B09 |
| 21 | get_order_status | 查 | orderList、orderDetail。只读节点、款项状态与交期，不开放财务变更 | B08 |
| 22 | add_work_log | 提案 | 新增私人日志与版本，保留真实接触、内部记录、任务三种独立语义 | B20、B22 |
| 23 | generate_daily_report | 草稿 | 私有作品汇总实际业务。saveReview 可能改已提交内容，须增加受限草稿入口 | B22、B27 |
| 24 | generate_weekly_report | 草稿 | periodRange 按公司时区和周次，基于实际记录生成可编辑作品，不写工作日历 | B22、B27 |

## 附录二　原项目回归结果

[本地运行证据](AI_BASELINE.txt)记录原项目 291 项测试，全数通过，无跳过。空库迁移 33 条，构建时再次检查无待执行迁移。Prisma 校验、客户端生成、ESLint、严格 TypeScript 和 Next 生产构建均通过。此次使用仓库原有合成种子，非任务包的 48 项验收。尚无本轮新功能结果，未访问生产环境。
