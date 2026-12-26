# 浏览器实测截图

本页提供 **30 个页面或状态、92 张双角色截图、15 张操作截图和 2 张登录截图**。使用本机生产构建、Chrome 159 和独立的 MySQL 测试库。尺寸为实际截图像素。手机版使用触屏视口模拟，未代表 iPhone 或 Android 的实体设备结果。空态、只读、禁用、缺口与未接入状态按实保留。

所有人物、来信、凭证和投放数据均出自隔离验收输入。本页分角色截图和操作截图在两个专用库分别拍摄。连续操作中的销售流程和 7 张广告追溯图另用专门的库。不同批次的草稿、徽标数字和单号可能不同。分模块报告保留各自验收时的界面，最新页面以此处角色截图为准。手机表格、看板和页签可在容器内滚动。管理员受限页面对销售不提供截图，直接访问的权限测试可查 [X02](SCENARIOS.md)。

## 连续操作

- [广告 → WhatsApp → 50 件报价草稿 → 查看原广告](sales-journey.md) 记录同一次流程的 6 步。
- [广告直达第二业务号与 Instagram 评论关联、反查、撤销](AD-JOURNEY.md) 记录同一次复验的 7 张图。
- [自动化和浏览器报告](QA.md) 给出视口、缩放、网络和权限检查的边界。

## 页面与角色

