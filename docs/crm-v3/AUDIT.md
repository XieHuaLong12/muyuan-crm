# 木远 CRM V3.0 开发前审计

## 范围与基线

目标是把首联、待回复、计划及询盘归因拆开核验。GitHub 主分支、远端 HEAD 与工作树初始 HEAD 同为 ec990c183a6e763b1981d956903e4e24894350df，codex/crm-v3 初始干净；原 sales-role-workspaces 与另外四棵工作树均未修改。没有 AGENTS.md。依据 PROJECT_RULES、README 当前 MySQL 章节、CI、docs 中身份链、消息中心、归因、指标、BOS 和死锁说明核对调用方。旧 SQLite 说明已过时。授权直接连续开发，按本次 V3 原型覆盖旧样式约定。

## BOS 影响

L3。保留管理员经营、销售首页、新旧客 2026-10-01 分界、账号授权及软删除、订单成交时间、首次与末次快照。消息时效与既有分配 SLA 分开。隔离工作树无真实环境文件，生产配置、迁移状态、Webhook 样本与真机推送无法验证。测试阻止对外连接，未配置第三方账户。

## 模块与差距

下表的短名如 inbox.inboxThread 指 services/inbox-service.ts 对应符号。完整调用清单在交付物 callers.txt。

|编号|功能|基线|对应代码|风险或复用方向|
|---|---|---|---|---|
|CRM-001|统一管理|部分实现|contact-identity.resolveContact / whatsapp-webhook.storeMessage|多条接入链，普通陌生号可能建档|
|CRM-002|联系状态|部分实现|whatsapp-message.recordAcceptedOutbound|ENQUEUED 立即首联|
|CRM-003|跟进管理|部分实现|task.createTask / workflow.syncCustomerWorkflow|任务与单日期并存，记录能误消回复|
|CRM-004|每日任务|部分实现|bos-sales.todayWorkCounts / inbox.inboxConversations|缺独立轮次与计划工作视图|
|CRM-005|来源追溯|部分实现|ctwa-attribution.recordCtwaAttribution|未验证的 referral 可记触点|
|CRM-006|质量分析|已实现|order-attribution.freezeOrderAttribution / identity-analytics.adsAnalytics|保留原币与锁定快照，下钻需增强|
|CRM-007|广告表单|部分实现|meta-lead.handleLeadgenEvent / meta-lead-intake.pollMetaLeads|已签名、预登记、轮询，邮箱独命中风险|
|CRM-008|消息分流|部分实现|inbox.retryUnmatchedNumbers / identity-chain.claimIdentityMessage|重试可自动建档，需分账户及隔离冲突|
|CRM-009|重复询盘|部分实现|contact-identity.lockIdentity / recordLeadAttribution|有事件键及序号，需补本地号关联与直达证据|
|CRM-010|资料保护|未实现|customer.saveCustomer / meta-import.executeCommitMeta|无逐字段人工清空保护与冲突采纳|
|CRM-011|新客通知|部分实现|notification.notificationFeed / lead-assignment.enterIntake|24 小时动态通知不等于持久 NEW|
|CRM-012|联系判定|部分实现|workflow.recordFirstContact / whatsapp-webhook.applyWhatsAppStatus|缺延迟结算、纠正与凭据矛盾处置|
|CRM-013|待回复|部分实现|workflow.syncCustomerWorkflow|末条消息与跟进推断，缺独立依据|
|CRM-014|分类任务|部分实现|inbox.pendingCustomers / bos-sales.todayWorkCounts|首联人数与待回复重叠|
|CRM-015|再次咨询|部分实现|conversation-identity.messageFacts|人工阶段保护已有，回复会误清其他会话|
|CRM-016|合并展示|部分实现|task.listTasks / components/customer-list.tsx|缺去重人数与逐项计数|
|CRM-017|新客标识|未实现|lib/constants.ts AD_LEAD_FRESH_HOURS|新鲜度与未首联时长语义不同|
|CRM-018|双重计时|未实现|lib/entry-time.ts inWorkHours|无分段跨日时钟|
|CRM-019|分类预警|未实现|workflow.initializeFirstContact|已有分配时限，缺两套预警规则|
|CRM-020|连续来信|未实现|workflow.syncCustomerWorkflow|reply 键使用最新时间|
|CRM-021|消息类型与默认规则|未实现|whatsapp-template / whatsapp-message|无消息类别与双开关快照|
|CRM-022|同步监控|部分实现|meta-lead-intake.pollMetaLeads / metaLeadHealth|有补拉重试，缺 ID 双向核对|
|CRM-023|历史导入|部分实现|meta-import.previewMeta / commitMeta|CSV 预览，缺 Excel、错误重跑和历史隔离|
|CRM-024|历史整理|部分实现|customer-batch.batchCustomers / lib/customer-group.ts|新旧分界已有，需独立整理及静默迁入|
|CRM-025|手动建档|部分实现|customer.duplicates / saveCustomer|沿用校验，缺快速模式和异常入口|
|CRM-026|号码处理|部分实现|lib/contact-identity.ts canonicalPhone|已支持国家码，导入及手填路径不一致|
|CRM-027|缺失信息|部分实现|contact-identity.resolveActiveContact|邮箱自动命中、回收站处理不足|
|CRM-028|多联系方式|部分实现|contact-identity.rememberCustomerContacts|别名库存在，缺多渠道管理|
|CRM-029|企业关系|未实现|prisma/schema.prisma Customer.companyName|公司仅为文本|
|CRM-030|企业匹配|未实现|services/ai/gateway.ts runAi|无候选企业人工确认流程|
|CRM-031|档案分为十二个板块|部分实现|app/customers/[[...customerPath]] / identity-chain.identityChain|资料分散，缺新分区|
|CRM-032|十八个基础字段与两项辅助功能|部分实现|prisma/schema.prisma Customer / lib/entry-time.ts|缺独立备注名与显式时区等|
|UI-01|应用框架与客户页|部分实现|components/bos/BOSShell.tsx / customer-list.customerList|保留首页、底栏、权限、排序，补视图和滚动|
|UI-02|聊天窗口|部分实现|components/messages/ChatThread.tsx / inbox.inboxThread|按客户混合展示，需区分号码、动态与草稿|
|ADS-01|广告分析|部分实现|identity-analytics.periodAds / ad-reconciliation.adReconciliation|ID 截前 100，缺全量名单、覆盖及趋势|
|AN-01|客户分析|部分实现|customer-analytics.customerAnalytics|经营只取有效，需独立档案概览|
|OPS-01|非功能要求|无法验证|lib/auth.ts scope / scripts/production-init.mjs|本地可验证，生产库状态、平台权限与回执无证据|

