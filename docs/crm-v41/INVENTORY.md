# 基线静态清单 · bf9e5416

通过 main 快照抽取，包含路径别名之外的原始文件。鉴权列是入口调用的初筛，分支和服务内还会二次收窄。动态参数以代码为准，外部域名含示例与检测常量，不代表已授权或发起连接。调用者包括静态与可检索的动态导入。

## 页面与直接依赖（47）

| 路由 | 入口鉴权 | 直接读取参数 | 服务或组件 | 文件 |
|---|---|---|---|---|
| /assistant | 登录 + 服务范围 | — | assistant/guard-service、bos/BOSShell、workspace-page | app/(bos)/assistant/page.tsx |
| /orders/detail/[id] | 登录 + 服务范围 | — | bos/BOSShell、bos/OrderDetail、order-service、workspace-page | app/(bos)/orders/detail/[id]/page.tsx |
| /orders | 登录 + 服务范围 | payment、tab | bos/BOSShell、bos/OrderManagement、order-service、workspace-page | app/(bos)/orders/page.tsx |
| /products/[id]/edit | 管理员 | — | bos/BOSShell、bos/ProductEditor、product-admin-service、workspace-page | app/(bos)/products/[id]/edit/page.tsx |
| /products/[id] | 登录 + 服务范围 | — | bos/BOSShell、bos/ProductDetail、product-admin-service、product-service、workspace-page | app/(bos)/products/[id]/page.tsx |
| /products/freight | 登录 + 服务范围 | — | bos/BOSShell、bos/quote/FreightLibrary、freight-service、quote-template-service、ui/motion、workspace-page | app/(bos)/products/freight/page.tsx |
| /products/margin | 登录 + 服务范围 | — | bos/BOSShell、bos/ProductMargin、product-cost-service、workspace-page | app/(bos)/products/margin/page.tsx |
| /products/materials | 登录 + 服务范围 | — | bos/BOSShell、bos/MaterialLibrary、sales-material-service、ui/motion、workspace-page | app/(bos)/products/materials/page.tsx |
| /products/new | 管理员 | — | bos/BOSShell、bos/ProductEditor、product-admin-service、workspace-page | app/(bos)/products/new/page.tsx |
| /products | 登录 + 服务范围 | — | bos/BOSShell、bos/ProductCatalog、product-service、ui/motion、workspace-page | app/(bos)/products/page.tsx |
| /products/quotes/[id] | 登录 + 服务范围 | — | bos/BOSShell、bos/quote/QuoteView、itemized-quote-service、workspace-page | app/(bos)/products/quotes/[id]/page.tsx |
| /products/quotes/new | 登录 + 服务范围 | edit、from | bos/BOSShell、bos/quote/QuoteBuilder、itemized-quote-service、workspace-page | app/(bos)/products/quotes/new/page.tsx |
| /products/quotes | 登录 + 服务范围 | — | bos/BOSShell、bos/quote/QuoteListView、itemized-quote-service、ui/motion、workspace-page | app/(bos)/products/quotes/page.tsx |
| /products/quotes/settings | 管理员 | — | bos/BOSShell、bos/quote/QuoteSettingsView、quote-template-service、workspace-page | app/(bos)/products/quotes/settings/page.tsx |
| /settings/ai | 管理员 | — | ai/model-manager、bos/BOSShell、workspace-page | app/(bos)/settings/ai/page.tsx |
| /settings | 管理员 | — | bos/BOSShell、workspace、workspace-page | app/(bos)/settings/page.tsx |
| /targets | 管理员 | — | bos/BOSShell、workspace、workspace-page | app/(bos)/targets/page.tsx |
| /command-center/customers | 管理员 | scope、view | bos-v2/CustomerAnalytics、bos/BOSShell、crm-analytics、crm-report-service、customer-analytics-service、workspace-page | app/(command-center)/command-center/customers/page.tsx |
| /command-center/messages | 管理员 | — | bos-v2/MessageAnalytics、bos/BOSShell、message-analytics-service、workspace-page | app/(command-center)/command-center/messages/page.tsx |
| /command-center | 管理员 | — | assistant/canvas/pinned-charts、bos-v2/Dashboard、bos/BOSShell、boss-brief-service、business-cockpit-service、workspace-page | app/(command-center)/command-center/page.tsx |
| /growth/intake | 管理员 | — | bos/BOSShell、workspace、workspace-page | app/(growth)/growth/intake/page.tsx |
| /sales | 登录 + 服务范围 | customer、q、queue | bos-sales-service、bos/BOSShell、bos/SalesOS、sales-workspace-service、workspace-page | app/(sales)/sales/page.tsx |
| /sales/performance | 登录 + 服务范围 | — | bos/BOSShell、bos/SalesTeam、sales-team-service、workspace-page | app/(sales)/sales/performance/page.tsx |
| /admin/integration-debug | 管理员 | — | bos/BOSShell、bos/IdentityTimeline、gupshup-integration-service、ui/bos、workspace-page | app/admin/integration-debug/page.tsx |
| /analytics/[section] | 管理员 | group、page | bos/BOSShell、bos/IdentityRepairPanel、crm-analytics、crm-report-service、identity-analytics-service、period-picker、ui/bos、workspace-page | app/analytics/[section]/page.tsx |
| /analytics/ads/[adId] | 管理员 | page | bos/BOSShell、identity-chain-service、ui/bos、workspace-page | app/analytics/ads/[adId]/page.tsx |
| /analytics/ads/reconcile | 管理员 | — | bos/AdFeedbackPanel、bos/AdHistoryPanel、bos/AdReconciliation、bos/BOSShell、meta-ad-history-service、ui/bos、workspace-page | app/analytics/ads/reconcile/page.tsx |
| /communication | 管理员 | channel、customer | bos-v2/CommunicationHistory、bos/BOSShell、communication-history-service、ui/bos、workspace-page | app/communication/page.tsx |
| /communication/whatsapp-sync | 管理员 | — | bos/BOSShell、ui/bos、whatsapp-web-sync、workspace-page | app/communication/whatsapp-sync/page.tsx |
| /crm | 登录 + 服务范围 | — | bos-crm-service、bos-v2/CrmKanban、bos/BOSShell、workspace-page | app/crm/page.tsx |
| /customers/[[...customerPath]] | 登录 + 服务范围 | — | bos/BOSShell、ui/motion、user-view-service、workspace、workspace-page | app/customers/[[...customerPath]]/page.tsx |
| /customers/legacy | 登录 + 服务范围 | — | bos/BOSShell、ui/motion、user-view-service、workspace、workspace-page | app/customers/legacy/page.tsx |
| /ideas | 登录 + 服务范围 | — | bos/BOSShell、idea-wall-service、ideas/IdeaWall、workspace-page | app/ideas/page.tsx |
| /login | 独立校验或转交，见源码 | — | — | app/login/page.tsx |
| /messages | 登录 + 服务范围 | customer、filter | bos/BOSShell、inbox-service、messages/MessageCenter、messages/types、workspace-page | app/messages/page.tsx |
| /messages/replies | 登录 + 服务范围 | new | bos/BOSShell、messages/ReplyManager、quick-reply-service、ui/motion、workspace-page | app/messages/replies/page.tsx |
| /outreach/library | 登录 + 服务范围 | — | bos/BOSShell、outreach-script-service、outreach/ScriptLibrary、whatsapp-template-service、workspace-page | app/outreach/library/page.tsx |
| /outreach | 登录 + 服务范围 | data、success | bos/BOSShell、outreach-analytics-service、outreach/OutreachDashboard、workspace-page | app/outreach/page.tsx |
| /outreach/review | 登录 + 服务范围 | data、success | bos/BOSShell、outreach-review-service、outreach/ReviewQueue、workspace-page | app/outreach/review/page.tsx |
| / | 登录 + 服务范围 | — | — | app/page.tsx |
| /settings/integrations | 管理员 | — | bos/BOSShell、workspace、workspace-page | app/settings/integrations/page.tsx |
| /settings/integrations/whatsapp | 管理员 | — | bos/BOSShell、gupshup-integration-service、ui/bos、workspace-page | app/settings/integrations/whatsapp/page.tsx |
| /tasks | 登录 + 服务范围 | — | action-center-service、bos/ActionCenter、bos/BOSShell、workspace-page | app/tasks/page.tsx |
| /team | 管理员 | tab | bos/BOSShell、bos/SalesTeam、sales-account-service、sales-team-service、workspace-page | app/team/page.tsx |
| /workbench/history | 管理员 | data、success | bos/BOSShell、daily-review-service、workbench/ReviewHistory、workspace-page | app/workbench/history/page.tsx |
| /workbench | 登录 + 服务范围 | — | bos/BOSShell、crm-today、workspace-page | app/workbench/page.tsx |
| /workbench/review | 管理员 | data、success | bos/BOSShell、daily-review-service、workbench/DailyReview、workspace-page | app/workbench/review/page.tsx |

## API（168）

