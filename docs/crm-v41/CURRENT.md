# V4.1 路由、权限与调用索引

当前工作树的物理入口和直接依赖。按源码入口识别鉴权，表中的登录仍受服务端角色、团队、归属、资产、角色变化和动作限制。独立入口包括签名回调、会话、兼容转发和任务。动态参数取代表值做浏览器验收。旧地址重定向另见 [next.config.ts](../../next.config.ts)，通配操作见 [API 兼容路由](../../app/api/[...path]/route.ts)。运行变量仅列名称，主机包括示例和检测常量。线上账号状态未知。

[升级前基线](INVENTORY.md) · [配置与外部权限](CONFIG.md) · [新增表与完整模型](SCHEMA.md) · [浏览器证据](QA.md)


## 页面及直接依赖（51）

| 路由 | 入口校验 | 参数 | 服务或组件 | 源码 |
|---|---|---|---|---|
| /assistant | 登录 + 服务范围 | — | assistant/guard-service、bos/BOSShell、workspace-page | [app/(bos)/assistant/page.tsx](../../app/(bos)/assistant/page.tsx) |
| /orders/detail/[id] | 登录 + 服务范围 | — | bos/BOSShell、bos/OrderDetail、order-service、sales-history、workspace-page | [app/(bos)/orders/detail/[id]/page.tsx](../../app/(bos)/orders/detail/[id]/page.tsx) |
| /orders | 登录 + 服务范围 | payment、tab | bos/BOSShell、bos/OrderManagement、order-service、workspace-page | [app/(bos)/orders/page.tsx](../../app/(bos)/orders/page.tsx) |
| /products/[id]/edit | 管理员 | — | bos/BOSShell、bos/ProductEditor、product-admin-service、workspace-page | [app/(bos)/products/[id]/edit/page.tsx](../../app/(bos)/products/[id]/edit/page.tsx) |
| /products/[id] | 登录 + 服务范围 | — | bos/BOSShell、bos/ProductDetail、product-admin-service、product-service、sales-history、workspace-page | [app/(bos)/products/[id]/page.tsx](../../app/(bos)/products/[id]/page.tsx) |
| /products/freight | 登录 + 服务范围 | — | bos/BOSShell、bos/quote/FreightLibrary、freight-service、quote-template-service、ui/motion、workspace-page | [app/(bos)/products/freight/page.tsx](../../app/(bos)/products/freight/page.tsx) |
| /products/margin | 登录 + 服务范围 | — | bos/BOSShell、bos/ProductMargin、product-cost-service、workspace-page | [app/(bos)/products/margin/page.tsx](../../app/(bos)/products/margin/page.tsx) |
| /products/materials | 登录 + 服务范围 | — | bos/BOSShell、bos/MaterialLibrary、sales-material-service、ui/motion、workspace-page | [app/(bos)/products/materials/page.tsx](../../app/(bos)/products/materials/page.tsx) |
| /products/new | 管理员 | — | bos/BOSShell、bos/ProductEditor、product-admin-service、workspace-page | [app/(bos)/products/new/page.tsx](../../app/(bos)/products/new/page.tsx) |
| /products | 登录 + 服务范围 | — | bos/BOSShell、bos/ProductCatalog、product-service、ui/motion、workspace-page | [app/(bos)/products/page.tsx](../../app/(bos)/products/page.tsx) |
| /products/quotes/[id] | 登录 + 服务范围 | — | bos/BOSShell、bos/quote/QuoteView、itemized-quote-service、sales-history、workspace-page | [app/(bos)/products/quotes/[id]/page.tsx](../../app/(bos)/products/quotes/[id]/page.tsx) |
| /products/quotes/new | 登录 + 服务范围 | customerId、edit、from | bos/BOSShell、bos/quote/QuoteBuilder、itemized-quote-service、workspace-page | [app/(bos)/products/quotes/new/page.tsx](../../app/(bos)/products/quotes/new/page.tsx) |
| /products/quotes | 登录 + 服务范围 | — | bos/BOSShell、bos/quote/QuoteListView、itemized-quote-service、ui/motion、workspace-page | [app/(bos)/products/quotes/page.tsx](../../app/(bos)/products/quotes/page.tsx) |
| /products/quotes/settings | 管理员 | — | bos/BOSShell、bos/quote/QuoteSettingsView、quote-template-service、workspace-page | [app/(bos)/products/quotes/settings/page.tsx](../../app/(bos)/products/quotes/settings/page.tsx) |
| /settings/ai | 管理员 | — | ai/model-manager、bos/BOSShell、workspace-page | [app/(bos)/settings/ai/page.tsx](../../app/(bos)/settings/ai/page.tsx) |
| /settings | 管理员 | — | bos/BOSShell、workspace、workspace-page | [app/(bos)/settings/page.tsx](../../app/(bos)/settings/page.tsx) |
| /targets | 管理员 | — | bos/BOSShell、workspace、workspace-page | [app/(bos)/targets/page.tsx](../../app/(bos)/targets/page.tsx) |
| /command-center/customers | 管理员 | — | bos/BOSShell、crm-analytics、crm-report-service、workspace-page | [app/(command-center)/command-center/customers/page.tsx](../../app/(command-center)/command-center/customers/page.tsx) |
| /command-center/messages | 管理员 | — | bos/BOSShell、contact-window-service、metrics/contact-windows、ui/bos、workspace-page | [app/(command-center)/command-center/messages/page.tsx](../../app/(command-center)/command-center/messages/page.tsx) |
| /command-center | 管理员 | — | assistant/canvas/pinned-charts、bos-v2/Dashboard、bos/BOSShell、boss-brief-service、business-cockpit-service、workspace-page | [app/(command-center)/command-center/page.tsx](../../app/(command-center)/command-center/page.tsx) |
| /growth/intake | 管理员 | — | bos/BOSShell、workspace、workspace-page | [app/(growth)/growth/intake/page.tsx](../../app/(growth)/growth/intake/page.tsx) |
| /sales | 登录 + 服务范围 | access、customer、q、queue | bos-sales-service、bos/BOSShell、bos/SalesOS、sales-workspace-service、workspace-page | [app/(sales)/sales/page.tsx](../../app/(sales)/sales/page.tsx) |
| /sales/performance | 登录 + 服务范围 | — | bos/BOSShell、bos/SalesTeam、sales-team-service、workspace-page | [app/(sales)/sales/performance/page.tsx](../../app/(sales)/sales/performance/page.tsx) |
| /admin/integration-debug | 管理员 | — | bos/BOSShell、bos/IdentityTimeline、gupshup-integration-service、ui/bos、workspace-page | [app/admin/integration-debug/page.tsx](../../app/admin/integration-debug/page.tsx) |
| /analytics/[section] | 管理员 | — | bos/BOSShell、bos/IdentityRepairPanel、crm-analytics、crm-report-service、identity-analytics-service、period-picker、ui/bos、workspace-page | [app/analytics/[section]/page.tsx](../../app/analytics/[section]/page.tsx) |
| /analytics/ads/[adId] | 管理员 | page | ad-creative-service、bos/AdCreative、bos/BOSShell、identity-chain-service、ui/bos、workspace-page | [app/analytics/ads/[adId]/page.tsx](../../app/analytics/ads/[adId]/page.tsx) |
| /analytics/ads/reconcile | 管理员 | — | bos/AdAccounts、bos/AdFeedbackPanel、bos/AdHistoryPanel、bos/AdReconciliation、bos/BOSShell、meta-ad-history-service、ui/bos、workspace-page | [app/analytics/ads/reconcile/page.tsx](../../app/analytics/ads/reconcile/page.tsx) |
| /analytics/social | 管理员 | — | bos/BOSShell、metrics/social-analytics、social-analytics-service、ui/bos、workspace-page | [app/analytics/social/page.tsx](../../app/analytics/social/page.tsx) |
| /communication/history | 管理员 | customer | bos-v2/CommunicationHistory、bos/BOSShell、communication-history-service、ui/bos、workspace-page | [app/communication/history/page.tsx](../../app/communication/history/page.tsx) |
| /communication | 独立校验或转交，见源码 | append、has、size | — | [app/communication/page.tsx](../../app/communication/page.tsx) |
| /communication/whatsapp-sync | 管理员 | — | bos/BOSShell、ui/bos、whatsapp-web-sync、workspace-page | [app/communication/whatsapp-sync/page.tsx](../../app/communication/whatsapp-sync/page.tsx) |
| /crm | 登录 + 服务范围 | get、has、set | workspace-page | [app/crm/page.tsx](../../app/crm/page.tsx) |
| /customers/[[...customerPath]] | 登录 + 服务范围 | — | bos/BOSShell、ui/motion、user-view-service、workspace、workspace-page | [app/customers/[[...customerPath]]/page.tsx](../../app/customers/[[...customerPath]]/page.tsx) |
| /customers/legacy | 登录 + 服务范围 | — | bos/BOSShell、ui/motion、user-view-service、workspace、workspace-page | [app/customers/legacy/page.tsx](../../app/customers/legacy/page.tsx) |
| /expenses | 管理员 | — | bos/BOSShell、expense-service、expenses/workbench、ui/bos、workspace-page | [app/expenses/page.tsx](../../app/expenses/page.tsx) |
| /ideas | 登录 + 服务范围 | — | bos/BOSShell、idea-wall-service、ideas/IdeaWall、workspace-page | [app/ideas/page.tsx](../../app/ideas/page.tsx) |
| /login | 独立校验或转交，见源码 | get | ui/brand | [app/login/page.tsx](../../app/login/page.tsx) |
| /messages | 登录 + 服务范围 | — | bos/BOSShell、messages/MessageCenter、workspace-page | [app/messages/page.tsx](../../app/messages/page.tsx) |
| /messages/replies | 登录 + 服务范围 | new、reply | bos/BOSShell、messages/ReplyManager、quick-reply-service、workspace-page | [app/messages/replies/page.tsx](../../app/messages/replies/page.tsx) |
| /outreach/library | 登录 + 服务范围 | — | bos/BOSShell、outreach-script-service、outreach/ScriptLibrary、whatsapp-template-service、workspace-page | [app/outreach/library/page.tsx](../../app/outreach/library/page.tsx) |
| /outreach | 登录 + 服务范围 | data、success | bos/BOSShell、outreach-analytics-service、outreach/OutreachDashboard、workspace-page | [app/outreach/page.tsx](../../app/outreach/page.tsx) |
| /outreach/review | 登录 + 服务范围 | data、success | bos/BOSShell、outreach-review-service、outreach/ReviewQueue、workspace-page | [app/outreach/review/page.tsx](../../app/outreach/review/page.tsx) |
| / | 登录 + 服务范围 | — | — | [app/page.tsx](../../app/page.tsx) |
| /settings/channels | 管理员 | assetId、authorization、tab | bos/BOSShell、social-accounts-service、workspace-page | [app/settings/channels/page.tsx](../../app/settings/channels/page.tsx) |
| /settings/integrations | 管理员 | — | bos/BOSShell、workspace、workspace-page | [app/settings/integrations/page.tsx](../../app/settings/integrations/page.tsx) |
| /settings/integrations/whatsapp | 管理员 | — | bos/BOSShell、gupshup-integration-service、ui/bos、wa-business-manager、wa-business-service、whatsapp-connect、workspace-page | [app/settings/integrations/whatsapp/page.tsx](../../app/settings/integrations/whatsapp/page.tsx) |
| /tasks | 登录 + 服务范围 | — | action-center-service、bos/ActionCenter、bos/BOSShell、workspace-page | [app/tasks/page.tsx](../../app/tasks/page.tsx) |
| /team | 管理员 | tab | bos/BOSShell、bos/SalesTeam、sales-account-service、sales-team-service、workspace-page | [app/team/page.tsx](../../app/team/page.tsx) |
| /workbench/history | 管理员 | data、success | bos/BOSShell、daily-review-service、workbench/ReviewHistory、workspace-page | [app/workbench/history/page.tsx](../../app/workbench/history/page.tsx) |
| /workbench | 登录 + 服务范围 | — | bos/BOSShell、crm-today、workspace-page | [app/workbench/page.tsx](../../app/workbench/page.tsx) |
| /workbench/review | 管理员 | data、success | bos/BOSShell、daily-review-service、workbench/DailyReview、workspace-page | [app/workbench/review/page.tsx](../../app/workbench/review/page.tsx) |

## API（212）

