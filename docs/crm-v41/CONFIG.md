# 接口、配置和真实联调清单

2026-12-26。当前范围为独立分支和隔离验证。**未请求线上权限，未连接正式令牌，未发布评论，未向外部测试身份或真实客户发送，未变更广告预算或生产任务。** 权限表说明本代码的接入条件。平台是否最终授予某一资产某一动作，须以该资产的审核、版本、回调及实测证据判定。

[环境模板](../../.env.example) · [全部页面与 API](CURRENT.md) · [社交逐项证据](social.md) · [WhatsApp 编辑与撤回](wa-events.md) · [回滚](OPERATIONS.md)

## 先准备哪些信息

1. 提供可审查的测试资产清单。每项记录工作空间、品牌、平台、可公开别名和 ID 后四位、授权负责人及 CRM 成员。测试资产与生产分开，外部测试者必须对所测身份有授权。**密钥、授权码、验证码、令牌和 Cookie 不放入工单、聊天、Git 或截图。**
2. 在受控测试域使用独立 HTTPS 站点、库、媒体目录、加密密钥、回调和日志。平台后台由获授权的管理者完成应用状态、验证、App Review 和所需访问级别。配置以实际平台版本和用途为准，先只开读取。不能拿一个通过的动作证明另一个。
3. 在「设置 → 渠道账号」连接主页及关联专业号，在「设置 → 接入 → WhatsApp」逐个连接业务号，在广告核对页逐户核验。登录、资产选择、签名接收、历史读取、现有成员权限和撤回独立验证。现有收件箱按资产筛选不重复触发登录。
4. 需要另行明确授权后，才用指定测试身份进行人工外发、公开回复、评论私邀、平台互动、系统推送或计费验证。没有获准则保持限制，不把隔离适配器、收到 Webhook challenge 或管理员自测作为外部验收。
5. 证据留在[外部核验表](EXTERNAL.md)。用公开别名与编号尾数，记录测试时区、时间、接口版本、动作、平台回执尾数、错误类别、复测时间。签名、内容、下载 URL 和身份原始 ID 不入表。

## 角色与入口

|工作范围|管理员|销售|额外收窄|
|---|---|---|---|
|今日、客户、跟进、销售单据|可查团队范围|本人有权客户和订单|按客户归属、记录版本和原始来源重查。普通销售不能借直链进入其他成员档案|
|收件箱、资料和翻译|按当前授权查看|只看已分配或有权内容|社交还需成员与资产能力，已关联客户还需可见。WA 叠加号码策略和会话归属。私有草稿及未发送文件仅原作者|
|常用回复和话术|维护共享和本人|使用共享、维护个人|收藏和草稿各自隔离。公司内容编辑限管理员|
|获客和对账|可管理、核验|仅在有权客户中查看相关来源|同步、原始异常、团队广告数据和配置仅管理员|
|分析|团队指标与明细|保留有权话术分析|广告、客户、团队消息时段和社交转化分析限管理员|
|轻记账|记账、凭证、预算、导出|无入口，API 拒绝|费用 ID 与凭证 ID 必须匹配，预算不触发付款或变更平台投放|
|渠道与设置|配置、撤权及授权成员|无团队设置权|设备、授权码、令牌及事件原文不下发给普通用户|
|旧模块、安装与通知|沿用原有权限|按本人权限|不进入日常推荐。兼容路径、动态参数、手机更多和站内通知统一验证|

路由注册见 [role-workspace](../../lib/role-workspace.ts)，通配 API 兼容入口见 [route.ts](../../app/api/[...path]/route.ts)。登录角色不能替代资源校验。JSON 普通接口沿用 `success/data` 信封，文件、回调及重定向会返回其他内容。部分查询用 POST 防止敏感词落入 URL。401 重新认证，403 拒绝越权，不可见记录可能用 404，409 需刷新或核对状态，限流按实际返回处理。外发超时或未知结果先查回执，不能直接重发。

## 配置变量