|页面|检查内容|管理员 · 桌面|管理员 · 手机|销售 · 桌面|销售 · 手机|
|---|---|---|---|---|---|
| 今日工作台 | 待回复、待跟进和待联系分开计算，可按业务号筛选。 | [1440 × 950](screens/admin-1440-today.png) | [390 × 844](screens/admin-390-today.png) | [1440 × 950](screens/sales-1440-today.png) | [390 × 844](screens/sales-390-today.png) |
| 全渠道收件箱 | 私信按会话、评论按条，账号状态和处理进度分开显示。 | [1440 × 950](screens/admin-1440-inbox.png) | [390 × 844](screens/admin-390-inbox.png) | [1440 × 950](screens/sales-1440-inbox.png) | [390 × 844](screens/sales-390-inbox.png) |
| WhatsApp 会话 | 核对业务号、窗口、译文和草稿，再处理同一客户的待办。 | [1440 × 950](screens/admin-1440-room.png) | [390 × 844](screens/admin-390-room.png) | [1440 × 950](screens/sales-1440-room.png) | [390 × 844](screens/sales-390-room.png) |
| Facebook 楼中楼 | 查看父评论与原帖，公开回复和私下邀请各自留稿。 | [1440 × 950](screens/admin-1440-social-thread.png) | [390 × 844](screens/admin-390-social-thread.png) | [1440 × 950](screens/sales-1440-social-thread.png) | [390 × 844](screens/sales-390-social-thread.png) |
| 常用回复 | 个人与共用内容分开。空库不会自动生成已批准的公司话术。 | [1440 × 950](screens/admin-1440-replies.png) | [390 × 844](screens/admin-390-replies.png) | [1440 × 950](screens/sales-1440-replies.png) | [390 × 844](screens/sales-390-replies.png) |
| 客户列表 | 按负责人、阶段和来源筛选，查看真实筛选结果。 | [1440 × 950](screens/admin-1440-customers.png) | [390 × 844](screens/admin-390-customers.png) | [1440 × 950](screens/sales-1440-customers.png) | [390 × 844](screens/sales-390-customers.png) |
| 销售看板 | 按阶段统计，列内独立分页，窄屏横滑看板。 | [1440 × 950](screens/admin-1440-boards.png) | [390 × 844](screens/admin-390-boards.png) | [1440 × 950](screens/sales-1440-boards.png) | [390 × 844](screens/sales-390-boards.png) |
| 客户完整档案 | 概览、需求、跟进和记录共用同一客户身份。 | [1440 × 950](screens/admin-1440-customer.png) | [390 × 844](screens/admin-390-customer.png) | [1440 × 950](screens/sales-1440-customer.png) | [390 × 844](screens/sales-390-customer.png) |
| 销售跟进 | 查看承诺、安排下一次行动，保留未结计划。 | [1440 × 950](screens/admin-1440-follow.png) | [390 × 844](screens/admin-390-follow.png) | [1440 × 950](screens/sales-1440-follow.png) | [390 × 844](screens/sales-390-follow.png) |
| 产品库 | 按品类查产品，销售与管理角色可见字段不同。 | [1440 × 950](screens/admin-1440-products.png) | [390 × 844](screens/admin-390-products.png) | [1440 × 950](screens/sales-1440-products.png) | [390 × 844](screens/sales-390-products.png) |
| 资料与附件 | 核对语言与文件版本，不向客户自动发送。 | [1440 × 950](screens/admin-1440-materials.png) | [390 × 844](screens/admin-390-materials.png) | [1440 × 950](screens/sales-1440-materials.png) | [390 × 844](screens/sales-390-materials.png) |
| 新建报价 | 从客户进入，核对原币、数量、贸易条件和预览。 | [1440 × 950](screens/admin-1440-quote-new.png) | [390 × 844](screens/admin-390-quote-new.png) | [1440 × 950](screens/sales-1440-quote-new.png) | [390 × 844](screens/sales-390-quote-new.png) |
| 报价详情 | 销售单据保留对客品牌，保存草稿与已发状态分开。 | [1440 × 950](screens/admin-1440-quote.png) | [390 × 844](screens/admin-390-quote.png) | [1440 × 950](screens/sales-1440-quote.png) | [390 × 844](screens/sales-390-quote.png) |
| 订单详情 | 客户、原币和履约阶段可从同一记录追溯。 | [1440 × 950](screens/admin-1440-order.png) | [390 × 844](screens/admin-390-order.png) | [1440 × 950](screens/sales-1440-order.png) | [390 × 844](screens/sales-390-order.png) |
| 进线核对 | 按进线结果分组，处理重复、待确认和失败。 | [1440 × 950](screens/admin-1440-intake.png) | [390 × 844](screens/admin-390-intake.png) | — | — |
| 客户分析 | 原始客户群与转化漏斗使用不同时间口径。 | [1440 × 950](screens/admin-1440-people-analysis.png) | [390 × 844](screens/admin-390-people-analysis.png) | — | — |
| 转化漏斗 | 以真实阶段记录计算，跳过的环节不补造。 | [1440 × 950](screens/admin-1440-funnel.png) | [390 × 844](screens/admin-390-funnel.png) | — | — |
| 广告分析 | 按核实范围、账户和原币查看消耗、客户与成交。 | [1440 × 950](screens/admin-1440-ads.png) | [390 × 844](screens/admin-390-ads.png) | — | — |
| 广告与来源 | 核对素材权限、留资、已发报价和锁定的订单。 | [1440 × 950](screens/admin-1440-ad.png) | [390 × 844](screens/admin-390-ad.png) | — | — |
| 广告账户核对 | 区分完整、失败、未结束和缺口，按账户核对。 | [1440 × 950](screens/admin-1440-reconcile.png) | [390 × 844](screens/admin-390-reconcile.png) | — | — |
| 消息与时段 | 首联、客户回复、我方响应、积压分开展示。 | [1440 × 950](screens/admin-1440-hours.png) | [390 × 844](screens/admin-390-hours.png) | — | — |
| 社交互动转化 | 评论、私邀、成熟回流、独立客户和成交分别计数。 | [1440 × 950](screens/admin-1440-social.png) | [390 × 844](screens/admin-390-social.png) | — | — |
| 话术效果 | 观察成熟样本与客户质量，未满足条件时不判定优胜版本。 | [1440 × 950](screens/admin-1440-outreach.png) | [390 × 844](screens/admin-390-outreach.png) | [1440 × 950](screens/sales-1440-outreach.png) | [390 × 844](screens/sales-390-outreach.png) |
| 会话质量 | 对照沟通事实与业务结果，可继续进入相关客户。 | [1440 × 950](screens/admin-1440-quality.png) | [390 × 844](screens/admin-390-quality.png) | — | — |
| 费用与投流 | 按月份和原币核算，投流与手工费用分开。 | [1440 × 950](screens/admin-1440-expense.png) | [390 × 844](screens/admin-390-expense.png) | — | — |
| 新增费用 | 费用类型、金额、关联对象和私有凭证，示例未提交。 | [1440 × 950](screens/admin-1440-expense-new.png) | [390 × 844](screens/admin-390-expense-new.png) | — | — |
| 渠道与账号 | 按主页和专业账号核对权限、订阅与同步状态。 | [1440 × 950](screens/admin-1440-connect.png) | [390 × 844](screens/admin-390-connect.png) | — | — |
| WhatsApp 业务号 | 业务号单独命名、只读和停用，停用需要确认。 | [1440 × 950](screens/admin-1440-numbers.png) | [390 × 844](screens/admin-390-numbers.png) | — | — |
| 模型配置 | 模型配置、授权与可调用状态分别核验。 | [1440 × 950](screens/admin-1440-settings-ai.png) | [390 × 844](screens/admin-390-settings-ai.png) | — | — |
| 智能助手 | 空会话与故障状态保留人工入口。未调用付费模型。 | [1440 × 950](screens/admin-1440-assistant.png) | [390 × 844](screens/admin-390-assistant.png) | [1440 × 950](screens/sales-1440-assistant.png) | [390 × 844](screens/sales-390-assistant.png) |