| 路由 | 方法 | 入口校验 | 服务或组件 | 源码 |
|---|---|---|---|---|
| /api/[...path] | DELETE GET PATCH POST PUT | 管理员 | customer-batch-service、customer-list-service、customer-service、deepseek-customer-service、lead-assignment-service、legacy-customer-service、meta-import-service、meta-translation-service、sales-account-service、sales-workspace-service、target-service | [app/api/[...path]/route.ts](../../app/api/[...path]/route.ts) |
| /api/action-center/[taskId]/complete | POST | 登录后按权限 | action-center-service | [app/api/action-center/[taskId]/complete/route.ts](../../app/api/action-center/[taskId]/complete/route.ts) |
| /api/action-center/[taskId] | GET | 登录后按权限 | action-center-service | [app/api/action-center/[taskId]/route.ts](../../app/api/action-center/[taskId]/route.ts) |
| /api/action-center/auto | POST | 登录后按权限 | action-center-service | [app/api/action-center/auto/route.ts](../../app/api/action-center/auto/route.ts) |
| /api/action-center | GET | 登录后按权限 | action-center-service | [app/api/action-center/route.ts](../../app/api/action-center/route.ts) |
| /api/admin/integration-debug | GET | 管理员 | gupshup-integration-service | [app/api/admin/integration-debug/route.ts](../../app/api/admin/integration-debug/route.ts) |
| /api/advertising-feedback/retry | POST | 管理员 | ad-feedback-diagnostics | [app/api/advertising-feedback/retry/route.ts](../../app/api/advertising-feedback/retry/route.ts) |
| /api/advertising-feedback | GET PATCH POST | 管理员 | ad-feedback-diagnostics、advertising-feedback-service | [app/api/advertising-feedback/route.ts](../../app/api/advertising-feedback/route.ts) |
| /api/advertising-feedback/test | POST | 管理员 | ad-feedback-diagnostics | [app/api/advertising-feedback/test/route.ts](../../app/api/advertising-feedback/test/route.ts) |
| /api/analytics/ads/creative | POST | 管理员 | ad-creative-service | [app/api/analytics/ads/creative/route.ts](../../app/api/analytics/ads/creative/route.ts) |
| /api/analytics/ads/facts | POST | 管理员 | identity-analytics-service | [app/api/analytics/ads/facts/route.ts](../../app/api/analytics/ads/facts/route.ts) |
| /api/analytics/ads/reconciliation | GET | 管理员 | ad-reconciliation-service | [app/api/analytics/ads/reconciliation/route.ts](../../app/api/analytics/ads/reconciliation/route.ts) |
| /api/analytics/ads | GET | 管理员 | identity-analytics-service | [app/api/analytics/ads/route.ts](../../app/api/analytics/ads/route.ts) |
| /api/analytics/contact-windows | GET | 管理员 | contact-window-service | [app/api/analytics/contact-windows/route.ts](../../app/api/analytics/contact-windows/route.ts) |
| /api/analytics/conversations | GET | 管理员 | identity-analytics-service | [app/api/analytics/conversations/route.ts](../../app/api/analytics/conversations/route.ts) |
| /api/analytics/daily-insight | POST | 管理员 | identity-analytics-service | [app/api/analytics/daily-insight/route.ts](../../app/api/analytics/daily-insight/route.ts) |
| /api/analytics/data-quality | GET | 管理员 | identity-analytics-service | [app/api/analytics/data-quality/route.ts](../../app/api/analytics/data-quality/route.ts) |
| /api/analytics/loss-reasons | GET | 管理员 | identity-analytics-service | [app/api/analytics/loss-reasons/route.ts](../../app/api/analytics/loss-reasons/route.ts) |
| /api/analytics/social | GET | 管理员 | social-analytics-service | [app/api/analytics/social/route.ts](../../app/api/analytics/social/route.ts) |
| /api/app/version | GET | 登录后按权限 | mobile-app-service | [app/api/app/version/route.ts](../../app/api/app/version/route.ts) |
| /api/assistant/actions/[[...path]] | GET POST | 登录后按权限 | assistant/action-http-service、assistant/guard-service | [app/api/assistant/actions/[[...path]]/route.ts](../../app/api/assistant/actions/[[...path]]/route.ts) |
| /api/assistant/artifacts/[[...path]] | GET PATCH POST | 登录后按权限 | assistant/artifacts-service、assistant/guard-service | [app/api/assistant/artifacts/[[...path]]/route.ts](../../app/api/assistant/artifacts/[[...path]]/route.ts) |
| /api/assistant/exports/[id]/download | GET | 登录后按权限 | assistant/exports-service | [app/api/assistant/exports/[id]/download/route.ts](../../app/api/assistant/exports/[id]/download/route.ts) |
| /api/assistant/exports/[id] | GET | 登录后按权限 | assistant/exports-service | [app/api/assistant/exports/[id]/route.ts](../../app/api/assistant/exports/[id]/route.ts) |
| /api/assistant/previews/[[...path]] | GET POST | 登录后按权限 | assistant/action-http-service、assistant/guard-service | [app/api/assistant/previews/[[...path]]/route.ts](../../app/api/assistant/previews/[[...path]]/route.ts) |
| /api/assistant/results/[[...path]] | GET POST | 登录后按权限 | assistant/conversation-service、assistant/guard-service | [app/api/assistant/results/[[...path]]/route.ts](../../app/api/assistant/results/[[...path]]/route.ts) |
| /api/assistant/threads/[[...path]] | GET PATCH POST | 登录后按权限 | assistant/conversation-service、assistant/guard-service | [app/api/assistant/threads/[[...path]]/route.ts](../../app/api/assistant/threads/[[...path]]/route.ts) |
| /api/assistant/turns/[[...path]] | GET POST | 登录后按权限 | assistant/conversation-service、assistant/guard-service | [app/api/assistant/turns/[[...path]]/route.ts](../../app/api/assistant/turns/[[...path]]/route.ts) |
| /api/assistant/views/[id] | PATCH | 管理员 | assistant/artifacts-service、assistant/guard-service | [app/api/assistant/views/[id]/route.ts](../../app/api/assistant/views/[id]/route.ts) |
| /api/assistant/views | GET | 管理员 | assistant/artifacts-service | [app/api/assistant/views/route.ts](../../app/api/assistant/views/route.ts) |
| /api/assistant/work-logs/[[...path]] | GET | 登录后按权限 | assistant/action-http-service | [app/api/assistant/work-logs/[[...path]]/route.ts](../../app/api/assistant/work-logs/[[...path]]/route.ts) |
| /api/bos/cockpit | GET | 登录后按权限 | business-cockpit-service | [app/api/bos/cockpit/route.ts](../../app/api/bos/cockpit/route.ts) |
| /api/bos/crm-stage | PATCH | 登录后按权限 | bos-crm-service | [app/api/bos/crm-stage/route.ts](../../app/api/bos/crm-stage/route.ts) |
| /api/bos/sales | GET | 登录后按权限 | bos-sales-service | [app/api/bos/sales/route.ts](../../app/api/bos/sales/route.ts) |
| /api/crm/activity | GET | 登录后按权限 | crm-activity-service | [app/api/crm/activity/route.ts](../../app/api/crm/activity/route.ts) |
| /api/crm/company | POST | 管理员 | ai/gateway、crm-work-service | [app/api/crm/company/route.ts](../../app/api/crm/company/route.ts) |
| /api/crm/customer-list | POST | 登录后按权限 | customer-list-service | [app/api/crm/customer-list/route.ts](../../app/api/crm/customer-list/route.ts) |
| /api/crm/day-review | GET | 登录后按权限 | crm-day-review-service | [app/api/crm/day-review/route.ts](../../app/api/crm/day-review/route.ts) |
| /api/crm/export | POST | 登录后按权限 | customer-list-service | [app/api/crm/export/route.ts](../../app/api/crm/export/route.ts) |
| /api/crm/feedback-diagnostics | GET | 管理员 | crm-growth-service | [app/api/crm/feedback-diagnostics/route.ts](../../app/api/crm/feedback-diagnostics/route.ts) |
| /api/crm/import-runs | GET | 管理员 | crm-growth-service | [app/api/crm/import-runs/route.ts](../../app/api/crm/import-runs/route.ts) |
| /api/crm/intake-events | GET PATCH POST | 管理员 | crm-growth-service | [app/api/crm/intake-events/route.ts](../../app/api/crm/intake-events/route.ts) |
| /api/crm/intake | GET PATCH POST | 管理员 | crm-intake-service | [app/api/crm/intake/route.ts](../../app/api/crm/intake/route.ts) |
| /api/crm/policy | GET POST | 管理员 | crm-work-service | [app/api/crm/policy/route.ts](../../app/api/crm/policy/route.ts) |
| /api/crm/preferences | GET POST | 登录后按权限 | crm-work-service | [app/api/crm/preferences/route.ts](../../app/api/crm/preferences/route.ts) |
| /api/crm/profile | POST | 登录后按权限 | crm-work-service | [app/api/crm/profile/route.ts](../../app/api/crm/profile/route.ts) |
| /api/crm/promises | GET POST | 登录后按权限 | crm-promise-service | [app/api/crm/promises/route.ts](../../app/api/crm/promises/route.ts) |
| /api/crm/quote-result | POST | 登录后按权限 | crm-quote-result-service | [app/api/crm/quote-result/route.ts](../../app/api/crm/quote-result/route.ts) |
| /api/crm/sales-return | POST | 登录后按权限 | crm-navigation-service | [app/api/crm/sales-return/route.ts](../../app/api/crm/sales-return/route.ts) |
| /api/crm/sources | POST | 登录后按权限 | crm-source-service | [app/api/crm/sources/route.ts](../../app/api/crm/sources/route.ts) |
| /api/crm/today | GET | 登录后按权限 | crm-today-service | [app/api/crm/today/route.ts](../../app/api/crm/today/route.ts) |
| /api/crm/work | GET POST | 登录后按权限 | crm-work-service | [app/api/crm/work/route.ts](../../app/api/crm/work/route.ts) |
| /api/cron/identity-chain | POST | 任务密钥 | — | [app/api/cron/identity-chain/route.ts](../../app/api/cron/identity-chain/route.ts) |
| /api/cron/meta-leads | POST | 任务密钥 | — | [app/api/cron/meta-leads/route.ts](../../app/api/cron/meta-leads/route.ts) |
| /api/cron/meta-sync | GET | 独立入口，核对源码 | — | [app/api/cron/meta-sync/route.ts](../../app/api/cron/meta-sync/route.ts) |
| /api/cron/social-replay | POST | 任务密钥 | — | [app/api/cron/social-replay/route.ts](../../app/api/cron/social-replay/route.ts) |
| /api/cron/workflows | POST | 任务密钥 | — | [app/api/cron/workflows/route.ts](../../app/api/cron/workflows/route.ts) |
| /api/customer-columns | DELETE GET PUT | 登录后按权限 | user-view-service | [app/api/customer-columns/route.ts](../../app/api/customer-columns/route.ts) |
| /api/customer-intelligence | PATCH POST | 登录后按权限 | customer-intelligence-service | [app/api/customer-intelligence/route.ts](../../app/api/customer-intelligence/route.ts) |
| /api/daily-sign | GET PATCH POST | 登录后按权限 | daily-sign-service | [app/api/daily-sign/route.ts](../../app/api/daily-sign/route.ts) |
| /api/expenses/[id]/receipts/[receiptId] | GET | 管理员 | expense-write-service | [app/api/expenses/[id]/receipts/[receiptId]/route.ts](../../app/api/expenses/[id]/receipts/[receiptId]/route.ts) |
| /api/expenses/[id]/receipts | POST | 管理员 | expense-write-service | [app/api/expenses/[id]/receipts/route.ts](../../app/api/expenses/[id]/receipts/route.ts) |
| /api/expenses/[id] | GET PATCH | 管理员 | expense-write-service | [app/api/expenses/[id]/route.ts](../../app/api/expenses/[id]/route.ts) |
| /api/expenses/links | POST | 管理员 | expense-service | [app/api/expenses/links/route.ts](../../app/api/expenses/links/route.ts) |
| /api/expenses/plans/confirm | POST | 管理员 | expense-write-service | [app/api/expenses/plans/confirm/route.ts](../../app/api/expenses/plans/confirm/route.ts) |
| /api/expenses/plans | POST | 管理员 | expense-write-service | [app/api/expenses/plans/route.ts](../../app/api/expenses/plans/route.ts) |
| /api/expenses/reconcile | POST | 管理员 | expense-write-service | [app/api/expenses/reconcile/route.ts](../../app/api/expenses/reconcile/route.ts) |
| /api/expenses | GET POST | 管理员 | expense-service、expense-write-service | [app/api/expenses/route.ts](../../app/api/expenses/route.ts) |
| /api/freight-rates/[id] | PUT | 登录后按权限 | freight-service | [app/api/freight-rates/[id]/route.ts](../../app/api/freight-rates/[id]/route.ts) |
| /api/freight-rates | GET POST | 登录后按权限 | freight-service | [app/api/freight-rates/route.ts](../../app/api/freight-rates/route.ts) |
| /api/ideas/[id]/image | GET | 登录后按权限 | idea-wall-service | [app/api/ideas/[id]/image/route.ts](../../app/api/ideas/[id]/image/route.ts) |
| /api/ideas/[id] | PATCH | 登录后按权限 | idea-wall-service | [app/api/ideas/[id]/route.ts](../../app/api/ideas/[id]/route.ts) |
| /api/ideas/[id]/save | POST | 登录后按权限 | idea-wall-service | [app/api/ideas/[id]/save/route.ts](../../app/api/ideas/[id]/save/route.ts) |
| /api/ideas/[id]/task | POST | 登录后按权限 | idea-wall-service | [app/api/ideas/[id]/task/route.ts](../../app/api/ideas/[id]/task/route.ts) |
| /api/ideas | GET POST | 登录后按权限 | idea-wall-service | [app/api/ideas/route.ts](../../app/api/ideas/route.ts) |
| /api/identity-chain/ad | GET | 管理员 | identity-chain-service | [app/api/identity-chain/ad/route.ts](../../app/api/identity-chain/ad/route.ts) |
| /api/identity-chain/claim | PATCH POST | 管理员 | identity-chain-service | [app/api/identity-chain/claim/route.ts](../../app/api/identity-chain/claim/route.ts) |
| /api/identity-chain/reconcile | POST | 管理员 | identity-chain-service | [app/api/identity-chain/reconcile/route.ts](../../app/api/identity-chain/reconcile/route.ts) |
| /api/identity-chain/review | GET | 管理员 | identity-chain-service | [app/api/identity-chain/review/route.ts](../../app/api/identity-chain/review/route.ts) |
| /api/identity-chain | GET | 登录后按权限 | identity-chain-service | [app/api/identity-chain/route.ts](../../app/api/identity-chain/route.ts) |
| /api/inbox/assist | GET PATCH POST | 登录后按权限 | inbox-assist-service | [app/api/inbox/assist/route.ts](../../app/api/inbox/assist/route.ts) |
| /api/inbox/auto-translate | PATCH | 登录后按权限 | message-translation-service | [app/api/inbox/auto-translate/route.ts](../../app/api/inbox/auto-translate/route.ts) |
| /api/inbox/conversations | GET POST | 登录后按权限 | inbox-service | [app/api/inbox/conversations/route.ts](../../app/api/inbox/conversations/route.ts) |
| /api/inbox/customer-tags | DELETE POST | 登录后按权限 | customer-tag-service | [app/api/inbox/customer-tags/route.ts](../../app/api/inbox/customer-tags/route.ts) |
| /api/inbox/link | GET PATCH POST | 管理员 | inbox-service | [app/api/inbox/link/route.ts](../../app/api/inbox/link/route.ts) |
| /api/inbox/materials | GET PATCH POST | 登录后按权限 | sales-material-service | [app/api/inbox/materials/route.ts](../../app/api/inbox/materials/route.ts) |
| /api/inbox/polish | POST | 登录后按权限 | reply-polish-service | [app/api/inbox/polish/route.ts](../../app/api/inbox/polish/route.ts) |
| /api/inbox/private | POST | 登录后按权限 | inbox-private-service | [app/api/inbox/private/route.ts](../../app/api/inbox/private/route.ts) |
| /api/inbox/retry | POST | 管理员 | inbox-service | [app/api/inbox/retry/route.ts](../../app/api/inbox/retry/route.ts) |
| /api/inbox/rooms | POST | 登录后按权限 | inbox-rooms-service | [app/api/inbox/rooms/route.ts](../../app/api/inbox/rooms/route.ts) |
| /api/inbox/social/accounts | GET POST | 管理员 | social-accounts-service | [app/api/inbox/social/accounts/route.ts](../../app/api/inbox/social/accounts/route.ts) |
| /api/inbox/social/actions | POST | 登录后按权限 | social-actions-service | [app/api/inbox/social/actions/route.ts](../../app/api/inbox/social/actions/route.ts) |
| /api/inbox/social/cover | POST | 登录后按权限 | social-media-service | [app/api/inbox/social/cover/route.ts](../../app/api/inbox/social/cover/route.ts) |
| /api/inbox/social/identities | POST | 登录后按权限 | social-identity-service | [app/api/inbox/social/identities/route.ts](../../app/api/inbox/social/identities/route.ts) |
| /api/inbox/social/media/[id] | GET | 登录后按权限 | social-media-service | [app/api/inbox/social/media/[id]/route.ts](../../app/api/inbox/social/media/[id]/route.ts) |
| /api/inbox/social/oauth/callback | GET | 管理员 | social-oauth-service | [app/api/inbox/social/oauth/callback/route.ts](../../app/api/inbox/social/oauth/callback/route.ts) |
| /api/inbox/social/threads/[id]/comments | GET | 登录后按权限 | social-inbox-service | [app/api/inbox/social/threads/[id]/comments/route.ts](../../app/api/inbox/social/threads/[id]/comments/route.ts) |
| /api/inbox/social/threads/[id] | GET | 登录后按权限 | social-inbox-service | [app/api/inbox/social/threads/[id]/route.ts](../../app/api/inbox/social/threads/[id]/route.ts) |
| /api/inbox/social/threads | GET | 登录后按权限 | social-inbox-service | [app/api/inbox/social/threads/route.ts](../../app/api/inbox/social/threads/route.ts) |
| /api/inbox/tags/[id] | DELETE PATCH | 登录后按权限 | customer-tag-service | [app/api/inbox/tags/[id]/route.ts](../../app/api/inbox/tags/[id]/route.ts) |
| /api/inbox/tags | GET | 登录后按权限 | customer-tag-service | [app/api/inbox/tags/route.ts](../../app/api/inbox/tags/route.ts) |
| /api/inbox/thread | GET | 登录后按权限 | inbox-service | [app/api/inbox/thread/route.ts](../../app/api/inbox/thread/route.ts) |
| /api/inbox/todo-mark | DELETE POST | 登录后按权限 | todo-service | [app/api/inbox/todo-mark/route.ts](../../app/api/inbox/todo-mark/route.ts) |
| /api/inbox/translate-batch | POST | 登录后按权限 | message-translation-service | [app/api/inbox/translate-batch/route.ts](../../app/api/inbox/translate-batch/route.ts) |
| /api/inbox/translate-out | POST | 登录后按权限 | sales-copilot-service | [app/api/inbox/translate-out/route.ts](../../app/api/inbox/translate-out/route.ts) |
| /api/inbox/translate | POST | 登录后按权限 | message-translation-service | [app/api/inbox/translate/route.ts](../../app/api/inbox/translate/route.ts) |
| /api/inbox/translation | POST | 登录后按权限 | inbox-translation-service | [app/api/inbox/translation/route.ts](../../app/api/inbox/translation/route.ts) |
| /api/insights/demand | GET PATCH POST | 登录后按权限 | demand-profile-service | [app/api/insights/demand/route.ts](../../app/api/insights/demand/route.ts) |
| /api/insights/journey | GET | 登录后按权限 | entry-time-service | [app/api/insights/journey/route.ts](../../app/api/insights/journey/route.ts) |
| /api/insights/loss-hint | GET | 登录后按权限 | demand-profile-service | [app/api/insights/loss-hint/route.ts](../../app/api/insights/loss-hint/route.ts) |
| /api/insights/suggestions | POST | 管理员 | ai-plan-service | [app/api/insights/suggestions/route.ts](../../app/api/insights/suggestions/route.ts) |
| /api/insights/work-hours | GET PATCH | 管理员 | entry-time-service | [app/api/insights/work-hours/route.ts](../../app/api/insights/work-hours/route.ts) |
| /api/leads/webhook | GET POST | 独立入口，核对源码 | — | [app/api/leads/webhook/route.ts](../../app/api/leads/webhook/route.ts) |
| /api/materials/[id]/file | GET | 登录后按权限 | sales-material-service、whatsapp-media-service | [app/api/materials/[id]/file/route.ts](../../app/api/materials/[id]/file/route.ts) |
| /api/materials/[id] | DELETE PATCH PUT | 登录后按权限 | sales-material-service | [app/api/materials/[id]/route.ts](../../app/api/materials/[id]/route.ts) |
| /api/materials | GET POST | 登录后按权限 | sales-material-service | [app/api/materials/route.ts](../../app/api/materials/route.ts) |
| /api/meta/ads/accounts/[accountId]/history | GET POST | 管理员 | meta-ad-history-service | [app/api/meta/ads/accounts/[accountId]/history/route.ts](../../app/api/meta/ads/accounts/[accountId]/history/route.ts) |
| /api/meta/ads/accounts/[accountId]/reconciliation | GET | 管理员 | ad-reconciliation-service | [app/api/meta/ads/accounts/[accountId]/reconciliation/route.ts](../../app/api/meta/ads/accounts/[accountId]/reconciliation/route.ts) |
| /api/meta/ads/accounts/[accountId]/verify | POST | 管理员 | meta-ads-service | [app/api/meta/ads/accounts/[accountId]/verify/route.ts](../../app/api/meta/ads/accounts/[accountId]/verify/route.ts) |
| /api/meta/ads/accounts | GET | 管理员 | meta-ad-history-service | [app/api/meta/ads/accounts/route.ts](../../app/api/meta/ads/accounts/route.ts) |
| /api/meta/ads/history | GET POST | 管理员 | meta-ad-history-service | [app/api/meta/ads/history/route.ts](../../app/api/meta/ads/history/route.ts) |
| /api/meta/leads | GET POST | 管理员 | meta-lead-intake-service、meta-lead-service | [app/api/meta/leads/route.ts](../../app/api/meta/leads/route.ts) |
| /api/meta/retry | POST | 管理员 | meta-lead-service | [app/api/meta/retry/route.ts](../../app/api/meta/retry/route.ts) |
| /api/meta/status | GET | 管理员 | meta-ads-service、meta-form-service | [app/api/meta/status/route.ts](../../app/api/meta/status/route.ts) |
| /api/meta/sync | POST | 管理员 | meta-sync-service | [app/api/meta/sync/route.ts](../../app/api/meta/sync/route.ts) |
| /api/meta/webhook/deauthorize | POST | 撤权签名 | social-accounts-service | [app/api/meta/webhook/deauthorize/route.ts](../../app/api/meta/webhook/deauthorize/route.ts) |
| /api/meta/webhook | 见导出 | 独立入口，核对源码 | — | [app/api/meta/webhook/route.ts](../../app/api/meta/webhook/route.ts) |
| /api/notifications | GET | 登录后按权限 | notification-service | [app/api/notifications/route.ts](../../app/api/notifications/route.ts) |
| /api/notifications/seen | GET PUT | 登录后按权限 | mobile-app-service | [app/api/notifications/seen/route.ts](../../app/api/notifications/seen/route.ts) |
| /api/orders/[id]/cancel | POST | 管理员 | order-service | [app/api/orders/[id]/cancel/route.ts](../../app/api/orders/[id]/cancel/route.ts) |
| /api/orders/[id] | GET PATCH | 登录后按权限 | order-service | [app/api/orders/[id]/route.ts](../../app/api/orders/[id]/route.ts) |
| /api/orders/export | GET | 登录后按权限 | order-service | [app/api/orders/export/route.ts](../../app/api/orders/export/route.ts) |
| /api/orders | GET | 登录后按权限 | order-service | [app/api/orders/route.ts](../../app/api/orders/route.ts) |
| /api/outreach/dashboard | GET | 登录后按权限 | outreach-analytics-service | [app/api/outreach/dashboard/route.ts](../../app/api/outreach/dashboard/route.ts) |
| /api/outreach/grade | POST | 登录后按权限 | outreach-review-service | [app/api/outreach/grade/route.ts](../../app/api/outreach/grade/route.ts) |
| /api/outreach/next | POST | 登录后按权限 | outreach-engine-service | [app/api/outreach/next/route.ts](../../app/api/outreach/next/route.ts) |
| /api/outreach/review/reply/[id] | POST | 登录后按权限 | outreach-review-service | [app/api/outreach/review/reply/[id]/route.ts](../../app/api/outreach/review/reply/[id]/route.ts) |
| /api/outreach/review | GET | 登录后按权限 | outreach-review-service | [app/api/outreach/review/route.ts](../../app/api/outreach/review/route.ts) |
| /api/outreach/review/touch/[id] | POST | 登录后按权限 | outreach-review-service | [app/api/outreach/review/touch/[id]/route.ts](../../app/api/outreach/review/touch/[id]/route.ts) |
| /api/outreach/scripts/[id] | DELETE PATCH | 登录后按权限 | outreach-script-service | [app/api/outreach/scripts/[id]/route.ts](../../app/api/outreach/scripts/[id]/route.ts) |
| /api/outreach/scripts/[id]/touches | GET | 登录后按权限 | outreach-analytics-service | [app/api/outreach/scripts/[id]/touches/route.ts](../../app/api/outreach/scripts/[id]/touches/route.ts) |
| /api/outreach/scripts | GET POST | 登录后按权限 | outreach-script-service | [app/api/outreach/scripts/route.ts](../../app/api/outreach/scripts/route.ts) |
| /api/outreach/settings | GET PUT | 登录后按权限 | outreach-script-service | [app/api/outreach/settings/route.ts](../../app/api/outreach/settings/route.ts) |
| /api/product-costs | GET | 登录后按权限 | product-cost-service | [app/api/product-costs/route.ts](../../app/api/product-costs/route.ts) |
| /api/product-variants/[id]/cost | PUT | 登录后按权限 | product-cost-service | [app/api/product-variants/[id]/cost/route.ts](../../app/api/product-variants/[id]/cost/route.ts) |
| /api/product-variants/[id] | PATCH | 登录后按权限 | product-service | [app/api/product-variants/[id]/route.ts](../../app/api/product-variants/[id]/route.ts) |
| /api/products/[id]/cost | GET | 登录后按权限 | product-cost-service | [app/api/products/[id]/cost/route.ts](../../app/api/products/[id]/cost/route.ts) |
| /api/products/[id]/image | POST | 登录后按权限 | product-admin-service | [app/api/products/[id]/image/route.ts](../../app/api/products/[id]/image/route.ts) |
| /api/products/[id]/listing | POST | 登录后按权限 | product-admin-service | [app/api/products/[id]/listing/route.ts](../../app/api/products/[id]/listing/route.ts) |
| /api/products/[id]/quote-price | GET | 登录后按权限 | product-service | [app/api/products/[id]/quote-price/route.ts](../../app/api/products/[id]/quote-price/route.ts) |
| /api/products/[id] | GET PATCH | 登录后按权限 | product-admin-service、product-service | [app/api/products/[id]/route.ts](../../app/api/products/[id]/route.ts) |
| /api/products | GET POST | 登录后按权限 | product-admin-service、product-service | [app/api/products/route.ts](../../app/api/products/route.ts) |
| /api/push | DELETE GET POST | 登录后按权限 | push-service | [app/api/push/route.ts](../../app/api/push/route.ts) |
| /api/quick-replies/[id] | DELETE PATCH | 登录后按权限 | quick-reply-service | [app/api/quick-replies/[id]/route.ts](../../app/api/quick-replies/[id]/route.ts) |
| /api/quick-replies/[id]/use | POST | 登录后按权限 | quick-reply-service | [app/api/quick-replies/[id]/use/route.ts](../../app/api/quick-replies/[id]/use/route.ts) |
| /api/quick-replies/draft | POST | 登录后按权限 | quick-reply-service | [app/api/quick-replies/draft/route.ts](../../app/api/quick-replies/draft/route.ts) |
| /api/quick-replies | GET POST | 登录后按权限 | quick-reply-service | [app/api/quick-replies/route.ts](../../app/api/quick-replies/route.ts) |
| /api/quotations/[id] | PATCH | 登录后按权限 | quotation-service | [app/api/quotations/[id]/route.ts](../../app/api/quotations/[id]/route.ts) |
| /api/quotations | GET POST | 登录后按权限 | customer-service、quotation-service | [app/api/quotations/route.ts](../../app/api/quotations/route.ts) |
| /api/quote-settings/rates | PUT | 登录后按权限 | quote-template-service | [app/api/quote-settings/rates/route.ts](../../app/api/quote-settings/rates/route.ts) |
| /api/quote-settings | GET PUT | 登录后按权限 | quote-template-service | [app/api/quote-settings/route.ts](../../app/api/quote-settings/route.ts) |
| /api/quotes/[id] | GET PUT | 登录后按权限 | itemized-quote-service | [app/api/quotes/[id]/route.ts](../../app/api/quotes/[id]/route.ts) |
| /api/quotes/customers | GET | 登录后按权限 | itemized-quote-service | [app/api/quotes/customers/route.ts](../../app/api/quotes/customers/route.ts) |
| /api/quotes/price-history | GET | 登录后按权限 | itemized-quote-service | [app/api/quotes/price-history/route.ts](../../app/api/quotes/price-history/route.ts) |
| /api/quotes | GET POST | 登录后按权限 | itemized-quote-service | [app/api/quotes/route.ts](../../app/api/quotes/route.ts) |
| /api/sales-team/accounts/[id] | PATCH | 管理员 | sales-account-service | [app/api/sales-team/accounts/[id]/route.ts](../../app/api/sales-team/accounts/[id]/route.ts) |
| /api/sales-team/accounts | GET POST | 管理员 | sales-account-service | [app/api/sales-team/accounts/route.ts](../../app/api/sales-team/accounts/route.ts) |
| /api/sales-team/focus | GET | 登录后按权限 | sales-team-service | [app/api/sales-team/focus/route.ts](../../app/api/sales-team/focus/route.ts) |
| /api/sales-team/performance | GET | 登录后按权限 | sales-team-service | [app/api/sales-team/performance/route.ts](../../app/api/sales-team/performance/route.ts) |
| /api/sales-team/policy | PUT | 管理员 | sales-team-service | [app/api/sales-team/policy/route.ts](../../app/api/sales-team/policy/route.ts) |
| /api/sales-team/targets | PUT | 管理员 | sales-team-service | [app/api/sales-team/targets/route.ts](../../app/api/sales-team/targets/route.ts) |
| /api/settings/ai/[action] | GET POST PUT | 独立入口，核对源码 | ai/admin-service | [app/api/settings/ai/[action]/route.ts](../../app/api/settings/ai/[action]/route.ts) |
| /api/settings/ai | GET PUT | 独立入口，核对源码 | ai/admin-service | [app/api/settings/ai/route.ts](../../app/api/settings/ai/route.ts) |
| /api/settings/exchange-rate | GET PUT | 登录后按权限 | product-cost-service | [app/api/settings/exchange-rate/route.ts](../../app/api/settings/exchange-rate/route.ts) |
| /api/tasks/[id]/complete | POST | 登录后按权限 | task-service | [app/api/tasks/[id]/complete/route.ts](../../app/api/tasks/[id]/complete/route.ts) |
| /api/tasks/[id] | DELETE PATCH PUT | 登录后按权限 | task-service | [app/api/tasks/[id]/route.ts](../../app/api/tasks/[id]/route.ts) |
| /api/tasks | GET POST | 登录后按权限 | task-service | [app/api/tasks/route.ts](../../app/api/tasks/route.ts) |
| /api/whatsapp/ai-reply | POST | 登录后按权限 | whatsapp-ai-service | [app/api/whatsapp/ai-reply/route.ts](../../app/api/whatsapp/ai-reply/route.ts) |
| /api/whatsapp/businesses | GET PATCH | 管理员 | wa-business-service | [app/api/whatsapp/businesses/route.ts](../../app/api/whatsapp/businesses/route.ts) |
| /api/whatsapp/connect | GET POST | 管理员 | whatsapp-connect-service | [app/api/whatsapp/connect/route.ts](../../app/api/whatsapp/connect/route.ts) |
| /api/whatsapp/integration | GET | 管理员 | gupshup-integration-service | [app/api/whatsapp/integration/route.ts](../../app/api/whatsapp/integration/route.ts) |
| /api/whatsapp/media/[id] | GET | 登录后按权限 | inbox-file-service、whatsapp-media-service | [app/api/whatsapp/media/[id]/route.ts](../../app/api/whatsapp/media/[id]/route.ts) |
| /api/whatsapp/media | POST | 登录后按权限 | whatsapp-media-service | [app/api/whatsapp/media/route.ts](../../app/api/whatsapp/media/route.ts) |
| /api/whatsapp/messages/[id]/media | GET | 登录后按权限 | whatsapp-media-service | [app/api/whatsapp/messages/[id]/media/route.ts](../../app/api/whatsapp/messages/[id]/media/route.ts) |
| /api/whatsapp/messages | GET | 登录后按权限 | whatsapp-message-service | [app/api/whatsapp/messages/route.ts](../../app/api/whatsapp/messages/route.ts) |
| /api/whatsapp/read | POST | 登录后按权限 | inbox-private-service | [app/api/whatsapp/read/route.ts](../../app/api/whatsapp/read/route.ts) |
| /api/whatsapp/send | POST | 登录后按权限 | whatsapp-message-service | [app/api/whatsapp/send/route.ts](../../app/api/whatsapp/send/route.ts) |
| /api/whatsapp/templates | GET POST | 登录后按权限 | whatsapp-template-service | [app/api/whatsapp/templates/route.ts](../../app/api/whatsapp/templates/route.ts) |
| /api/whatsapp/web-sync/claim | POST | 登录后按权限 | whatsapp-web-sync-service | [app/api/whatsapp/web-sync/claim/route.ts](../../app/api/whatsapp/web-sync/claim/route.ts) |
| /api/whatsapp/web-sync/customers | GET | 登录后按权限 | whatsapp-web-sync-service | [app/api/whatsapp/web-sync/customers/route.ts](../../app/api/whatsapp/web-sync/customers/route.ts) |
| /api/whatsapp/web-sync/preview | POST | 独立入口，核对源码 | whatsapp-web-sync-service | [app/api/whatsapp/web-sync/preview/route.ts](../../app/api/whatsapp/web-sync/preview/route.ts) |
| /api/whatsapp/web-sync/reconcile | POST | 登录后按权限 | whatsapp-web-sync-service | [app/api/whatsapp/web-sync/reconcile/route.ts](../../app/api/whatsapp/web-sync/reconcile/route.ts) |
| /api/whatsapp/web-sync/state | GET | 登录后按权限 | whatsapp-web-sync-service | [app/api/whatsapp/web-sync/state/route.ts](../../app/api/whatsapp/web-sync/state/route.ts) |
| /api/whatsapp/web-sync/sync | POST | 独立入口，核对源码 | whatsapp-web-sync-service | [app/api/whatsapp/web-sync/sync/route.ts](../../app/api/whatsapp/web-sync/sync/route.ts) |
| /api/whatsapp/web-sync/tokens/[id] | DELETE | 登录后按权限 | whatsapp-web-sync-service | [app/api/whatsapp/web-sync/tokens/[id]/route.ts](../../app/api/whatsapp/web-sync/tokens/[id]/route.ts) |
| /api/whatsapp/web-sync/tokens | POST | 登录后按权限 | whatsapp-web-sync-service | [app/api/whatsapp/web-sync/tokens/route.ts](../../app/api/whatsapp/web-sync/tokens/route.ts) |
| /api/whatsapp/webhook | GET POST | 独立入口，核对源码 | — | [app/api/whatsapp/webhook/route.ts](../../app/api/whatsapp/webhook/route.ts) |
| /api/workbench/focus/[id]/progress | POST | 登录后按权限 | workbench-service | [app/api/workbench/focus/[id]/progress/route.ts](../../app/api/workbench/focus/[id]/progress/route.ts) |
| /api/workbench/focus/[id] | DELETE PATCH | 登录后按权限 | workbench-service | [app/api/workbench/focus/[id]/route.ts](../../app/api/workbench/focus/[id]/route.ts) |
| /api/workbench/focus | POST | 登录后按权限 | workbench-service | [app/api/workbench/focus/route.ts](../../app/api/workbench/focus/route.ts) |
| /api/workbench/history | GET | 登录后按权限 | daily-review-service | [app/api/workbench/history/route.ts](../../app/api/workbench/history/route.ts) |
| /api/workbench/items/[id] | DELETE PATCH | 登录后按权限 | workbench-service | [app/api/workbench/items/[id]/route.ts](../../app/api/workbench/items/[id]/route.ts) |
| /api/workbench/items | POST | 登录后按权限 | workbench-service | [app/api/workbench/items/route.ts](../../app/api/workbench/items/route.ts) |
| /api/workbench/plan | POST | 登录后按权限 | workbench-service | [app/api/workbench/plan/route.ts](../../app/api/workbench/plan/route.ts) |
| /api/workbench/review/rest | POST | 登录后按权限 | daily-review-service | [app/api/workbench/review/rest/route.ts](../../app/api/workbench/review/rest/route.ts) |
| /api/workbench/review | GET POST | 登录后按权限 | daily-review-service | [app/api/workbench/review/route.ts](../../app/api/workbench/review/route.ts) |
| /api/workbench | GET | 登录后按权限 | workbench-service | [app/api/workbench/route.ts](../../app/api/workbench/route.ts) |
| /api/workbench/time-blocks/[id] | PATCH | 登录后按权限 | workbench-service | [app/api/workbench/time-blocks/[id]/route.ts](../../app/api/workbench/time-blocks/[id]/route.ts) |
| /api/workbench/time-blocks | GET POST | 登录后按权限 | workbench-service | [app/api/workbench/time-blocks/route.ts](../../app/api/workbench/time-blocks/route.ts) |
| /api/workflow-events | POST | 登录后按权限 | workflow-service | [app/api/workflow-events/route.ts](../../app/api/workflow-events/route.ts) |
| /api/workflows/sync | POST | 登录后按权限 | customer-country-service、lead-alert-service、workflow-service | [app/api/workflows/sync/route.ts](../../app/api/workflows/sync/route.ts) |
| /api/workspace/search | POST | 登录后按权限 | workspace-search-service | [app/api/workspace/search/route.ts](../../app/api/workspace/search/route.ts) |