## 数据变化计划

复用 MetaLeadEvent → LeadSubmission / CustomerLeadAttribution → OrderAttribution，保留 eventKey、ordinal、消息与回执唯一键。沿用 Task → Reminder 和 WorkflowEvent，保留 automationKey 与删除标记。追加入站顺序与覆盖、消息策略快照、档案字段、冲突与企业关系，Setting 单例保存规则，UserViewPreference 按用户保存视图。仅生成增量迁移，先对比原 schema。

## 接口与权限

客户列表和快照共用范围，消息读写校验归属与账号，管理分析及异常队列校验管理员。复用 requireUser、scope、Zod、handle 和 ok。保持旧链接与返回结构。发消息时在网络调用前冻结收件人与覆盖范围，回执到达才结算。

## 界面方案

保留 BOSShell 与原导航。系统中文字体，正文 13，标题 24，背景 #F8F9FB / #FAFAFC，文字 #22242B / #777C88，边界 #E8E9EE，操作 #6155CE。布局按原型 [导航][客户表][预览]、[导航][指标 / 趋势与构成 / 明细]、[导航][会话][消息][资料]。独立滚动，近期动态左对齐。使用真实阶段和原分页，保留高级筛选和经营分析。

## 实施和验证

先失败回归和增量迁移，再接入消息与建档、工作区、分析及管理工具。Node 24.21，pnpm 11.27.0 离线冻结安装，Next 15.5.27，Prisma 6.19；MySQL 9.2 独立实例，验证 guard 后应用原 35 迁移。空库初次测试因未执行 CI 预置而失败，在隔离库执行 db:seed、db:seed:products、db:seed:orders 后原套件 341/341 通过。原构建和启动均执行 production-init（迁移、种子、补单和阶段重算），禁止当作只读命令。

独立 UI 库 Asia/Shanghai，管理员 16 位、销售 11/5 位，14 天内 13 份表单、18 个触点、广告合格 4、经营 A/B 有效 2、16 条消息、4 个计划、花费 615 USD、2 个锁定订单。无 Deal 的订单在旧财务服务中金额未知，不能推算 ROAS。原型 4 页及管理员 6 页、两名销售有权页面截图置于交付目录。生产未接入，不作数据恢复承诺。
