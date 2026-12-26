# 木远 AI 模型管理与费用核对

## 接入与恢复

工作分支 `codex/ai-assistant-v13`，基线 de83bd5 只有原 DeepSeek 调用、翻译缓存、业务校验与分析结果存储。保留原有代码入口、新旧客户口径、权限、分析游标与人工覆盖。迁移 `20261225022000_ai_model_management` 增加 `AiConfig`、`AiBudgetPeriod`、`AiUsageLog`、`AiConfigAudit` 四表。场景路由随版本原子发布，同一公司系统键为 `system`，无需另建账号、执行种子、回填历史费用或改旧表。旧的 12 项配置读取时只补四项停用的默认值；读取不改版本、余额或原配置。

1. 先在备份恢复出的隔离库执行仓库的增量迁移，核对数据库指向、账期时区、系统设置、原消息和登录流程。所有站点进程和后台任务使用同一数据库、开关与签名密钥。保留原应用制品和环境快照。
2. 按表配置服务器环境，重启各实例。进入管理员的「设置 → 公司设置 → 其他设置在哪里 → AI 模型管理」。普通销售没有入口，直接访问会转到销售台，管理 API 拒绝其请求。只打开管理入口时，既有 DeepSeek 业务处于兼容模式，可能产生原渠道费用，费用不会补记进新账本。
3. 在「服务商」核实密钥检测与官方端点。「检查配置」不发推理请求。要实际测试，先在「用量与预算」设置该服务商的有效原币账期。只有获得扣费授权后再单击「发送测试请求」并确认。该操作发送独立合成样例，默认 256 输出 token，上限 20 秒，每人每服务商一分钟至多三次，记入连接测试。更换密钥、端点、模型或强度后，历史测试结果不可作为当前连接证明。
4. 启用服务商后在「场景与模型」按行选择开关、模型、推理档位、输出上限和超时。展开变更比对与外传范围，确认后「保存并生效」。发布后只走选中路由。无密钥、预算、可用组合或已暂停时不能用旧兼容通道兜底。后台超过路由启用/切换边界的历史记录跳过或待人工复核，避免将既有资料投至新厂商。冲突返回 409，先刷新比对再提交。
5. 停用单项时修改该行并发布。暂停所有推理可用管理页按钮或服务器紧急开关。暂停后待在途请求完成，核对剩余预占和待核对明细。可从变更记录载入历史场景并重新发布；预算与暂停状态独立。代码回滚时保留新增表及审计，先禁用后台执行和助手、阻断外部推理，再回退制品。旧版本不会识别新预算与暂停设置，需继续关闭旧密钥或旧调用出口，避免额外扣费。恢复后核对原账本、幂等记录、版本、暂停状态和客户数据再放开推理，禁止自动重发未明请求。

| 变量 | 服务器行为 |
| --- | --- |
| `AI_MODEL_MANAGEMENT_ENABLED` | 缺省关闭，仅精确值 `true` 开启。关闭时不读模型管理表，旧 12 场景按原 DeepSeek 配置，4 个助手场景禁止走兼容通道。 |
| `AI_MANAGED_CALLS_PAUSED` | `true` 阻止新增模型请求，含旧兼容路径与合成测试。人工流程、独立翻译规则和既有缓存仍可使用。 |
| `AUTH_SECRET` | 复用 CRM 鉴权密钥，生成操作编号、输入摘要及连接测试签名。各实例保持一致；轮换时须考虑会话与幂等摘要失效。 |
| `OPENAI_API_KEY`、`DEEPSEEK_API_KEY` | 可单独配置。只从服务器读取，不使用 NEXT_PUBLIC 变量，浏览器只有已配置状态。 |
| `OPENAI_BASE_URL`、`DEEPSEEK_BASE_URL` | 推荐留空。托管只接受官方根地址 `https://api.openai.com/v1`、`https://api.deepseek.com`，拒绝重定向、代理地址和客户端传入的 URL。 |
| `DEEPSEEK_MODEL` | 兼容路径使用的旧模型。未知型号首次发布前需另选。托管调用的实际绑定以数据库为准。 |
| `AI_ASSISTANT_ENABLED`、`AI_ASSISTANT_WRITES_ENABLED`、`AI_ASSISTANT_CANVAS_ENABLED` | 各自控制助手入口、业务预览写入与画布。场景路由不会提升用户权限或开启写入。 |