## 服务及调用方（169）

| 服务 | 导出 | 直接上游 |
|---|---|---|
| action-center-service.ts | actionQuery, actionCenter, taskInsight, completeTask, autoGenerate | app/api/action-center/[taskId]/complete/route.ts、app/api/action-center/[taskId]/route.ts、app/api/action-center/auto/route.ts、app/api/action-center/route.ts、app/tasks/page.tsx |
| ad-creative-service.ts | trustedCreativePreview, creativeOverview, refreshCreative | app/analytics/ads/[adId]/page.tsx、app/api/analytics/ads/creative/route.ts、components/bos/AdCreative.tsx |
| ad-feedback-diagnostics.ts | feedbackDiagnostics, retryAdFeedback, testAdFeedback | app/api/advertising-feedback/retry/route.ts、app/api/advertising-feedback/route.ts、app/api/advertising-feedback/test/route.ts、components/bos/AdFeedbackPanel.tsx |
| ad-owner-service.ts | frozenAdOwner, inferredOwners, adSource | services/ad-reconciliation-service.ts、services/ctwa-attribution-service.ts、services/identity-analytics-service.ts、services/identity-chain-service.ts、services/order-attribution-service.ts、services/social-identity-service.ts |
| ad-reconciliation-service.ts | adReconciliation | app/api/analytics/ads/reconciliation/route.ts、app/api/meta/ads/accounts/[accountId]/reconciliation/route.ts、components/bos/AdReconciliation.tsx |
| ad-spend-service.ts | metricKey, mediaFactKey, closedAdDay, adAttempt, verifiedAdBatch, readMediaFacts | services/ad-reconciliation-service.ts、services/expense-service.ts、services/expense-write-service.ts、services/identity-analytics-service.ts、services/meta-ad-facts-service.ts、services/meta-ad-history-service.ts、services/social-analytics-service.ts |
| advertising-feedback-service.ts | feedbackConnection, enqueueFeedback, leadFeedback, contactedFeedback, purchaseFeedback, qualifiedFeedback, recomputeAdvertisingFeedback, deliverAdvertisingFeedback, retryFailedFeedback | app/api/advertising-feedback/route.ts、services/ad-feedback-diagnostics.ts、services/bos-crm-service.ts、services/contact-identity-service.ts、services/conversation-identity-service.ts、services/crm-growth-service.ts、services/customer-intelligence-service.ts、services/customer-service.ts、services/identity-analytics-service.ts、services/identity-maintenance-service.ts、services/order-service.ts、services/quotation-service.ts、services/workflow-service.ts |
| ai-plan-service.ts | aiPlan, decideSuggestion | app/api/insights/suggestions/route.ts、components/bos-v2/AIPlan.tsx |
| ai/admin-service.ts | readConfig, publishConfig, changeBudget, changePause, reconcile, checkConnection, calls, audits, usage, action | app/api/settings/ai/[action]/route.ts、app/api/settings/ai/route.ts、components/ai/model-manager.tsx、components/ai/model-records.tsx |
| ai/config.ts | managedEnabled, stopped, providerKey, endpoint, hash, json, scope, channels, bindings, routing, initialRouting, routesOf, mutate, locked, activePeriod, periodFor, budgetReady, published, stateMap, sceneStates, activeSince | services/deepseek-customer-service.ts、services/inbox-assist-service.ts、services/inbox-translation-service.ts、services/outreach-ai-service.ts、services/sales-workspace-service.ts |
| ai/gateway.ts | runAi, testConnection | app/api/crm/company/route.ts、services/assistant/artifacts-service.ts、services/assistant/conversation-service.ts、services/assistant/planner-service.ts、services/boss-brief-service.ts、services/customer-intelligence-service.ts、services/demand-profile-service.ts、services/identity-analytics-service.ts、services/inbox-assist-service.ts、services/inbox-service.ts、services/inbox-translation-service.ts、services/lead-grade-service.ts、services/outreach-ai-service.ts、services/outreach-engine-service.ts、services/quick-reply-service.ts、services/reply-polish-service.ts、services/sales-copilot-service.ts、services/sales-workspace-service.ts、services/whatsapp-ai-service.ts、services/whatsapp-stage-service.ts |
| ai/ledger.ts | signature, reserve, verifyBeforeSend, closeHold, thresholds, settle | — |
| ai/pricing.ts | units, money, priceVersion, priceSources, isPeak, pricing, usageOf, cost, upperCost, nextMonth | — |
| ai/transport.ts | prepareContext, requestBody, errors, aiError, responseText, transmit | services/inbox-translation-service.ts |
| assistant/action-execution-service.ts | json, itemsByOrder, checkRows, recoverSync, execute | — |
| assistant/action-http-service.ts | actionRoute | app/api/assistant/actions/[[...path]]/route.ts、app/api/assistant/previews/[[...path]]/route.ts、app/api/assistant/work-logs/[[...path]]/route.ts |
| assistant/actions-plan-service.ts | unavailable, changed, asPlan, distinct, digest, epoch, zone, targets, getWorkLog, buildPlan | — |
| assistant/actions-service.ts | getAction, getPreview, previewActions, revisePreview, cancelPreview, confirmPreview, resumeAction, retryPreview, undoPreview, listActions, getNodeTasks, listWorkLogs | — |
| assistant/artifacts-service.ts | createArtifact, getArtifact, resolveNode, saveArtifact, restoreArtifact, listArtifacts, setPinned, suggestBranch, artifactRead, artifactWrite | app/api/assistant/artifacts/[[...path]]/route.ts、app/api/assistant/views/[id]/route.ts、app/api/assistant/views/route.ts |
| assistant/conversation-service.ts | createThread, threadList, patchThread, threadView, acceptTurn, processTurn, getTurn, dispatch | app/api/assistant/results/[[...path]]/route.ts、app/api/assistant/threads/[[...path]]/route.ts、app/api/assistant/turns/[[...path]]/route.ts |
| assistant/exports-service.ts | requestExport, renderExport, exportStatus, downloadFile | app/api/assistant/exports/[id]/download/route.ts、app/api/assistant/exports/[id]/route.ts |
| assistant/guard-service.ts | objectId, assistantFlags, requireAssistant, sameOrigin, ownedThread | app/(bos)/assistant/page.tsx、app/api/assistant/actions/[[...path]]/route.ts、app/api/assistant/artifacts/[[...path]]/route.ts、app/api/assistant/previews/[[...path]]/route.ts、app/api/assistant/results/[[...path]]/route.ts、app/api/assistant/threads/[[...path]]/route.ts、app/api/assistant/turns/[[...path]]/route.ts、app/api/assistant/views/[id]/route.ts、services/sales-workspace-service.ts |
| assistant/office-service.ts | renderFile | scripts/check-assistant-export-build.ts |
| assistant/planner-service.ts | request, validatePlan, planTurn, cardSchema | — |
| assistant/queries-service.ts | readSchemas, needsCustomer, newRefs, customerTool, leadCard, businessTool, workReport | — |
| assistant/snapshot-service.ts | filtersSchema, shiftDay, datesFor, customerRows, assertCustomers, createSnapshot, readSnapshot, drillSnapshot, refreshSnapshot, resultPage | — |
| bos-crm-service.ts | crmBoard, moveCustomerStage, moveCustomerStageInTx | app/api/bos/crm-stage/route.ts、components/bos-v2/CrmKanban.tsx、services/assistant/action-execution-service.ts |
| bos-sales-service.ts | salesQuery, openInbound, queueFilters, todayWorkCounts, workPriority, salesQueue | app/(sales)/sales/page.tsx、app/api/bos/sales/route.ts、components/bos/SalesOS.tsx、scripts/crm41/scale-audit.ts、services/boss-brief-service.ts、services/inbox-service.ts、services/notification-service.ts、services/sales-team-service.ts、services/todo-service.ts |
| boss-brief-service.ts | briefFacts, briefLinks, rulesText, todayBrief, makeBrief, deliverDailyBrief, checkAnomalies | app/(command-center)/command-center/page.tsx、app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/workflows/sync/route.ts、components/bos-v2/DailyBriefCard.tsx、components/bos-v2/Dashboard.tsx |
| business-cockpit-service.ts | businessCockpit | app/(command-center)/command-center/page.tsx、app/api/bos/cockpit/route.ts、components/bos-v2/Dashboard.tsx、scripts/smoke.ts |
| communication-history-service.ts | communicationHistoryQuery, communicationHistory | app/communication/history/page.tsx、components/bos-v2/CommunicationHistory.tsx |
| contact-identity-service.ts | lockIdentity, lockCustomer, rememberCustomerContacts, resolveContact, resolveActiveContact, recordLeadAttribution, backfillContactKeys | app/api/cron/workflows/route.ts、scripts/crm-inbound-reconcile.ts、services/assistant/action-execution-service.ts、services/conversation-identity-service.ts、services/crm-fields-service.ts、services/crm-growth-service.ts、services/crm-promise-service.ts、services/crm-quote-result-service.ts、services/crm-reply-service.ts、services/crm-source-service.ts、services/crm-work-service.ts、services/ctwa-attribution-service.ts、services/customer-intelligence-service.ts、services/customer-service.ts、services/demand-profile-service.ts、services/gupshup-integration-service.ts、services/identity-chain-service.ts、services/inbox-service.ts、services/itemized-quote-service.ts、services/meta-import-service.ts、services/meta-lead-service.ts、services/outreach-engine-service.ts、services/outreach-review-service.ts、services/quotation-service.ts、services/social-contact-service.ts、services/social-identity-service.ts、services/wa-business-service.ts、services/wa-message-events.ts、services/whatsapp-identity-service.ts、services/whatsapp-message-service.ts、services/whatsapp-web-sync-service.ts、services/whatsapp-webhook-service.ts、services/workflow-service.ts |
| contact-window-service.ts | assetGaps, loadContactEvents, contactWindowReport | app/(command-center)/command-center/messages/page.tsx、app/api/analytics/contact-windows/route.ts、components/metrics/contact-windows.tsx、services/crm-report-service.ts、services/identity-analytics-service.ts、services/outreach-experiment-service.ts、services/social-analytics-service.ts |
| conversation-identity-service.ts | ensureConversation, messageFacts, requalifyEarlyMessages | prisma/requalify-replies.ts、services/crm-reply-service.ts、services/identity-chain-service.ts、services/whatsapp-message-service.ts、services/whatsapp-web-sync-service.ts、services/whatsapp-webhook-service.ts |
| country-card-service.ts | countryCard | components/bos-v2/CountryCard.tsx、services/ai-plan-service.ts、services/daily-sign-service.ts |
| crm-activity-service.ts | salesActivity | app/api/crm/activity/route.ts、components/crm-activity.tsx |
| crm-day-review-service.ts | dayReview | app/api/crm/day-review/route.ts、components/crm-today.tsx |
| crm-fields-service.ts | manualChanges, enrichLead, decideField, addChannel | services/crm-work-service.ts、services/customer-service.ts、services/identity-chain-service.ts、services/meta-import-service.ts、services/meta-lead-service.ts |
| crm-growth-service.ts | growthLedger, intakePreview, handleIntake, feedbackDiagnostics, importRuns | app/api/crm/feedback-diagnostics/route.ts、app/api/crm/import-runs/route.ts、app/api/crm/intake-events/route.ts、components/crm-growth.tsx |
| crm-intake-service.ts | intakeOptions, reconcileIntake, decideReview | app/api/crm/intake/route.ts、components/crm-settings.tsx |
| crm-navigation-service.ts | approvedReturns | app/api/crm/sales-return/route.ts |
| crm-pending-reply-service.ts | pendingReplies | scripts/crm41/scale-audit.ts、services/bos-sales-service.ts、services/crm-queue-service.ts、services/crm-today-service.ts、services/crm-work-service.ts、services/inbox-rooms-service.ts、services/inbox-service.ts、services/todo-service.ts |
| crm-promise-service.ts | promiseDate, promisePreview, savePromise | app/api/crm/promises/route.ts、components/crm-promise.tsx |
| crm-queue-service.ts | roomHref, describeRoom, authorizedQueue, authorizedReplies | services/bos-sales-service.ts、services/contact-window-service.ts、services/crm-report-service.ts、services/crm-today-service.ts、services/crm-warning-service.ts、services/crm-work-service.ts、services/customer-list-service.ts、services/identity-analytics-service.ts、services/sales-team-service.ts |
| crm-quote-result-service.ts | quoteResults, recordQuoteResult | app/api/crm/quote-result/route.ts、components/crm-quote-result.tsx、services/crm-activity-service.ts、services/crm-revisit-service.ts、services/itemized-quote-service.ts、services/order-service.ts |
| crm-reply-service.ts | confirmedStates, bindSend, trackInbound, settleConfirmed, recordChannelMessage | services/identity-chain-service.ts、services/whatsapp-message-service.ts、services/whatsapp-template-service.ts、services/whatsapp-web-sync-service.ts、services/whatsapp-webhook-service.ts |
| crm-report-service.ts | adOptions, profileStats | app/(command-center)/command-center/customers/page.tsx、app/analytics/[section]/page.tsx、components/crm-analytics.tsx、components/metrics/ad-evidence.tsx |
| crm-revisit-service.ts | lastSocial, revisitCandidates | services/crm-report-service.ts、services/customer-list-service.ts |
| crm-source-service.ts | saveManualSource | app/api/crm/sources/route.ts |
| crm-today-service.ts | dailyQuery, compareWork, todayDesk | app/api/crm/today/route.ts、components/crm-today.tsx、scripts/crm41/scale-audit.ts |
| crm-touch-service.ts | visibleInquiryOwners, socialEvidence, visibleClickRooms | services/ad-reconciliation-service.ts、services/contact-window-service.ts、services/country-card-service.ts、services/crm-activity-service.ts、services/crm-growth-service.ts、services/crm-navigation-service.ts、services/crm-report-service.ts、services/crm-work-service.ts、services/customer-analytics-service.ts、services/customer-intelligence-service.ts、services/identity-analytics-service.ts、services/identity-chain-service.ts、services/legacy-customer-service.ts、services/outreach-experiment-service.ts、services/social-analytics-service.ts、services/social-identity-service.ts、services/social-inbox-service.ts |
| crm-warning-service.ts | syncWarnings, activeWarnings | services/notification-service.ts、services/workflow-service.ts |
| crm-work-service.ts | followWhere, workKeys, workFilters, preferences, workSummary, workRows, savePreferences, workCommand, readProfile, policySettings | app/api/crm/company/route.ts、app/api/crm/policy/route.ts、app/api/crm/preferences/route.ts、app/api/crm/profile/route.ts、app/api/crm/work/route.ts、components/crm-panel.tsx、lib/types.ts、services/crm-day-review-service.ts、services/crm-report-service.ts、services/crm-today-service.ts、services/crm-warning-service.ts、services/customer-list-service.ts |
| ctwa-attribution-service.ts | hideClickId, recordCtwaAttribution | services/identity-chain-service.ts、services/order-service.ts、services/whatsapp-webhook-service.ts |
| customer-analytics-service.ts | customerAnalytics | components/bos-v2/CustomerAnalytics.tsx |
| customer-batch-service.ts | batchCustomers, purgeCustomers | app/api/[...path]/route.ts |
| customer-country-service.ts | fillMissingCountries | app/api/cron/workflows/route.ts、app/api/workflows/sync/route.ts |
| customer-intelligence-service.ts | lossReasons, intelligenceSchema, finalIntelligence, analyzeIncrementalCustomer, overrideCustomerIntelligence, processPendingIntelligence | app/api/customer-intelligence/route.ts、services/assistant/queries-service.ts、services/assistant/snapshot-service.ts、services/deepseek-customer-service.ts、services/identity-analytics-service.ts、services/identity-chain-service.ts、services/identity-maintenance-service.ts、services/whatsapp-stage-service.ts、services/whatsapp-web-sync-service.ts |
| customer-list-service.ts | customerListQuery, GRADE_TABS, customerFilterForSnapshot, customerWorkspace, customerList, customerPreview | app/api/[...path]/route.ts、app/api/crm/customer-list/route.ts、app/api/crm/export/route.ts、scripts/crm41/scale-audit.ts、services/assistant/snapshot-service.ts |
| customer-service.ts | normalizePhone, duplicates, accessible, saveCustomer, setQualification, deleteCustomer, addFollowUp, addFollowUpInTx, patchCustomerFactsInTx, updateFollowUp, deleteFollowUp, addDeal, updateDeal, voidDeal | app/api/[...path]/route.ts、app/api/quotations/route.ts、services/assistant/action-execution-service.ts、services/assistant/queries-service.ts、services/customer-tag-service.ts、services/inbox-service.ts、services/itemized-quote-service.ts、services/lead-import-service.ts、services/message-translation-service.ts、services/meta-import-service.ts、services/order-service.ts、services/outreach-engine-service.ts、services/quick-reply-service.ts、services/quotation-service.ts、services/sales-copilot-service.ts、services/sales-material-service.ts、services/task-service.ts、services/todo-service.ts、services/whatsapp-media-service.ts、services/whatsapp-message-service.ts、services/whatsapp-template-service.ts、services/whatsapp-window-service.ts、services/workflow-service.ts |
| customer-tag-service.ts | tagLibrary, tagsOf, tagCustomer, tagCustomerInTx, untagCustomer, updateTag, deleteTag | app/api/inbox/customer-tags/route.ts、app/api/inbox/tags/[id]/route.ts、app/api/inbox/tags/route.ts、services/assistant/action-execution-service.ts、services/assistant/actions-plan-service.ts、services/assistant/actions-service.ts、services/crm-work-service.ts、services/inbox-rooms-service.ts、services/inbox-service.ts、services/todo-service.ts |
| daily-review-service.ts | reviewQuery, reviewDay, saveReview, markRest, historyQuery, reviewHistory, deliverReviewReminders, reviewDraftInTx | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/workbench/history/route.ts、app/api/workbench/review/rest/route.ts、app/api/workbench/review/route.ts、app/api/workflows/sync/route.ts、app/workbench/history/page.tsx、app/workbench/review/page.tsx、components/workbench/DailyReview.tsx、components/workbench/ReviewHistory.tsx、services/assistant/action-execution-service.ts |
| daily-sign-service.ts | dailySign, drawToday, updateSign | app/api/daily-sign/route.ts |
| deepseek-customer-service.ts | deepSeekAnalysisSchema, finalizeDeepSeekAnalysis, deepSeekConfigured, callDeepSeek, analyzeCustomerWithDeepSeek | app/api/[...path]/route.ts、services/ai/gateway.ts、services/customer-intelligence-service.ts |
| demand-profile-service.ts | demandProfile, scanDemand, updateDemand, lossSuggestion | app/api/insights/demand/route.ts、app/api/insights/loss-hint/route.ts、components/crm-demand.tsx、components/messages/DemandCard.tsx |
| entry-time-service.ts | workHoursSettings, updateWorkHours, customerJourney | app/api/insights/journey/route.ts、app/api/insights/work-hours/route.ts、components/insights/Journey.tsx |
| expense-service.ts | getExpenses, expenseAcquisition, csvExpenseField, expenseCsv, expenseReferences | app/api/expenses/links/route.ts、app/api/expenses/route.ts、app/expenses/page.tsx、components/expenses/entry-form.tsx、components/expenses/shared.tsx、components/expenses/workbench.tsx |
| expense-write-service.ts | expenseId, expenseDefaults, createExpense, editExpense, saveExpensePlan, confirmExpensePlan, reconcileExpense, uploadExpenseReceipt, getExpenseReceipt, expenseDetail | app/api/expenses/[id]/receipts/[receiptId]/route.ts、app/api/expenses/[id]/receipts/route.ts、app/api/expenses/[id]/route.ts、app/api/expenses/plans/confirm/route.ts、app/api/expenses/plans/route.ts、app/api/expenses/reconcile/route.ts、app/api/expenses/route.ts、components/expenses/reconcile.tsx、scripts/crm41/review-fixtures.ts、services/expense-service.ts |
| finance-service.ts | financeOverview | components/bos-v2/FinanceCenter.tsx、scripts/smoke.ts |
| freight-service.ts | freightRateInput, listFreightRates, createFreightRate, updateFreightRate | app/(bos)/products/freight/page.tsx、app/api/freight-rates/[id]/route.ts、app/api/freight-rates/route.ts、components/bos/quote/FreightLibrary.tsx、components/bos/quote/QuoteBuilder.tsx、services/itemized-quote-service.ts |
| gupshup-integration-service.ts | gupshupIntegrationStatus, integrationDebug | app/admin/integration-debug/page.tsx、app/api/admin/integration-debug/route.ts、app/api/whatsapp/integration/route.ts、app/settings/integrations/whatsapp/page.tsx |
| idea-wall-service.ts | wall, createNote, createImageNote, noteImage, updateNote, noteToTask, saveNote | app/api/ideas/[id]/image/route.ts、app/api/ideas/[id]/route.ts、app/api/ideas/[id]/save/route.ts、app/api/ideas/[id]/task/route.ts、app/api/ideas/route.ts、app/ideas/page.tsx、components/ideas/IdeaWall.tsx |
| identity-analytics-service.ts | analyticsQuery, analyticsWindow, adsAnalytics, conversationAnalytics, lossReasonAnalytics, identityDataQuality, dailyAdvertisingInsight, adFactDetail | app/analytics/[section]/page.tsx、app/api/analytics/ads/facts/route.ts、app/api/analytics/ads/route.ts、app/api/analytics/conversations/route.ts、app/api/analytics/daily-insight/route.ts、app/api/analytics/data-quality/route.ts、app/api/analytics/loss-reasons/route.ts、components/crm-analytics.tsx、components/metrics/ad-evidence.tsx、services/assistant/queries-service.ts、services/expense-service.ts、services/identity-maintenance-service.ts |
| identity-chain-service.ts | adIdentityChain, identityReview, identityChain, claimIdentityMessage, assignMessageInTx, claimIdentityLead, reconcilePendingIdentityMessages, reconcileIdentityChain | app/analytics/ads/[adId]/page.tsx、app/api/identity-chain/ad/route.ts、app/api/identity-chain/claim/route.ts、app/api/identity-chain/reconcile/route.ts、app/api/identity-chain/review/route.ts、app/api/identity-chain/route.ts、components/bos/IdentityRepairPanel.tsx、services/crm-growth-service.ts、services/gupshup-integration-service.ts、services/identity-maintenance-service.ts、services/inbox-service.ts、services/meta-lead-service.ts、services/whatsapp-web-sync-service.ts |
| identity-maintenance-service.ts | identityMaintenance | app/api/cron/identity-chain/route.ts |
| inbox-assist-service.ts | inboxHealth, parseAssistant, inboxAssist, confirmHandover | app/api/inbox/assist/route.ts |
| inbox-context-service.ts | digest, staleContext, archiveSelector, roomContext, recheck, roomMessages, scopedMessage, singleMessageScope | services/inbox-assist-service.ts、services/inbox-private-service.ts、services/inbox-service.ts、services/inbox-translation-service.ts、services/sales-copilot-service.ts、services/whatsapp-ai-service.ts |
| inbox-file-service.ts | attachmentTarget, parseUpload, roomFiles, authorizeMediaDownload, bindDraftFile | app/api/whatsapp/media/[id]/route.ts、services/crm-reply-service.ts、services/inbox-private-service.ts、services/sales-material-service.ts、services/whatsapp-media-service.ts |
| inbox-private-service.ts | purgeInboxPrivate, privateInput, writeRoom, inboxPrivate, readLegacyWa | app/api/inbox/private/route.ts、app/api/whatsapp/read/route.ts、services/inbox-assist-service.ts、services/social-purge-service.ts、services/whatsapp-media-service.ts |
| inbox-rooms-service.ts | roomQuery, waStats, waStatsSql, ownUnread, inboxUnreadSnapshot, ownMessages, unifiedRooms | app/api/inbox/rooms/route.ts、components/messages/RoomTypes.ts、scripts/crm41/scale-audit.ts、services/inbox-service.ts、services/notification-service.ts |
| inbox-service.ts | inboxQuery, GRADE_KEYS, unreadConversationCount, unreadMessagesSince, inboxConversations, linkCandidates, linkUnmatchedNumber, retryUnmatchedNumbers, inboxThread | app/api/inbox/conversations/route.ts、app/api/inbox/link/route.ts、app/api/inbox/retry/route.ts、app/api/inbox/thread/route.ts、components/messages/types.ts、services/crm-growth-service.ts、services/inbox-rooms-service.ts |
| inbox-translation-service.ts | explainCode, serviceError, readTranslations, translateInRoom | app/api/inbox/translation/route.ts、services/inbox-assist-service.ts、services/inbox-private-service.ts |
| itemized-quote-service.ts | QUOTE_PREFIX, searchQuoteCustomers, customerPriceHistory, quoteBuilderData, addDays, createItemizedQuote, updateItemizedQuote, quoteDetail, quoteList | app/(bos)/products/quotes/[id]/page.tsx、app/(bos)/products/quotes/new/page.tsx、app/(bos)/products/quotes/page.tsx、app/api/quotes/[id]/route.ts、app/api/quotes/customers/route.ts、app/api/quotes/price-history/route.ts、app/api/quotes/route.ts、components/bos/quote/CustomerPicker.tsx、components/bos/quote/ProductPicker.tsx、components/bos/quote/QuoteBuilder.tsx、components/bos/quote/QuoteDocument.tsx、components/bos/quote/QuoteListView.tsx、components/bos/quote/QuoteView.tsx、components/workspace/QuotationPanel.tsx |
| lead-alert-service.ts | queueLeadAlert, deliverLeadAlerts | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/workflows/sync/route.ts、lib/after-response.ts、services/lead-assignment-service.ts、services/webhook-receipt-service.ts |
| lead-assignment-service.ts | LEAD_ASSIGN_MODES, intakeAdmin, resolveIntakeOwner, enterIntake, assignCustomers, saveLeadAssignMode, flagRepeatSubmission | app/api/[...path]/route.ts、services/customer-service.ts、services/lead-import-service.ts、services/meta-import-service.ts、services/meta-lead-service.ts、services/whatsapp-webhook-service.ts |
| lead-grade-service.ts | gradeLead, gradeUngradedLeads, reviewGradesWithAi | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/workflows/sync/route.ts、services/lead-alert-service.ts、services/meta-import-service.ts |
| lead-import-service.ts | mapWebhookLead, importLead | app/api/leads/webhook/route.ts |
| legacy-customer-service.ts | customerRedactions, legacyCustomerView, visibleLegacyLeads, legacyCustomerDetail | app/api/[...path]/route.ts、services/crm-work-service.ts、services/customer-list-service.ts、services/customer-service.ts、services/entry-time-service.ts、services/sales-workspace-service.ts |
| message-analytics-service.ts | messageAnalytics | components/bos-v2/MessageAnalytics.tsx |
| message-translation-service.ts | storedTranslations, translateMessage, translateBatch, setAutoTranslate, keepOriginal | app/api/inbox/auto-translate/route.ts、app/api/inbox/translate-batch/route.ts、app/api/inbox/translate/route.ts、services/inbox-service.ts、services/whatsapp-message-service.ts |
| meta-ad-facts-service.ts | syncAdFacts | services/meta-ads-service.ts |
| meta-ad-history-service.ts | adHistoryAccount, adHistoryCoverage, syncAdHistory, advertisingAccounts | app/analytics/ads/reconcile/page.tsx、app/api/meta/ads/accounts/[accountId]/history/route.ts、app/api/meta/ads/accounts/route.ts、app/api/meta/ads/history/route.ts、components/bos/AdAccounts.tsx、components/bos/AdHistoryPanel.tsx、services/crm-report-service.ts |
| meta-ads-service.ts | normalizeAccountId, metricRowsFromInsights, withSyncRun, configuredAdIds, adsEnv, accountPath, verifyAdvertisingAccount, syncAds, metaAdsStatus | app/api/meta/ads/accounts/[accountId]/verify/route.ts、app/api/meta/status/route.ts、services/ad-creative-service.ts、services/ad-reconciliation-service.ts、services/identity-analytics-service.ts、services/meta-ad-history-service.ts、services/meta-form-service.ts、services/meta-sync-service.ts |
| meta-form-service.ts | formRowsFromPayload, formsEnv, syncLeadForms, metaFormsStatus | app/api/meta/status/route.ts、services/crm-intake-service.ts、services/meta-lead-intake-service.ts、services/meta-sync-service.ts |
| meta-import-service.ts | normalizeCustomerType, metaDate, previewMeta, commitMeta | app/api/[...path]/route.ts |
| meta-lead-ad-snapshot.ts | fetchLeadAdSnapshot | services/meta-lead-service.ts |
| meta-lead-intake-service.ts | POLL_STALE_MS, pollMetaLeads, runLeadIntakeJob, subscribePageToLeadgen, metaLeadHealth | app/api/cron/meta-leads/route.ts、app/api/meta/leads/route.ts、components/meta-lead-intake.tsx |
| meta-lead-service.ts | verifyMetaSignature, shouldSkipProcessedLead, parseGraphLead, GRAPH_LEAD_FIELDS, TEST_LEAD_NOTE, isTestLead, needsHuman, retryDelayMs, fetchLead, handleLeadgenEvent, handleWebhookPayload, recentMetaLeadEvents, retryPendingMetaLeads, retryDueMetaLeads | app/api/leads/webhook/route.ts、app/api/meta/leads/route.ts、app/api/meta/retry/route.ts、app/api/whatsapp/webhook/route.ts、services/crm-growth-service.ts、services/crm-intake-service.ts、services/identity-maintenance-service.ts、services/meta-lead-intake-service.ts、services/notification-service.ts、services/webhook-receipt-service.ts |
| meta-lead-source.ts | SOURCE_REVIEW, extractLeadgenEvents, leadReceipts, receiptPayload, leadSourceInstant, resolveLeadSource | services/crm-growth-service.ts、services/crm-intake-service.ts、services/meta-lead-intake-service.ts、services/meta-lead-service.ts、services/social-decode.ts |
| meta-sync-rows.ts | META_SYNC_DAYS, META_AD_ATTRIBUTION, defaultMetaRange, metaInsightParams, metricDay, insightFields, dailyFields, leadCountFromActions, readMetaRows, syncMetaRows, summarizeMetaRows | services/ad-reconciliation-service.ts、services/meta-ad-facts-service.ts、services/meta-ad-history-service.ts、services/meta-ads-service.ts |
| meta-sync-service.ts | syncMeta | app/api/cron/meta-sync/route.ts、app/api/meta/sync/route.ts、scripts/meta-sync.ts |
| meta-translation-service.ts | translationSettings, saveTranslationSettings, translator | app/api/[...path]/route.ts、services/inbox-assist-service.ts、services/inbox-translation-service.ts、services/message-translation-service.ts、services/meta-import-service.ts |
| mobile-app-service.ts | notificationSeen, markNotificationsSeen, APP_PLATFORMS, appVersion | app/api/app/version/route.ts、app/api/notifications/seen/route.ts |
| notification-service.ts | notificationFeed | app/api/notifications/route.ts、components/bos/BOSShell.tsx、components/live-notifications.tsx、components/ui/workspace-toolbar.tsx、scripts/crm41/scale-audit.ts |
| order-attribution-service.ts | freezeOrderAttribution | services/customer-service.ts、services/identity-chain-service.ts、services/order-service.ts |
| order-service.ts | orderMilestoneInput, changeOrderMilestone, orderQuery, orderList, orderDetail, nextOrderNo, ensureOrderForDeal, syncOrderForDeal, cancelOrderInTx, cancelOrder | app/(bos)/orders/detail/[id]/page.tsx、app/(bos)/orders/page.tsx、app/api/orders/[id]/cancel/route.ts、app/api/orders/[id]/route.ts、app/api/orders/export/route.ts、app/api/orders/route.ts、prisma/seed-orders.ts、services/assistant/queries-service.ts、services/customer-service.ts |
| outreach-ai-service.ts | MATCH_PROMPT, REPLY_PROMPT, judgePending | services/outreach-engine-service.ts |
| outreach-analytics-service.ts | dashboardQuery, outreachDashboard, nonStandardShares, scriptTouches, deliverWeeklyScriptReport, scopedTouchResults | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/outreach/dashboard/route.ts、app/api/outreach/scripts/[id]/touches/route.ts、app/outreach/page.tsx、components/outreach/OutreachDashboard.tsx、services/assistant/queries-service.ts、services/outreach-experiment-service.ts、services/workbench-service.ts |
| outreach-engine-service.ts | outreachSetup, assignScript, reconcileOutreach, processOutreach, processOutreachQuietly, outreachAfterSend, outreachSweep, outreachSendGuard, outreachNextView, countedTouch, DAY_MS | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/outreach/next/route.ts、components/messages/OutreachPanel.tsx、services/outreach-ai-service.ts、services/outreach-review-service.ts、services/webhook-receipt-service.ts、services/whatsapp-message-service.ts、services/whatsapp-template-service.ts、services/whatsapp-web-sync-service.ts、services/whatsapp-webhook-service.ts |
| outreach-experiment-service.ts | compareExposures, outreachExperiment | components/metrics/outreach-experiment.tsx、services/outreach-analytics-service.ts |
| outreach-review-service.ts | reviewQuery, reviewList, correctTouch, correctReply, GRADE_UNDO_MS, decideGrade, REVIEW_LABELS | app/api/outreach/grade/route.ts、app/api/outreach/review/reply/[id]/route.ts、app/api/outreach/review/route.ts、app/api/outreach/review/touch/[id]/route.ts、app/outreach/review/page.tsx、components/outreach/ReviewQueue.tsx |
| outreach-script-service.ts | scriptInput, liveTouches, listScripts, createScript, updateScript, deleteScript, outreachSettings, saveOutreachSettings | app/api/outreach/scripts/[id]/route.ts、app/api/outreach/scripts/route.ts、app/api/outreach/settings/route.ts、app/outreach/library/page.tsx、components/outreach/ScriptLibrary.tsx、services/outreach-analytics-service.ts、services/outreach-experiment-service.ts、services/outreach-review-service.ts、services/workbench-service.ts |
| product-admin-service.ts | LISTING_MODES, STATUS_LABEL, PRODUCT_IMAGE, MANUAL_PRICE_LIST, createProduct, updateProduct, setListing, jpegSize, uploadProductImage, readProductImage, productEditor, listingSummary | app/(bos)/products/[id]/edit/page.tsx、app/(bos)/products/[id]/page.tsx、app/(bos)/products/new/page.tsx、app/api/products/[id]/image/route.ts、app/api/products/[id]/listing/route.ts、app/api/products/[id]/route.ts、app/api/products/route.ts、app/media/products/[file]/route.ts、components/bos/ProductEditor.tsx、services/sales-material-service.ts |
| product-cost-service.ts | marginQuery, LOW_MARGIN, exchangeRate, getExchangeRate, setExchangeRate, marginOverview, productCostSummary, upsertCost | app/(bos)/products/margin/page.tsx、app/api/product-costs/route.ts、app/api/product-variants/[id]/cost/route.ts、app/api/products/[id]/cost/route.ts、app/api/settings/exchange-rate/route.ts |
| product-service.ts | CHANNELS, productListQuery, productDetailQuery, productList, productDetail, resolveQuotePrice, productMoq, updateVariant | app/(bos)/products/[id]/page.tsx、app/(bos)/products/page.tsx、app/api/product-variants/[id]/route.ts、app/api/products/[id]/quote-price/route.ts、app/api/products/[id]/route.ts、app/api/products/route.ts、services/assistant/queries-service.ts |
| push-service.ts | pushPublicKey, savePushSubscription, removePushSubscription, sendPush | app/api/push/route.ts、services/boss-brief-service.ts、services/daily-review-service.ts、services/lead-alert-service.ts |
| quick-reply-service.ts | quickReplyList, createQuickReply, updateQuickReply, deleteQuickReply, countReplyUse, draftReplyTranslations, favoriteQuickReply | app/api/quick-replies/[id]/route.ts、app/api/quick-replies/[id]/use/route.ts、app/api/quick-replies/draft/route.ts、app/api/quick-replies/route.ts、app/messages/replies/page.tsx、services/idea-wall-service.ts |
| quotation-service.ts | createQuotation, markQuoteSent | app/api/quotations/[id]/route.ts、app/api/quotations/route.ts |
| quote-template-service.ts | quoteTemplates, quoteFxRates, quoteSettings, saveQuoteTemplate, saveQuoteRates | app/(bos)/products/freight/page.tsx、app/(bos)/products/quotes/settings/page.tsx、app/api/quote-settings/rates/route.ts、app/api/quote-settings/route.ts、components/bos/quote/QuoteSettingsView.tsx、services/itemized-quote-service.ts |
| reply-polish-service.ts | polishReply | app/api/inbox/polish/route.ts |
| sales-account-service.ts | salesAccounts, createUserAccount, updateSalesAccount, signOutOtherDevices, changeOwnPassword | app/api/[...path]/route.ts、app/api/sales-team/accounts/[id]/route.ts、app/api/sales-team/accounts/route.ts、app/team/page.tsx、components/bos/SalesTeam.tsx |
| sales-copilot-service.ts | catalogFacts, knownModels, translateForCustomer, translateToChinese | app/api/inbox/translate-out/route.ts、services/message-translation-service.ts、services/whatsapp-ai-service.ts |
| sales-material-service.ts | listMaterials, uploadMaterial, updateMaterial, replaceMaterialFile, deleteMaterial, materialFile, materialPicker, attachMaterials | app/(bos)/products/materials/page.tsx、app/api/inbox/materials/route.ts、app/api/materials/[id]/file/route.ts、app/api/materials/[id]/route.ts、app/api/materials/route.ts、scripts/crm41/review-fixtures.ts、services/idea-wall-service.ts |
| sales-team-service.ts | salesPerformance, saveSalesTarget, saveFirstContactPolicy, firstContactFocus | app/(sales)/sales/performance/page.tsx、app/api/sales-team/focus/route.ts、app/api/sales-team/performance/route.ts、app/api/sales-team/policy/route.ts、app/api/sales-team/targets/route.ts、app/team/page.tsx、components/bos/SalesTeam.tsx、services/notification-service.ts |
| sales-workspace-service.ts | workspaceSettingFields, workspaceBootstrap, customerDetail | app/(sales)/sales/page.tsx、app/api/[...path]/route.ts、services/workspace-page.ts |
| social-accounts-service.ts | desiredFields, socialAdmin, deauthorizeSocial, manageSocialAccount | app/api/inbox/social/accounts/route.ts、app/api/meta/webhook/deauthorize/route.ts、app/settings/channels/page.tsx |
| social-actions-service.ts | runSocialAction | app/api/inbox/social/actions/route.ts |
| social-analytics-service.ts | socialAnalytics | app/analytics/social/page.tsx、app/api/analytics/social/route.ts、components/metrics/social-analytics.tsx |
| social-callback-service.ts | acceptSocialAndLeadCallback | app/api/whatsapp/webhook/route.ts |
| social-contact-service.ts | settleSocialFirstContact, undoSocialFirstContact | services/social-events-service.ts、services/social-identity-service.ts、services/social-settlement-service.ts |
| social-decode.ts | socialChildren, SocialDecodeError, trustedMedia, socialPostKind, decodeSocial | services/social-events-service.ts、services/social-history-service.ts、services/social-media-service.ts |
| social-events-service.ts | enqueueSocialWebhook, enqueueSocialChildren, processSocialEvents, replaySocialEvents, recoverSocialEvents | app/api/cron/social-replay/route.ts、app/api/leads/webhook/route.ts、services/social-accounts-service.ts、services/social-callback-service.ts、services/social-history-service.ts |
| social-graph-service.ts | SocialGraphError, requireGraph, assetToken, requestGraph, socialGet, graphItems, graphCursor, recordGraphFailure, captureGraph | services/social-accounts-service.ts、services/social-actions-service.ts、services/social-history-service.ts、services/social-media-service.ts、services/social-oauth-service.ts、services/social-reconcile-service.ts |
| social-history-service.ts | historyStatus, syncSocialHistory | services/social-accounts-service.ts |
| social-identity-service.ts | reviewSocialIdentity | app/api/inbox/social/identities/route.ts |
| social-inbox-service.ts | socialHealth, socialListConditions, listSocialThreads, scopedSocialThread, scopedCapabilities, socialComments, socialThread, socialPending, socialTimeline, socialPromiseSource | app/api/inbox/social/threads/[id]/comments/route.ts、app/api/inbox/social/threads/[id]/route.ts、app/api/inbox/social/threads/route.ts、services/contact-window-service.ts、services/crm-day-review-service.ts、services/crm-growth-service.ts、services/crm-promise-service.ts、services/crm-queue-service.ts、services/inbox-context-service.ts、services/inbox-rooms-service.ts、services/notification-service.ts、services/social-actions-service.ts、services/social-analytics-service.ts、services/social-identity-service.ts、services/social-media-service.ts |
| social-media-service.ts | socialMedia, socialPostPreview | app/api/inbox/social/cover/route.ts、app/api/inbox/social/media/[id]/route.ts |
| social-oauth-service.ts | socialConfig, beginSocialAuthorization, finishSocialAuthorization, cancelSocialSelections, pendingSocialAuthorization, bindSocialAssets | app/api/inbox/social/oauth/callback/route.ts、services/social-accounts-service.ts |
| social-policy.ts | HOUR, DAY, currentAppId, graphEnabled, sendsEnabled, socialHref, resourceKey, threadKey, visitorKey, receiptKey, masked, strings, asRecord, validNode, safePostUrl, socialBasePermissions, requiredPermissions, readAllowed, appMatches, activeAsset, assetScope, socialThreadScope, health, lockAsset, checkThreadVersion, assertGrant, platformActions, actionCapabilities, outboundRisk | services/contact-window-service.ts、services/crm-activity-service.ts、services/crm-navigation-service.ts、services/crm-revisit-service.ts、services/crm-touch-service.ts、services/identity-chain-service.ts、services/inbox-context-service.ts、services/legacy-customer-service.ts、services/social-accounts-service.ts、services/social-actions-service.ts、services/social-analytics-service.ts、services/social-callback-service.ts、services/social-contact-service.ts、services/social-decode.ts、services/social-events-service.ts、services/social-graph-service.ts、services/social-history-service.ts、services/social-identity-service.ts、services/social-inbox-service.ts、services/social-media-service.ts、services/social-oauth-service.ts、services/social-reconcile-service.ts、services/social-settlement-service.ts、services/wa-legacy-visibility.ts |
| social-purge-service.ts | purgeSocialPrivate, resumeSocialPurge | services/social-accounts-service.ts、services/social-actions-service.ts、services/social-events-service.ts、services/social-graph-service.ts、services/social-oauth-service.ts |
| social-reconcile-service.ts | reconcileSocialAction | services/social-accounts-service.ts |
| social-settlement-service.ts | recomputeSocialWaiting, confirmSocialOutbound, confirmSocialAction, matchSocialReturn | services/social-actions-service.ts、services/social-events-service.ts、services/social-identity-service.ts、services/social-reconcile-service.ts |
| source-analysis-service.ts | sourcesAndCountries | scripts/smoke.ts |
| target-service.ts | splitEvenly, allocateTargets, targetProgress | app/api/[...path]/route.ts、components/management.tsx、components/workspace.tsx、prisma/seed.ts |
| task-service.ts | taskInclude, taskReminders, createTask, createTaskInTx, updateTask, updateTaskInTx, deleteTask, listTasks | app/api/tasks/[id]/complete/route.ts、app/api/tasks/[id]/route.ts、app/api/tasks/route.ts、services/action-center-service.ts、services/assistant/action-execution-service.ts、services/crm-work-service.ts、services/idea-wall-service.ts、services/workflow-service.ts |
| todo-service.ts | todoWhere, todoCustomers, todoCount, markTodo, clearTodo | app/api/inbox/todo-mark/route.ts、services/inbox-service.ts |
| user-view-service.ts | customerColumns, saveCustomerColumns, resetCustomerColumns | app/api/customer-columns/route.ts、app/customers/[[...customerPath]]/page.tsx、app/customers/legacy/page.tsx |
| wa-business-service.ts | businessKey, maskAccount, gupshupUsable, waBusinesses, waProjection, changeWaBusiness, assertWaSend, waAccountForRoom, assertWaMediaReadable, assertExplicitBusiness | app/api/whatsapp/businesses/route.ts、app/settings/integrations/whatsapp/page.tsx、services/crm-work-service.ts、services/inbox-context-service.ts、services/inbox-file-service.ts、services/inbox-rooms-service.ts、services/inbox-service.ts、services/sales-material-service.ts、services/wa-legacy-visibility.ts、services/webhook-receipt-service.ts、services/whatsapp-media-service.ts、services/whatsapp-message-service.ts、services/whatsapp-template-service.ts |
| wa-legacy-visibility.ts | legacyWaRows, requireFullWaHistory, visibleLegacyTaskSource, visibleLegacyTasks, visibleLegacyFollowUps, visibleDemandFields | services/action-center-service.ts、services/assistant/action-execution-service.ts、services/assistant/actions-plan-service.ts、services/assistant/actions-service.ts、services/assistant/conversation-service.ts、services/assistant/queries-service.ts、services/assistant/snapshot-service.ts、services/business-cockpit-service.ts、services/crm-activity-service.ts、services/crm-day-review-service.ts、services/crm-revisit-service.ts、services/crm-today-service.ts、services/crm-work-service.ts、services/customer-intelligence-service.ts、services/customer-list-service.ts、services/customer-service.ts、services/demand-profile-service.ts、services/entry-time-service.ts、services/identity-chain-service.ts、services/inbox-assist-service.ts、services/inbox-service.ts、services/legacy-customer-service.ts、services/sales-copilot-service.ts、services/task-service.ts、services/todo-service.ts、services/whatsapp-ai-service.ts、services/workflow-service.ts |
| wa-message-events.ts | waChangeKey, waRoomKey, waRoomRevision, beforeWaOriginal, isWaChange, hasWaChange, isWaStop, applyWaChange | services/crm-reply-service.ts、services/inbox-context-service.ts、services/inbox-service.ts、services/whatsapp-message-service.ts、services/whatsapp-template-service.ts、services/whatsapp-webhook-service.ts |
| wa-metric-visibility.ts | inaccessibleWaRows, blockedHistoryMessages, readableHistoryMessages, visibleWaHistory, restrictedWaHistory | services/action-center-service.ts、services/assistant/artifacts-service.ts、services/assistant/conversation-service.ts、services/assistant/queries-service.ts、services/assistant/snapshot-service.ts、services/bos-crm-service.ts、services/bos-sales-service.ts、services/communication-history-service.ts、services/contact-window-service.ts、services/country-card-service.ts、services/crm-report-service.ts、services/crm-today-service.ts、services/customer-analytics-service.ts、services/customer-intelligence-service.ts、services/demand-profile-service.ts、services/identity-analytics-service.ts、services/identity-chain-service.ts、services/inbox-context-service.ts、services/inbox-rooms-service.ts、services/inbox-service.ts、services/legacy-customer-service.ts、services/message-analytics-service.ts、services/outreach-ai-service.ts、services/outreach-analytics-service.ts、services/outreach-engine-service.ts、services/outreach-experiment-service.ts、services/outreach-review-service.ts、services/wa-legacy-visibility.ts、services/whatsapp-message-service.ts |
| wa-receipt-account.ts | waReviewReasons, WaAccountReview, gupshupAccount, authorizeWaReceipt | services/wa-message-events.ts、services/webhook-receipt-service.ts、services/whatsapp-webhook-service.ts |
| wa-visibility.ts | withdrawnWa, isWithdrawnWa, revokedWaMessages, allowedWaMessages, allowedUnmatched, allowedWaContacts, sharedWaFiles, allowedWaFiles | services/advertising-feedback-service.ts、services/bos-sales-service.ts、services/contact-window-service.ts、services/crm-activity-service.ts、services/crm-day-review-service.ts、services/crm-growth-service.ts、services/crm-navigation-service.ts、services/crm-promise-service.ts、services/crm-revisit-service.ts、services/crm-touch-service.ts、services/crm-work-service.ts、services/customer-analytics-service.ts、services/daily-sign-service.ts、services/demand-profile-service.ts、services/entry-time-service.ts、services/gupshup-integration-service.ts、services/identity-analytics-service.ts、services/identity-chain-service.ts、services/inbox-context-service.ts、services/inbox-file-service.ts、services/inbox-rooms-service.ts、services/inbox-service.ts、services/message-analytics-service.ts、services/message-translation-service.ts、services/outreach-ai-service.ts、services/outreach-engine-service.ts、services/outreach-experiment-service.ts、services/sales-material-service.ts、services/todo-service.ts、services/wa-business-service.ts、services/wa-message-events.ts、services/wa-metric-visibility.ts、services/whatsapp-message-service.ts、services/whatsapp-web-sync-service.ts、services/whatsapp-window-service.ts、services/workflow-service.ts |
| webhook-receipt-service.ts | reviewReason, acceptWebhookReceipt, processWebhookReceipt, recheckWaReceipt, retryWebhookReceipts | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/whatsapp/webhook/route.ts、app/api/workflows/sync/route.ts、services/crm-growth-service.ts、services/social-callback-service.ts |
| whatsapp-ai-service.ts | draftProblems, getConversation, checkConversation, generateWhatsAppReply, replyFromRequest | app/api/whatsapp/ai-reply/route.ts、services/assistant/queries-service.ts、services/reply-polish-service.ts、services/whatsapp-stage-service.ts |
| whatsapp-connect-service.ts | decryptWhatsAppAccessToken, whatsappConnectionStatus, completeWhatsAppEmbeddedSignup | app/api/whatsapp/connect/route.ts、services/whatsapp-media-service.ts、services/whatsapp-message-service.ts |
| whatsapp-dedup-service.ts | exactCrossSourceMessage | services/whatsapp-web-sync-service.ts、services/whatsapp-webhook-service.ts |
| whatsapp-identity-service.ts | resolveWhatsAppCustomer | — |
| whatsapp-media-service.ts | MEDIA_TYPES_ALLOWED, mediaKind, mediaStorageDir, signedMediaUrl, verifyMediaToken, storeMedia, uploadMedia, readMedia, inlineMedia, MEDIA_MESSAGE_TYPES, providerMediaRef, archiveMessageMedia, messageMediaAsset, archiveMessageMediaQuietly, messageMediaHref | app/api/materials/[id]/file/route.ts、app/api/whatsapp/media/[id]/route.ts、app/api/whatsapp/media/route.ts、app/api/whatsapp/messages/[id]/media/route.ts、services/idea-wall-service.ts、services/inbox-service.ts、services/sales-material-service.ts、services/webhook-receipt-service.ts、services/whatsapp-message-service.ts、services/whatsapp-webhook-service.ts |
| whatsapp-message-service.ts | sendMessageSchema, messageSelect, gupshupReady, listWhatsAppMessages, sendWhatsAppMessage, recipientNumber, recordAcceptedOutbound | app/api/whatsapp/messages/route.ts、app/api/whatsapp/send/route.ts、services/inbox-service.ts、services/whatsapp-template-service.ts |
| whatsapp-stage-service.ts | shouldApplyStage, updateWhatsAppStage | services/webhook-receipt-service.ts |
| whatsapp-template-service.ts | templatesConfigured, templateVariables, renderTemplate, approvedTemplates, FIRST_TOUCH_TEMPLATES, variableSources, firstNameOf, productLineOf, fillVariables, firstTouchTemplate, listTemplates, templateSendSchema, sendTemplateMessage | app/api/whatsapp/templates/route.ts、app/outreach/library/page.tsx、components/messages/types.ts、services/outreach-engine-service.ts、services/quick-reply-service.ts |
| whatsapp-web-sync-service.ts | tokenInput, createSyncToken, revokeSyncToken, authSyncToken, previewWebSync, syncWebMessages, syncState, searchSyncCustomers, reconcilePendingWebSync, claimSyncMessage | app/api/whatsapp/web-sync/claim/route.ts、app/api/whatsapp/web-sync/customers/route.ts、app/api/whatsapp/web-sync/preview/route.ts、app/api/whatsapp/web-sync/reconcile/route.ts、app/api/whatsapp/web-sync/state/route.ts、app/api/whatsapp/web-sync/sync/route.ts、app/api/whatsapp/web-sync/tokens/[id]/route.ts、app/api/whatsapp/web-sync/tokens/route.ts |
| whatsapp-webhook-service.ts | extractWhatsAppMessageText, createInboundCustomer, applyWhatsAppStatus, recordWhatsAppReceipt, replayWhatsAppReceipts, validateWhatsAppWebhook, ingestWhatsAppWebhook | scripts/crm41/journey-fixture.ts、services/inbox-service.ts、services/webhook-receipt-service.ts、services/whatsapp-message-service.ts |
| whatsapp-window-service.ts | serviceWindow, customerServiceWindow, requireOpenWindow | services/crm-reply-service.ts、services/gupshup-integration-service.ts、services/inbox-service.ts、services/whatsapp-message-service.ts |
| workbench-service.ts | DATE, TIME, settings, localStart, ignoreDuplicate, THREE_KINDS, focusGoals, urgentItems, signalInput, energyView, workbench, snapshotSelect, snapshotOf, planDay, weekFocus, freePlace, createItem, updateItem, deleteItem, createFocus, updateFocus, dayChange, stepFocus, deleteFocus, listTimeBlocks, createTimeBlock, updateTimeBlock | app/api/workbench/focus/[id]/progress/route.ts、app/api/workbench/focus/[id]/route.ts、app/api/workbench/focus/route.ts、app/api/workbench/items/[id]/route.ts、app/api/workbench/items/route.ts、app/api/workbench/plan/route.ts、app/api/workbench/route.ts、app/api/workbench/time-blocks/[id]/route.ts、app/api/workbench/time-blocks/route.ts、components/workbench/WorkbenchToday.tsx、services/daily-review-service.ts |
| workflow-service.ts | automatedTask, freshAdLead, initializeFirstContact, resolveContactRequests, recordFirstContact, resolveRule, syncCustomerWorkflow, FULL_SYNC_INTERVAL_MS, syncWorkflows, syncAllWorkflows, getReminders, dismissReminder, recordWorkflowEvent | app/api/cron/workflows/route.ts、app/api/workflow-events/route.ts、app/api/workflows/sync/route.ts、services/assistant/action-execution-service.ts、services/bos-crm-service.ts、services/crm-promise-service.ts、services/crm-reply-service.ts、services/crm-work-service.ts、services/customer-intelligence-service.ts、services/customer-service.ts、services/lead-assignment-service.ts、services/notification-service.ts、services/outreach-engine-service.ts、services/quotation-service.ts、services/social-contact-service.ts、services/social-identity-service.ts、services/task-service.ts、services/wa-message-events.ts、services/webhook-receipt-service.ts、services/whatsapp-webhook-service.ts |
| workspace-page.ts | workspacePage, adminWorkspacePage, jsonForClient | app/(bos)/assistant/page.tsx、app/(bos)/orders/detail/[id]/page.tsx、app/(bos)/orders/page.tsx、app/(bos)/products/[id]/edit/page.tsx、app/(bos)/products/[id]/page.tsx、app/(bos)/products/freight/page.tsx、app/(bos)/products/margin/page.tsx、app/(bos)/products/materials/page.tsx、app/(bos)/products/new/page.tsx、app/(bos)/products/page.tsx、app/(bos)/products/quotes/[id]/page.tsx、app/(bos)/products/quotes/new/page.tsx、app/(bos)/products/quotes/page.tsx、app/(bos)/products/quotes/settings/page.tsx、app/(bos)/settings/ai/page.tsx、app/(bos)/settings/page.tsx、app/(bos)/targets/page.tsx、app/(command-center)/command-center/customers/page.tsx、app/(command-center)/command-center/messages/page.tsx、app/(command-center)/command-center/page.tsx、app/(growth)/growth/intake/page.tsx、app/(sales)/sales/page.tsx、app/(sales)/sales/performance/page.tsx、app/admin/integration-debug/page.tsx、app/analytics/[section]/page.tsx、app/analytics/ads/[adId]/page.tsx、app/analytics/ads/reconcile/page.tsx、app/analytics/social/page.tsx、app/communication/history/page.tsx、app/communication/whatsapp-sync/page.tsx、app/crm/page.tsx、app/customers/[[...customerPath]]/page.tsx、app/customers/legacy/page.tsx、app/expenses/page.tsx、app/ideas/page.tsx、app/messages/page.tsx、app/messages/replies/page.tsx、app/outreach/library/page.tsx、app/outreach/page.tsx、app/outreach/review/page.tsx、app/settings/channels/page.tsx、app/settings/integrations/page.tsx、app/settings/integrations/whatsapp/page.tsx、app/tasks/page.tsx、app/team/page.tsx、app/workbench/history/page.tsx、app/workbench/page.tsx、app/workbench/review/page.tsx |
| workspace-search-service.ts | searchWorkspace | app/api/workspace/search/route.ts、components/ui/workspace-toolbar.tsx |