| 路由 | 方法 | 入口鉴权 | 服务或入口 |
|---|---|---|---|
| /api/[...path] | DELETE GET PATCH POST PUT | 管理员 | customer-batch-service、customer-list-service、customer-service、deepseek-customer-service、lead-assignment-service、meta-import-service、meta-translation-service、sales-account-service、sales-workspace-service、target-service |
| /api/action-center/[taskId]/complete | POST | 登录 + 服务范围 | action-center-service |
| /api/action-center/[taskId] | GET | 登录 + 服务范围 | action-center-service |
| /api/action-center/auto | POST | 登录 + 服务范围 | action-center-service |
| /api/action-center | GET | 登录 + 服务范围 | action-center-service |
| /api/admin/integration-debug | GET | 管理员 | gupshup-integration-service |
| /api/advertising-feedback/retry | POST | 管理员 | ad-feedback-diagnostics |
| /api/advertising-feedback | GET PATCH POST | 管理员 | ad-feedback-diagnostics、advertising-feedback-service |
| /api/advertising-feedback/test | POST | 管理员 | ad-feedback-diagnostics |
| /api/analytics/ads/reconciliation | GET | 管理员 | ad-reconciliation-service |
| /api/analytics/ads | GET | 管理员 | identity-analytics-service |
| /api/analytics/conversations | GET | 管理员 | identity-analytics-service |
| /api/analytics/daily-insight | POST | 管理员 | identity-analytics-service |
| /api/analytics/data-quality | GET | 管理员 | identity-analytics-service |
| /api/analytics/loss-reasons | GET | 管理员 | identity-analytics-service |
| /api/app/version | GET | 登录 + 服务范围 | mobile-app-service |
| /api/assistant/actions/[[...path]] | GET POST | 登录 + 服务范围 | assistant/action-http-service、assistant/guard-service |
| /api/assistant/artifacts/[[...path]] | GET PATCH POST | 登录 + 服务范围 | assistant/artifacts-service、assistant/guard-service |
| /api/assistant/exports/[id]/download | GET | 登录 + 服务范围 | assistant/exports-service |
| /api/assistant/exports/[id] | GET | 登录 + 服务范围 | assistant/exports-service |
| /api/assistant/previews/[[...path]] | GET POST | 登录 + 服务范围 | assistant/action-http-service、assistant/guard-service |
| /api/assistant/results/[[...path]] | GET PATCH POST | 登录 + 服务范围 | assistant/conversation-service、assistant/guard-service |
| /api/assistant/threads/[[...path]] | GET PATCH POST | 登录 + 服务范围 | assistant/conversation-service、assistant/guard-service |
| /api/assistant/turns/[[...path]] | GET PATCH POST | 登录 + 服务范围 | assistant/conversation-service、assistant/guard-service |
| /api/assistant/views/[id] | PATCH | 管理员 | assistant/artifacts-service、assistant/guard-service |
| /api/assistant/views | GET | 管理员 | assistant/artifacts-service |
| /api/assistant/work-logs/[[...path]] | GET | 登录 + 服务范围 | assistant/action-http-service |
| /api/bos/cockpit | GET | 登录 + 服务范围 | business-cockpit-service |
| /api/bos/crm-stage | PATCH | 登录 + 服务范围 | bos-crm-service |
| /api/bos/sales | GET | 登录 + 服务范围 | bos-sales-service |
| /api/crm/company | POST | 管理员 | ai/gateway、crm-work-service |
| /api/crm/export | POST | 管理员 | customer-list-service |
| /api/crm/intake | GET PATCH POST | 管理员 | crm-intake-service |
| /api/crm/policy | GET POST | 管理员 | crm-work-service |
| /api/crm/preferences | GET POST | 登录 + 服务范围 | crm-work-service |
| /api/crm/today | GET | 登录 + 服务范围 | crm-today-service |
| /api/crm/work | GET POST | 登录 + 服务范围 | crm-work-service |
| /api/cron/identity-chain | POST | 独立校验或转交，见源码 | app/api/cron/identity-chain/route.ts |
| /api/cron/meta-leads | POST | 独立校验或转交，见源码 | app/api/cron/meta-leads/route.ts |
| /api/cron/meta-sync | GET | 独立校验或转交，见源码 | app/api/cron/meta-sync/route.ts |
| /api/cron/workflows | POST | 独立校验或转交，见源码 | app/api/cron/workflows/route.ts |
| /api/customer-columns | DELETE GET PUT | 登录 + 服务范围 | user-view-service |
| /api/customer-intelligence | PATCH POST | 登录 + 服务范围 | customer-intelligence-service |
| /api/daily-sign | GET PATCH POST | 登录 + 服务范围 | daily-sign-service |
| /api/freight-rates/[id] | PUT | 登录 + 服务范围 | freight-service |
| /api/freight-rates | GET POST | 登录 + 服务范围 | freight-service |
| /api/ideas/[id]/image | GET | 登录 + 服务范围 | idea-wall-service |
| /api/ideas/[id] | PATCH | 登录 + 服务范围 | idea-wall-service |
| /api/ideas/[id]/save | POST | 登录 + 服务范围 | idea-wall-service |
| /api/ideas/[id]/task | POST | 登录 + 服务范围 | idea-wall-service |
| /api/ideas | GET POST | 登录 + 服务范围 | idea-wall-service |
| /api/identity-chain/ad | GET | 管理员 | identity-chain-service |
| /api/identity-chain/claim | PATCH POST | 管理员 | identity-chain-service |
| /api/identity-chain/reconcile | POST | 管理员 | identity-chain-service |
| /api/identity-chain/review | GET | 管理员 | identity-chain-service |
| /api/identity-chain | GET | 登录 + 服务范围 | identity-chain-service |
| /api/inbox/auto-translate | PATCH | 登录 + 服务范围 | message-translation-service |
| /api/inbox/conversations | GET | 登录 + 服务范围 | inbox-service |
| /api/inbox/customer-tags | DELETE POST | 登录 + 服务范围 | customer-tag-service |
| /api/inbox/link | GET POST | 管理员 | inbox-service |
| /api/inbox/materials | GET POST | 登录 + 服务范围 | sales-material-service |
| /api/inbox/polish | POST | 登录 + 服务范围 | reply-polish-service |
| /api/inbox/retry | POST | 管理员 | inbox-service |
| /api/inbox/tags/[id] | DELETE PATCH | 登录 + 服务范围 | customer-tag-service |
| /api/inbox/tags | GET | 登录 + 服务范围 | customer-tag-service |
| /api/inbox/thread | GET | 登录 + 服务范围 | inbox-service |
| /api/inbox/todo-mark | DELETE POST | 登录 + 服务范围 | todo-service |
| /api/inbox/translate-batch | POST | 登录 + 服务范围 | message-translation-service |
| /api/inbox/translate-out | POST | 登录 + 服务范围 | sales-copilot-service |
| /api/inbox/translate | POST | 登录 + 服务范围 | message-translation-service |
| /api/insights/demand | GET PATCH POST | 登录 + 服务范围 | demand-profile-service |
| /api/insights/journey | GET | 登录 + 服务范围 | entry-time-service |
| /api/insights/loss-hint | GET | 登录 + 服务范围 | demand-profile-service |
| /api/insights/suggestions | POST | 管理员 | ai-plan-service |
| /api/insights/work-hours | GET PATCH | 管理员 | entry-time-service |
| /api/leads/webhook | GET POST | 独立校验或转交，见源码 | app/api/leads/webhook/route.ts |
| /api/materials/[id]/file | GET | 登录 + 服务范围 | sales-material-service、whatsapp-media-service |
| /api/materials/[id] | DELETE PATCH PUT | 登录 + 服务范围 | sales-material-service |
| /api/materials | GET POST | 登录 + 服务范围 | sales-material-service |
| /api/meta/ads/history | GET POST | 管理员 | meta-ad-history-service |
| /api/meta/leads | GET POST | 管理员 | meta-lead-intake-service、meta-lead-service |
| /api/meta/retry | POST | 管理员 | meta-lead-service |
| /api/meta/status | GET | 管理员 | meta-ads-service、meta-form-service |
| /api/meta/sync | POST | 管理员 | meta-sync-service |
| /api/meta/webhook | GET POST | 独立校验或转交，见源码 | app/api/meta/webhook/route.ts |
| /api/notifications | GET | 登录 + 服务范围 | notification-service |
| /api/notifications/seen | GET PUT | 登录 + 服务范围 | mobile-app-service |
| /api/orders/[id]/cancel | POST | 管理员 | order-service |
| /api/orders/[id] | GET PATCH | 登录 + 服务范围 | order-service |
| /api/orders/export | GET | 登录 + 服务范围 | order-service |
| /api/orders | GET | 登录 + 服务范围 | order-service |
| /api/outreach/dashboard | GET | 登录 + 服务范围 | outreach-analytics-service |
| /api/outreach/grade | POST | 登录 + 服务范围 | outreach-review-service |
| /api/outreach/next | GET POST | 登录 + 服务范围 | outreach-engine-service |
| /api/outreach/review/reply/[id] | POST | 登录 + 服务范围 | outreach-review-service |
| /api/outreach/review | GET | 登录 + 服务范围 | outreach-review-service |
| /api/outreach/review/touch/[id] | POST | 登录 + 服务范围 | outreach-review-service |
| /api/outreach/scripts/[id] | DELETE PATCH | 登录 + 服务范围 | outreach-script-service |
| /api/outreach/scripts/[id]/touches | GET | 登录 + 服务范围 | outreach-analytics-service |
| /api/outreach/scripts | GET POST | 登录 + 服务范围 | outreach-script-service |
| /api/outreach/settings | GET PUT | 登录 + 服务范围 | outreach-script-service |
| /api/product-costs | GET | 登录 + 服务范围 | product-cost-service |
| /api/product-variants/[id]/cost | PUT | 登录 + 服务范围 | product-cost-service |
| /api/product-variants/[id] | PATCH | 登录 + 服务范围 | product-service |
| /api/products/[id]/cost | GET | 登录 + 服务范围 | product-cost-service |
| /api/products/[id]/image | POST | 登录 + 服务范围 | product-admin-service |
| /api/products/[id]/listing | POST | 登录 + 服务范围 | product-admin-service |
| /api/products/[id]/quote-price | GET | 登录 + 服务范围 | product-service |
| /api/products/[id] | GET PATCH | 登录 + 服务范围 | product-admin-service、product-service |
| /api/products | GET POST | 登录 + 服务范围 | product-admin-service、product-service |
| /api/push | DELETE GET POST | 登录 + 服务范围 | push-service |
| /api/quick-replies/[id] | DELETE PATCH | 登录 + 服务范围 | quick-reply-service |
| /api/quick-replies/[id]/use | POST | 登录 + 服务范围 | quick-reply-service |
| /api/quick-replies/draft | POST | 登录 + 服务范围 | quick-reply-service |
| /api/quick-replies | GET POST | 登录 + 服务范围 | quick-reply-service |
| /api/quotations/[id] | PATCH | 登录 + 服务范围 | quotation-service |
| /api/quotations | GET POST | 登录 + 服务范围 | customer-service、quotation-service |
| /api/quote-settings/rates | PUT | 登录 + 服务范围 | quote-template-service |
| /api/quote-settings | GET PUT | 登录 + 服务范围 | quote-template-service |
| /api/quotes/[id] | GET PUT | 登录 + 服务范围 | itemized-quote-service |
| /api/quotes/customers | GET | 登录 + 服务范围 | itemized-quote-service |
| /api/quotes/price-history | GET | 登录 + 服务范围 | itemized-quote-service |
| /api/quotes | GET POST | 登录 + 服务范围 | itemized-quote-service |
| /api/sales-team/accounts/[id] | PATCH | 管理员 | sales-account-service |
| /api/sales-team/accounts | GET POST | 管理员 | sales-account-service |
| /api/sales-team/focus | GET | 登录 + 服务范围 | sales-team-service |
| /api/sales-team/performance | GET | 登录 + 服务范围 | sales-team-service |
| /api/sales-team/policy | PUT | 管理员 | sales-team-service |
| /api/sales-team/targets | PUT | 管理员 | sales-team-service |
| /api/settings/ai/[action] | GET POST PUT | 独立校验或转交，见源码 | ai/admin-service |
| /api/settings/ai | GET PUT | 独立校验或转交，见源码 | ai/admin-service |
| /api/settings/exchange-rate | GET PUT | 登录 + 服务范围 | product-cost-service |
| /api/tasks/[id]/complete | POST | 登录 + 服务范围 | task-service |
| /api/tasks/[id] | DELETE PATCH PUT | 登录 + 服务范围 | task-service |
| /api/tasks | GET POST | 登录 + 服务范围 | task-service |
| /api/whatsapp/ai-reply | POST | 登录 + 服务范围 | whatsapp-ai-service |
| /api/whatsapp/connect | GET POST | 管理员 | whatsapp-connect-service |
| /api/whatsapp/integration | GET | 管理员 | gupshup-integration-service |
| /api/whatsapp/media/[id] | GET | 登录 + 服务范围 | customer-service、whatsapp-media-service |
| /api/whatsapp/media | POST | 登录 + 服务范围 | whatsapp-media-service |
| /api/whatsapp/messages/[id]/media | GET | 登录 + 服务范围 | whatsapp-media-service |
| /api/whatsapp/messages | GET | 登录 + 服务范围 | whatsapp-message-service |
| /api/whatsapp/read | POST | 登录 + 服务范围 | customer-service |
| /api/whatsapp/send | POST | 登录 + 服务范围 | whatsapp-message-service |
| /api/whatsapp/templates | GET POST | 登录 + 服务范围 | whatsapp-template-service |
| /api/whatsapp/web-sync/claim | POST | 登录 + 服务范围 | whatsapp-web-sync-service |
| /api/whatsapp/web-sync/customers | GET | 登录 + 服务范围 | whatsapp-web-sync-service |
| /api/whatsapp/web-sync/preview | POST | 独立校验或转交，见源码 | whatsapp-web-sync-service |
| /api/whatsapp/web-sync/reconcile | POST | 登录 + 服务范围 | whatsapp-web-sync-service |
| /api/whatsapp/web-sync/state | GET | 登录 + 服务范围 | whatsapp-web-sync-service |
| /api/whatsapp/web-sync/sync | POST | 独立校验或转交，见源码 | whatsapp-web-sync-service |
| /api/whatsapp/web-sync/tokens/[id] | DELETE | 登录 + 服务范围 | whatsapp-web-sync-service |
| /api/whatsapp/web-sync/tokens | POST | 登录 + 服务范围 | whatsapp-web-sync-service |
| /api/whatsapp/webhook | GET POST | 独立校验或转交，见源码 | app/api/whatsapp/webhook/route.ts |
| /api/workbench/focus/[id]/progress | POST | 登录 + 服务范围 | workbench-service |
| /api/workbench/focus/[id] | DELETE PATCH | 登录 + 服务范围 | workbench-service |
| /api/workbench/focus | POST | 登录 + 服务范围 | workbench-service |
| /api/workbench/history | GET | 登录 + 服务范围 | daily-review-service |
| /api/workbench/items/[id] | DELETE PATCH | 登录 + 服务范围 | workbench-service |
| /api/workbench/items | POST | 登录 + 服务范围 | workbench-service |
| /api/workbench/plan | POST | 登录 + 服务范围 | workbench-service |
| /api/workbench/review/rest | POST | 登录 + 服务范围 | daily-review-service |
| /api/workbench/review | GET POST | 登录 + 服务范围 | daily-review-service |
| /api/workbench | GET | 登录 + 服务范围 | workbench-service |
| /api/workbench/time-blocks/[id] | PATCH | 登录 + 服务范围 | workbench-service |
| /api/workbench/time-blocks | GET POST | 登录 + 服务范围 | workbench-service |
| /api/workflow-events | POST | 登录 + 服务范围 | workflow-service |
| /api/workflows/sync | GET POST | 登录 + 服务范围 | customer-country-service、lead-alert-service、workflow-service |