|分组|名称|设置与限制|
|---|---|---|
|基础|`DATABASE_URL`、`AUTH_SECRET`、`SEED_ADMIN_PASSWORD`、`WEBHOOK_SECRET`|新库隔离生成独立值。正式库保持已有加密密钥并单独备份。初始化口令不用于重置已有账号。通用集成密钥与平台签名分离|
|站点与媒体|`PUBLIC_APP_URL`、`COOKIE_SECURE`、`MEDIA_STORAGE_DIR`|实际 HTTPS 原点、受保护的会话和跨版本持久化目录。反向代理避免记录敏感查询、Cookie、授权头和附件私链|
|显示|`NEXT_PUBLIC_APP_NAME`、`DEFAULT_TIMEZONE`、`DEFAULT_CURRENCY`|品牌统一为木远 CRM。已有系统设置优先，首次配置默认时区和币种不得覆写历史交易|
|隔离开关|`CRM_ISOLATED=1`、`CRM_BLOCK_EXTERNAL=1`|体验标识、社交 Graph 关闭、模型与翻译、推送和发送限制。不能取代空业务凭据与网络拦截。线上不使用本地演示变量或数据|
|Meta 基础|`META_APP_ID`、`META_APP_SECRET`、`META_GRAPH_VERSION`|应用 ID 和服务端密钥各自配置。当前代码默认 v26.0，依据既有版本选择。版本切换先复测字段、订阅及回流|
|社交 OAuth|`SOCIAL_LOGIN_CONFIG_ID`、`SOCIAL_OAUTH_REDIRECT_URI`|前者是可选的 Facebook Login for Business 数字配置 ID。后者是完整 HTTPS 原点加 `/api/inbox/social/oauth/callback`，不得携带额外参数|
|社交启用|`SOCIAL_GRAPH_ENABLED`、`SOCIAL_SEND_ENABLED`|默认 false。只有显式 true 并满足资产、成员、动作、版本、窗口和回调条件才可发送，第一项控制读取|
|表单|`META_LEAD_WEBHOOK_SECRET`、`META_LEAD_VERIFY_TOKEN`、`META_PAGE_ID`、`META_PAGE_ACCESS_TOKEN`|前两者为 challenge 新旧配置名。回调签名使用应用密钥。原表单目录和读取仍用已有主页 ID 与独立 Page token，不能用广告令牌代替|
|广告|`META_AD_ACCOUNT_ID`、`META_ADS_ACCESS_TOKEN`、`META_AD_ACCOUNTS`、`META_ADS_ACCESS_TOKEN_<数字ID>`|旧账号保持原配置。附加账户用逗号列 ID，按数字 ID 分别置入只读令牌。去除 act_ 后的编号不可串用，未配置不借主账号。原调度逐一读取已配置账户最近 30 个已结束日，历史登记账户不自动加入。详见[广告消耗同步与核对](../ad-sync-fix.md)|
|服务器任务|`META_SYNC_SECRET`|经 `x-cron-secret` 请求头传入，不写配置示例 URL。未创建、停止或修改任何生产任务|
|WhatsApp Cloud|`META_EMBEDDED_SIGNUP_CONFIG_ID`、`WHATSAPP_VERIFY_TOKEN`、`WHATSAPP_PREFERRED_PHONE_NUMBER_ID`|使用企业嵌入式注册配置，校验 WABA 与具体 Phone Number ID。多号无唯一证据时明确选择。额外官方号码独立加密，保留历史 primary|
|Gupshup|`GUPSHUP_API_KEY`、`GUPSHUP_APP_ID`、`GUPSHUP_APP_NAME`、`GUPSHUP_SOURCE_NUMBER` 或 `GUPSHUP_SOURCE`、`GUPSHUP_WEBHOOK_SECRET`、`WHATSAPP_DEFAULT_OWNER_EMAIL`|两个来源变量只选一个，前者优先。原供应商单应用凭据和获准模板仅用于匹配业务号。历史本地同步不当作官方外发权限|
|广告转化|`META_FEEDBACK_ENABLED`、`META_DATASET_ID`、`META_CAPI_ACCESS_TOKEN`、`META_CAPI_TEST_DATASET_ID`、`META_CAPI_TEST_ACCESS_TOKEN`|沿用已有测试和正式分离。查诊断不启动回传，未做真实回传|
|时段|`CRM_WINDOW_MIN_SAMPLE`、`CRM_WINDOW_COLOR_MIN`|最小比较样本 20–10,000，默认 20。最小着色样本 3–100，默认 3。低样本只列证据|
|模型与翻译|`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`、`OPENAI_API_KEY`、`OPENAI_BASE_URL`、`AI_MODEL_MANAGEMENT_ENABLED`、`AI_MANAGED_CALLS_PAUSED`|复用模型配置、预算与使用日志。主翻译由原 TranslationSetting 管理，按策略使用备用。未把文档中的生产模型或错误当成实时结果|
|助手|`AI_ASSISTANT_ENABLED`、`AI_ASSISTANT_WRITES_ENABLED`、`AI_ASSISTANT_WRITE_EPOCH`、`AI_ASSISTANT_CANVAS_ENABLED`|保留独立写入控制与失效版本，体验未授权对外模型或正式写入|
|系统推送|`VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY`、`VAPID_SUBJECT`|保留历史 VAPID 配置与订阅。真实设备、安装状态、权限、离线推送及退出后撤销须逐设备验证|