## 外部依赖及运行参数（85）

| 路径 | 主机 | 变量名 |
|---|---|---|
| app/api/[...path]/route.ts | — | COOKIE_SECURE |
| app/api/cron/meta-leads/route.ts | 你的域名 | — |
| app/api/cron/meta-sync/route.ts | 你的域名 | META_SYNC_SECRET |
| app/api/cron/workflows/route.ts | 你的域名 | — |
| app/api/leads/webhook/route.ts | — | META_LEAD_VERIFY_TOKEN, META_LEAD_WEBHOOK_SECRET, WEBHOOK_SECRET |
| app/api/whatsapp/webhook/route.ts | — | GUPSHUP_APP_ID, GUPSHUP_APP_NAME, GUPSHUP_WEBHOOK_SECRET, META_APP_SECRET, META_LEAD_WEBHOOK_SECRET, WHATSAPP_VERIFY_TOKEN |
| lib/auth.ts | — | AUTH_SECRET |
| lib/canvas-drawing.ts | www.w3.org | — |
| lib/db.ts | — | NODE_ENV |
| lib/gupshup.ts | — | GUPSHUP_SOURCE, GUPSHUP_SOURCE_NUMBER |
| lib/meta-graph.ts | graph.facebook.com | META_GRAPH_VERSION |
| lib/phone-country.ts | wa.me | — |
| lib/sales-navigation.ts | crm.invalid | — |
| lib/secret.ts | — | AUTH_SECRET, META_SYNC_SECRET |
| lib/workspace-return.ts | crm.invalid | — |
| scripts/ai-management-rollback.mjs | 127.0.0.1 | AUTH_SECRET, DATABASE_URL, DEEPSEEK_API_KEY, HOME, OPENAI_API_KEY, PATH, SEED_ADMIN_PASSWORD |
| scripts/ai-management-ui.mjs | 127.0.0.1 | CONFIRM_LOCAL_UI_TEST, DEEPSEEK_API_KEY, OPENAI_API_KEY, PLAYWRIGHT_MODULE, SEED_ADMIN_PASSWORD, TEST_CHROME, TEST_SCREENSHOTS, TEST_UI_PORT |
| scripts/assistant-actions-browser.mjs | 127.0.0.1, rsms.me | CHROME_PATH |
| scripts/assistant-canvas-browser.mjs | 127.0.0.1, rsms.me | AI_ASSISTANT_CANVAS_ENABLED, AI_ASSISTANT_ENABLED, CHROME_PATH |
| scripts/assistant-shell-browser.mjs | 127.0.0.1, rsms.me | CHROME_PATH, CONFIRM_LOCAL_UI_TEST, DATABASE_URL, DEEPSEEK_API_KEY, OPENAI_API_KEY, TEST_SCREENSHOTS, TEST_UI_PORT |
| scripts/assistant-upgrade-check.mjs | — | DATABASE_URL, DEEPSEEK_API_KEY, OPENAI_API_KEY |
| scripts/baseline-mysql.mjs | — | DATABASE_URL |
| scripts/batch-smoke.ts | 127.0.0.1 | SEED_ADMIN_PASSWORD |
| scripts/brand-icons.mjs | www.w3.org | — |
| scripts/crm-inbound-reconcile.ts | — | DATABASE_URL |
| scripts/crm41/accessibility.mjs | — | AXE_MODULE |
| scripts/crm41/ad-journey-audit.mjs | — | DATABASE_URL |
| scripts/crm41/badge-audit.mjs | — | DATABASE_URL |
| scripts/crm41/browser.mjs | 127.0.0.1 | BROWSER_BIN, CRM_BLOCK_EXTERNAL, CRM_ISOLATED, DATABASE_URL, PLAYWRIGHT_MODULE, QAPORT, QAREPORT, QA_ENGINE, SEED_ADMIN_PASSWORD, TEXT_SCALE, UI_SCALE |
| scripts/crm41/deep-link-audit.mjs | — | DATABASE_URL |
| scripts/crm41/journey-fixture.ts | — | CRM_BLOCK_EXTERNAL, DATABASE_URL, META_APP_ID |
| scripts/crm41/ledger-audit.mjs | — | CRM_LEDGER_FIXTURES, DATABASE_URL, META_APP_ID |
| scripts/crm41/notification-audit.mjs | — | SEED_ADMIN_PASSWORD |
| scripts/crm41/review-fixtures.ts | — | CRM_BLOCK_EXTERNAL, CRM_ISOLATED, DATABASE_URL, MEDIA_STORAGE_DIR, META_APP_ID |
| scripts/crm41/review-network.mjs | — | CRM_BLOCK_EXTERNAL, CRM_ISOLATED, DATABASE_URL |
| scripts/crm41/room-audit.mjs | — | SEED_ADMIN_PASSWORD |
| scripts/crm41/route-audit.mjs | — | AXE_MODULE, LANDSCAPE, WORKERS |
| scripts/crm41/scale-audit.ts | — | CRM_BLOCK_EXTERNAL, CRM_ISOLATED, CRM_SCALE_FIXTURES, DATABASE_URL, META_APP_ID |
| scripts/crm41/verify-copy.mjs | — | CRM_BLOCK_EXTERNAL, CRM_ISOLATED, DATABASE_URL, MEDIA_STORAGE_DIR |
| scripts/init-db.mjs | — | DATABASE_URL |
| scripts/meta-lead-doctor.mjs | avenlee.online, graph.facebook.com | META_APP_SECRET, META_GRAPH_VERSION, META_LEAD_VERIFY_TOKEN, META_LEAD_WEBHOOK_SECRET, META_PAGE_ACCESS_TOKEN, META_PAGE_ID, PUBLIC_APP_URL |
| scripts/meta-smoke.ts | 127.0.0.1 | SEED_ADMIN_PASSWORD, TEST_BASE_URL |
| scripts/production-init.mjs | — | DEFAULT_CURRENCY, DEFAULT_TIMEZONE, META_LEAD_VERIFY_TOKEN, META_LEAD_WEBHOOK_SECRET |
| scripts/smoke.ts | 127.0.0.1 | SEED_ADMIN_PASSWORD, TEST_BASE_URL, WEBHOOK_SECRET |
| scripts/test-database-guard.mjs | — | DATABASE_URL |
| services/ad-feedback-diagnostics.ts | graph.facebook.com | META_CAPI_ACCESS_TOKEN, META_CAPI_TEST_ACCESS_TOKEN, META_CAPI_TEST_DATASET_ID, META_DATASET_ID, META_PAGE_ID |
| services/advertising-feedback-service.ts | graph.facebook.com | META_CAPI_ACCESS_TOKEN, META_DATASET_ID, META_FEEDBACK_ENABLED, META_PAGE_ID |
| services/ai/admin-service.ts | — | DEEPSEEK_MODEL |
| services/ai/config.ts | api.deepseek.com, api.openai.com | AI_MANAGED_CALLS_PAUSED, AI_MODEL_MANAGEMENT_ENABLED, AUTH_SECRET, DEEPSEEK_API_KEY, DEEPSEEK_BASE_URL, DEEPSEEK_MODEL, OPENAI_API_KEY, OPENAI_BASE_URL |
| services/ai/gateway.ts | — | CRM_BLOCK_EXTERNAL, DEEPSEEK_MODEL |
| services/ai/pricing.ts | api-docs.deepseek.com, developers.openai.com | — |
| services/assistant/actions-plan-service.ts | — | AI_ASSISTANT_WRITE_EPOCH |
| services/assistant/actions-service.ts | — | AUTH_SECRET |
| services/assistant/conversation-service.ts | — | AUTH_SECRET |
| services/assistant/guard-service.ts | — | AI_ASSISTANT_CANVAS_ENABLED, AI_ASSISTANT_ENABLED, AI_ASSISTANT_WRITES_ENABLED |
| services/contact-window-service.ts | — | CRM_WINDOW_COLOR_MIN, CRM_WINDOW_MIN_SAMPLE |
| services/crm-growth-service.ts | — | META_PAGE_ACCESS_TOKEN, META_PAGE_ID |
| services/crm-navigation-service.ts | crm.invalid | — |
| services/deepseek-customer-service.ts | api.deepseek.com | DEEPSEEK_API_KEY, DEEPSEEK_BASE_URL, DEEPSEEK_MODEL |
| services/gupshup-integration-service.ts | — | GUPSHUP_API_KEY, GUPSHUP_APP_NAME, GUPSHUP_WEBHOOK_SECRET |
| services/identity-analytics-service.ts | — | META_PAGE_ACCESS_TOKEN |
| services/inbox-assist-service.ts | — | CRM_BLOCK_EXTERNAL, DEEPSEEK_MODEL |
| services/inbox-translation-service.ts | — | CRM_BLOCK_EXTERNAL |
| services/message-translation-service.ts | — | CRM_BLOCK_EXTERNAL |
| services/meta-ads-service.ts | — | META_AD_ACCOUNTS, META_AD_ACCOUNT_ID |
| services/meta-form-service.ts | — | META_PAGE_ACCESS_TOKEN, META_PAGE_ID |
| services/meta-lead-ad-snapshot.ts | — | META_ADS_ACCESS_TOKEN |
| services/meta-lead-intake-service.ts | — | META_APP_ID, META_APP_SECRET, META_LEAD_VERIFY_TOKEN, META_LEAD_WEBHOOK_SECRET, META_PAGE_ACCESS_TOKEN, META_PAGE_ID, META_SYNC_SECRET |
| services/meta-lead-service.ts | graph.facebook.com | META_APP_SECRET, META_PAGE_ACCESS_TOKEN, META_PAGE_ID |
| services/meta-translation-service.ts | — | CRM_BLOCK_EXTERNAL |
| services/push-service.ts | — | CRM_BLOCK_EXTERNAL, VAPID_PRIVATE_KEY, VAPID_PUBLIC_KEY, VAPID_SUBJECT |
| services/sales-workspace-service.ts | — | CRM_ISOLATED, DEEPSEEK_API_KEY, WEBHOOK_SECRET |
| services/social-accounts-service.ts | — | CRM_ISOLATED, META_APP_SECRET |
| services/social-graph-service.ts | graph.facebook.com | — |
| services/social-identity-service.ts | — | AUTH_SECRET |
| services/social-oauth-service.ts | www.facebook.com | META_APP_SECRET, META_LEAD_VERIFY_TOKEN, META_LEAD_WEBHOOK_SECRET, SOCIAL_LOGIN_CONFIG_ID, SOCIAL_OAUTH_REDIRECT_URI |
| services/social-policy.ts | — | CRM_ISOLATED, META_APP_ID, SOCIAL_GRAPH_ENABLED, SOCIAL_SEND_ENABLED |
| services/wa-business-service.ts | — | CRM_BLOCK_EXTERNAL, GUPSHUP_API_KEY, GUPSHUP_APP_ID, GUPSHUP_APP_NAME |
| services/wa-receipt-account.ts | — | GUPSHUP_APP_ID, GUPSHUP_APP_NAME |
| services/webhook-receipt-service.ts | — | GUPSHUP_APP_NAME |
| services/whatsapp-connect-service.ts | graph.facebook.com | CRM_BLOCK_EXTERNAL, META_APP_ID, META_APP_SECRET, META_EMBEDDED_SIGNUP_CONFIG_ID, PUBLIC_APP_URL, WHATSAPP_PREFERRED_PHONE_NUMBER_ID, WHATSAPP_VERIFY_TOKEN |
| services/whatsapp-media-service.ts | graph.facebook.com | AUTH_SECRET, CRM_BLOCK_EXTERNAL, GUPSHUP_API_KEY, MEDIA_STORAGE_DIR |
| services/whatsapp-message-service.ts | api.gupshup.io, graph.facebook.com | GUPSHUP_API_KEY, GUPSHUP_APP_NAME, PUBLIC_APP_URL |
| services/whatsapp-template-service.ts | api.gupshup.io | CRM_BLOCK_EXTERNAL, GUPSHUP_API_KEY, GUPSHUP_APP_ID, GUPSHUP_APP_NAME |
| services/whatsapp-webhook-service.ts | — | WHATSAPP_DEFAULT_OWNER_EMAIL |

