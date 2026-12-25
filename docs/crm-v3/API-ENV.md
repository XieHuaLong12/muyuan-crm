# 接口、权限和运行配置

## 共同契约

继续使用同源登录会话、原有中间件、`requireUser`、`scope`、Zod 和 `lib/http.ts`。下列路径从 `/api` 开始，写操作使用 JSON 和同源 Origin。成功响应为 `{success:true,data}`，错误为 `{success:false,error,details?}`。校验失败 400，未登录 401，角色不符 403，不可见或不存在 404，版本或业务冲突 409，超限 413，未接通时读取能力标记或返回 503，意外异常 500。批量结果按行检查 `ok`，HTTP 成功不代表所有行写入。ID 最长 191，日期时间使用带偏移的 ISO 格式。管理员分析沿用原有入口限制。销售仅可使用其可见客户，交接、软删除后重新取权。

## V3 新入口

|方法和相对路径|角色与输入|返回、重放和验证|
|---|---|---|
|GET /crm/work|本人范围，customerId，可选 q 搜索企业|档案、询盘、工作状态、渠道、计划、附件、候选和权限内汇总。按需读取。T05 T08 T22 T23 T33|
|POST /crm/work|本人范围，targets 含 1 到 100 个 {id,version}，change 见下表，preview 默认为 false|逐客户锁定，比对 Customer.updatedAt，返回 preview 与 results 每行 id、ok、error。预演核对范围与版本，不保证提交时关联对象仍有效。实际写入再校验，更新版本并记 IdentityAudit。旧版本重放失败。T06 T15 T16 T23 T36|
|GET 和 POST /crm/preferences|登录用户，dense、views 最多 20 项，stars 最多 2000 个可见 ID|按 userId 与 crm.work 唯一键覆盖本人偏好。读取时过滤不可见星标，视图移除检索词 q，列顺序仍由 /customer-columns 管理。T33 T34|
|GET 和 POST /crm/policy|管理员。读取 policy、at。提交原 at、policy 与 preview 布尔值|显示过去 24 小时在两套日历下的工作分钟。应用时加锁比对 at、记前后值，成功后重新 GET。不会发送消息或重判历史。T13 T14 T35|
|GET /crm/intake|管理员|主页与表单目录、最近 100 项待核对事件。T17 T21 T33|
|POST /crm/intake|管理员。formId、可选 from 和 to 为 YYYY-MM-DD、manual 为最多一万项原始 ID、complete 表示人工清单完整|按公司自然日含首尾，校验主页，返回平台与本地差集、失败、处理计数、读取范围和每批 250 行的预检内容。只读，重复查询不落档。无法完整读取时缺失量未知。T17 T18 T19|
|PATCH /crm/intake|管理员。id、version 取 updatedAt、decision 取 RESOLVED 或 DISMISSED、note 2 到 400 字|原状态为 PENDING 且版本一致才可写处理结论。单事务保存审计，重放 409。保留原载荷，不产生联系凭据。T21 T33|
|POST /crm/company|管理员，customerId 和可选 q|只在已启用的 customer_intelligence 场景中比较现有候选，返回 id、reason 和 0 到 1 的 confidence。以候选上下文生成调用标识，未配置 409，无自动合并。T22，本次只验证人工流程|
|POST /crm/export|管理员。filter 同列表，mode 取 page、selected 或 all，targets 至多 2000 个带版本 ID|重新计算范围，本页及已选要求版本匹配，全部匹配按请求时范围重读。最多一万行，返回受限字段，客户端生成 CSV，每次导出记审计。T33 T34|

### 工作命令

|change.action|参数和约束|
|---|---|
|plan / adjust|创建用 title、due。变更用 taskId、updatedAt 和 due、done 或 cancel。只改指定客户的跟进计划并同步提醒|
|note|content 为 1 到 3000 字。独立写 FollowUp，不结算待回复|
|contact|contacted 与 reason。允许更正人工标记，保留真实证据|
|fields|values 可含 remarkName、gender、province、contactTimezone、preferredLanguage、preferredChannel、jobTitle、address、avatarUrl。校验 IANA 时区和受控附件地址|
|channel|values 含 kind、value、primaryContact、valid、available、blocked、note。类型限定为 lib/crm-policy.ts 的 12 项|
|conflict|conflictId 与 decision 为 keep、take 或 extra。必须属于当前客户|
|company|管理员。companyId 可空、primary，可选 create 含 name、website、country、address。人工关联、解除或建立企业|
|history|管理员。state 为 IMPORTED、REVIEW、ACTIVE、CONTACTED 或 UNCONTACTED，可附 tag。不能把当前新客直接改成历史激活对象|

## 兼容接口及现有配置入口

