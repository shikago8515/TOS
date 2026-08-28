# XO-Trade Card INV amount 自动化模块

前端入口：`/#/web-automation/scenarios/xo-tc-inv-automation`

执行器路由：

- `/run-xo-tc-inv-file`
- `/api/run-xo-tc-inv-file`

项目书范围：

- `网页流程自动化（TC INV板块）`
- 业务归属：Jessica / Shipping
- XO SOR 数据驱动 Infor Nexus Invoice 的交期、ZADD/ZDOC/ZEQS 费用、Preview、Validate 和 PDF 下载。

## 当前实现

前端在创建运行记录前先用同一执行路由发送 `preflightOnly=true`。执行器会按发票校验 Invoice、Submission/PODD、PO、费用类型和金额格式；正式执行入口会再次执行相同校验，未通过时不会注册 active run 或启动 Infor Nexus。费用类型和金额同时为空仍保留现有 no-charge 分支。

1. 接收前端上传的 XO TC INV Excel，优先读取 `SOR` Sheet，否则自动寻找表头。
2. 识别 Invoice、Charge Code、Amount、PODD 和 PO；按 Invoice 分别聚合 ZADD、ZDOC、ZEQS 金额。
3. 复用 Shipping 执行器的 Infor Nexus 登录逻辑，进入 Invoices 后逐票搜索并打开精确 Invoice。
4. 按 PODD 填写 Cargo handover/FCR date 并回读验证。
5. 有费用时进入 Build，按页面当前可见的 Adjustment 行打开 Reason Catalog，选择 ZADD、ZDOC 或 ZEQS，再填写并回读各自合计金额；三类费用均为空时才走 no-charge/skip-build 分支。
6. 打开 Preview 并点击 Validate；启用下载时监听 download、popup 和 response，并用 viewer/embed/fetch 作为 PDF 后备来源。
7. PDF 下载处理结束后只读检查页面是否出现 Approve。该状态只用于结果 Excel，不点击 Approve，也不参与既有流程成败判断。
8. 返回 Invoices 处理下一票；单票失败会记录失败信息并继续批次。
9. 输出 JSON、结果 Excel、Preview PDF 和必要的页面截图。

## 可靠性策略

- Invoice 默认最多使用 3 个并发工作位；Adjustment Reason Catalog 仍强制串行，避免旧式命名窗口跨工作位复用。
- Reason 回写后必须确认 `Adjustment Reason` 弹窗已经关闭；弹窗残留时停止后续点击并进入单票重试，避免操作错页。
- Preview PDF 下载成功后最长等待 12 秒读取 Approve，减少页面状态更新较慢造成的结果误判。
- 浏览器内进度浮窗只展示状态，不接收鼠标事件，不会遮挡 Infor Nexus 页面控件。

## 结果 Excel

- Sheet 固定为 `结果`，冻结首行并按全部目标 Invoice 输出。
- 列固定为 `发票号`、`是否点击validate`、`是否变成approve`。
- 两个状态列使用 `√/×`，成功填充绿色，失败或未出现填充红色。
- Approve 读取异常按“未出现”记录，避免影响既有自动化链路。

## 文件职责

- `index.mjs`：模块入口、路由声明、请求解析和执行器依赖装配。
- `workbook.mjs`：SOR/表头发现、Invoice/PODD/PO/ZADD/ZDOC/ZEQS 解析和按 Invoice 聚合。
- `workflow.mjs`：Infor Nexus 登录、逐票查询、交期与费用录入、Preview/Validate、PDF 下载和 Approve 状态读取。
- `artifacts.mjs`：写入执行结果 JSON、三列结果 Excel、状态样式和失败行统计。
- `errors.mjs`：XO TC INV 业务错误说明。

后续业务扩展继续保留在本模块内，不写入顶层 `server.mjs`。
