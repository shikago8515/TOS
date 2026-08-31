# TC INV 自动化模块

前端入口：`tc-inv-automation`

执行器路由：

- `/run-tc-inv-file`
- `/api/run-tc-inv-file`
- `/run-tc-inv-request-file`（独立请求模式，实验入口）
- `/api/run-tc-inv-request-file`（独立请求模式，实验入口）

现有 `/run-tc-inv-file` 点击链路仍是默认入口。独立请求模式复用登录后的浏览器 Cookie 会话，通过请求完成发票筛选、详情/Build/Preview 表单提交和 Validate，并复用同一份结果 Excel 写入逻辑；在真实回归完成并明确切换前，前端不会自动调用实验入口。

项目书范围：

- `网页流程自动化（TC INV板块）`
- 业务归属：Jessica / Shipping
- SLT、VENT、XO 工厂支持自动上传出货明细表，系统自动上传运费表，同步录入货物交期、各项费用等信息。

## 当前实现阶段

前端在创建运行记录前先用同一执行路由发送 `preflightOnly=true`。只有该预检请求会按发票严格校验 `Invoice#`、PODD、至少一个受支持的费用表头以及非空金额格式；正式执行入口保留既有兼容解析，不再被新增完整性校验二次阻断，避免旧版费用表无法进入 Infor Nexus 加钱流程。

当前模块先接入第一段真实页面链路：

1. 接收前端上传的 TC INV Excel。
2. 读取 `Invoice#` 列并提取第一张有效发票号。
3. 复用 Shipping 执行器的 Infor Nexus 登录逻辑。
4. 登录后点击 `#navmenu__inprogressinvoices` 进入 Invoices。
5. 在 `InProgressInvoicePageManagerinvoiceFilterInvoice` 输入框填入 Excel 的 `Invoice#`。
6. 点击 `Apply`。
7. 点击结果列表中的 `InvoicePageResolver` 发票链接，打开 Invoice 详情页。
8. 输出 JSON / Excel 执行摘要和截图。

后续的出货明细上传、运费表上传、交期和费用录入继续在本模块内扩展，不再写入顶层 `server.mjs`。

## 结果 Excel

- 结果文件只保留一个 `结果` 工作表。
- 列固定为 `发票号`、`是否点击validate`、`是否变成approve`、`Validate报错类型`、`Validate报错信息`。
- Validate 和 Approve 状态均来自逐票执行时的真实网页元素，不根据流程成功状态推断。
- Validate 后读取客户网站 `table.reviewtablebordercolor` 中的 `VALIDATION ERRORS ON THIS DOCUMENT.` 完整错误行，并同时保留页面警告。
- 仅日期、PO、LineNumber 等变量不同的重复报错会合并为一条描述，并标注“同类 N 行”；真正不同的报错描述保留为独立内容。
- 报错信息按归一后的描述模板动态分配背景色：同一描述模板保持同色，不同描述模板使用不同颜色；页面错误、警告和运行错误仍会写入同一结果文件。
- PDF 按原链路下载完成后再只读检查 Approve；未出现 Approve 仍照常下载并在表中写红色 `×`。
- 状态为真时写绿色 `√`，状态为假或读取异常时写红色 `×`。

## Build 与 Preview 容错

- Excel 费用列兼容 `ZADD Amount (USD)` 等带金额后缀的表头，并把历史模板中的 `OTHER` 一并计入 ZADD；重复候选列优先读取非空值。
- Build 页只按可见控件解析真实 Adjustment 行号；优先复用已是目标 Reason 的行，只使用空白行，不覆盖已有的其他 Reason。
- `Adjustment Reason` 为页内弹窗时优先直接选择原因代码；只有未出现页内选项时才等待独立浏览器弹窗。
- Preview PDF 遇到 HTTP 429、5xx 或暂未生成有效 PDF 时会做最多 3 次短重试，最终仍失败才记录该 Invoice 失败。
- 批次中只要存在失败 Invoice，页面和运行历史会标记为“部分成功”，并保留失败前已经写入的 Adjustment 结果。

## 文件职责

- `index.mjs`：模块入口、路由声明、请求处理。
- `workbook.mjs`：TC INV Excel 解析，识别 `Invoice#`、工厂和原始行。
- `workflow.mjs`：Infor Nexus 登录、Invoices 查询、发票详情页打开。
- `artifacts.mjs`：写入执行结果 JSON / Excel。
- `errors.mjs`：TC INV 业务错误说明。
