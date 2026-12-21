# Meta 广告归因对账与回传验收

管理员从「广告效果 → 逐日对账与回传诊断」进入 `/analytics/ads/reconcile`。逐日对账、历史补拉、回传诊断分别读取平台数据、检查同步范围、检查转化事件。管理页不会自动发送转化事件。数据库升级和回退见 [迁移说明](META_P0_MIGRATION.md)。

## 接入前由账户管理员确认

已有配置可复用。请在服务器私有环境变量中填写密钥和令牌，避免放进截图、聊天、日志或 Git。外部授权与定时任务必须在实际部署环境确认。

| 能力 | 需核对的配置及权限 | 验收方式 |
|---|---|---|
| 花费与购买指标 | `META_AD_ACCOUNT_ID`、`META_ADS_ACCESS_TOKEN`。系统用户能读取对应账户，具备 `ads_read` | 在设置中同步一次，核对广告账户、币种、时区。对照已结束的一周和同一广告组归因设置下的 Ads Manager 导出 |
| 表单 | `META_PAGE_ID`、`META_PAGE_ACCESS_TOKEN`、`META_APP_SECRET`、`META_LEAD_WEBHOOK_SECRET`。确认主页线索访问权限、`leads_retrieval` 和 `leadgen` 订阅 | 管理员查看 `GET /api/meta/leads?live=1`。用测试表单检查入库时间和广告 ID，核对未匹配及冲突记录 |
| 点击 WhatsApp 广告 | 同一业务的主页 ID、WhatsApp 业务号码、数据集和广告账户。需有包含真实 referral 的业务消息 Webhook | 确认提供商能传递 `source_type=ad`、广告来源及 `ctwa_clid`。在授权测试环境检查真实点击样本，纯聊天记录无法还原缺失的点击标识 |
| 可选的合成测试 | `META_CAPI_TEST_DATASET_ID` 必须独立于正式数据集。可填 `META_CAPI_TEST_ACCESS_TOKEN`，留空时复用具备该测试集权限的现有 CAPI 令牌 | 从测试数据集的 Meta 事件管理工具获取测试事件代码。手动选 Lead、QualifiedLead 或 Purchase，核对事件 ID。合成测试验证投递通路，无法验证真人匹配或 WhatsApp 归属 |
| 正式回传 | `META_DATASET_ID`、`META_CAPI_ACCESS_TOKEN`，确认数据集写入权限及对应账户。默认关闭 | 先检查待发和过期队列，确认真实业务回传范围和授权后再设 `META_FEEDBACK_ENABLED=true` 并启用调度。旧未连接事件可能被重新投递 |
| 自动任务 | `META_SYNC_SECRET` 通过请求头 `x-cron-secret` 提供 | 核对每 6 小时 `GET /api/cron/meta-sync`，每 5 分钟 `POST /api/cron/meta-leads`。正式回传需另配 `POST /api/cron/identity-chain`，JSON 为 `{"kind":"feedback"}`，建议每 5 分钟检查。默认分析任务不会投递 |

## 管理接口

下表仅允许管理员调用。时间范围包含首尾两天。所有日期使用广告账户的自然日。跨时区 CRM 时间按发生时刻换算到同一账户时区。金额以原币十进制字符串返回。

| 方法和路径 | 输入 | 结果与边界 |
|---|---|---|
| `POST /api/meta/sync` | `{"kind":"ads"}` | 更新账户、目录和截至昨天的 30 个完整自然日。系列和广告日、平台、国家、小时使用同一区间 |
| `GET /api/meta/ads/history` | `from=YYYY-MM-DD&to=YYYY-MM-DD` | 最多 366 个已结束的自然日。按日提供广告、平台、国家、小时四个维度的状态、记录数和检查时间 |
| `POST /api/meta/ads/history` | `{"from":"2026-01-01","to":"2026-03-31"}` | 每次处理最长 30 天。成功后以 `data.nextFrom` 为下一段起点，保留原截止日期，直至返回 null。管理页自动逐段执行，可在批次间暂停。部分或全部失败返回 502，检查失败原因并从 `data.retryFrom` 重试 |
| `GET /api/analytics/ads/reconciliation` | `from`、`to` 必填，`adId`、`page` 可选 | 最多 31 天，每页 50 行。按日、广告和原币列出平台指标、CRM 留资及匹配、有效客户、订单和成交回传状态 |
| `GET /api/advertising-feedback` | `status`、`eventName`、`orderId`、`page` 均可选 | 每页 25 行。全队列积压、最早入队年龄、卡住的投递、失败原因和下次尝试时间。不返回事件原文、联系方式或点击标识 |
| `POST /api/advertising-feedback/retry` | `{"id":"回传记录主键"}` | 仅向正式数据集即时重试这一条 FAILED 事件，复用原事件 ID。重试前核对时间、客户、点击与最新成交，拦截已发、取消、过期和并发重复请求 |
| `POST /api/advertising-feedback/test` | `{"testEventCode":"TEST12345","eventName":"Lead"}` | 显式发送合成测试事件。只接受独立测试数据集，使用合成联系方式和随机 ID，Purchase 使用测试金额 1 USD。不读取真实客户，不写入正式队列 |

### 解读对账结果

- 平台购买次数、金额、ROAS 来自广告日 Insights 的 `actions`、`action_values`、`purchase_roas`。优先取跨渠道购买合计，同一指标不会把购买及其别名相加。缺失字段保留未知，不用 CRM 成交倒推。
- 使用 `action_report_time=impression` 与 `use_unified_attribution_setting=true`。Meta 采用曝光日及广告组归因设置，而 CRM 按留资日和实际成交日，订单使用成交时锁定的末次广告来源。平台减 CRM 的差额用于定位待核对项。不要把单日差额直接当成漏单，也不要把平台成交与 CRM 成交加总。
- 只用广告日总数进行对账，不重复计入国家、平台、小时拆分。匹配留资按笔计，有效客户按每日每个广告去重。订单只计关联真实成交且已锁定广告、未取消的订单，同一笔订单的重复 Purchase 仅计一次。不同币种分列，跨币种不比较成交额。回传状态 SENT 仅代表平台接收，不能证明已匹配或已归因。
- OK 且记录数为 0 表示这次平台未返回记录。UNKNOWN 表示尚无覆盖证明。返回行数与历史存量不一致、购买扩展字段查询降级时标记 PARTIAL。失败的维度保留上次保存记录。部分同步或失败的广告日不计算差额。
- 已验签推送与 Graph 详情按同一条线索、主页和表单核对，仅在有依据时补齐时间和广告 ID。来源冲突进入待核对。已完成的旧线索仅在补拉或再次收到同一条时补缺，不重写已锁定订单。若需回看历史表单，可在 `POST /api/meta/leads` 使用 `{"action":"poll","days":30}`，最多 90 天，可能创建尚未入库的客户。广告历史补拉本身只同步广告数据。
- WhatsApp 转化使用 `business_messaging`、`messaging_channel=whatsapp` 和留资记录中的点击标识与主页 ID。缺失或错配会拦截并显示原因。若同一实例接了多个主页，先核对当前配置与实际来源，不能混用主页或数据集。
