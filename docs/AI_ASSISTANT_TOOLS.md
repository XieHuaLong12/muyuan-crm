# 功能完成情况和权限对照

主入口为右下角绿色助手、侧边协作与 `/assistant`。表中 24 项业务入口已连接项目服务和 MySQL。R 为查询，D 为回复草稿或私有作品，P 为需本人确认的方案。默认面向当前登录者授权范围，销售按本人业务权限，管理者按原团队权限。管理员不能通过扩大业务读取范围访问他人的私有资料。模型调用均按模拟供应商协议验证，真实服务账号与扣费没有测试。

| 序号 | 业务工具 | 类别及入口 | 数据、权限及完成情况 | 验收 |
| --- | --- | --- | --- | --- |
| 01 | search_customers | R 找客户 | 客户、规范化联系标识、表单、已发报价、标签与原列表筛选，快照分页和刷新 | B07、B10 |
| 02 | get_customer_detail | R 客户详情 | accessible 后读取普通字段、需求、跟进、报价及真实订单，原记录可打开 | B08、B30 |
| 03 | update_customer | P 修改资料 | 仅限普通白名单，追加备注，不重设报价或其他字段，多客限制统一字段 | B13、B16 |
| 04 | add_customer_tags | P 添加标签 | 已有关联跳过，新增关系单独留证，撤销不清共享标签 | B18、B19 |
| 05 | update_customer_stage | P 调整阶段 | 单客人工变更、原因及阶段规则，拒绝直接成交或修改归属 | B14 |
| 06 | find_duplicate_customers | R 查找重复客户 | 原查重服务，再按登录者范围收窄候选，只跳转核对，不自动合并 | B08 |
| 07 | get_chat_history | R 聊天记录 | 授权消息分页，标记方向、来源、状态、发送时间，打开原线程 | B06、B09 |
| 08 | generate_reply | D 回复草稿 | 原 WhatsApp 受管回复、目标语言、中文解释、产品校验与发送窗口控制，只能点击填入 | A12、B06、B30 |
| 09 | summarize_conversation | D 会话摘要 | 先取原分析及人工值，缺失时展示最近消息摘录。不推进增量游标 | A13、B08 |
| 10 | add_followup | P 真实跟进 | 限单客，登记联系时间、方式、内容及下次安排，共用原业务时序校验 | B20、B29 |
| 11 | get_followup_history | R 跟进记录 | 分页查真实跟进，区分最近客户消息与下次安排 | B08、B20 |
| 12 | find_overdue_customers | R 逾期客户 | 待首联、逾期任务和超期未联系报价分列，可点原记录 | B08、B11 |
| 13 | create_task | P 创建任务 | 客户或个人任务，执行人、截止、原生提醒，节点附件去重 | B17、B20、B25 |
| 14 | update_task | P 修改任务 | 单条或批量修改手工任务，重新校验版本和提醒，保护自动首联任务 | B21 |
| 15 | list_tasks | R 查看任务 | taskScope、日期、优先级、来源与状态，链接原任务 | B08、B25 |
| 16 | analyze_leads | R 分析客资 | 询盘队列、有效、批发、未发报价、高意向、可对比期间和分组下钻 | B10、B11 |
| 17 | analyze_ads | R 广告效果 | 仅管理员，adsAnalytics 读取现有账户同步结果，保留原币、未归因、缺失花费及不可计算状态 | B08、B12 |
| 18 | analyze_sales_funnel | R 销售漏斗 | 询盘、有效、曾回复、曾发报价、曾成交和现阶段分列，指标点选下钻 | B10、B11 |
| 19 | analyze_outreach | R 话术效果 | 原触达分析按账号受限，T 与 R 分开，显示 24 小时观察分母及未满窗口数 | B11 |
| 20 | search_products | R 查产品 | 原产品列表和详情、规格、包装、起订量、可用销售价，投影剔除成本 | B08、B09 |
| 21 | get_order_status | R 订单进度 | orderList / orderDetail，当前节点、付款状态和交期，禁止财务改写 | B08 |
| 22 | add_work_log | P 工作日志 | 本人日志及修改历史，按日期、文字检索，内部工作不计首联 | B20、B22 |
| 23 | generate_daily_report | D 日报草稿 | 按本人日志、任务、跟进、实际已发报价生成文稿，管理员今日复盘草稿另设 P 类入口 | B22、B27、B30 |
| 24 | generate_weekly_report | D 周报草稿 | 公司时区和周次，完成、待办、问题与计划，编辑、版本及导出 | B22、B27 |

## 交付模块

| 模块 | 已提供 | 实现与测试 |
| --- | --- | --- |
| 模型中心 | 12 个原场景、4 个助手场景、受管发布、暂停、原币预算、预占、结算、核对及调用历史 | services/ai，tests/ai-management.test.ts |
| 全局界面 | 互斥随手贴、三种窗口、消息来源、范围选择、会话恢复、状态轮询、停止及受理去重 | components/assistant/assistant-host.tsx，scripts/assistant-shell-browser.mjs |
| 查询与编排 | 结构化计划、显式表单、离线可用的本地规则、来源快照、异议与证据、页面引用、指标下钻 | services/assistant 下的 planner、conversation、queries、snapshot 服务，tests/assistant-chain.test.ts、tests/assistant-measures.test.ts |
| 操作中心 | 修改、批量提案、修订、确认、取消、冲突处理、补联动、中断恢复、逆向预览 | services/assistant 下的 actions、actions-plan、action-execution 服务，tests/assistant-actions.test.ts |
| 创作画布 | 思维导图、流程图、分析表、八种图形、甘特计划、文稿、演示文稿、私有作品库、固定图表 | lib/assistant-canvas.ts，components/assistant/canvas，tests/assistant-canvas.test.ts |
| 导出 | PNG、SVG、PDF、导图 JSON、Markdown、DOCX、PPTX、XLSX、CSV、HTML。依据作品类型限制选项，分支导出仅用于导图 | services/assistant/office-service.ts、exports-service.ts，tests/assistant-canvas.test.ts |

## 操作与验证边界

- 五类 AI 画布局部建议限定选中分支，分别是扩写、改字、重排、复制已有授权关联、删除未锁定直接叶子。须经用户看差异、选择并应用。图表事实来自业务数据，编辑正文不改基础业务值。
- 自由问答不会通用执行脚本、SQL 或自定义工具。复杂问题可拆为多轮。日期和范围不明确时须选择，超出 100 人分批确认。本地规则只覆盖明确指令，完整工具表单不依赖大模型。
- 取数、预览、确认、文件生成和下载使用真实本机 CRM 服务；外部模型测试使用固定合成回包和异常，未验证真实响应质量、厂商可用性或账单。移动端用 Chrome 触控仿真。原生 Office/WPS 逐页呈现、实体手机、生产平台原生扩展、极端并发和生产运行未验证。
- [使用与部署](AI_ASSISTANT_V1_3.md) 包含进入路径、配置、恢复和回滚。分项测试命令、证据索引及验收结果见随附的交付目录。