## 弹窗与侧栏（47）

| 路径 | 组件 | ARIA 数 |
|---|---|---|
| app/settings/channels/ChannelAccounts.tsx | Dialog, HTMLDialogElement, dialog | — |
| components/bos-v2/CrmKanban.tsx | ReasonDialog | — |
| components/bos/ActionCenter.tsx | — | 1 |
| components/bos/CancelOrderButton.tsx | ReasonDialog | — |
| components/bos/SalesTeam.tsx | Dialog | — |
| components/crm-analytics.tsx | AdFactsDialog, Dialog, HTMLDialogElement, dialog | — |
| components/crm-growth.tsx | Dialog, EventDialog | — |
| components/crm-panel.tsx | Dialog | — |
| components/crm-promise.tsx | Dialog | — |
| components/crm-quote-result.tsx | Dialog | — |
| components/crm-settings.tsx | Dialog | — |
| components/crm-source.tsx | Dialog | — |
| components/crm-today.tsx | Dialog | — |
| components/customer-batch.tsx | AssignDialog, Dialog, TrashDialog | — |
| components/customer-columns.tsx | Dialog | — |
| components/customer-detail.tsx | Dialog, ReasonDialog | — |
| components/customer-preview.tsx | — | 1 |
| components/customer-table.tsx | ReasonDialog | — |
| components/expenses/workbench.tsx | Dialog, Modal | — |
| components/forms.tsx | Dialog | — |
| components/ideas/QuickCapture.tsx | — | 1 |
| components/messages/AssistPanel.tsx | Dialog | — |
| components/messages/ChatThread.tsx | Dialog | — |
| components/messages/Grade.tsx | — | 1 |
| components/messages/Materials.tsx | — | 1 |
| components/messages/MessageCenter.tsx | Dialog, LinkDialog, NewChatDialog | — |
| components/messages/MessageLog.tsx | Dialog | — |
| components/messages/Polish.tsx | — | 1 |
| components/messages/QueueItems.tsx | — | 2 |
| components/messages/QuickReplies.tsx | — | 1 |
| components/messages/ReplyManager.tsx | Dialog | — |
| components/messages/RoomComposer.tsx | Dialog | — |
| components/messages/SocialControls.tsx | Dialog | — |
| components/messages/Tags.tsx | — | 2 |
| components/messages/TemplatePicker.tsx | Dialog | — |
| components/metrics/ad-evidence.tsx | Dialog | — |
| components/metrics/common.tsx | HTMLDialogElement, dialog | — |
| components/metrics/outreach-experiment.tsx | Dialog | — |
| components/outreach/ScriptLibrary.tsx | Dialog | — |
| components/password-dialog.tsx | Dialog | — |
| components/smart-import.tsx | Dialog | — |
| components/ui/MobileNav.tsx | PasswordDialog, Sheet | — |
| components/ui/Sidebar.tsx | PasswordDialog | — |
| components/ui/dialog.tsx | — | — |
| components/ui/workspace-toolbar.tsx | HTMLDialogElement, dialog | — |
| components/wa-business-manager.tsx | Dialog | — |
| components/workspace.tsx | AssignDialog, Dialog, ReasonDialog | — |