## Prisma 模型（108）

| 模型 | 声明行数 | 组合键和索引 |
|---|---|---|
| User | 13 | — |
| Customer | 124 | companyId、historyState,createdAt、stage、source、country、ownerId、firstContactDueAt、pendingAssignment、contactKeysAt、createdAt、inquiryAt、nextFollowUpAt、isQualified、email、phone、whatsapp、whatsappNormalized、phoneE164、emailNormalized、waId、aiScore、leadGrade、aiPriority、lastWhatsAppAt、whatsappOptInStatus、outreachState、outreachDueAt |
| FollowUp | 9 | customerId, followUpAt |
| StageHistory | 8 | customerId, changedAt |
| Deal | 18 | dealDate、customerId、salespersonId, dealDate |
| UserSalesTarget | 8 | userId, month, currency、month |
| CustomerAssignment | 8 | customerId, assignedAt、toOwnerId, assignedAt |
| AccountAudit | 5 | subjectId, createdAt |
| SalesTarget | 11 | — |
| Setting | 16 | — |
| LeadSubmission | 13 | customerId, ordinal、customerId, occurredAt |
| WhatsAppMessage | 42 | conversationId,customerId,sentAt、conversationId, sentAt, id、customerId, sentAt、waId、sentById, sentAt |
| WhatsAppSyncToken | 9 | userId, createdAt |
| WhatsAppSyncRun | 9 | userId, createdAt |
| WhatsAppUnmatchedMessage | 21 | userId, status, createdAt |
| CustomerIntelligence | 27 | priority、score、intent |
| MetaImportRun | 5 | — |
| TranslationSetting | 3 | — |
| WhatsAppIntegration | 17 | wabaId、phoneNumberId |
| Task | 23 | createdBy, status, dueDate、assigneeId, status, dueDate、customerId, status、status, dueDate |
| Reminder | 7 | taskId, kind、status, remindAt |
| WhatsAppReadState | 5 | customerId, userId |
| Order | 22 | customerId, status、status, orderDate、estimatedDelivery |
| Quotation | 30 | customerId, createdAt、createdAt、freightRateId |
| QuotationItem | 22 | quotationId, sort、variantId |
| FreightRate | 18 | status, country |
| QuoteTemplate | 17 | — |
| WorkflowEvent | 10 | customerId, happenedAt |
| MediaAsset | 9 | customerId |
| LeadSource | 8 | createdBy, channel |
| Campaign | 12 | createdBy, channel、sourceId |
| MarketingMetric | 10 | campaignId, metricDate、metricDate |
| ProductCategory | 12 | parentId、level, sort |
| ProductSeries | 9 | — |
| Product | 30 | categoryId, status、seriesId、deletedAt |
| ProductVariant | 33 | productId, status、deletedAt、needsReview |
| PackingCarton | 11 | variantId, sort |
| ProductMaterial | 8 | productId, role |
| ProductOption | 9 | productId, kind |
| ProductMoq | 9 | productId, channel、channel |
| ProductPrice | 18 | variantId, priceListKey, currency, incoterm, customerTier, minQty、variantId, status、effectiveFrom |
| ProductImageFile | 9 | — |
| ProductMedia | 15 | productId, role、variantId |
| ProductAiProfile | 14 | — |
| ProductCost | 13 | variantId, status、effectiveFrom |
| MetaLeadEvent | 17 | formId, createdAt、status, nextAttemptAt、receivedVia, createdAt、customerId、status, createdAt、campaignId |
| MetaAdAccount | 10 | — |
| MetaLeadForm | 12 | pageId |
| MetaSyncRun | 7 | kind, startedAt |
| ContactIdentity | 8 | customerId, kind, normalized、kind, normalized |
| CustomerLeadAttribution | 28 | customerId, occurredAt, id、phoneE164、leadId、campaignId, occurredAt、adsetId, occurredAt、adId, occurredAt、creativeId, occurredAt、status |
| WhatsAppContact | 16 | phoneE164、customerId、status |
| WhatsAppConversation | 15 | contactId, lastMessageAt |
| WhatsAppStatusReceipt | 11 | provider, accountId, appliedAt, createdAt、messageId、gsId |
| IdentityAudit | 9 | entityType, entityId, createdAt |
| OrderAttribution | 13 | campaignId、adId、creativeId |
| AdvertisingFeedback | 20 | status, nextAttemptAt、customerId, eventTime |
| AdDimension | 12 | accountId, adId、campaignId、adsetId、creativeId |
| AdDailyMetric | 18 | accountId, adId, metricDate, grain, platform, country、metricDate, grain、adId, metricDate |
| MetaAdCoverage | 8 | accountId, metricDate, grain |
| SyncJob | 12 | provider, jobType, startedAt |
| DailyAdInsight | 8 | reportDate |
| NotificationSeen | 4 | — |
| PushSubscription | 10 | userId |
| UserViewPreference | 7 | userId, view |
| LeadAlert | 7 | sentAt, createdAt、customerId |
| OutreachScript | 16 | position, status、templateName |
| OutreachAssignment | 11 | customerId, position, cycle、scriptId、position, grade, language |
| OutreachTouch | 36 | customerId, sentAt、code, sentAt、scriptId, sentAt、judgeStatus、senderId, sentAt |
| OutreachReply | 23 | customerId, receivedAt、touchId、judgeStatus、quality, receivedAt |
| OutreachOverride | 13 | touchId、replyId、createdAt |
| OutreachReport | 4 | — |
| FocusGoal | 20 | level, periodKey |
| WorkItem | 22 | userId, date, sourceKey、userId, date、userId, status, date、kind, date |
| TimeBlock | 11 | userId, active |
| DailyReview | 22 | userId, date、userId, status, date |
| DailyReviewRevision | 6 | reviewId, createdAt |
| FocusProgressLog | 9 | focusId, createdAt、date |
| CustomerTag | 7 | — |
| CustomerTagLink | 7 | customerId, tagId、tagId |
| PendingMark | 8 | dueAt |
| MessageTranslation | 6 | — |
| SalesMaterial | 14 | deletedAt, category |
| QuickReply | 12 | ownerId, deletedAt |
| CustomerDemandField | 13 | customerId, field、field, status |
| AdHourlyMetric | 11 | accountId, adId, metricDate, hour、metricDate |
| PlanSuggestion | 15 | status, createdAt |
| WallNote | 20 | userId, archivedAt, createdAt、taskId |
| DailySign | 11 | userId, day、day |
| AiConfig | 7 | — |
| AiConfigAudit | 7 | scope, createdAt, id、actorId, createdAt |
| AiBudgetPeriod | 15 | scope, provider, currency, startAt、scope, provider, endAt |
| AiUsageLog | 27 | scope, operationId, step、scope, createdAt, id、provider, periodId、scene, createdAt、settlement, createdAt、actorId, provider, scene, createdAt |
| AssistantThread | 8 | ownerId, archivedAt, lastActiveAt |
| AssistantTurn | 14 | ownerId, threadId, clientTurnId、threadId, createdAt, id、ownerId, status, updatedAt |
| AssistantSnapshot | 10 | ownerId, threadId, asOf、expiresAt |
| AssistantAction | 17 | ownerId,idempotencyKey、ownerId,createdAt、ownerId,threadId,status、status,expiresAt、inverseOf |
| AssistantActionItem | 19 | actionId,position、ownerId,artifactId,nodeId、ownerId,syncPending、customerId、taskId |
| AssistantTagProof | 4 | customerId,tagId |
| PersonalWorkLog | 12 | ownerId,archivedAt,occurredAt、customerId |
| AssistantArtifact | 11 | ownerId, archivedAt, updatedAt、ownerId, threadId, updatedAt、ownerId, pinned, updatedAt |
| AssistantRevision | 10 | artifactId, revision、sourceId |
| AssistantExport | 11 | ownerId, createdAt、expiresAt, status |
| CrmInbound | 8 | customerId,answeredBy,receivedAt、conversationId,answeredBy,seq |
| CrmCompany | 9 | domain、name |
| CrmChannel | 14 | customerId,kind,normalized、normalized,blocked |
| CrmConflict | 11 | customerId,eventKey,field、customerId,resolution |
| CrmReview | 8 | status,createdAt |