|入口|契约与限制|
|---|---|
|GET /customers，POST /customers，PUT /customers/{id}|保留详情、查重、建档、修改及原列筛选。group 为 current、legacy、all。work 为 all、today、uncontacted、contact、reply、follow、todo、star、history。pageSize 为 10、50、100。列表回传 summary、prefs 和逐行 work。沿用进线时间倒序和 ID 稳定次序。T05 T20 T21 T34|
|/bos/crm-stage 与原批量分配|沿用已有阶段校验、原因和成交限制。批量交接复核客户版本及权限。T15 T31 T33|
|GET /inbox/conversations 和 /inbox/thread|列表按 filter、ownerId、q、tagId、grades 和 page 查询。线程使用 customerId，可带 before、conversationId，交互端传 focus=1 时多会话优先固定最早待回会话。每页 50 条，返回 activeRoom、nextCursor、window 和 sending。T08 到 T12、T37|
|/inbox/link，POST /inbox/retry|管理员处理未关联号码。key 可为 thread 加冒号及会话 ID，action 为 link、create、ignore 或 reject。重试不以普通陌生号自动建档。T03 T04|
|POST /whatsapp/send 和 /whatsapp/templates|校验 customerId、conversationId、requestId UUID、内容或附件及模板参数。文本最多 4096 字，可带 sendKind 为 manual、draft、quick。相同请求复用记录，异载荷拒绝。核对归属、退订、发送窗口、账号和号码。只凭确认回执结算。T07 T10 T12 T13 T23|
|/whatsapp/read、/whatsapp/media、/whatsapp/ai-reply、/inbox/translate-out|沿用已读、客户所属媒体和翻译。AI 草稿支持 conversationId 和 operationId，模型调用前后复查。草稿须人工确认，选择常用回复本身不发消息。T06 T12 T33 T37|
|GET /analytics/ads 与 /analytics/ads/reconciliation|管理员。账号、系列、组、广告、素材、平台、国家、负责人、产品等按原查询。preset 可用 7d、14d、30d 和 custom 加 from、to 等。group 为 campaign、adset、ad、creative。model 为 first 或 last。保留 current、previous 和原分页，增加 breakdown、people、details、daily、覆盖与下钻 ID。日期最多 366 天，对账最多 31 天。T24 到 T32|
|POST /meta-import/preview 与 /meta-import/commit|管理员。CSV 文本或浏览器端单表 XLSX 转文本，2 MB 和 500 行限制。先映射预检，再提交 token、rows、confirmed、ownerId、historical 与翻译确认。按用户、预检令牌及留资事件键去重。历史导入界面默认开启。T17 到 T19|
|/meta/webhook、/meta/leads、/meta/retry、/meta/sync、/meta/ads/history、/whatsapp/webhook|保留签名或原提供商校验、持久化队列、限次重试与授权管理操作。Meta 以 leadgenId 去重，来信和回执按渠道、业务号、事件或消息 ID 记账。对账预览不能触发正式回传。T01 到 T04、T07、T17|
|/workflows/sync、/cron/workflows、/cron/meta-leads、/cron/meta-sync、/cron/identity-chain|沿用工作流、同步和任务锁。已有站内通知轮询及任务同步驱动预警，不增加外部任务注册或推送渠道。T14 T17 T38|

## 环境变量清单

以下状态仅描述本机隔离验证。生产全部未验证。不要把密钥、会话、签名原文或数据库连接串放进工单。配置应由负责人通过受控的服务端环境及原系统集成页面完成。

|分组|变量名与入口|隔离环境|
|---|---|---|
|MySQL 与会话|DATABASE_URL、AUTH_SECRET、WEBHOOK_SECRET、SEED_ADMIN_PASSWORD、DEFAULT_CURRENCY|已配置，种子口令仅测试|
|基础与代理|DEFAULT_TIMEZONE、NEXT_PUBLIC_APP_NAME、COOKIE_SECURE、PUBLIC_APP_URL、MEDIA_STORAGE_DIR|未验证，公司时区取 Setting|
|表单|META_APP_SECRET、META_LEAD_WEBHOOK_SECRET、兼容 META_LEAD_VERIFY_TOKEN、META_PAGE_ID、META_PAGE_ACCESS_TOKEN、META_GRAPH_VERSION。Meta 主页与表单授权、签名回调|待外部授权|
|广告|META_AD_ACCOUNT_ID、META_ADS_ACCESS_TOKEN、META_PAGE_ID、META_PAGE_ACCESS_TOKEN。广告接入、数据质量和逐日对账|待外部授权|
|Cloud API|META_APP_ID、META_APP_SECRET、META_EMBEDDED_SIGNUP_CONFIG_ID、WHATSAPP_VERIFY_TOKEN、WHATSAPP_PREFERRED_PHONE_NUMBER_ID、WHATSAPP_DEFAULT_OWNER_EMAIL。原 WhatsApp 接入页管理业务号及加密令牌|待外部授权|
|Gupshup|GUPSHUP_API_KEY、GUPSHUP_SOURCE、GUPSHUP_APP_NAME、GUPSHUP_WEBHOOK_SECRET、GUPSHUP_APP_ID。模板另需已审核内容|待外部授权|
|任务和通知|META_SYNC_SECRET、VAPID_PUBLIC_KEY、VAPID_PRIVATE_KEY、VAPID_SUBJECT。检查旧任务执行记录、时区和重复调度|未验证|
|转换回传|META_FEEDBACK_ENABLED、META_DATASET_ID、META_CAPI_ACCESS_TOKEN、META_CAPI_TEST_DATASET_ID、META_CAPI_TEST_ACCESS_TOKEN。保持关闭|待外部授权|
|翻译、模型与助手|DEEPSEEK_API_KEY、DEEPSEEK_BASE_URL、DEEPSEEK_MODEL、OPENAI_API_KEY、OPENAI_BASE_URL、AI_MODEL_MANAGEMENT_ENABLED、AI_MANAGED_CALLS_PAUSED、AI_ASSISTANT_ENABLED、AI_ASSISTANT_WRITES_ENABLED、AI_ASSISTANT_WRITE_EPOCH、AI_ASSISTANT_CANVAS_ENABLED。原模型管理与场景权限|待外部授权|

V3 工作日历及消息判定存放在 Setting.crmPolicy，无新增必需密钥。数据库回填演练另见部署说明。