## 场景、权限与费用

| 场景 | 原服务或用途 |
| --- | --- |
| translate_in / translate_out | 入站译文先用原文、缓存和已有独立翻译；出站译为客户语言，仅填入输入框 |
| quick_reply_translate / reply_draft / reply_polish | 常用回复多语言、草稿和话术优化，修正稿单独预占；不负责发送 |
| customer_intelligence / demand_extract / lead_grade | 客户增量判断、需求提取与线索评级 |
| outreach_match / outreach_quality | 触达匹配与回复质量，保留原有规则和人工处理 |
| boss_brief / ad_insight | 原口径经营简报与广告洞察 |
| assistant_plan / assistant_analyze | 解析本轮指令、分析授权聚合证据 |
| assistant_canvas / assistant_report | 画布局部创作、根据工作记录与指标起草报告 |

业务由服务端选择场景并先查权限。托管请求经 `services/ai/gateway.ts` 发送。固定 JSON 对象协议，独立响应解析与本地校验，不开启厂商工具、流式、额外模型或自动重试。请求正文有字段过滤、文本脱敏和翻译占位还原，仍可能含客户对话或业务信息，开启前请核实公司对外传输授权。新账本不保存提示词、聊天原文、响应原文、厂商密钥或思维链；人工核对只填写不含敏感信息的凭证编号、理由和原币金额。无自动清理任务，待核对及未结算记录不得清理。

- 原币按服务商分账。OpenAI 使用 USD，DeepSeek 使用 USD 或 CNY，币种应与实际厂商结算一致。数据库遵循项目 DECIMAL(14,2) 规范，以一千万计账单位表示一原币。最小分辨率为 0.000000001，单账期上限 **99999.999999999** 原币，界面与 API 采用十进制字符串，无跨币抵扣。一次性账期左闭右开，到期停止。月续按公司时区锚定日期，短月取月末，次月恢复锚点，未用余额不滚存。
- 可用金额等于上限减已结算再减预占。待核对属于预占，不另扣。每期 80%、90%、95%、100% 各一次后台警戒。预占以序列化请求 UTF-8 字节数另加 4096 协议余量、最大输出及最不利费率估算，超长输入拒绝。短事务锁公司配置行，幂等键为作用域、操作摘要和步骤，授权复查后发出请求。HTTP 不持有数据库事务。
- 收到有效 usage 按预占时的价格快照回原账期结算，推理 token 包含在输出内，不重复收费。超过预占时按实际量结算并暂停原账期。明确未发出才释放。请求超时、缺少核心用量或异常中断超过 120 秒时，保留金额，在「调用与变更记录 → 待核对」按厂商证据一次性核销。未确认前禁止以重试替代核对。费用估计不等同厂商余额；其他应用、自动充值、延迟、协议差异或错误的结算币种会造成偏差。
- 用量包含模型测试。兼容期旧调用没有新账本数据。管理接口根路径为 `/api/settings/ai`，GET/PUT 读取和发布，GET 子路径 `usage`、`calls`、`audit`，PUT `budget`、`pause`，POST `test`、`reconcile`。均验证管理员身份，变更需同源 JSON，配置写入带 expectedVersion。

## 官方资料与验证范围

静态目录使用 `2026-12-25.standard` 核对版本。模型与档位在 [lib/ai-scenes.ts](../lib/ai-scenes.ts)，费率、缓存规则与节假日在 [pricing.ts](../services/ai/pricing.ts)。发布前重新核对账户权限、端点、可用组合、价格和例外日期；变价时更新代码与版本，保留旧账本价格快照。下表是每百万 token 的参考费率，不代表实际账单。