### 仅限开发验收的参数

以下选项只用于 [验收脚本](../../scripts/crm41)，不要添加到 Hostinger 正式环境。

|用途|变量和约束|
|---|---|
|浏览器|`QAPORT` 绑定本机测试服务。`QAREPORT` 是不带路径的报告名。`PLAYWRIGHT_MODULE` 指向验收工具目录。Chrome 由 `BROWSER_BIN` 指定，WebKit 使用 `QA_ENGINE=webkit` 和 `PLAYWRIGHT_BROWSERS_PATH`。|
|检查组合|`ROLES`、`WIDTHS`、`ONLY`、`WORKERS`、`SNAP`、`LANDSCAPE`、`UI_SCALE`、`TEXT_SCALE` 控制角色、宽度、入口、并发、截图、横屏和缩放。`AXE_MODULE` 指向本地安装的 axe-core。|
|专用写入|`CRM_SCALE_FIXTURES=1` 允许在已校验的 `crm41_bench数字_test` 上追加一次负载样本。`CRM_LEDGER_FIXTURES=1` 仅供 `crm41_confirm数字_test` 中的快速记账验收。两者都要求隔离标志和人工准备的专用测试数据。|
|明细|[步骤和操作证据](RECHECK.md) 与[复跑指南](QA.md)。运行时检查数据来源、回环地址、独立凭据、媒体目录及禁止外发状态。|

## 既有入口与兼容行为

- `/api/meta/webhook` 和 `/api/leads/webhook` 按应用签名拆分事件，保留 leadgen。挂接页面、消息和评论时合并已有订阅并回读，不能覆盖已有表单。`/api/meta/webhook/deauthorize` 只处理授权撤销，不能替代平台要求的数据删除流程。
- `/api/whatsapp/webhook` 独立区分官方签名、挑战校验与 Gupshup 的鉴权。旧 `/api/whatsapp/send`、`messages`、`read`、`templates`、`media`、`web-sync` 仍需校验当次用户、目标、窗口、业务号、撤权及具体媒资。官方号的会话不转到 Gupshup 模板发送。未确认收发结果保留原状。
- `GET /api/cron/meta-sync?kind=ads` 读取默认广告账户。`POST /api/cron/meta-leads` 和 `POST /api/cron/workflows` 原有逻辑还可能做线索拉取、模型判断、补偿及推送。两者与纯广告核对分开，上线前须单独核对既有生产安排。`POST /api/cron/social-replay` 是新恢复入口，处理本地队列与清理，不会自动重发。未新建调度。
- `/api/notifications` 按当前登录与角色取数，跨标签退出和权限失效后重新认证，置顶仅缓存编号和起始时间。旧入口 `/api/inbox/conversations`、`link`、`materials`、`/api/quick-replies` 及客户与订单 API 保持兼容，具体变更见[销售权限说明](sales.md)。