## 操作与异常

|操作|检查内容|角色|实测图|
|---|---|---|---|
| 搜索客户与广告 | 搜索词不写入页面地址，键盘可选择结果。 | 管理 | [1440 × 900](screens/step-workflow-01-private-search.png) |
| 按账号查看状态 | 按平台、品牌和业务号查看能力与缺口。 | 管理 | [1440 × 900](screens/step-room-02-account-health.png) |
| 模型不可用 | 保留可读原文与手工撰写入口。 | 管理 | [1440 × 900](screens/step-room-05-offline-ai.png) |
| 会话内搜索 | 在原会话内查找消息和资料。 | 管理 | [1440 × 900](screens/step-room-08-find.png) |
| 公开内容保护 | 公开评论的安全提示不会成为客户收到的消息。 | 管理 | [1440 × 900](screens/step-room-12-public-safety.png) |
| 单次私邀 | 独立于公开草稿，按资格限制。 | 管理 | [1440 × 900](screens/step-room-13-invite.png) |
| 会话与资料抽屉 | 查看客户资料后返回原会话。 | 管理 | [390 × 844](screens/step-room-mobile-drawer.png) |
| 报价加入草稿 | 选中 PDF 后先保存进专属草稿。 | 销售 | [390 × 844](screens/step-file-01-quotation-upload.png) |
| 资料版本选择 | 按资料版本预览，再手动选择。 | 销售 | [390 × 844](screens/step-file-02-library.png) |
| 私有文件恢复 | 刷新后恢复未发送附件。 | 销售 | [390 × 844](screens/step-file-03-private-files.png) |
| 首联与常用回复 | 候选内容、收藏和新建入口分开。 | 管理 | [390 × 844](screens/step-reply-reply-bank-390.png) |
| 快捷回复插入 | 回车只插入草稿，不触发发送。 | 管理 | [1440 × 900](screens/step-reply-reply-slash.png) |
| 提醒直达子评论 | 浏览器模拟由通知地址直达指定层级。 | 管理 | [390 × 844](screens/step-workflow-09-nested-notification.png) |
| 保存楼层草稿 | 切换上下文后恢复本人草稿。 | 管理 | [390 × 844](screens/step-workflow-10-nested-draft.png) |
| 离线页面 | 禁网后展示离线提示，恢复网络后重试。 | 销售 | [390 × 844](screens/step-workflow-14-offline.png) |

## 登录

未填写凭据的 [1440 × 950 登录页](screens/login-1440.png) 与 [390 × 844 登录页](screens/login-390.png)。另对 1280、1024、768、640、360、320 宽度核对焦点和触摸控件。