## 断点（25）

| 文件 | 媒体查询 |
|---|---|
| app/(bos)/settings/ai/management.css | (max-width:1100px), (max-width:1250px), (max-width:600px), (max-width:760px) |
| app/analytics.css | (max-width:1100px), (max-width:1340px), (max-width:470px), (max-width:560px), (max-width:760px) |
| app/assistant.css | (max-width:760px), (min-width:900px), print |
| app/bos-v2.css | (max-width:1000px), (max-width:520px), (max-width:760px), (prefers-reduced-motion:reduce) |
| app/bos.css | (max-width:1080px), (max-width:1100px), (max-width:1180px), (max-width:1250px), (max-width:600px), (max-width:720px), (max-width:760px), (max-width:900px), (min-width:1600px), (prefers-reduced-motion:reduce), print |
| app/business-cockpit.css | (max-width: 1050px) , (max-width: 1340px) , (max-width: 359px) , (max-width: 470px) , (max-width: 700px) , (max-width: 767px) , (prefers-reduced-motion: reduce)  |
| app/crm-ad-quality.css | (max-width: 1150px) , (max-width: 680px)  |
| app/crm-today.css | (max-width:1000px), (max-width:1220px), (max-width:340px) , (max-width:375px) , (max-width:420px) , (max-width:760px), (max-width:767px) , (max-width:767px), (max-width:940px) and (max-height:480px) , (max-width:940px) and (max-height:480px) , (min-width:1450px) |
| app/crm-touch.css | (max-height: 540px) , screen and (max-width: 359px) , screen and (max-width: 387px) , screen and (max-width: 767px)  |
| app/crm-v3.css | (max-width: 1120px) , (max-width: 1230px) , (max-width: 1390px) , (max-width: 700px) , (max-width: 767px) , (max-width: 870px) , (max-width: 940px) , (min-width: 941px)  |
| app/expenses/expenses.css | (max-width: 1100px) , (max-width: 767px)  |
| app/globals.css | (hover:none), (max-width:1100px), (max-width:1200px), (max-width:520px), (max-width:700px), (max-width:760px), (max-width:850px), (min-width:1600px) |
| app/ideas.css | (max-width:1100px), (max-width:760px), print |
| app/inbox.css | (max-height: 420px) , (max-height: 610px) , (max-width: 1110px) , (max-width: 1280px) , (max-width: 767px) , (max-width: 980px)  |
| app/insights.css | (max-width:1100px), (max-width:1200px), (max-width:1340px), (max-width:760px) |
| app/messages.css | (max-width:1100px), (max-width:1400px), (max-width:1680px), (max-width:760px), (prefers-reduced-motion:reduce) |
| app/messages/replies/replies.css | (max-width: 767px)  |
| app/mobile-lists.css | (max-width:760px) |
| app/mobile-shell.css | (max-width:767px), (min-width:420px), (prefers-reduced-motion:reduce), print |
| app/motion.css | (max-width: 760px) , (max-width:760px), (max-width:900px), (prefers-reduced-motion: reduce)  |
| app/settings/channels/channels.css | — |
| app/settings/integrations/whatsapp/numbers.css | (max-width: 767px)  |
| app/workbench.css | (max-width:1100px), (max-width:1250px), (max-width:600px), (max-width:760px), (prefers-reduced-motion:reduce) |
| app/workspace-v3.css | (max-width:1250px), (max-width:520px), (max-width:800px), (min-width:1700px), (prefers-reduced-motion:reduce), print |
| app/workspace.css | (max-width: 1079px) , (max-width: 480px) , (max-width: 767px) , (min-width: 1150px) , (min-width: 768px) and (max-width: 1000px) , (min-width: 768px) and (max-width: 1100px) , (min-width: 768px) and (max-width: 1100px) and (max-height: 540px) , (min-width: 768px) and (max-width: 1179px) , (prefers-reduced-motion: reduce) , print  |

