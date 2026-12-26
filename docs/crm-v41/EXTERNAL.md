# 外部条件与逐动作验收

**总状态为外部条件未满足。** 这里的空缺均指本次开发未取得可用的测试授权或实体设备，不能据此推断企业现有生产账号没有权限。没有生产访问或审核结果可供结论。下列每一行对每个实际资产分别留证，读、写、编辑撤回和回流分开判定。配套 [逐资产空白核验表](external-checklist.csv) 可下载填写。测试身份不得使用真实客户。

## 需要使用方安排的条件

1. 选定隔离测试用 Meta 应用和 HTTPS 测试域。准备有管理权限的企业授权人、获准测试主页、关联的测试 Instagram 专业账号、测试 WABA 和号码、只读广告账号、测试表单以及外部测试身份。X22 的混合场景需要两主页、两专业账号和两业务号。记录实际任务、应用版本、应用发布和审核状态与成员角色。
2. 在平台控制台或受保护的服务端环境配置[变量和回调](CONFIG.md)。社交资产走站内官方登录，按页面勾选目标资产。不要发送密码、Cookie、令牌或私钥给开发人员。必要配置应通过托管平台的密钥管理设置。
3. 先核验读取、订阅、签名消息、身份范围和缺口。逐项明确测试对象、动作和费用上限后才可做外发或计费测试。禁止把测试授权扩展到生产客户、真实广告预算或正式数据集。
4. 准备安装版 iOS / Android 或实际使用的移动设备进行 PWA、后台推送、中文输入、放大字体和返回测试。若实际使用其他原生客户端，单独列兼容性结果。本次改造的客户端是现有 Web / PWA。
5. 用户体验后另行批准合并和 Hostinger 发布。体验授权不包含上线、改生产业务配置或创建正式调度。

## 按场景核对

|项目|需具备的能力和证据|当前边界|
|---|---|---|
|企业主页与专业账号发现|每个授权主体、登录方式、应用归属、主页任务、授权范围、实际资产列表、授权到期日。核验 `pages_show_list` 和 `pages_manage_metadata`|按项目当前选用的 Facebook Login 关联主页，独立 Instagram Login 令牌不可混用|
|Messenger|`pages_messaging`、`pages_read_engagement`，逐主页登记 messages、回声和状态字段。外部身份发入，按原账号人工回，核实官方回执、请求来源、原生回复及超窗|平台无响应权限或无法证明对话归属时禁止代发，见 [Messenger 私下回复](https://developers.facebook.com/documentation/business-messaging/messenger-platform/discovery/private-replies)|
|Facebook 帖子、广告评论|读取所需 `pages_read_engagement`、`pages_read_user_content`，写入所需 `pages_manage_engagement` 与对应主页任务。逐项测 feed、父子评论、公开回复、点赞、隐藏与恢复、广告归因证据|单次私邀单独核对 `pages_messaging`、目标资格、时限及直接回流证据。相同帖不自动认定广告|
|Instagram 专业账号|逐一确认绑定主页、`instagram_basic`、`instagram_manage_messages`、`instagram_manage_comments` 和相关主页权限。分别测试 messages、comments、私信请求、原帖、媒体、Reels、推广评论、公开回复、私邀、回流、撤回|没有个人账号接入或 IG 点赞。受限字段和直播状态不明时保持不可用，见 [Instagram 私下回复](https://developers.facebook.com/documentation/instagram-platform/private-replies)|
|WhatsApp Cloud 与共存|核对 [嵌入式注册](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation/)、[WABA](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/)、业务组合、号码 ID、`whatsapp_business_management`、`whatsapp_business_messaging` 与所用流程的附加权限，确认实际订阅与签名|逐号测试进线、媒体、回复与回执、编辑撤回、原生回声和停用。历史回补及共存需平台支持。原生端同步设备与官方授权单独测|
|Gupshup|明确 App ID、应用名、授权号码、密钥、回调、审核通过的目标语模板及测试收件人|保留供应商原有配置方式。仅当前应用对应号码可用该模板。选择其他业务号不能借用|
|Meta 表单|表单和主页对应关系、leadgen 订阅、`leads_retrieval`、线索访问管理权限、正确的主页凭据和真实签名回调|分开验证网页表单、广告直达 WhatsApp、旧客户多次询盘和次日补偿，缺证据留待确认|
|广告账户与素材|每户 `ads_read` 或实际所需的只读范围、资产分配、账户 ID、时区和原币。对同一已结束日期核对 Insights 日消耗、素材、客户和订单|仅有素材读取失败不能当作零消耗。禁止变更预算或投放。回传另用测试数据集和独立授权|
|翻译、推荐、润色|主翻译服务、备用 AI、模型、场景权限、预算、错误类和最后成功时间。单独确认允许的测试用量，只用脱敏样本|无付费调用。不能确认原线上 PROVIDER 失败根因、模型余额、质量或时延。仅确认隔离故障处理与接口逻辑|
|设备与通知|在实际设备接受通知、应用关闭后接收、唤起到正确会话或评论、手势后退、键盘、字体、撤权、切换账号和订阅清理|Chrome 模拟和站内通知已验，不能推断 iOS 或 Android 的系统推送已达|
|正式上线|实际部署提交、正式备份恢复证据、迁移前后对账、流量切换、重复事件和监控|没有生产部署证据。按[部署方案](OPERATIONS.md)另行批准|

有关社交登录、回调和功能条件，逐项对应的官方参考链接见[社交接入明细](social.md)。正式验证先核对实际应用所用版本和该账号的后台状态。平台支持有差异时禁用受影响操作，继续显示其他可用能力。原生平台手动处理后，只有可核对的回执才能结算 CRM 待办。