## 服务及调用方（121）

| 服务 | 导出 | 上游文件 |
|---|---|---|
| action-center-service.ts | actionQuery, actionCenter, taskInsight, completeTask, autoGenerate | app/api/action-center/[taskId]/complete/route.ts、app/api/action-center/[taskId]/route.ts、app/api/action-center/auto/route.ts、app/api/action-center/route.ts、app/tasks/page.tsx |
| ad-feedback-diagnostics.ts | feedbackDiagnostics, retryAdFeedback, testAdFeedback | app/api/advertising-feedback/retry/route.ts、app/api/advertising-feedback/route.ts、app/api/advertising-feedback/test/route.ts、components/bos/AdFeedbackPanel.tsx |
| ad-reconciliation-service.ts | adReconciliation | app/api/analytics/ads/reconciliation/route.ts、components/bos/AdReconciliation.tsx |
| advertising-feedback-service.ts | feedbackConnection, enqueueFeedback, leadFeedback, contactedFeedback, purchaseFeedback, qualifiedFeedback, recomputeAdvertisingFeedback, deliverAdvertisingFeedback, retryFailedFeedback | app/api/advertising-feedback/route.ts、services/ad-feedback-diagnostics.ts、services/bos-crm-service.ts、services/contact-identity-service.ts、services/conversation-identity-service.ts、services/customer-intelligence-service.ts、services/customer-service.ts、services/identity-analytics-service.ts、services/identity-maintenance-service.ts、services/order-service.ts、services/quotation-service.ts、services/workflow-service.ts |
| ai-plan-service.ts | aiPlan, decideSuggestion | app/api/insights/suggestions/route.ts、components/bos-v2/AIPlan.tsx |
| ai/admin-service.ts | readConfig, publishConfig, changeBudget, changePause, reconcile, checkConnection, calls, audits, usage, action | app/api/settings/ai/[action]/route.ts、app/api/settings/ai/route.ts、components/ai/model-manager.tsx、components/ai/model-records.tsx |
| ai/config.ts | managedEnabled, stopped, providerKey, endpoint, hash, json, scope, channels, bindings, routing, initialRouting, routesOf, mutate, locked, activePeriod, periodFor, budgetReady, published, stateMap, sceneStates, activeSince | services/deepseek-customer-service.ts、services/outreach-ai-service.ts、services/sales-workspace-service.ts |
| ai/gateway.ts | runAi, testConnection | app/api/crm/company/route.ts、services/assistant/artifacts-service.ts、services/assistant/conversation-service.ts、services/assistant/planner-service.ts、services/boss-brief-service.ts、services/customer-intelligence-service.ts、services/demand-profile-service.ts、services/identity-analytics-service.ts、services/inbox-service.ts、services/lead-grade-service.ts、services/outreach-ai-service.ts、services/outreach-engine-service.ts、services/quick-reply-service.ts、services/reply-polish-service.ts、services/sales-copilot-service.ts、services/sales-workspace-service.ts、services/whatsapp-ai-service.ts、services/whatsapp-stage-service.ts |
| ai/ledger.ts | signature, reserve, verifyBeforeSend, closeHold, thresholds, settle | — |
| ai/pricing.ts | units, money, priceVersion, priceSources, isPeak, pricing, usageOf, cost, upperCost, nextMonth | — |
| ai/transport.ts | prepareContext, requestBody, errors, aiError, responseText, transmit | — |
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
| bos-crm-service.ts | crmBoard, moveCustomerStage, moveCustomerStageInTx | app/api/bos/crm-stage/route.ts、app/crm/page.tsx、components/bos-v2/CrmKanban.tsx、services/assistant/action-execution-service.ts |
| bos-sales-service.ts | salesQuery, queueFilters, todayWorkCounts, workPriority, salesQueue | app/(sales)/sales/page.tsx、app/api/bos/sales/route.ts、components/bos/SalesOS.tsx、services/boss-brief-service.ts、services/inbox-service.ts、services/notification-service.ts、services/todo-service.ts |
| boss-brief-service.ts | briefFacts, briefLinks, rulesText, todayBrief, makeBrief, deliverDailyBrief, checkAnomalies | app/(command-center)/command-center/page.tsx、app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/workflows/sync/route.ts、components/bos-v2/DailyBriefCard.tsx、components/bos-v2/Dashboard.tsx |
| business-cockpit-service.ts | businessCockpit | app/(command-center)/command-center/page.tsx、app/api/bos/cockpit/route.ts、components/bos-v2/Dashboard.tsx、scripts/smoke.ts |
| communication-history-service.ts | communicationHistoryQuery, communicationHistory | app/communication/page.tsx、components/bos-v2/CommunicationHistory.tsx |
| contact-identity-service.ts | lockIdentity, lockCustomer, rememberCustomerContacts, resolveContact, resolveActiveContact, recordLeadAttribution, backfillContactKeys | app/api/cron/workflows/route.ts、scripts/crm-inbound-reconcile.ts、services/assistant/action-execution-service.ts、services/conversation-identity-service.ts、services/crm-fields-service.ts、services/crm-reply-service.ts、services/crm-work-service.ts、services/ctwa-attribution-service.ts、services/customer-intelligence-service.ts、services/customer-service.ts、services/gupshup-integration-service.ts、services/identity-chain-service.ts、services/inbox-service.ts、services/meta-import-service.ts、services/meta-lead-service.ts、services/outreach-engine-service.ts、services/outreach-review-service.ts、services/quotation-service.ts、services/whatsapp-identity-service.ts、services/whatsapp-message-service.ts、services/whatsapp-web-sync-service.ts、services/whatsapp-webhook-service.ts、services/workflow-service.ts |
| conversation-identity-service.ts | ensureConversation, messageFacts, requalifyEarlyMessages | prisma/requalify-replies.ts、services/crm-reply-service.ts、services/identity-chain-service.ts、services/whatsapp-message-service.ts、services/whatsapp-web-sync-service.ts、services/whatsapp-webhook-service.ts |
| country-card-service.ts | countryCard | components/bos-v2/CountryCard.tsx、services/ai-plan-service.ts、services/daily-sign-service.ts |
| crm-fields-service.ts | manualChanges, enrichLead, decideField, addChannel | services/crm-work-service.ts、services/customer-service.ts、services/meta-import-service.ts、services/meta-lead-service.ts |
| crm-intake-service.ts | intakeOptions, reconcileIntake, decideReview | app/api/crm/intake/route.ts、components/crm-settings.tsx |
| crm-pending-reply-service.ts | pendingReplies | services/bos-sales-service.ts、services/crm-today-service.ts、services/crm-warning-service.ts、services/crm-work-service.ts、services/customer-list-service.ts、services/inbox-service.ts、services/sales-team-service.ts、services/todo-service.ts |
| crm-reply-service.ts | confirmedStates, bindSend, trackInbound, settleConfirmed, recordChannelMessage | services/identity-chain-service.ts、services/whatsapp-message-service.ts、services/whatsapp-template-service.ts、services/whatsapp-web-sync-service.ts、services/whatsapp-webhook-service.ts |
| crm-report-service.ts | adOptions, profileStats | app/(command-center)/command-center/customers/page.tsx、app/analytics/[section]/page.tsx、components/crm-analytics.tsx |
| crm-today-service.ts | dailyQuery, compareWork, todayDesk | app/api/crm/today/route.ts、components/crm-today.tsx |
| crm-warning-service.ts | syncWarnings, activeWarnings | services/notification-service.ts、services/workflow-service.ts |
| crm-work-service.ts | followWhere, workKeys, workFilters, preferences, workSummary, workRows, savePreferences, workCommand, readProfile, policySettings | app/api/crm/company/route.ts、app/api/crm/policy/route.ts、app/api/crm/preferences/route.ts、app/api/crm/work/route.ts、components/crm-panel.tsx、lib/types.ts、services/crm-report-service.ts、services/crm-today-service.ts、services/crm-warning-service.ts、services/customer-list-service.ts |
| ctwa-attribution-service.ts | hideClickId, recordCtwaAttribution | services/identity-chain-service.ts、services/order-service.ts、services/whatsapp-webhook-service.ts |
| customer-analytics-service.ts | customerAnalytics | app/(command-center)/command-center/customers/page.tsx、components/bos-v2/CustomerAnalytics.tsx、services/crm-report-service.ts |
| customer-batch-service.ts | batchCustomers, purgeCustomers | app/api/[...path]/route.ts |
| customer-country-service.ts | fillMissingCountries | app/api/cron/workflows/route.ts、app/api/workflows/sync/route.ts |
| customer-intelligence-service.ts | lossReasons, intelligenceSchema, finalIntelligence, analyzeIncrementalCustomer, overrideCustomerIntelligence, processPendingIntelligence | app/api/customer-intelligence/route.ts、services/assistant/queries-service.ts、services/assistant/snapshot-service.ts、services/deepseek-customer-service.ts、services/identity-analytics-service.ts、services/identity-chain-service.ts、services/identity-maintenance-service.ts、services/whatsapp-stage-service.ts、services/whatsapp-web-sync-service.ts |
| customer-list-service.ts | customerListQuery, GRADE_TABS, customerFilterForSnapshot, customerList, customerPreview | app/api/[...path]/route.ts、app/api/crm/export/route.ts、services/assistant/snapshot-service.ts |
| customer-service.ts | normalizePhone, duplicates, accessible, saveCustomer, setQualification, deleteCustomer, addFollowUp, addFollowUpInTx, patchCustomerFactsInTx, updateFollowUp, deleteFollowUp, addDeal, updateDeal, voidDeal | app/api/[...path]/route.ts、app/api/quotations/route.ts、app/api/whatsapp/media/[id]/route.ts、app/api/whatsapp/read/route.ts、services/assistant/action-execution-service.ts、services/assistant/queries-service.ts、services/customer-tag-service.ts、services/inbox-service.ts、services/itemized-quote-service.ts、services/lead-import-service.ts、services/message-translation-service.ts、services/meta-import-service.ts、services/order-service.ts、services/outreach-engine-service.ts、services/quick-reply-service.ts、services/quotation-service.ts、services/sales-copilot-service.ts、services/sales-material-service.ts、services/task-service.ts、services/todo-service.ts、services/whatsapp-media-service.ts、services/whatsapp-message-service.ts、services/whatsapp-template-service.ts、services/whatsapp-window-service.ts、services/workflow-service.ts |
| customer-tag-service.ts | tagLibrary, tagsOf, tagCustomer, tagCustomerInTx, untagCustomer, updateTag, deleteTag | app/api/inbox/customer-tags/route.ts、app/api/inbox/tags/[id]/route.ts、app/api/inbox/tags/route.ts、services/assistant/action-execution-service.ts、services/assistant/actions-plan-service.ts、services/assistant/actions-service.ts、services/crm-work-service.ts、services/inbox-service.ts、services/todo-service.ts |
| daily-review-service.ts | reviewQuery, reviewDay, saveReview, markRest, historyQuery, reviewHistory, deliverReviewReminders, reviewDraftInTx | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/workbench/history/route.ts、app/api/workbench/review/rest/route.ts、app/api/workbench/review/route.ts、app/api/workflows/sync/route.ts、app/workbench/history/page.tsx、app/workbench/review/page.tsx、components/workbench/DailyReview.tsx、components/workbench/ReviewHistory.tsx、services/assistant/action-execution-service.ts |
| daily-sign-service.ts | dailySign, drawToday, updateSign | app/api/daily-sign/route.ts |
| deepseek-customer-service.ts | deepSeekAnalysisSchema, finalizeDeepSeekAnalysis, deepSeekConfigured, callDeepSeek, analyzeCustomerWithDeepSeek | app/api/[...path]/route.ts、services/ai/gateway.ts、services/customer-intelligence-service.ts |
| demand-profile-service.ts | demandProfile, scanDemand, updateDemand, lossSuggestion | app/api/insights/demand/route.ts、app/api/insights/loss-hint/route.ts、components/messages/DemandCard.tsx |
| entry-time-service.ts | workHoursSettings, updateWorkHours, customerJourney | app/api/insights/journey/route.ts、app/api/insights/work-hours/route.ts、components/insights/Journey.tsx |
| finance-service.ts | financeOverview | components/bos-v2/FinanceCenter.tsx、scripts/smoke.ts |
| freight-service.ts | freightRateInput, listFreightRates, createFreightRate, updateFreightRate | app/(bos)/products/freight/page.tsx、app/api/freight-rates/[id]/route.ts、app/api/freight-rates/route.ts、components/bos/quote/FreightLibrary.tsx、components/bos/quote/QuoteBuilder.tsx、services/itemized-quote-service.ts |
| gupshup-integration-service.ts | gupshupIntegrationStatus, integrationDebug | app/admin/integration-debug/page.tsx、app/api/admin/integration-debug/route.ts、app/api/whatsapp/integration/route.ts、app/settings/integrations/whatsapp/page.tsx |
| idea-wall-service.ts | wall, createNote, createImageNote, noteImage, updateNote, noteToTask, saveNote | app/api/ideas/[id]/image/route.ts、app/api/ideas/[id]/route.ts、app/api/ideas/[id]/save/route.ts、app/api/ideas/[id]/task/route.ts、app/api/ideas/route.ts、app/ideas/page.tsx、components/ideas/IdeaWall.tsx |
| identity-analytics-service.ts | analyticsQuery, analyticsWindow, adsAnalytics, conversationAnalytics, lossReasonAnalytics, identityDataQuality, dailyAdvertisingInsight | app/analytics/[section]/page.tsx、app/api/analytics/ads/route.ts、app/api/analytics/conversations/route.ts、app/api/analytics/daily-insight/route.ts、app/api/analytics/data-quality/route.ts、app/api/analytics/loss-reasons/route.ts、components/crm-analytics.tsx、services/assistant/queries-service.ts、services/identity-maintenance-service.ts |
| identity-chain-service.ts | adIdentityChain, identityReview, identityChain, claimIdentityMessage, assignMessageInTx, claimIdentityLead, reconcilePendingIdentityMessages, reconcileIdentityChain | app/analytics/ads/[adId]/page.tsx、app/api/identity-chain/ad/route.ts、app/api/identity-chain/claim/route.ts、app/api/identity-chain/reconcile/route.ts、app/api/identity-chain/review/route.ts、app/api/identity-chain/route.ts、components/bos/IdentityRepairPanel.tsx、services/gupshup-integration-service.ts、services/identity-maintenance-service.ts、services/inbox-service.ts、services/meta-lead-service.ts、services/whatsapp-web-sync-service.ts |
| identity-maintenance-service.ts | identityMaintenance | app/api/cron/identity-chain/route.ts |
| inbox-service.ts | inboxQuery, GRADE_KEYS, unreadConversationCount, unreadMessagesSince, inboxConversations, linkCandidates, linkUnmatchedNumber, retryUnmatchedNumbers, inboxThread | app/api/inbox/conversations/route.ts、app/api/inbox/link/route.ts、app/api/inbox/retry/route.ts、app/api/inbox/thread/route.ts、app/messages/page.tsx、components/messages/types.ts、services/notification-service.ts |
| itemized-quote-service.ts | QUOTE_PREFIX, searchQuoteCustomers, customerPriceHistory, quoteBuilderData, addDays, createItemizedQuote, updateItemizedQuote, quoteDetail, quoteList | app/(bos)/products/quotes/[id]/page.tsx、app/(bos)/products/quotes/new/page.tsx、app/(bos)/products/quotes/page.tsx、app/api/quotes/[id]/route.ts、app/api/quotes/customers/route.ts、app/api/quotes/price-history/route.ts、app/api/quotes/route.ts、components/bos/quote/CustomerPicker.tsx、components/bos/quote/ProductPicker.tsx、components/bos/quote/QuoteBuilder.tsx、components/bos/quote/QuoteDocument.tsx、components/bos/quote/QuoteListView.tsx、components/bos/quote/QuoteView.tsx、components/workspace/QuotationPanel.tsx |
| lead-alert-service.ts | queueLeadAlert, deliverLeadAlerts | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/workflows/sync/route.ts、lib/after-response.ts、services/lead-assignment-service.ts、services/webhook-receipt-service.ts |
| lead-assignment-service.ts | LEAD_ASSIGN_MODES, intakeAdmin, resolveIntakeOwner, enterIntake, assignCustomers, saveLeadAssignMode, flagRepeatSubmission | app/api/[...path]/route.ts、services/customer-service.ts、services/lead-import-service.ts、services/meta-import-service.ts、services/meta-lead-service.ts、services/whatsapp-webhook-service.ts |
| lead-grade-service.ts | gradeLead, gradeUngradedLeads, reviewGradesWithAi | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/workflows/sync/route.ts、services/lead-alert-service.ts、services/meta-import-service.ts |
| lead-import-service.ts | mapWebhookLead, importLead | app/api/leads/webhook/route.ts |
| message-analytics-service.ts | messageAnalytics | app/(command-center)/command-center/messages/page.tsx、components/bos-v2/MessageAnalytics.tsx |
| message-translation-service.ts | storedTranslations, translateMessage, translateBatch, setAutoTranslate, keepOriginal | app/api/inbox/auto-translate/route.ts、app/api/inbox/translate-batch/route.ts、app/api/inbox/translate/route.ts、services/inbox-service.ts、services/whatsapp-message-service.ts |
| meta-ad-facts-service.ts | syncAdFacts | services/meta-ads-service.ts |
| meta-ad-history-service.ts | adHistoryAccount, adHistoryCoverage, syncAdHistory | app/analytics/ads/reconcile/page.tsx、app/api/meta/ads/history/route.ts、components/bos/AdHistoryPanel.tsx、services/crm-report-service.ts |
| meta-ads-service.ts | normalizeAccountId, metricRowsFromInsights, withSyncRun, adsEnv, syncAds, metaAdsStatus | app/api/meta/status/route.ts、services/ad-reconciliation-service.ts、services/crm-report-service.ts、services/identity-analytics-service.ts、services/meta-ad-history-service.ts、services/meta-form-service.ts、services/meta-sync-service.ts |
| meta-form-service.ts | formRowsFromPayload, formsEnv, syncLeadForms, metaFormsStatus | app/api/meta/status/route.ts、services/crm-intake-service.ts、services/meta-lead-intake-service.ts、services/meta-sync-service.ts |
| meta-import-service.ts | normalizeCustomerType, metaDate, previewMeta, commitMeta | app/api/[...path]/route.ts |
| meta-lead-ad-snapshot.ts | fetchLeadAdSnapshot | services/meta-lead-service.ts |
| meta-lead-intake-service.ts | POLL_STALE_MS, pollMetaLeads, runLeadIntakeJob, subscribePageToLeadgen, metaLeadHealth | app/api/cron/meta-leads/route.ts、app/api/meta/leads/route.ts、components/meta-lead-intake.tsx |
| meta-lead-service.ts | verifyMetaSignature, shouldSkipProcessedLead, parseGraphLead, GRAPH_LEAD_FIELDS, TEST_LEAD_NOTE, isTestLead, needsHuman, retryDelayMs, fetchLead, handleLeadgenEvent, handleWebhookPayload, recentMetaLeadEvents, retryPendingMetaLeads, retryDueMetaLeads | app/api/leads/webhook/route.ts、app/api/meta/leads/route.ts、app/api/meta/retry/route.ts、app/api/whatsapp/webhook/route.ts、services/crm-intake-service.ts、services/identity-maintenance-service.ts、services/meta-lead-intake-service.ts、services/notification-service.ts、services/webhook-receipt-service.ts |
| meta-lead-source.ts | SOURCE_REVIEW, extractLeadgenEvents, leadReceipts, receiptPayload, leadSourceInstant, resolveLeadSource | services/crm-intake-service.ts、services/meta-lead-intake-service.ts、services/meta-lead-service.ts |
| meta-sync-rows.ts | META_SYNC_DAYS, META_AD_ATTRIBUTION, defaultMetaRange, metaInsightParams, metricDay, insightFields, dailyFields, leadCountFromActions, readMetaRows, syncMetaRows, summarizeMetaRows | services/ad-reconciliation-service.ts、services/meta-ad-facts-service.ts、services/meta-ad-history-service.ts、services/meta-ads-service.ts |
| meta-sync-service.ts | syncMeta | app/api/cron/meta-sync/route.ts、app/api/meta/sync/route.ts、scripts/meta-sync.ts |
| meta-translation-service.ts | translationSettings, saveTranslationSettings, translator | app/api/[...path]/route.ts、services/message-translation-service.ts、services/meta-import-service.ts |
| mobile-app-service.ts | notificationSeen, markNotificationsSeen, APP_PLATFORMS, appVersion | app/api/app/version/route.ts、app/api/notifications/seen/route.ts |
| notification-service.ts | notificationFeed | app/api/notifications/route.ts、components/bos/BOSShell.tsx、components/live-notifications.tsx |
| order-attribution-service.ts | freezeOrderAttribution | services/customer-service.ts、services/identity-chain-service.ts、services/order-service.ts |
| order-service.ts | orderMilestoneInput, changeOrderMilestone, orderQuery, orderList, orderDetail, nextOrderNo, ensureOrderForDeal, syncOrderForDeal, cancelOrderInTx, cancelOrder | app/(bos)/orders/detail/[id]/page.tsx、app/(bos)/orders/page.tsx、app/api/orders/[id]/cancel/route.ts、app/api/orders/[id]/route.ts、app/api/orders/export/route.ts、app/api/orders/route.ts、prisma/seed-orders.ts、services/assistant/queries-service.ts、services/customer-service.ts |
| outreach-ai-service.ts | MATCH_PROMPT, REPLY_PROMPT, judgePending | services/outreach-engine-service.ts |
| outreach-analytics-service.ts | dashboardQuery, outreachDashboard, nonStandardShares, scriptTouches, deliverWeeklyScriptReport, scopedTouchResults | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/outreach/dashboard/route.ts、app/api/outreach/scripts/[id]/touches/route.ts、app/outreach/page.tsx、components/outreach/OutreachDashboard.tsx、services/assistant/queries-service.ts、services/workbench-service.ts |
| outreach-engine-service.ts | outreachSetup, assignScript, reconcileOutreach, processOutreach, processOutreachQuietly, outreachAfterSend, outreachSweep, outreachSendGuard, outreachNextView, countedTouch, DAY_MS | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/outreach/next/route.ts、components/messages/OutreachPanel.tsx、services/outreach-ai-service.ts、services/outreach-review-service.ts、services/webhook-receipt-service.ts、services/whatsapp-message-service.ts、services/whatsapp-template-service.ts、services/whatsapp-web-sync-service.ts、services/whatsapp-webhook-service.ts |
| outreach-review-service.ts | reviewQuery, reviewList, correctTouch, correctReply, GRADE_UNDO_MS, decideGrade, REVIEW_LABELS | app/api/outreach/grade/route.ts、app/api/outreach/review/reply/[id]/route.ts、app/api/outreach/review/route.ts、app/api/outreach/review/touch/[id]/route.ts、app/outreach/review/page.tsx、components/outreach/ReviewQueue.tsx |
| outreach-script-service.ts | scriptInput, liveTouches, listScripts, createScript, updateScript, deleteScript, outreachSettings, saveOutreachSettings | app/api/outreach/scripts/[id]/route.ts、app/api/outreach/scripts/route.ts、app/api/outreach/settings/route.ts、app/outreach/library/page.tsx、components/outreach/ScriptLibrary.tsx、services/outreach-analytics-service.ts、services/outreach-review-service.ts、services/workbench-service.ts |
| product-admin-service.ts | LISTING_MODES, STATUS_LABEL, PRODUCT_IMAGE, MANUAL_PRICE_LIST, createProduct, updateProduct, setListing, jpegSize, uploadProductImage, readProductImage, productEditor, listingSummary | app/(bos)/products/[id]/edit/page.tsx、app/(bos)/products/[id]/page.tsx、app/(bos)/products/new/page.tsx、app/api/products/[id]/image/route.ts、app/api/products/[id]/listing/route.ts、app/api/products/[id]/route.ts、app/api/products/route.ts、app/media/products/[file]/route.ts、components/bos/ProductEditor.tsx、services/sales-material-service.ts |
| product-cost-service.ts | marginQuery, LOW_MARGIN, exchangeRate, getExchangeRate, setExchangeRate, marginOverview, productCostSummary, upsertCost | app/(bos)/products/margin/page.tsx、app/api/product-costs/route.ts、app/api/product-variants/[id]/cost/route.ts、app/api/products/[id]/cost/route.ts、app/api/settings/exchange-rate/route.ts |
| product-service.ts | CHANNELS, productListQuery, productDetailQuery, productList, productDetail, resolveQuotePrice, productMoq, updateVariant | app/(bos)/products/[id]/page.tsx、app/(bos)/products/page.tsx、app/api/product-variants/[id]/route.ts、app/api/products/[id]/quote-price/route.ts、app/api/products/[id]/route.ts、app/api/products/route.ts、services/assistant/queries-service.ts |
| push-service.ts | pushPublicKey, savePushSubscription, removePushSubscription, sendPush | app/api/push/route.ts、services/boss-brief-service.ts、services/daily-review-service.ts、services/lead-alert-service.ts |
| quick-reply-service.ts | quickReplyList, createQuickReply, updateQuickReply, deleteQuickReply, countReplyUse, draftReplyTranslations | app/api/quick-replies/[id]/route.ts、app/api/quick-replies/[id]/use/route.ts、app/api/quick-replies/draft/route.ts、app/api/quick-replies/route.ts、app/messages/replies/page.tsx、services/idea-wall-service.ts |
| quotation-service.ts | createQuotation, markQuoteSent | app/api/quotations/[id]/route.ts、app/api/quotations/route.ts |
| quote-template-service.ts | quoteTemplates, quoteFxRates, quoteSettings, saveQuoteTemplate, saveQuoteRates | app/(bos)/products/freight/page.tsx、app/(bos)/products/quotes/settings/page.tsx、app/api/quote-settings/rates/route.ts、app/api/quote-settings/route.ts、components/bos/quote/QuoteSettingsView.tsx、services/itemized-quote-service.ts |
| reply-polish-service.ts | polishReply | app/api/inbox/polish/route.ts |
| sales-account-service.ts | salesAccounts, createUserAccount, updateSalesAccount, signOutOtherDevices, changeOwnPassword | app/api/[...path]/route.ts、app/api/sales-team/accounts/[id]/route.ts、app/api/sales-team/accounts/route.ts、app/team/page.tsx、components/bos/SalesTeam.tsx |
| sales-copilot-service.ts | catalogFacts, knownModels, translateForCustomer, translateToChinese | app/api/inbox/translate-out/route.ts、services/message-translation-service.ts、services/whatsapp-ai-service.ts |
| sales-material-service.ts | listMaterials, uploadMaterial, updateMaterial, replaceMaterialFile, deleteMaterial, materialFile, materialPicker, attachMaterials | app/(bos)/products/materials/page.tsx、app/api/inbox/materials/route.ts、app/api/materials/[id]/file/route.ts、app/api/materials/[id]/route.ts、app/api/materials/route.ts、services/idea-wall-service.ts |
| sales-team-service.ts | salesPerformance, saveSalesTarget, saveFirstContactPolicy, firstContactFocus | app/(sales)/sales/performance/page.tsx、app/api/sales-team/focus/route.ts、app/api/sales-team/performance/route.ts、app/api/sales-team/policy/route.ts、app/api/sales-team/targets/route.ts、app/team/page.tsx、components/bos/SalesTeam.tsx、services/notification-service.ts |
| sales-workspace-service.ts | workspaceBootstrap, customerDetail | app/(sales)/sales/page.tsx、app/api/[...path]/route.ts、services/workspace-page.ts |
| source-analysis-service.ts | sourcesAndCountries | scripts/smoke.ts |
| target-service.ts | splitEvenly, allocateTargets, targetProgress | app/api/[...path]/route.ts、components/management.tsx、components/workspace.tsx、prisma/seed.ts |
| task-service.ts | taskInclude, taskScope, taskReminders, createTask, createTaskInTx, updateTask, updateTaskInTx, deleteTask, listTasks | app/api/tasks/[id]/complete/route.ts、app/api/tasks/[id]/route.ts、app/api/tasks/route.ts、services/action-center-service.ts、services/assistant/action-execution-service.ts、services/assistant/actions-plan-service.ts、services/assistant/actions-service.ts、services/assistant/conversation-service.ts、services/assistant/queries-service.ts、services/business-cockpit-service.ts、services/crm-work-service.ts、services/idea-wall-service.ts、services/workflow-service.ts |
| todo-service.ts | todoWhere, todoCustomers, todoCount, markTodo, clearTodo | app/api/inbox/todo-mark/route.ts、services/inbox-service.ts |
| user-view-service.ts | customerColumns, saveCustomerColumns, resetCustomerColumns | app/api/customer-columns/route.ts、app/customers/[[...customerPath]]/page.tsx、app/customers/legacy/page.tsx |
| webhook-receipt-service.ts | acceptWebhookReceipt, processWebhookReceipt, retryWebhookReceipts | app/api/cron/meta-leads/route.ts、app/api/cron/workflows/route.ts、app/api/whatsapp/webhook/route.ts、app/api/workflows/sync/route.ts |
| whatsapp-ai-service.ts | draftProblems, getConversation, generateWhatsAppReply, replyFromRequest | app/api/whatsapp/ai-reply/route.ts、services/assistant/queries-service.ts、services/reply-polish-service.ts、services/whatsapp-stage-service.ts |
| whatsapp-connect-service.ts | decryptWhatsAppAccessToken, whatsappConnectionStatus, completeWhatsAppEmbeddedSignup | app/api/whatsapp/connect/route.ts、services/whatsapp-media-service.ts、services/whatsapp-message-service.ts |
| whatsapp-dedup-service.ts | exactCrossSourceMessage | services/whatsapp-web-sync-service.ts、services/whatsapp-webhook-service.ts |
| whatsapp-identity-service.ts | resolveWhatsAppCustomer | — |
| whatsapp-media-service.ts | MEDIA_TYPES_ALLOWED, mediaKind, mediaStorageDir, signedMediaUrl, verifyMediaToken, storeMedia, uploadMedia, readMedia, inlineMedia, MEDIA_MESSAGE_TYPES, providerMediaRef, archiveMessageMedia, messageMediaAsset, archiveMessageMediaQuietly, messageMediaHref | app/api/materials/[id]/file/route.ts、app/api/whatsapp/media/[id]/route.ts、app/api/whatsapp/media/route.ts、app/api/whatsapp/messages/[id]/media/route.ts、services/idea-wall-service.ts、services/inbox-service.ts、services/sales-material-service.ts、services/webhook-receipt-service.ts、services/whatsapp-message-service.ts、services/whatsapp-webhook-service.ts |
| whatsapp-message-service.ts | sendMessageSchema, messageSelect, gupshupReady, listWhatsAppMessages, sendWhatsAppMessage, recipientNumber, recordAcceptedOutbound | app/api/whatsapp/messages/route.ts、app/api/whatsapp/send/route.ts、services/inbox-service.ts、services/whatsapp-template-service.ts |
| whatsapp-stage-service.ts | shouldApplyStage, updateWhatsAppStage | services/webhook-receipt-service.ts |
| whatsapp-template-service.ts | templatesConfigured, templateVariables, renderTemplate, approvedTemplates, FIRST_TOUCH_TEMPLATES, variableSources, firstNameOf, productLineOf, fillVariables, firstTouchTemplate, listTemplates, templateSendSchema, sendTemplateMessage | app/api/whatsapp/templates/route.ts、app/outreach/library/page.tsx、components/messages/types.ts、services/inbox-service.ts、services/outreach-engine-service.ts、services/quick-reply-service.ts |
| whatsapp-web-sync-service.ts | tokenInput, createSyncToken, revokeSyncToken, authSyncToken, previewWebSync, syncWebMessages, syncState, searchSyncCustomers, reconcilePendingWebSync, claimSyncMessage | app/api/whatsapp/web-sync/claim/route.ts、app/api/whatsapp/web-sync/customers/route.ts、app/api/whatsapp/web-sync/preview/route.ts、app/api/whatsapp/web-sync/reconcile/route.ts、app/api/whatsapp/web-sync/state/route.ts、app/api/whatsapp/web-sync/sync/route.ts、app/api/whatsapp/web-sync/tokens/[id]/route.ts、app/api/whatsapp/web-sync/tokens/route.ts |
| whatsapp-webhook-service.ts | extractWhatsAppMessageText, createInboundCustomer, applyWhatsAppStatus, recordWhatsAppReceipt, replayWhatsAppReceipts, validateWhatsAppWebhook, ingestWhatsAppWebhook | services/inbox-service.ts、services/webhook-receipt-service.ts、services/whatsapp-message-service.ts |
| whatsapp-window-service.ts | serviceWindow, customerServiceWindow, requireOpenWindow | services/crm-reply-service.ts、services/gupshup-integration-service.ts、services/inbox-service.ts、services/whatsapp-message-service.ts |
| workbench-service.ts | DATE, TIME, settings, localStart, ignoreDuplicate, THREE_KINDS, focusGoals, urgentItems, signalInput, energyView, workbench, snapshotSelect, snapshotOf, planDay, weekFocus, freePlace, createItem, updateItem, deleteItem, createFocus, updateFocus, dayChange, stepFocus, deleteFocus, listTimeBlocks, createTimeBlock, updateTimeBlock | app/api/workbench/focus/[id]/progress/route.ts、app/api/workbench/focus/[id]/route.ts、app/api/workbench/focus/route.ts、app/api/workbench/items/[id]/route.ts、app/api/workbench/items/route.ts、app/api/workbench/plan/route.ts、app/api/workbench/route.ts、app/api/workbench/time-blocks/[id]/route.ts、app/api/workbench/time-blocks/route.ts、components/workbench/WorkbenchToday.tsx、services/daily-review-service.ts |
| workflow-service.ts | automatedTask, freshAdLead, initializeFirstContact, resolveContactRequests, recordFirstContact, resolveRule, syncCustomerWorkflow, FULL_SYNC_INTERVAL_MS, syncWorkflows, syncAllWorkflows, getReminders, dismissReminder, recordWorkflowEvent | app/api/cron/workflows/route.ts、app/api/workflow-events/route.ts、app/api/workflows/sync/route.ts、services/assistant/action-execution-service.ts、services/bos-crm-service.ts、services/crm-reply-service.ts、services/crm-work-service.ts、services/customer-intelligence-service.ts、services/customer-service.ts、services/lead-assignment-service.ts、services/notification-service.ts、services/outreach-engine-service.ts、services/quotation-service.ts、services/task-service.ts、services/webhook-receipt-service.ts、services/whatsapp-webhook-service.ts |
| workspace-page.ts | workspacePage, adminWorkspacePage, jsonForClient | app/(bos)/assistant/page.tsx、app/(bos)/orders/detail/[id]/page.tsx、app/(bos)/orders/page.tsx、app/(bos)/products/[id]/edit/page.tsx、app/(bos)/products/[id]/page.tsx、app/(bos)/products/freight/page.tsx、app/(bos)/products/margin/page.tsx、app/(bos)/products/materials/page.tsx、app/(bos)/products/new/page.tsx、app/(bos)/products/page.tsx、app/(bos)/products/quotes/[id]/page.tsx、app/(bos)/products/quotes/new/page.tsx、app/(bos)/products/quotes/page.tsx、app/(bos)/products/quotes/settings/page.tsx、app/(bos)/settings/ai/page.tsx、app/(bos)/settings/page.tsx、app/(bos)/targets/page.tsx、app/(command-center)/command-center/customers/page.tsx、app/(command-center)/command-center/messages/page.tsx、app/(command-center)/command-center/page.tsx、app/(growth)/growth/intake/page.tsx、app/(sales)/sales/page.tsx、app/(sales)/sales/performance/page.tsx、app/admin/integration-debug/page.tsx、app/analytics/[section]/page.tsx、app/analytics/ads/[adId]/page.tsx、app/analytics/ads/reconcile/page.tsx、app/communication/page.tsx、app/communication/whatsapp-sync/page.tsx、app/crm/page.tsx、app/customers/[[...customerPath]]/page.tsx、app/customers/legacy/page.tsx、app/ideas/page.tsx、app/messages/page.tsx、app/messages/replies/page.tsx、app/outreach/library/page.tsx、app/outreach/page.tsx、app/outreach/review/page.tsx、app/settings/integrations/page.tsx、app/settings/integrations/whatsapp/page.tsx、app/tasks/page.tsx、app/team/page.tsx、app/workbench/history/page.tsx、app/workbench/page.tsx、app/workbench/review/page.tsx |