## 旧地址兼容（13）

初次发布核验中有旧地址返回 404。常规 Next.js 服务由 [redirects](../../next.config.ts) 处理，直接分发到 App Router 的主机也有以下 GET 入口。两者共用[同一张固定映射表](../../lib/legacy-entry.ts)，不增加独立业务页面、API 或数据库迁移。

备用入口返回 307，Location 只包含站内目标路径和原查询串。不会根据 Host、转发头、next 或其他参数决定去向。目标页仍按登录、角色和数据范围鉴权。验证时先检查第一跳，再核对目标页或登录页。仅核对构建清单不能证明外部域名确实执行了跳转。[回归用例](../../tests/legacy-entry.test.ts) 直接调用各路由，覆盖重复参数、空值、原编码和非本站跳转参数。

| 旧地址 | 目标 | 备用入口 |
|---|---|---|
| `/command-center/analysis` | `/command-center` | [route.ts](../../app/command-center/analysis/route.ts) |
| `/finance` | `/command-center` | [route.ts](../../app/finance/route.ts) |
| `/command-center/countries` | `/command-center` | [route.ts](../../app/command-center/countries/route.ts) |
| `/command-center/plan` | `/command-center` | [route.ts](../../app/command-center/plan/route.ts) |
| `/command-center/legacy` | `/command-center` | [route.ts](../../app/command-center/legacy/route.ts) |
| `/analytics` | `/command-center/customers` | [route.ts](../../app/analytics/route.ts) |
| `/funnel` | `/command-center` | [route.ts](../../app/funnel/route.ts) |
| `/orders/list` | `/orders` | [route.ts](../../app/orders/list/route.ts) |
| `/customer-directory` | `/customers` | [route.ts](../../app/customer-directory/route.ts) |
| `/whatsapp` | `/messages` | [route.ts](../../app/whatsapp/route.ts) |
| `/whatsapp/inbox` | `/messages` | [route.ts](../../app/whatsapp/inbox/route.ts) |
| `/today` | `/workbench` | [route.ts](../../app/today/route.ts) |
| `/growth` | `/growth/intake` | [route.ts](../../app/growth/route.ts) |
