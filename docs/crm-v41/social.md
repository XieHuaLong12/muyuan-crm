# Facebook 与 Instagram 收件箱交付记录

**2026-12-26，隔离验收。** 本地 MySQL、签名回调、权限、楼层、身份和事务测试通过。平台请求使用测试进程内断网适配器。没有接入获准的外部测试身份，没有给客户发消息、发布评论、修改广告、改变生产订阅或部署生产。每一项真实平台能力仍需单独取证。

## 基线与改动

基线为 `bf9e5416`。功能范围为 M15–M21、C10、G10–G11 和 X22–X32 的社交部分。WA 收件箱、模型生成、客户视图和分析由各模块集成。以下写明本模块能证明的范围。

|基线审计|实施与边界|
|---|---|
|表单回调已有 `/api/leads/webhook` 及别名 `/api/meta/webhook`，GET 验证不能依赖 Prisma。|保留 challenge、原始签名、旧表单幂等与失败重试。签名通过后独立分发社交子事件。兼容旧版登记的 `/api/whatsapp/webhook`。表单、社交互动、WA 各有独立的消费路径。|
|表单 token、广告账户及广告素材不含逐主页私信权限证明。|新增 `/settings/channels` 管理连接、业务身份、凭据轮换、成员、测试证据、回放与断连。WA 继续使用原有号码管理入口。|
|已有 WhatsAppConversation、WhatsAppReadState、CrmInbound、MessageTranslation 等绑定 WA 语义或主键。|社交数据按资产分区。主界面只有 `/messages`。共用会话列表、翻译、草稿、标星、备注、承诺和权限检查。评论以楼层为任务，私信以会话为任务。|
|已有 ContactIdentity、CrmChannel、客户范围、首联规则与 CustomerLeadAttribution。|复用号码去重、客户权限与身份服务。访客先留在收件箱，人工确认后才关联客户或确认询盘。无自动建档、无冒充表单、无自动转化回传。|
|广告以日事实核算，原有询盘可反查投放。|新增逐事件 adId、adName、source。保留同帖候选，不按帖子均分广告消耗或订单。不把后续广告入口追溯到较早消息。|

### 数据与操作边界

- 以现有 `system` 工作空间、应用、平台、接收资产和平台范围内的访客 ID 识别身份。同名、同头像、公开文本中的电话均不能触发合并。重新授权不能直接改绑业务身份，主体更换会撤销原成员资格。
- 销售须获指定账号权限，并受既有客户归属限制。未建档访客另设可见权。列表、计数、搜索、详情、同帖分页、媒体、任务、承诺、时间线和操作都在服务端重查范围。社交模块没有绕过范围的独立导出接口。
- 关联、建档、忽略、恢复、暂缓、撤销、询盘确认均先返回影响范围。5 分钟内携带同一份预览证明再提交，客户、授权、目标或版本变化均需重做预览。按选定入站消息关联已有询盘或写入带 `social:` 前缀的人工触点。撤销时解绑身份、回溯本次产生的触点和首联证据，仅恢复仍未被人工改动且符合条件的系统任务，保留历史审计和已冻结单据。
- 评论详情展示普通帖、推广帖、广告帖、Reel、快拍、直播或未知，发布时间独立取自原帖。原帖、父层、子回复、当前评论和同帖其他楼层各按同资产和权限查找。缩略图需明确点击才读取。没有可信链接时复制原帖或评论 ID。缺字段、无权限、已删除和签名链接失效均有明确提示。帖子删除后销毁可展示内容并停止搜索、待办与外发，只有原本有权的人可见删除提示。
- 仅接受官方 HTTPS 内容路由及允许的查询字段。排除跳转器、凭据、非本平台或伪装域名。媒体下载服务校验授权、受信 CDN、格式、体积和版本，禁止重定向。封面限 2 MB 的 PNG、JPEG、WebP，校验文件头，不保存原始图片。消息附件限 12 MB，强制下载并禁缓存。前端拿不到 token 或签名 CDN 地址。
- 发送需独立的环境开关、账号开关、成员写权、动作权限、订阅、当前窗口、禁联规则、二次确认及可核实对象。公开回复前核对目标、正文、原帖归属和公开性，统一拦截隐私或未核实报价。IG 私邀另需操作者核查原平台。查看和翻译不会清待办。公开回复、私邀、私信、点赞、隐藏、内部忽略独立记录，未提供删评和封禁。
- 幂等键按操作人与请求编号隔离，私邀有单目标并发保护。发送前保存将覆盖的消息序号和编辑版本。后到或发送过程中被编辑的消息继续待回。发件超时进入 `UNKNOWN`，仅依据精确回执或服务端向平台核对账号、目标、原文和时间后结算。重复回声不重复记首联，纯文本相同不足以结算。私邀回流只接受同资产、有明确引用的真人入站证据。