## 外部依赖及运行参数（55）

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
| lib/secret.ts | — | AUTH_SECRET, META_SYNC_SECRET |
| scripts/ai-management-rollback.mjs | 127.0.0.1 | AUTH_SECRET, DATABASE_URL, DEEPSEEK_API_KEY, HOME, OPENAI_API_KEY, PATH, SEED_ADMIN_PASSWORD |
| scripts/ai-management-ui.mjs | 127.0.0.1 | CONFIRM_LOCAL_UI_TEST, DEEPSEEK_API_KEY, OPENAI_API_KEY, PLAYWRIGHT_MODULE, SEED_ADMIN_PASSWORD, TEST_CHROME, TEST_SCREENSHOTS, TEST_UI_PORT |
| scripts/assistant-actions-browser.mjs | 127.0.0.1, rsms.me | CHROME_PATH |
| scripts/assistant-canvas-browser.mjs | 127.0.0.1, rsms.me | AI_ASSISTANT_CANVAS_ENABLED, AI_ASSISTANT_ENABLED, CHROME_PATH |
| scripts/assistant-shell-browser.mjs | 127.0.0.1, rsms.me | CHROME_PATH, CONFIRM_LOCAL_UI_TEST, DATABASE_URL, DEEPSEEK_API_KEY, OPENAI_API_KEY, TEST_SCREENSHOTS, TEST_UI_PORT |
| scripts/assistant-upgrade-check.mjs | — | DATABASE_URL, DEEPSEEK_API_KEY, OPENAI_API_KEY |
| scripts/baseline-mysql.mjs | — | DATABASE_URL |
| scripts/batch-smoke.ts | 127.0.0.1 | SEED_ADMIN_PASSWORD |
| scripts/crm-inbound-reconcile.ts | — | DATABASE_URL |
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
| services/ai/gateway.ts | — | DEEPSEEK_MODEL |
| services/ai/pricing.ts | api-docs.deepseek.com, developers.openai.com | — |
| services/assistant/actions-plan-service.ts | — | AI_ASSISTANT_WRITE_EPOCH |
| services/assistant/actions-service.ts | — | AUTH_SECRET |
| services/assistant/conversation-service.ts | — | AUTH_SECRET |
| services/assistant/guard-service.ts | — | AI_ASSISTANT_CANVAS_ENABLED, AI_ASSISTANT_ENABLED, AI_ASSISTANT_WRITES_ENABLED |
| services/ctwa-attribution-service.ts | — | META_AD_ACCOUNT_ID |
| services/deepseek-customer-service.ts | api.deepseek.com | DEEPSEEK_API_KEY, DEEPSEEK_BASE_URL, DEEPSEEK_MODEL |
| services/gupshup-integration-service.ts | — | GUPSHUP_API_KEY, GUPSHUP_APP_NAME, GUPSHUP_WEBHOOK_SECRET |
| services/identity-analytics-service.ts | — | META_PAGE_ACCESS_TOKEN |
| services/inbox-service.ts | — | DEEPSEEK_API_KEY |
| services/meta-ads-service.ts | — | META_ADS_ACCESS_TOKEN, META_AD_ACCOUNT_ID |
| services/meta-form-service.ts | — | META_PAGE_ACCESS_TOKEN, META_PAGE_ID |
| services/meta-lead-ad-snapshot.ts | — | META_ADS_ACCESS_TOKEN |
| services/meta-lead-intake-service.ts | — | META_APP_ID, META_APP_SECRET, META_LEAD_VERIFY_TOKEN, META_LEAD_WEBHOOK_SECRET, META_PAGE_ACCESS_TOKEN, META_PAGE_ID, META_SYNC_SECRET |
| services/meta-lead-service.ts | graph.facebook.com | META_APP_SECRET, META_PAGE_ACCESS_TOKEN, META_PAGE_ID |
| services/push-service.ts | — | VAPID_PRIVATE_KEY, VAPID_PUBLIC_KEY, VAPID_SUBJECT |
| services/sales-workspace-service.ts | — | DEEPSEEK_API_KEY, WEBHOOK_SECRET |
| services/whatsapp-connect-service.ts | avenlee.online, graph.facebook.com | META_APP_ID, META_APP_SECRET, META_EMBEDDED_SIGNUP_CONFIG_ID, WHATSAPP_PREFERRED_PHONE_NUMBER_ID, WHATSAPP_VERIFY_TOKEN |
| services/whatsapp-media-service.ts | graph.facebook.com | AUTH_SECRET, GUPSHUP_API_KEY, MEDIA_STORAGE_DIR |
| services/whatsapp-message-service.ts | api.gupshup.io, graph.facebook.com | GUPSHUP_API_KEY, GUPSHUP_APP_NAME, PUBLIC_APP_URL |
| services/whatsapp-template-service.ts | api.gupshup.io | GUPSHUP_API_KEY, GUPSHUP_APP_ID, GUPSHUP_APP_NAME |
| services/whatsapp-webhook-service.ts | — | WHATSAPP_DEFAULT_OWNER_EMAIL |