## 44 个新增 API

按当前分支实际新增的 route.ts 统计。路径可点开查看方法、输入校验和错误分支。

|入口路径|方法|入口鉴权|处理范围|
|---|---|---|---|
|[/api/analytics/ads/creative](../../app/api/analytics/ads/creative/route.ts)|POST|管理员|按指定账户和广告主动刷新获准素材，需广告读权限|
|[/api/analytics/ads/facts](../../app/api/analytics/ads/facts/route.ts)|POST|管理员|按原筛选及模型核对事实明细|
|[/api/analytics/contact-windows](../../app/api/analytics/contact-windows/route.ts)|GET|管理员|首联、回复时间、我方首响及积压，限制明细范围|
|[/api/analytics/social](../../app/api/analytics/social/route.ts)|GET|管理员|互动与转化、覆盖和时段分析，受可见资产范围限制|
|[/api/crm/activity](../../app/api/crm/activity/route.ts)|GET|登录 + 范围|当前客户活动和原始证据，按游标分页|
|[/api/crm/customer-list](../../app/api/crm/customer-list/route.ts)|POST|登录 + 范围|同一查询的全量列表或看板列分页，保留访问范围|
|[/api/crm/day-review](../../app/api/crm/day-review/route.ts)|GET|登录 + 范围|收工检查和未处理项|
|[/api/crm/feedback-diagnostics](../../app/api/crm/feedback-diagnostics/route.ts)|GET|管理员|广告转化回传诊断，查询不触发回传|
|[/api/crm/import-runs](../../app/api/crm/import-runs/route.ts)|GET|管理员|导入批次|
|[/api/crm/intake-events](../../app/api/crm/intake-events/route.ts)|GET/POST/PATCH|管理员|核对进线、预览和有版本的处理|
|[/api/crm/profile](../../app/api/crm/profile/route.ts)|POST|登录 + 范围|有权客户及企业候选只读查询，姓名不放 URL|
|[/api/crm/promises](../../app/api/crm/promises/route.ts)|GET/POST|登录 + 范围|按原消息准备和人工确认承诺，写前再验范围与版本|
|[/api/crm/quote-result](../../app/api/crm/quote-result/route.ts)|POST|登录 + 范围|原有销售单据的客户决定与记录|
|[/api/crm/sales-return](../../app/api/crm/sales-return/route.ts)|POST|登录 + 范围|校验返回来源、原有客户和广告归属|
|[/api/crm/sources](../../app/api/crm/sources/route.ts)|POST|登录 + 范围|按客户记录和纠正手工渠道|
|[/api/cron/social-replay](../../app/api/cron/social-replay/route.ts)|POST|定时密钥|重放可恢复的已签名事件及清理，校验请求头，不代替主动补拉|
|[/api/expenses/[id]/receipts/[receiptId]](../../app/api/expenses/[id]/receipts/[receiptId]/route.ts)|GET|管理员|私有文件流，同时校验费用 ID 与凭证 ID|
|[/api/expenses/[id]/receipts](../../app/api/expenses/[id]/receipts/route.ts)|POST|管理员|上传凭证并关联已存在的费用|
|[/api/expenses/[id]](../../app/api/expenses/[id]/route.ts)|GET/PATCH|管理员|按版本读取和修订原币费用，保留历史|
|[/api/expenses/links](../../app/api/expenses/links/route.ts)|POST|管理员|查询客户、订单及广告关联候选|
|[/api/expenses/plans/confirm](../../app/api/expenses/plans/confirm/route.ts)|POST|管理员|按计划与月份防重确认一笔，未确认只提醒|
|[/api/expenses/plans](../../app/api/expenses/plans/route.ts)|POST|管理员|登记或更新月预算和固定费用计划|
|[/api/expenses/reconcile](../../app/api/expenses/reconcile/route.ts)|POST|管理员|复核或撤销手工暂估和平台日事实的核销|
|[/api/expenses](../../app/api/expenses/route.ts)|GET/POST|管理员|原币汇总、明细、候选及新增，按请求键幂等|
|[/api/inbox/assist](../../app/api/inbox/assist/route.ts)|GET/POST/PATCH|登录 + 范围|服务就绪状态、按需生成及交接确认，分开记录生成和实际操作|
|[/api/inbox/private](../../app/api/inbox/private/route.ts)|POST|登录 + 范围|当前用户草稿、内部备注、消息查找、星标及偏好，检查会话、受众和版本|
|[/api/inbox/rooms](../../app/api/inbox/rooms/route.ts)|POST|登录 + 范围|有权会话、独立评论、筛选、未读和任务汇总|
|[/api/inbox/social/accounts](../../app/api/inbox/social/accounts/route.ts)|GET/POST|管理员|管理员绑定、核验、订阅、授权成员、读写开关、补拉和撤权|
|[/api/inbox/social/actions](../../app/api/inbox/social/actions/route.ts)|POST|登录 + 范围|逐资产、逐动作、逐受众复核，防重复请求和超窗|
|[/api/inbox/social/cover](../../app/api/inbox/social/cover/route.ts)|POST|登录 + 范围|按原帖归属验权后获取封面，缺证据保留缺口|
|[/api/inbox/social/identities](../../app/api/inbox/social/identities/route.ts)|POST|登录 + 范围|有审核权成员预览、关联、建档、撤销或标记冲突|
|[/api/inbox/social/media/[id]](../../app/api/inbox/social/media/[id]/route.ts)|GET|登录 + 范围|校验可见消息、账号、撤权与媒体访问后返回文件|
|[/api/inbox/social/oauth/callback](../../app/api/inbox/social/oauth/callback/route.ts)|GET|管理员|单次 state 与当前管理员、回跳来源和时限校验|
|[/api/inbox/social/threads/[id]/comments](../../app/api/inbox/social/threads/[id]/comments/route.ts)|GET|登录 + 范围|同资产原帖、楼层与评论游标|
|[/api/inbox/social/threads/[id]](../../app/api/inbox/social/threads/[id]/route.ts)|GET|登录 + 范围|已获授权的单一会话与上下文|
|[/api/inbox/social/threads](../../app/api/inbox/social/threads/route.ts)|GET|登录 + 范围|按成员与资产授权筛选|
|[/api/inbox/translation](../../app/api/inbox/translation/route.ts)|POST|登录 + 范围|当前消息译文、原文版本、渠道及目标语去重，限次重试|
|[/api/meta/ads/accounts/[accountId]/history](../../app/api/meta/ads/accounts/[accountId]/history/route.ts)|GET/POST|管理员|逐户已结束日期范围、预检和确认补拉，失败留游标|
|[/api/meta/ads/accounts/[accountId]/reconciliation](../../app/api/meta/ads/accounts/[accountId]/reconciliation/route.ts)|GET|管理员|逐户原币日消耗核对|
|[/api/meta/ads/accounts/[accountId]/verify](../../app/api/meta/ads/accounts/[accountId]/verify/route.ts)|POST|管理员|主动核验当前账户的数字 ID、时区等，借用其他令牌被拒|
|[/api/meta/ads/accounts](../../app/api/meta/ads/accounts/route.ts)|GET|管理员|账户列表、已配置状态及历史覆盖|
|[/api/meta/webhook/deauthorize](../../app/api/meta/webhook/deauthorize/route.ts)|POST|平台签名|独立验证平台 signed_request 并撤权|
|[/api/whatsapp/businesses](../../app/api/whatsapp/businesses/route.ts)|GET/PATCH|管理员|核对业务号、别名和启用、只读、停用策略|
|[/api/workspace/search](../../app/api/workspace/search/route.ts)|POST|登录 + 范围|按角色查客户、公司、号码尾数、话术与广告，结果不缓存|