## 接入配置与外部核验

所有值在部署端的机密管理或运行环境中配置。不要把 token、应用密钥、验证码或带授权码的完整回调 URL 放进 Git、截图、聊天和请求日志。反向代理应屏蔽 OAuth 回调查询串与验签头。

|变量|设置方式与作用|
|---|---|
|`CRM_ISOLATED`|体验库设 `1`，阻止社交 Graph 请求和外发。隔离库仅允许专用本机 `*_test` 数据。|
|`SOCIAL_GRAPH_ENABLED`|默认关闭。仅显式 `true` 且未隔离时允许官方授权、核验、订阅、历史和主动媒体读取。|
|`SOCIAL_SEND_ENABLED`|默认关闭。需单独显式设 `true` 才允许进一步按账号启用人工发送及平台操作。体验库始终禁止。|
|`META_APP_ID`、`META_APP_SECRET`|同一 Meta 应用的数字 ID 与服务端密钥。后者用于 OAuth、回调原文签名与撤权校验。不得借用表单 Page token。|
|`META_GRAPH_VERSION`|沿用 `lib/meta-graph.ts`，默认 `v26.0`。把已核准版本固定在环境中，授权记录保存版本。官方部分页面已展示 v27.0 样例，本次未改现有系统版本。|
|`SOCIAL_OAUTH_REDIRECT_URI`|在应用后台完整登记 `https://你的可信域名/api/inbox/social/oauth/callback`，禁止额外查询串、片段、用户名或密码。|
|`SOCIAL_LOGIN_CONFIG_ID`|可选。采用后台预配 Facebook Login for Business 时填写数字配置 ID，核对配置实际授权范围。未设置时按勾选用途申请权限。|
|`META_LEAD_WEBHOOK_SECRET`|沿用现有 challenge 验证值，兼容旧名 `META_LEAD_VERIFY_TOKEN`。与应用密钥用途不同。|
|`AUTH_SECRET`|复用现有服务端加密密钥保护账号令牌、待选资产、待处理正文与媒体引用。单独安全备份。轮换前须评估所有既有加密数据并先在隔离副本验证。|
|`META_SYNC_SECRET`|可选的本地恢复接口认证。由调度端放入 `x-cron-secret`，不传 URL。本次未创建或启用生产定时任务。|

### 逐项授权