## 弹窗与侧栏（28）

| 路径 | 组件 | ARIA 数 |
|---|---|---|
| components/assistant/assistant-host.tsx | — | 1 |
| components/bos-v2/CrmKanban.tsx | ReasonDialog | — |
| components/bos/ActionCenter.tsx | — | 1 |
| components/bos/CancelOrderButton.tsx | ReasonDialog | — |
| components/bos/SalesTeam.tsx | Dialog | — |
| components/crm-analytics.tsx | Dialog, HTMLDialogElement, dialog | — |
| components/crm-panel.tsx | Dialog | — |
| components/crm-settings.tsx | Dialog | — |
| components/customer-batch.tsx | AssignDialog, Dialog, TrashDialog | — |
| components/customer-columns.tsx | Dialog | — |
| components/customer-detail.tsx | Dialog, ReasonDialog | — |
| components/customer-preview.tsx | — | 1 |
| components/customer-table.tsx | ReasonDialog | — |
| components/forms.tsx | Dialog | — |
| components/ideas/QuickCapture.tsx | — | 1 |
| components/messages/Grade.tsx | — | 1 |
| components/messages/Materials.tsx | — | 1 |
| components/messages/MessageCenter.tsx | LinkDialog, NewChatDialog | 2 |
| components/messages/Polish.tsx | — | 1 |
| components/messages/QuickReplies.tsx | — | 1 |
| components/messages/Tags.tsx | — | 2 |
| components/outreach/ScriptLibrary.tsx | Dialog | — |
| components/password-dialog.tsx | Dialog | — |
| components/smart-import.tsx | Dialog | — |
| components/ui/MobileNav.tsx | PasswordDialog, Sheet | — |
| components/ui/Sidebar.tsx | HTMLDialogElement, PasswordDialog, dialog | — |
| components/ui/dialog.tsx | — | — |
| components/workspace.tsx | AssignDialog, Dialog, ReasonDialog | — |

