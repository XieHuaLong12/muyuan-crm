# WhatsApp 编辑与撤回验收

本次核对针对 M07、M08、M13、M20 和 X08、X09、X22、X29。旧处理会把控制事件投影成占位文字，再按普通消息入库或按消息 ID 去重。这会留下原内容，甚至误建新待回复。现在在普通消息处理前识别编辑、撤回和原生端回声。

## 接收与复核

- 签名验证和原始回调归档沿用现有流程。业务号、商业账户、权限、方向、对端号码和原消息 ID 必须对应同一个来源。未获授权、目标不明、时间缺失、同秒内容冲突、只有平台用户 ID 未能核实号码，或没有可靠结构的 Gupshup 旧版控制事件均保留待核。新来信与有问题的控制事件可以在一批中分别处理。
- 只对已验证的 `edit.original_message_id` 和 `edit.message` 更新文字或原有媒体的说明。不能替换文件或下载地址。`revoke.original_message_id` 将原记录标为已撤回，并从待回复、搜索、翻译及附件访问中排除。控制事件不额外创建客户、询盘、消息、首次触达或服务窗口。已经发生的发送和确认事实保留。原消息撤回不清除后续来信的任务。
- 复用 `SyncJob`，无数据库结构变更。`WA_REVISION` 的 `MESSAGE_CHANGE` 以来源、业务号、对端、方向和原消息生成内部键，记录最近修订时间及内容摘要。`ROOM_VERSION` 在真实变更后递增。旧编辑不能覆盖较新的内容，撤回后迟到的编辑不能恢复原文。先到的撤回阻止后到原文展示，先到的有效编辑仅在等原消息时暂存加密文本，到达后应用并清理暂存值。
- 管理员可在获客的进线核对中查看 `WA_CHANGE_INVALID`、`WA_CHANGE_PENDING` 和 `WA_CHANGE_CONFLICT`，原消息补齐后按原身份重新核对。操作不会改投其他号码。未能确定原消息的事件维持待核。原始回调证据沿用已有受限归档，不在复核列表暴露原文。
- 旧译文失效，历史页和草稿上下文随会话版本更新。草稿保留供重新核对，版本不一致的发送和模板提交被拒绝。已归档附件保留内部关联以拦截原下载地址，继续保护已有业务凭证。回滚应用前须停用旧回调消费并保留消息、附件、回调及 `WA_REVISION` 记录，避免旧逻辑再次把控制事件当作普通来信。

## 验证范围

`tests/v41-wa-events.test.ts` 使用专用 MySQL 库检查历史编辑、重复与乱序、先到撤回、缺目标、不同业务号与对端、原生回声、未关联、媒体、译文、草稿、混合批次和停用授权。测试不向平台发信，不下载外部文件。

字段依据为 Meta 的 [客户编辑事件](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/edit)、[客户撤回事件](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/revoke) 和 [Business App 原生回声](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/smb_message_echoes/)。这些变更事件受 WhatsApp Business App 共存接入方式限制。仍需在获准资产上检查实际订阅和推送能力。未订阅或平台未提供的事件无法据本机测试推断。