1. 管理员在「设置 → 渠道账号」选择平台和用途。当前统一采用 Facebook Login 接入企业主页及已关联主页的 Instagram 专业账号。个人账号、独立 Instagram Login 和其他登录路径的令牌不能混用。[Facebook 登录流程](https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow/) 与 [Instagram 的 Facebook Login 路径](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/)。
2. OAuth state 绑定发起管理员，哈希存储、单次使用、10 分钟有效。服务端处理授权码、短期凭据升级、`/me/permissions` 与 `/me/accounts` 分页。候选账号加密保存 10 分钟，管理员逐一选择并确认品牌。[长期凭据](https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived/) 与 [主页列表](https://developers.facebook.com/docs/graph-api/reference/user/accounts/)。
3. 向 Meta 配置 HTTPS 回调 `/api/meta/webhook`，保留既有 leadgen。按应用后台对象设置实际字段，另核对主页安装与订阅。Facebook Login 下的 IG 通过所关联主页的 `subscribed_apps` 和 Page token 订阅。读取既有字段后求并集，不能确认旧字段时中止写入，写后再核实。[主页订阅](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-pages/)、[Instagram 订阅](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup)、[Instagram 字段权限](https://developers.facebook.com/documentation/instagram-platform/webhooks/fields)。
4. 在应用后台按需完成业务验证、App Review、Advanced Access、发布状态和外部测试身份授权。后台登记编号仅记录人工依据。先按账号核对资产、读取能力和订阅，再开启只读接收。启用写操作还需近期读取核验、实际回调、无未处理同步缺口、总开关及管理员逐账号确认。[权限与审核条件](https://developers.facebook.com/docs/permissions/reference/pages_manage_engagement/)。
5. 另行设置取消授权回调 `/api/meta/webhook/deauthorize`，用平台签发的表单 `signed_request` 验证主体和签发时间。撤权后禁用对应资产、令牌、成员和待处理消费，清理待选凭据、媒体引用、草稿及翻译。业务留存、用户数据删除请求和法律确认需独立核验，撤权接口不能充当 [Meta 数据删除回调](https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback/)。

|平台与动作|本实现申请或检查的条件|真实验收|
|---|---|---|
|Facebook 主页发现与安装|基础 `pages_show_list`、`pages_manage_metadata`，核对账号 ID、Page token、可用任务及应用归属。|等待每个主页及获批应用|
|Messenger 收信、历史、发信|申请 `pages_messaging`、`pages_read_engagement` 与基础权限。订阅 `messages`、`message_echoes`、`message_deliveries`、`message_reads`。发送需 MESSAGING、唯一对应会话与 `is_owner=true`，常规 24 小时窗口。[会话与历史限制](https://developers.facebook.com/documentation/business-messaging/messenger-platform/conversations)、[消息发送](https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages)。|收信、历史、回复、回声、送达和已读分别待测|
|Facebook 评论及公开操作|读权限 `pages_read_engagement`、`pages_read_user_content`，字段 `feed`。公开回复、点赞、隐藏与恢复另需 `pages_manage_engagement`、MODERATE 或 MANAGE 任务及目标允许。无法判断 `is_private` 时拒绝公开处理。[Page Feed](https://developers.facebook.com/docs/graph-api/reference/page/feed/)、[评论字段](https://developers.facebook.com/docs/graph-api/reference/comment/)、[主页事件与广告评论](https://developers.facebook.com/docs/graph-api/webhooks/reference/page/)。|普通帖、推广帖、不可公开展示的广告帖及子回复逐项待测|
|Facebook 评论私邀|额外检查 `pages_messaging`、MESSAGING、`can_reply_privately`、个人目标和已用次数。普通评论最多一次，达到 7 天即关闭。平台端已发不可再发。[Facebook 私下回复](https://developers.facebook.com/documentation/business-messaging/messenger-platform/discovery/private-replies)。|名额、回执及同资产真人回流待测|
|Instagram 专业账号消息|基础权限和 `instagram_basic`、`pages_read_engagement`、`instagram_manage_messages`，核对所关联主页、MESSAGING 和 `messages`。普通回复要求会话响应权和窗口。[Instagram 消息](https://developers.facebook.com/docs/messenger-platform/instagram/features/send-message/)。|私信、请求、媒体、历史、发送及原生已回待测|
|Instagram 评论与原帖|基础权限和 `instagram_basic`、`pages_read_engagement`、`instagram_manage_comments`，字段 `comments`。核对 `owner`、`media`、父层、评论状态。支持可用的隐藏和恢复，不提供 IG 点赞。受限广告字段需按实际资产和应用权限另验。[IG 评论管理](https://developers.facebook.com/documentation/instagram-platform/comment-moderation)、[IG Comment](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-comment)、[IG Media](https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media)。|普通帖、Reel、广告与推广媒体、公开回复、隐藏恢复待测|
|Instagram 评论私邀|本流程同时要求消息权限和回流订阅。普通评论限 7 天内一次，操作前核对原平台并重读评论及媒体。直播状态不可核实时禁用。回信后再判断 24 小时窗口。[Instagram 私下回复](https://developers.facebook.com/documentation/instagram-platform/private-replies)。|私邀、拒收、回流与超窗待测|

孤立样例和管理员自测不能验证外部可用性。请用获准的企业测试主页和专业账号配合有权外部测试身份，每个资产单独记录品牌、脱敏编号、登录主体、Graph 版本、访问级别、实际通过的权限、回调字段、时间、请求或回执编号与限制原因。测试前需获得明确外发授权。尤其核验版本是否返回 `is_owner`、`is_private`、评论者标识、精确回流引用和真实广告字段。若平台缺少条件，保留受限状态与人工核对路径。

## 服务与 API

普通业务接口复用登录态、角色、Zod 和 `success/data` 响应。以下相对路径均位于 `/api/inbox/social`。普通列表和详情 GET 只查本地数据，不拉取平台、不修改状态。OAuth 回调和主动下载除外。

|方法与路径|输入及行为|
|---|---|
|GET `/accounts`|管理员读取本地账号、订阅、权限、投递及动作证据、成员、未决项和可恢复事件。|
|POST `/accounts`|管理员 `BEGIN`、`BIND` 发起并选择资产。其余操作带 `assetId, version`。支持 `PROBE, SUBSCRIBE, REVIEW, ACTIVATE, WRITE, GRANT, HISTORY, REPLAY, RECONCILE, RESOLVE_GAP, REVOKE`，涉及授权或变更的动作须确认。|
|GET `/oauth/callback`|同一管理员和 `state, code`，返回 303 到固定的渠道设置页，不回显凭据。|
|GET `/threads`|支持 `assetId, brand, platform, kind, status, category, highIntent, q, ownerId, tagId, grades, follow, postId, sort, group, cursor, limit`。状态可组合，评论可设 `group=POST`，按内部原帖 ID 分组，计数独立于分页。|
|GET `/threads/[id]`|局部消息 ID、正文及版本、授权版本、当前能力和原因、原帖及楼层、邀请回流与最近动作。按 `cursor, limit` 取历史。|
|GET `/threads/[id]/comments`|同帖子回复或其他楼层，传 `group=REPLIES` 或 `OTHER`，同时传 `version, authVersion`。支持受限游标和最多 30 条分页。|
|POST `/actions`|传 `threadId, version, authVersion, requestId, kind`。支持 `READ, SKIP, RESTORE, CATEGORIZE, VERIFY, PUBLIC, INVITE, DM, HIDE, UNHIDE, LIKE`。业务动作按需传 `reason, category, text, sendKind, confirmed`。返回 `PENDING, FAILED, UNKNOWN, DONE, SENT` 必须分别处理。HTTP 成功不能推断平台发送成功。|
|POST `/identities`|传会话及版本、`kind` 和相应目标。支持 `LINK, CREATE, DEFER, IGNORE, RESTORE, UNLINK, INQUIRY`。首次预览，复核后重传原参数和 `proof`。|
|POST `/cover`|明确点击后提交 `threadId, version, authVersion`，服务器核验归属后返回受限原帖预览。链接、发布时间、封面和正文变动按实际响应展示。[Facebook 原帖字段](https://developers.facebook.com/docs/graph-api/reference/page-post/)。|
|GET `/media/[id]`|通过本地消息 ID 主动下载，网络请求前后复查授权与内容版本。|

回调按 `entry` 与事件拆分，先持久化再异步处理。签名错误拒绝入库。未知事件保留脱敏诊断。可重放事件在队列存加密正文，处理终态清去正文。编辑、删除与创建分别去重，迟到创建不复活已删对象。明确转为私有的评论或帖子按撤回处理，事件队列仅保留定位信息，不写入新私有正文。历史补拉由管理员按账号和类型逐页执行。每次只读当前 API 的可见范围，不跟随第三方分页地址。会话最多读取最近 20 条详情，长期未活跃请求、广告专用帖子、被删除内容或不支持的附件可能不可读。手工结束缺口保留历史区间，不会把缺数替换成零。平台限流及网络错误实施按账号、按动作退避。[Graph API 限流](https://developers.facebook.com/docs/graph-api/overview/rate-limiting)。

### 兼容入口、补拉与授权变化

- 旧应用若把 Page 或 Instagram 回调登记在 `/api/whatsapp/webhook`，先按原始请求体校验完整签名。`leadgen` 进入表单队列的字段限于主页和表单标识、`leadgen_id`、`created_time`、`ad_id`。社交事件按接收账号加密排队。旧 `SyncJob` 不保存混合批次里的私信、评论或附件地址。两条路径独立入队，有一条失败即返回非成功状态，已接收的一侧可安全面对重投。Cloud WA 与 Gupshup 继续按原有提供方验签。
- 历史读取和签名回调分别去重，同一账号、消息类型和平台消息 ID 在收件箱共用一条记录。历史接口只证明平台有这条记录，不能单独判定真人身份、登记人工首联、清除待回或计入已确认私邀回流。之后收到同账号的签名入站，可补齐引用、媒体和逐条广告证据。已编辑的文字不回写，已删除的记录不复活，补齐退订指令后停发。
- 只有发件账号、目标会话或父楼层、消息编号、正文及回声证据匹配时，后到的原生回调才能核销对应历史发件。无法确认的记录保留 `REVIEW`。已知自动回复、其他应用发件与不明确回声不充当人工回复。
- 管理员核验时，若会话或帖子读取被平台拒绝，暂停对应一项的有效权限。更新授权版本，撤销该范围的队列正文、附件地址、草稿、翻译和过期资格。读取、附件、历史和未决核账同时受限。私信停权时同步清理评论下的私邀草稿，保留仍获授权的公开草稿。跨可见与不可见会话的访客关联、忽略和预览一并暂停。仍获授权的单条互动可独立处理。重新核验同一接口成功后按原授权上限恢复，保留中断区间与未决回执。单纯核验账号身份不会清除点赞、发件等单独受限记录。

服务进程异常退出后，可通过管理员「重放可恢复事件」，或在受控服务端 POST `/api/cron/social-replay`。后者每轮处理最多 100 条排队或到期事件、10 个资产的缓存清理，并移除过时待选凭据。超过 15 分钟未决的外发改为待核对，不会自动重发。只读资格核验超时可重新执行。此接口不会请求平台、拉取历史或发送客户消息。

## 数据库与回退

|增量迁移|验证要点|
|---|---|
|`20261226010000_social_inbox`|新增 SocialAsset、SocialGrant、SocialAuthorization、SocialVisitor、SocialPost、SocialThread、SocialReadState、SocialMessage、SocialEvent、SocialAction、SocialAudit 共 11 张表及索引外键。Customer 增加 Prisma 反向关系，原表列不变。|
|`20261226014500_social_message_source`|给新增的 SocialMessage 加可空 `source, adId, adName` 和广告时间索引。无批量回填，不依据会话最近一条广告倒推历史。|

上线前先记录应用版本、迁移状态、关键表计数、未决回执和最近正常回调时间。备份生产一致性数据库快照、私有附件、原配置和加密密钥，在隔离实例验证还原、旧记录读取及新迁移。仅用 Prisma 的增量部署流程，核查迁移记录、索引、外键与关键业务数据。先保持外发关闭，核对旧表单、WA 和广告读取，再按经审核的账号逐一启用。

如需回退，先关闭社交外发并停止新的授权和平台读取，记录仍在处理的请求，逐个核对未知回执。保留已签收的事件和操作证据。若原版本不能接收社交回调，应保留兼容的验签入队入口，或经授权暂停新增订阅并记录缺口，避免误伤已有 leadgen。回滚应用版本时保留新增表、列及数据，不反向删表、不覆盖生产数据库。后续先在隔离副本复核幂等、订阅和队列再恢复消费。本轮没有执行生产备份、迁移或回滚。

## 验收证据

- 代码检查为定向 TypeScript 与 ESLint，均通过。本地共享测试库发生 InnoDB 异常后，另建空白隔离 MySQL，执行全部增量迁移与测试种子。`tests/social-v41.test.ts` 的 22 个子场景及 1 个总测试通过。合并 `tests/meta-lead*.test.ts`、`tests/whatsapp-webhook.test.ts`、`tests/webhook-response.test.ts` 复跑为 61 项通过。`tests/gupshup-ctwa.test.ts` 另有 2 项通过，总计 63 项，0 失败、跳过或取消。此统计只覆盖列出的测试。Gupshup 发件用例首跑被体验环境禁发开关先行拦截，复测使用独立测试进程和内存请求替身，保留非本机网络阻断，不改变体验服务配置。
- 浏览器使用 Chrome，禁止非本地请求。通过真实入站处理链写入标明「隔离验收」的合成事件。页面没有从静态数组生成成功回执。渠道页检查搜索、刷新、账号深链、切换、授权受限提示、取消断连、成员变更落库并还原。1440、1600、1280、1250、1200、1100、1024、768、760、600、390、320 像素宽各核对 4 种界面状态，共 48 张。1280 宽另用 CSS 125% 缩放。无页面水平溢出、脚本错误和外部浏览器请求。
- 评论页在 1440×900、390×844、320×700 检查父层定位、展开子回复、返回子评论及 Reel。初测 390 宽父评论超出 53 像素，修复换行后所有宽度原帖卡、消息容器和页面均无横向溢出。320×700 需要纵向滚动查看完整原帖。未验证真实移动设备通知或平台侧回跳。

|场景|本地可复现结论|仍需的证据|
|---|---|---|
|X22|两主页、两专业账号、只读与越权、同名隔离、计数与媒体权限。|与 WA 联合体验及真实账号收发分项核验。|
|X23|主入口与旧 WA 地址的签名混合 leadgen、私信、评论，表单队列字段隔离、重放、乱序、删除优先、未知字段。|平台实际混合投递和回调延时。|
|X24|普通、推广、广告和 Reel，同帖 A/B 候选、按层归因、可信 URL、封面、删除，71 条评论跨批分页及三种排序。|真实广告评论可见范围，消耗由分析模块独立验证。|
|X25|三条评论和双消息私信按 3+1 待办结算，公开回复一条只变成 2+1。|目标平台真实回执。|
|X26|公开敏感内容拦截、授权或内容变更使旧稿失效。平台不可核实公开性或父层则禁发。|多受众生成与草稿全流程由统一收件箱模块验证。|
|X27|7 天边界、一次机会、直播限制、并发、24 小时窗口。|账号实际资格、拒收和平台端已发情形。|
|X28|按作用域确认访客、号码冲突、撤销错绑与首联恢复。|真实跨渠道主体由人工核对。|
|X29|历史先到后用签名回调补证，原生回复、回声、送达与已读、超时未知、后来信与发送途中编辑。|平台实际编辑、撤回与回声字段。|
|X30|FB、IG 分别停用私信或评论读取，核账与队列同步隔离。过期、退避、游标、历史不完整、恢复和缓存清理。|真实配额、订阅中断与可恢复历史范围。|
|X31|单次私邀的精确同资产回信证据及排除不明确关联。|成熟分母和日消耗由分析模块验收。|
|X32|单次 OAuth、逐资产确认、只读开关，以及模拟手机尺寸的父子楼层导航。|外部测试身份、真实手机通知与平台收发分别阻塞，不能据此判为真实联调通过。|

[渠道总览](social-assets/channels-1440.png) · [窄屏渠道](social-assets/channels-390.png) · [授权向导](social-assets/channels-connect-1440.png) · [成员权限](social-assets/channels-members-1440.png) · [推广帖与父层](social-assets/social-parent-1440.png) · [窄屏 Reel](social-assets/social-reel-390.png)
