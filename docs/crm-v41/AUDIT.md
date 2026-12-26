# 木远 CRM V4.1 开发前审计

2026-12-26 从 XieHuaLong12/muyuan-crm 获取 main，独立工作树与 codex/crm-v4-1 起点为 bf9e54160d6b179193b2a594f36e107c0b1cacd9（#103）。原 sales-role-workspaces 的未跟踪审计目录、V3 工作树的未提交改动均未搬移或覆盖。本文核对仓库和本机隔离环境，不访问生产记录。

## 1　产品与验收边界

海外销售按今日待办找到来信，从询盘和广告定位到正确业务号。一个会话内看原文、准备回复和报价，确认之后的待办按回执结算。原有联系、跟进、阶段和成交各自独立。费用只供授权管理员记销售开支。管理功能保留地址，不在日常菜单、默认搜索或首屏推荐。

逐项比对用户文件中的编号、顺序、处理方式、功能、现状、验收目标，两个版本 72 条一致。P0 共 47 项，P1 共 24 项，M14 仅为 P2。对照 [功能表](COVERAGE.md)、[32 个场景](SCENARIOS.md) 和 [历史需求](../crm-v3/coverage.tsv)。HTML 只用作布局和交互参照，示例人名、数字和模拟按钮不用于应用。线上模型和翻译报错由用户提供，需实际授权后复核。

## 2　影响范围

按项目规则属于 L3，跨越共享框架、消息身份、权限和财务。继续使用 Next.js App Router、React、Prisma MySQL、现有角色和加密服务。基础权限为服务端会话有效、角色和客户归属，社交资产授权叠加在其上。不同接收身份不得共用发件权。旧销售角色可用话术分析，不可读团队费用、广告汇总、令牌和其他销售的会话。按当前指令自主开发，不在各模块重复请示。产品的浅紫色规范与旧项目规则中的深绿配色有差异，保留 BOS 组件并统一其设计变量。

## 3　调用与复用

[基线静态清单](INVENTORY.md) 列出 47 个 page 文件、168 个 API 路由文件（含 catch-all）、108 个模型、121 个服务源文件及上游调用、55 处含主机或运行变量的文件、28 处弹窗相关路径和 18 份全局 CSS。另有 next.config.ts 旧地址迁移、middleware.ts 的预览阻断和同源检查。原始 87 个测试文件、37 次迁移另以隔离库复跑。页面数与业务模块数不同。

|入口|可继续使用|本轮风险与改造|
|---|---|---|
|全局|BOSShell、Sidebar、MobileNav、role-workspace、PWA、LiveNotifications、bos.tsx|BOSShell 六个路径与 Sidebar.hot 决定两套视觉。快捷搜索只找页面，手机独立分组。页面轮询还会发起 workflows/sync，间接尝试 AI、补单与推送。导航、权限映射和面包屑统一，业务同步改由显式任务负责。|
|今日与客户|crm-today/work/pending-reply/reply/warning、客户列表、CrmPanel、CRM-001 到 032、quotation、order|任务和人数不能相加。列表看板仅当前页，CustomerDetail 和 ChatThread 内重复资料。复用 Task、IdentityAudit 与现有单据，承诺单独幂等，社交私信与评论分别入队。|
|消息|inbox-service、whatsapp-message/template/window、crm-reply、WhatsAppContact 与 Conversation、Gupshup、Cloud、local sync|会话列表、未读、翻译和部分荐稿仍按客户合并。单例 primary 和全局发送配置需兼容。账号、原会话、版本、受众、窗口、禁联在服务端重验，旧历史无证据只读。|
|AI 与资料|ai/config、ai/gateway、MessageTranslation、QuickReply、SalesMaterial、OutreachScript|手写优化、译出、回译与推荐分开，限制上下文。按当前会话与版本校验，保留历史中文原稿，复用已有配置、预算、使用日志。不假设默认模型或付费余额。|
|社交与获客|meta/leads webhook、meta-lead-intake、ContactIdentity、CrmChannel、CustomerLeadAttribution、CrmConflict、ctwa-attribution、AdvertisingFeedback|表单验签和事件幂等保留。新增分派、社交资产、访客、消息、原帖、动作和审计。无授权不显示或发言，不按昵称合并，评论不构成私聊窗口。|
|分析与费用|identity-analytics、order-attribution、message-analytics、country-card、outreach-analytics、meta-ad-facts/history、metrics、ad-account、ad-quality|既有消息热图默认限制分群，广告同步单账户，MarketingMetric 与 AdDailyMetric 口径有交叠。按 AD 事实去重，独立日账、退款、暂估、充值、预算、分摊，区分首次询盘和锁定成交。|

## 4　数据边界

旧表字段、单例 ID 和唯一性保留。保留 LeadSubmission.eventKey 与 ordinal、WhatsApp 请求和提供商凭据、Task.automationKey、Reminder、MediaAsset.storageKey、订单归属和软删除。仅按 Prisma 差异追加迁移。文档中的生产规模没有作为本次读数。新表为空时须能读旧历史，无自动批量回填。构建与启动不做初始化。

## 5　接口与外部条件

保留服务端 scope、Zod、HTTP 状态和 success/data 信封。新增搜索、收件箱细分接口、社交资产及事件、时段和账本。旧显式 API 和通配路径均需回归。表单、社交、WhatsApp、广告、AI、推送彼此独立，权限不可推导。定时入口以清单中 /api/cron/、同步脚本和现有 Webhook 为准。仅使用本机随机独立凭据和无业务数据的新库，无令牌复制，无付费测试，无对外消息。

## 6　版式与交互

采用系统字体和苹方，正文 14、表格 13–14、辅助 12、标题 22–24。统一画布 #FAFAFC、导航 #F8F9FB、正文 #22242B、辅助 #606675、线 #E8E9EE、操作 #5748C4。入口和文字左对齐，金额与计数用等宽数字，状态用文字，首屏以可处理的原话和任务为主。

    桌面  216/60 导航 │ 52 顶栏　位置　搜索　新建　提醒
                      │ 288 会话 │ 原帖或消息与编辑框 │ 332 资料
    平板  窄导航      │ 会话列   │ 消息和抽屉入口
    手机  列表 → 串与受众 → 资料，逐层返回，底栏按权限显示

按 HTML 的账号与受众状态组织原帖、原文、译文和下一步。手机采用需求文档规定的逐层返回，避免把三列直接纵向堆叠。先验权限、后渲染，保留空、错、过期和部分可用状态。

## 7　实施和撤回

先锁定基线、功能表和隔离迁移，再统一框架和合约、接入各业务服务，最后按 X01–X32 复跑并浏览器验收。以隔离环境的快照和旧程序读取演练验证可逆性。外部未授权时逐动作列出缺口。交付独立 PR 与 CI，不合并、不运行 Hostinger 发布。回退保留新表、新数据和未决事件，先关外发并换回已验证旧产物。
