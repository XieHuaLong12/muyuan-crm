# 木远 CRM V4.1 · 评审与验收

2026-12-26　[独立分支与变更](https://github.com/XieHuaLong12/muyuan-crm/pull/104)　[当前 CI](https://github.com/XieHuaLong12/muyuan-crm/pull/104/checks)　[基线 main #103](https://github.com/XieHuaLong12/muyuan-crm/commit/bf9e54160d6b179193b2a594f36e107c0b1cacd9)

**可在隔离环境体验。未合并、未部署，整版尚未通过外部验收。** 建议先看[广告到报价的 6 步](sales-journey.md)，再看[业务号与社交归因的 7 步](AD-JOURNEY.md)，最后按[管理员和销售的界面](SCREENSHOTS.md)检查各自的工作流程。截图使用独立测试库，登录凭据只在交付电脑上单独保管。

## 完成状态

| 状态 | 本次证据 | 限制 |
|---|---|---|
| 已实现 | 47 项 P0 和 24 项 P1 均有代码入口、业务规则和核对依据。25 项新增、34 项改造、12 项保留复用 | 其中 37 项含待补的外部或实际场景证据，逐项列在[对照表](COVERAGE.md)末列 |
| 已隔离验证 | 500 项本地测试通过。Chrome 1,640 组、WebKit 324 组，体验版另复查 80 组。32 个跨模块场景中 30 个完成隔离验收 | X20 完成浏览器模拟，X32 完成站内路径。签名样本、平台适配器与模拟输入只验证程序逻辑 |
| 已在线验证 | GitHub 分支、PR 及 [Actions 记录](https://github.com/XieHuaLong12/muyuan-crm/pull/104/checks) 可核验 | 正式 CRM、生产数据与真实平台动作本次均无在线验收结论。没有部署记录 |
| 外部条件未满足 | [外部核验表](EXTERNAL.md)逐动作区分授权、确权、外部身份、平台回执、审核、设备和成本条件 | 外部表单、广告账号、WhatsApp 收发、主页与专业账号、私信及评论、私邀回流、实际模型调用、系统推送和实体设备等仍待验证 |
| 未完成 | X20 的真机检查和 X32 的真实外部联调，正式备份及生产对账、生产负载验证、合并和发布 | 需另行取得测试条件或发布授权。M14 语音与图片理解属 P2，保留编号，未实现 |

## 11 项交付索引

| 编号 | 内容 | 可复查材料 |
|---|---|---|
| 01 | 现有系统审计 | [审计与复用决策](AUDIT.md) · [旧页面、API、服务与调用方](INVENTORY.md) |
| 02 | 完整功能对照 | [按编号核对需求、入口、实现和测试](COVERAGE.md) · [32 个跨模块场景](SCENARIOS.md) |
| 03 | 新增、改造与保留 | [分类清单](COVERAGE.md) · [现有 51 个页面入口、212 个 API、169 个服务文件及权限](CURRENT.md) |
| 04 | 实际运行截图 | [桌面、手机、登录和操作实测](SCREENSHOTS.md) · [广告到报价](sales-journey.md) · [出处、反查与撤销](AD-JOURNEY.md) |
| 05 | 数据库增量 | [七个迁移与 135 个模型的数据字典](SCHEMA.md) · [既有数据升级及旧版回读](OPERATIONS.md) |
| 06 | API 和环境变量 | [44 个新增 API、权限、开关与既有入口](CONFIG.md) · [参数样例](../../.env.example) |
| 07 | 各平台授权 | [资产及动作要求](EXTERNAL.md) · [逐资产留证 CSV](external-checklist.csv) · [社交接入](social.md) · [WhatsApp 事件](wa-events.md) |
| 08 | 自动化及浏览器 | [结果、修复与复跑](QA.md) · [键盘操作与负载复核](RECHECK.md) · [逐项数据](browser-results.json) · [销售回归](sales.md) · [指标和费用口径](metrics.md) |
| 09 | GitHub 与 CI | [PR #104](https://github.com/XieHuaLong12/muyuan-crm/pull/104) · [最新检查结果](https://github.com/XieHuaLong12/muyuan-crm/pull/104/checks) · [工作流](../../.github/workflows/ci.yml) |
| 10 | 未完成与阻塞 | [按场景说明差距](SCENARIOS.md) · [待办条件与证据](EXTERNAL.md) |
| 11 | 发布与回滚 | [冻结、备份、迁移、核账、灰度及回退规则](OPERATIONS.md) |

## 体验和数据边界

- 从登录后的今日队列进入收件箱。切换业务号时同时核对账号、收件人、草稿、附件和受众提示。报价先保存为草稿。用销售账号复查资料范围、深链和费用入口。
- 示例库包含 2026 年 12 月 1–20 日的分析样本。跨币种金额拆分显示。无数据、缺口、无权限、平台不可用和未执行外发是不同状态。没有外部回执时不要登记为已送达。
- 社交接入选用 Facebook Login 及关联主页的 Instagram 专业账号。WhatsApp 业务号、官方共存和本地设备分别核对。已有聚合 AI 结果若缺少逐条来源且涉及撤回或不明历史，保守隐藏受影响的派生内容，原记录继续保留。详见[事件说明](wa-events.md)。
- 本地演练仅覆盖隔离数据和本地文件，未读取或备份生产库。上线必须重新核对实际版本和配置，取得可还原的备份，先在生产副本验证兼容性。任何生产变更、真实外发、预算调整与付费调用均不在本次执行范围。