| 模型 | 原币 | 普通输入 | 缓存读 | 30 分钟写 / 12 小时写 | 输出 |
| --- | --- | ---: | ---: | ---: | ---: |
| gpt-6-luna | USD | 0.10 | 0.01 | 0.125 / 0.25 | 0.50 |
| gpt-6.2-sol | USD | 2 | 0.10 | 2.5 / 5 | 10 |
| gpt-6.3-astra | USD | 8 | 0.40 | 10 / 20 | 40 |
| deepseek-flash | USD | 0.30 | 0.006 | — | 1.20 |
| deepseek-flash | CNY | 2 | 0.04 | — | 8 |
| deepseek-v4-pro | USD | 1.32 | 0.044 | — | 3.96 |
| deepseek-v4-pro | CNY | 9 | 0.30 | — | 27 |

- [OpenAI 标准定价](https://developers.openai.com/api/docs/pricing)、[推理配置](https://developers.openai.com/api/docs/guides/deployment-checklist)、[Luna 模型](https://developers.openai.com/api/docs/models/gpt-6-luna)、[缓存](https://developers.openai.com/api/docs/guides/prompt-caching)、[结构化输出](https://developers.openai.com/api/docs/guides/structured-outputs)。Responses API 使用标准档、非流式、store=false，输入超过 272000 时本地按输入和缓存两倍、输出 1.5 倍计算，缺少缓存拆分时保守估计。
- [DeepSeek 美元价](https://api-docs.deepseek.com/quick_start/pricing/)、[人民币价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)、[思考模式](https://api-docs.deepseek.com/guides/thinking_mode/)。表列高峰价，非高峰按半价估算；北京时间周一至五 09–12、14–18，排除已标明法定节假日。按 [法定假日办法](https://app.www.gov.cn/govdata/gov/202411/12/521605/article.html)、[2026 年节假日安排](https://www.kashi.gov.cn/ksdqxzgs/c115966/202511/563700be05434fc6b7cc5e032476ffe9.shtml)、[2027 年节假日安排](https://www.forestry.gov.cn/lyj/1/szxx/20261105/695102.html)维护 2026、2027 法定日期。调休日与后续年度未明确的工作日按峰段保守估算，仍须核实厂商账单。
- 本次验证使用独立 MySQL 测试库、任务包合成数据与进程内模拟厂商 HTTP 响应，未触发真实扣费、向客户发送消息或部署生产。正式账号可用性、费用及模型回复质量未实测。仅在基线 33 项迁移的隔离库单独运行 `tests/ai-management-upgrade.ts`，迁移后运行 `tests/ai-management.test.ts` 与 `tests/assistant-measures.test.ts`。Chrome UI 脚本 `scripts/ai-management-ui.mjs` 要求本机隔离应用、合成登录账号、空密钥、全部场景停用、`CONFIRM_LOCAL_UI_TEST=true` 及 `TEST_SCREENSHOTS`，可设 `TEST_UI_PORT`、`PLAYWRIGHT_MODULE`、`TEST_CHROME`。

旧制品切换演练使用 `scripts/ai-management-rollback.mjs`。该脚本限指定本机 muyuan_upgrade_test 升级库、空模型密钥、已有 33 迁移基线的本机构建。登录只读取合成客户；结束后须再执行 `scripts/assistant-upgrade-check.mjs check` 核对版本、预算、幂等记录与客户数。

## V4.1 翻译与连通性排查

「已配置密钥」只检查服务端配置。「所选组合测试通过」绑定服务商、密钥、端点、模型及推理强度。请先查看同一时间、同一场景的调用记录。连通性测试使用合成样例，可能计费，测试组合可以与已发布的入站翻译组合不同。不要通过反复点击来诊断。旧日志中的 `PROVIDER` 只表示上游失败或未返回预期的状态，不能直接推断为密钥过期或预算不足。

OpenAI Responses 的 JSON 模式使用两条输入消息。开发者消息包含输出格式与任务要求，用户消息只含处理过的业务输入。单次请求不自动重试，也不改投其他模型。新记录仅保存允许的错误分类，按提示核对服务商权限、参数、上游计费或限流。旧记录、原始聊天和「待核对」预占保持不变。已缓存的翻译失败需在确认服务恢复及费用授权后，按消息单独点击「重试翻译」。重试会调用当前服务，不会把译文发给客户。
