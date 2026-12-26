# 自动化与浏览器验收

2026-12-26，基线 [bf9e5416](https://github.com/XieHuaLong12/muyuan-crm/commit/bf9e54160d6b179193b2a594f36e107c0b1cacd9)。本机最终验证的应用构建来自 `24ef0a9`，后续文档和验收辅助脚本另行提交。[PR #104 检查页](https://github.com/XieHuaLong12/muyuan-crm/pull/104/checks) 按最后提交显示当前结果。没有合并或生产部署。

**本地结果**　500 项测试通过，跳过 0 项。Chrome 1,640 组和 WebKit 324 组通过，体验地址另复查 80 组。32 个场景中 30 个已完成隔离验证，X20 的真机部分、X32 的真实平台与外部身份部分待验。外部动作均未据此判为成功。

[32 个场景](SCENARIOS.md) · [功能对照](COVERAGE.md) · [截图](SCREENSHOTS.md) · [备份与恢复](OPERATIONS.md) · [外部条件](EXTERNAL.md) · [机器可读的逐页结果](browser-results.json) · [跨浏览器、键盘与负载复测](RECHECK.md) · [辅助检查明细](access-results.json)

## 1　代码、数据库与构建

|检查|实际结果|边界|
|---|---|---|
|原版归档|377 / 377 通过，0 跳过|基线代码、独立依赖目录、37 次迁移的隔离库。不能据此判断正式站的实时数据。|
|V4.1 全量|`pnpm test`，500 / 500，0 失败、0 取消、0 跳过，最后一次 134.62 秒|本机 MySQL 9.2，顺序执行真实事务、请求处理和负向校验。相对基线净增 123 项。第三方使用受控响应、签名样本和本地适配器。|
|静态检查|`pnpm lint`、严格 `tsc --noEmit`、`git diff --check` 均通过|本机 Node 24.21、pnpm 11.27、Prisma 6.19、Next.js 15.5.27。|
|增量与恢复|空库部署、已有 37 次迁移升级到 44 次、幂等复跑、旧程序回读、原表摘要、外键、原币与附件校验均通过|[演练详情](OPERATIONS.md) 说明资料范围和未覆盖的生产条件。原 108 个业务模型保留，增加 27 个，不迁移至另一份客户主表。|
|无数据库生产构建|`pnpm build` 通过，42 个静态生成步骤完成。数据库指向本机 1 号不可用端口，禁用遥测和外部连接|以生成好的生产包启动本地 Web 服务，不接入正式站。|
|真实导出|`node --import tsx scripts/check-assistant-export-build.ts` 通过，生成 PNG 1804 × 524 和两页 PDF|本机 arm64 渲染。另在 Linux x64 CI 检查依赖与渲染，未发起模型调用。|
|GitHub Actions|[首次运行 51900382486](https://github.com/XieHuaLong12/muyuan-crm/actions/runs/51900382486) 的 3 个任务均通过|[MySQL 8.4](https://github.com/XieHuaLong12/muyuan-crm/actions/runs/51900382486/job/160462211834)、[MariaDB 11.8](https://github.com/XieHuaLong12/muyuan-crm/actions/runs/51900382486/job/160462212110)、[Node 22 / npm / Linux x64](https://github.com/XieHuaLong12/muyuan-crm/actions/runs/51900382486/job/160462212162)。首版提交 `d44d78e`、[第二次提交检查 51905354304](https://github.com/XieHuaLong12/muyuan-crm/actions/runs/51905354304)（`462212f`）和[第三次检查 51910666031](https://github.com/XieHuaLong12/muyuan-crm/actions/runs/51910666031)（`b5fe3d6`）各通过 3 个任务。当前分支按 [PR 检查页](https://github.com/XieHuaLong12/muyuan-crm/pull/104/checks) 和 PR 正文的提交号复核。|

[CI 工作流](../../.github/workflows/ci.yml) 在临时服务里验证新库、按多个旧迁移阶段升级、旧记录哨兵、报价库、订单迁移、测试、lint、类型、显式数据库部署、不可连接数据库时的构建及图片和 PDF 渲染。Hostinger 同款构建与真实主机上线分开记录。

## 2　浏览器覆盖与速度

Chrome 159.0.8154.113，Playwright 1.61.1，上海时区。本机启用真实服务和独立 MySQL，用管理员及销售账号浏览。触屏条件由浏览器模拟。每条记录包括视口、案例、角色、页面状态、首字节、加载时间、期间请求数和适用的纸张与日历边界。只保存案例名，不带真实客户标识、搜索词、密码或会话令牌。案例和 URL 对照见 [route-audit](../../scripts/crm41/route-audit.mjs)。

|批次|范围|通过数|首字节 P50 / P95，毫秒|页面 load P50 / P95，毫秒|
|---|---|---|---|---|
|桌面和手机|1440、390，81 个入口|324 / 324|8 / 74|61 / 256|
|桌面、平板与小屏|1280、1024、360，81 个入口|486 / 486|10 / 54|80 / 310|
|窄屏|320，81 个入口|162 / 162|7 / 15|57 / 114|
|等效 125% 缩放|1440、1280，按 1.25 调整视口及像素比，81 个入口|324 / 324|8 / 22|58 / 123|
|文字放大 20%|1440、390，20 个核心入口|80 / 80|8 / 27|72 / 203|
|触屏横向|844 × 390、740 × 360、640 × 320，20 个核心入口|120 / 120|7 / 16|55 / 127|
|响应边界|320、360、390、768、844、1024、1100、1101、1179、1180、1280、1440，6 个页面|144 / 144|7 / 17|54 / 100|
|体验地址复查|1440、390，20 个核心入口，单独计数|80 / 80|9 / 28|80 / 170|

前七行共 1,640 个组合，每个角色 820 个。首字节中位数 8 ms，P95 为 39 ms。load 中位数 63 ms，P95 为 219 ms，最长 825 ms。16 次预期不存在页面返回 404 并显示品牌错误页，其余页面响应 200。未出现非预期 HTTP 异常、页面脚本错误、重复旧壳、越权导航、页面横向溢出或被检测到的触摸重叠。角色受限页面验证的是回退路径和数据不暴露。真实接口越权另有服务端测试。登录前用 [login-audit](../../scripts/crm41/login-audit.mjs) 检查另 8 组空白页、Tab 顺序、最小 44 px 控件和滚动可达性。

结构检查额外标出 52 个需要核实的内部尺寸差异。50 个来自原宽 1000 px、缩放后显示的报价纸张。全部按变换后的四边再次核对。另 2 个是 320 px 的复盘日历使用左右留白，实际边界在 6–314 px，7 个日期按钮各为 44 px。表格、看板、页签等局部横滑仍保留。原始 DOM 宽度不能单独作为页面溢出结论。

这些批次包含不同数量的并行浏览器，完整保留了并行负载下较慢的样本。较慢的 5 次 load 分别为话术效果看板 825 和 643 ms，旧 WhatsApp 收件箱链接 697 ms，报价列表 663 ms，话术复核 655 ms。不能用表中不同批次的差值推算某种屏幕尺寸或版本的加速幅度。

### 可见内容计时

另用 [content-audit](../../scripts/crm41/content-audit.mjs) 在管理员真实登录后，从导航开始到包含该场景业务结果的页面文本出现为止，逐帧读取主内容。对会话等待原始询价句，对广告等待 20 个账户日、消耗和回报，对账本等待两种货币小计。每个页面每个视口连续三次。60 次均找到目标内容，整体中位数 92.5 ms，P95 为 412 ms，最大 524 ms。

|页面|1440 桌面，毫秒|390 触屏模拟，毫秒|最慢，毫秒|
|---|---|---|---|
|今日工作台|104、88、88|109、407、415|415|
|收件箱|524、402、402|138、381、386|524|
|WhatsApp 会话|130、422、398|107、380、93|422|
|客户列表|404、409、412|123、386、395|412|
|进线核对|385、359、364|82、375、381|385|
|客户分析|111、82、103|75、98、75|111|
|广告分析|55、57、75|52、53、56|75|
|消息与时段|60、53、79|51、53、60|79|
|社交互动|76、37、59|34、39、46|76|
|轻记账|92、36、46|52、32、41|92|

本机回环、合成小库和已启动程序的计时不包含登录过程、生产网络、真人操作、真实平台或大库延迟。load 可能先于内容渲染完成。内容标记也不能证明所有交互、图片和异步数据均已就绪。未对线上冷启动、并发容量或服务等级作承诺。

## 3　交互、负向测试与修复

|证据|覆盖与实际结果|
|---|---|
|[站内流程](../../scripts/crm41/workflow-audit.mjs)|7 组操作。公司名、客户、脱敏号码和广告搜索，键盘选择，快速新建，侧栏收折，筛选与排序保存，销售权限、手机提醒到父子楼层、返回和草稿。Chrome 实际断网后进入离线页，再联网恢复。Service Worker 缓存只有 `/offline.html`。|
|[收件箱](../../scripts/crm41/room-audit.mjs)|6 组操作和 12 组宽高。专用样本中 4 个 FB / IG 资产、2 个受测业务号并保留旧历史记录，28 个私信待办与 4 条评论分别核实。核对业务号切换、草稿刷新、选字和组合键、原文、引用、星标、备注、搜索定位、资料和小屏焦点。无外部调用时，辅助接口返回预期 409，原文可读，手写仍保留。|
|[附件](../../scripts/crm41/file-audit.mjs)|4 组操作。真实 PDF 选择、加入未发报价和资料库版本、本人读取比对字节、刷新恢复、第二账号直链拒绝、移除后重读。没有把未发件写成已发送。|
|[常用回复与号码](../../scripts/crm41/reply-audit.mjs)|4 组操作。候选话术、价格保护、保存共用版本、收藏隔离、斜杠插入、销售不可改共享、号码停用确认取消不写库。|
|[提醒](../../scripts/crm41/notification-audit.mjs)|6 组检查。新分配、旧本地格式迁移、360 × 420 短屏、断网恢复、更换负责人后提醒不可见、双标签退出及再登录。仅在专用库创建并清理本次有标记的验收记录。|
|[广告与账号](../../scripts/crm41/ad-journey-audit.mjs)|5 组操作。广告直达精确返回同客户的第二业务号，旧日期筛选不串期，Instagram 评论预览后确认询盘，从广告返回原评论，撤销并比对副作用。见[连续截图](AD-JOURNEY.md)。|
|[弹窗和记账](RECHECK.md)|Chrome、WebKit 共 12 组弹窗、744 次正反向按键，两次在专用库取消后快速重开并保存。核对单次请求、页面回显、费用与流水。|
|[双内核逐页与链接](RECHECK.md)|WebKit 另查 324 组。Chrome 324 组自动无障碍检查，人工复核颜色与链接。两种引擎点击产品和报价等 18 次。屏幕阅读器及真机尚待验收。|
|[角标和双业务号链接](RECHECK.md)|Chrome、WebKit 各使用独立库，核对共 16 次已读后的数字更新和 12 组深链、重载、快速切号、返回及脱敏历史检查。核对草稿同步和客户档案分开加载时，档案链接可见、唯一且指向正确客户。|
|[业务号与较大样本](RECHECK.md)|核验旧业务号撤权后的消息、未读和提醒可见性。专用负载库增加 43,200 条历史消息，按角色和日期复测开销，生产吞吐量待验证。|
|[销售单据](sales-journey.md)|6 步从广告到聊天，选择产品、数量和条款，保存 50 件、CNY 45,000 的草稿并回看广告。报价未计入已发，未增加客户出站消息、订单或反馈。单据号与页面为该次销售模块样本。|
|[分析与记账](metrics.md)|模块阶段另做 280 个组合、桌面 15 项、触屏 8 项以及 13 个费用相关视图检查。核对费用持久化、预算、冲销、凭证、归因模型、样本成熟度、社交分母和时段。与全站批次有重叠，不累加为独立页面数。|
|[销售与跟进](sales.md) · [社交事件](social.md) · [WhatsApp 编辑与撤回](wa-events.md)|记录分模块操作和边界。签名、重复、乱序、过期、原生端回声、未知结果、撤权、跨客户及重复提交在隔离环境检验。未向平台真实写入。|

### 已查出并回归的情况

- 统一应用框架、角色主入口和旧链接。处理平板侧栏占宽、844 横屏裁切、窄屏资料、父评论长文本、报价纸张、大字广告行、下方操作与键盘冲突。
- 修复快速重开搜索时旧响应覆盖、旧提醒权限变化、跨标签登出、多份草稿错位、未发文件直链越权、撤回内容残留及旧号码失效后历史数据可见性。
- 增加同一客户跨账户同一广告编号用例。账户别名、原币、锁定订单、来源冲突和先过滤再取 50 笔都做反例。保留旧版 Meta 对账的别名兼容。广告直达和社交事件按原接收身份反查。详见[账户隔离测试](../../tests/v41-order-accounts.test.ts)。
- 在 120% 文字条件下，旧报价预览改变字体后的首帧一度超出约 91 px，稳定后有边框误差。改为绘制前同步计算缩放和边框高度，测试在布局后测量四边并把允许超出量收紧为零。重跑 144 个边界组合与 80 个大字组合，全部通过。
- 本机测试用 MySQL 服务中断过。原始目录先离线留存，在副本只读恢复和导出后，改用区分大小写的独立卷重新导入并重跑。未连接正式库。早期 Chrome 驱动在已断开连接后出现清理等待，补了连接状态检查和有界等待。仍连接时按失败处理，保留全部断言，重新运行所有批次。

## 4　复验条件和顺序

1. 在单独的本地检出目录安装锁定依赖。网络策略仅允许本机回环，外部凭据与服务地址清空。先运行 `pnpm exec prisma generate`。单元和集成测试使用独立的 `.env`，连接名以 `_test` 结束。使用测试专用 `AUTH_SECRET`、`SEED_ADMIN_PASSWORD`，按 CI 初始化空测试库、基础种子、产品种子及既有回填校验。执行 `pnpm test`、`pnpm lint`、`pnpm exec tsc --noEmit` 和断库生产构建。禁止复用正在体验的数据库。
2. 浏览器验证另建专用空库和私有媒体目录，不能在生产服务器初始化。`.env.review` 指向 `mysql://…@127.0.0.1:端口/crm41_review1_test`，地址不得带查询参数或片段。使用唯一的本地凭据、`CRM_ISOLATED=1`、`CRM_BLOCK_EXTERNAL=1`、仅用于样本标识的 `META_APP_ID=410000000012345`、关闭社交读写、`PUBLIC_APP_URL=http://127.0.0.1:3414`、`MEDIA_STORAGE_DIR` 指向当前检出目录 `.cache` 内的独立绝对路径。需要模型面板时打开界面开关，供应商密钥保持空白。浏览器的默认销售和管理员使用专用种子测试密码。
3. 下列终端示例仅对上述空测试库执行。先检查环境变量没有覆盖到其他地址，终端工作目录不得带正式 `.env`。样本通过真实业务代码写入，重复初始化会拒绝覆盖。样本价格、广告花费和来信均为隔离输入。实际测试的固定日期区间为 2026 年 12 月 1–20 日，其他日期复跑应查看筛选范围与滚动窗口。普通启动和生产迁移不会执行这些脚本。

```sh
node --env-file=.env.review --import ./scripts/test-database-guard.mjs node_modules/prisma/build/index.js migrate deploy
node --env-file=.env.review --import ./scripts/test-database-guard.mjs node_modules/tsx/dist/cli.mjs prisma/seed.ts
node --env-file=.env.review --import ./scripts/test-database-guard.mjs node_modules/tsx/dist/cli.mjs prisma/seed-product-os.ts
node --env-file=.env.review --import ./scripts/test-database-guard.mjs node_modules/tsx/dist/cli.mjs scripts/crm41/review-fixtures.ts
node --env-file=.env.review --import ./scripts/crm41/review-network.mjs node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3414
```

4. 在独立工具目录安装与运行环境相符的 Playwright，`PLAYWRIGHT_MODULE` 指向该目录的 `node_modules/playwright`，`BROWSER_BIN` 为 Chrome 可执行文件。第二个终端使用同一份测试环境执行下表。场景检查会实际操作浏览器和数据库，另建副本运行修改类脚本。`QAPORT` 与本机启动端口一致，结果位于 `.cache/crm41-audit/批次名`。按宽度或定位条件复跑时使用不同的 `QAREPORT`。

```sh
export QAPORT=3414
QAREPORT=desk WIDTHS=1440,390 node --env-file=.env.review scripts/crm41/route-audit.mjs
QAREPORT=wide WIDTHS=1280,1024,360 SNAP=core node --env-file=.env.review scripts/crm41/route-audit.mjs
QAREPORT=compact WIDTHS=320 SNAP=core node --env-file=.env.review scripts/crm41/route-audit.mjs
QAREPORT=zoom WIDTHS=1440,1280 UI_SCALE=1.25 SNAP=core node --env-file=.env.review scripts/crm41/route-audit.mjs
QAREPORT=font WIDTHS=1440,390 TEXT_SCALE=1.2 ONLY=core node --env-file=.env.review scripts/crm41/route-audit.mjs
QAREPORT=landscape WIDTHS=844,740,640 LANDSCAPE=1 ONLY=core node --env-file=.env.review scripts/crm41/route-audit.mjs
QAREPORT=boundary WIDTHS=320,360,390,768,844,1024,1100,1101,1179,1180,1280,1440 ONLY=quote,quote-new,review-history,today,inbox,room node --env-file=.env.review scripts/crm41/route-audit.mjs
QAREPORT=login node --env-file=.env.review scripts/crm41/login-audit.mjs
QAREPORT=content node --env-file=.env.review scripts/crm41/content-audit.mjs
```

5. 修改类脚本在另一个从空库初始化的副本上依次运行 `room-audit.mjs`、`file-audit.mjs`、`workflow-audit.mjs`、`notification-audit.mjs`、`reply-audit.mjs`。使用相同调用方式，不同批次名。账号核对与撤销使用第三个专用库，名称为 `crm41_journey1_test` 或相同前缀加其他数字。在基础样本后通过 tsx 执行 [journey-fixture.ts](../../scripts/crm41/journey-fixture.ts)，然后启动该副本并运行 `ad-journey-audit.mjs`。每组完成后释放测试进程，用户体验版单独运行。
6. 仅在有授权的测试域复核第三方和真机。使用[逐动作表](external-checklist.csv)，区分应用管理员、外部身份、真实设备、沙箱、生产环境。任何有成本或对外可见的动作均要求事先明确授权。