## 断点（18）

| 文件 | 媒体查询 |
|---|---|
| app/(bos)/settings/ai/management.css | (max-width:1100px), (max-width:1250px), (max-width:600px), (max-width:760px) |
| app/analytics.css | (max-width:1100px), (max-width:1340px), (max-width:470px), (max-width:560px), (max-width:760px) |
| app/assistant.css | (max-width:760px), (min-width:900px), print |
| app/bos-v2.css | (max-width:1000px), (max-width:520px), (max-width:760px), (prefers-reduced-motion:reduce) |
| app/bos.css | (max-width:1080px), (max-width:1100px), (max-width:1180px), (max-width:1250px), (max-width:600px), (max-width:720px), (max-width:760px), (max-width:900px), (min-width:1600px), (prefers-reduced-motion:reduce), print |
| app/business-cockpit.css | (max-width:1050px), (max-width:1340px), (max-width:470px), (max-width:700px), (prefers-reduced-motion:reduce) |
| app/crm-ad-quality.css | (max-width: 1150px) , (max-width: 680px)  |
| app/crm-today.css | (max-width:1000px), (max-width:1220px), (max-width:760px), (min-width:1450px) |
| app/crm-v3.css | (max-width: 1120px) , (max-width: 1230px) , (max-width: 1390px) , (max-width: 700px) , (max-width: 760px) , (max-width: 870px) , (max-width: 940px) , (min-width: 761px) and (max-width: 1100px) , (min-width: 941px)  |
| app/globals.css | (hover:none), (max-width:1100px), (max-width:1200px), (max-width:520px), (max-width:700px), (max-width:760px), (max-width:850px), (min-width:1600px) |
| app/ideas.css | (max-width:1100px), (max-width:760px), print |
| app/insights.css | (max-width:1100px), (max-width:1200px), (max-width:1340px), (max-width:760px) |
| app/messages.css | (max-width:1100px), (max-width:1400px), (max-width:1680px), (max-width:760px), (prefers-reduced-motion:reduce) |
| app/mobile-lists.css | (max-width:760px) |
| app/mobile-shell.css | (max-width:760px), (min-width:420px), (prefers-reduced-motion:reduce), print |
| app/motion.css | (max-width: 760px) , (max-width:760px), (max-width:900px), (prefers-reduced-motion: reduce)  |
| app/workbench.css | (max-width:1100px), (max-width:1250px), (max-width:600px), (max-width:760px), (prefers-reduced-motion:reduce) |
| app/workspace-v3.css | (max-width:1250px), (max-width:520px), (max-width:800px), (min-width:1700px), (prefers-reduced-motion:reduce), print |
