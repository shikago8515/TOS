# Sample Automation

样品自动化是 VENT Infor Nexus 自动化的独立物理副本。业务流程保持一致：登录 Infor Nexus，进入 `Print-Scan-Ship / Shipment Scan`，执行 `Assign Equipment ID`，随后按设备号执行 `Create Shipment` 并下载 Preview PDF。

输入支持两种模式：

- Excel 直接上传：兼容原样品模板。
- Shipping Order PDF 批量识别：先在独立 Python 后端提取 `Purchase Order` 与 `No. of Carton`，由用户在弹窗按批次补齐 `PODD DATE` 和 `inv number` 并确认；确认时将 `Purchase Order` 映射为 `PO NUMBER`、将 `No. of Carton` 映射为 `cartons`，最终按参考模板顺序生成并存档 `change equipment ID`、`PO NUMBER`、`cartons`、`PODD DATE`、`inv number` 五列 Excel。模板中的 `QTY` 等缺失字段不生成。
- PDF 确认 Excel 按 `YYYY-MM-DD-样品自动化.xlsx` 命名；同一天重复生成时依次追加 `-1`、`-2`。

开始执行前，前端先用同一执行路由发送 `preflightOnly=true`。执行器逐行校验 `change equipment ID`、`PO NUMBER`、`PODD DATE`、`inv number`，并校验已填写的 `cartons` 必须为正整数；正式执行入口会再次校验，未通过时不会注册 active run 或启动 Infor Nexus。

PDF 分批规则：每份 PDF 内，任何非空 `No. of Carton` 都开始一个新批次，空白行沿用上一批。设备号从 `1111` 开始，在全部上传 PDF 中连续递增；切换 PDF 后必须先遇到非空箱数，不能继承上一份 PDF 的批次。

## 独立边界

- 前端页面：`tms-frontend/src/pages/sample-automation/`
- 前端入口技术标识：`dispatch-automation`（保留现有数据、模板和账号兼容）
- 执行器应用：`automation-apps/dispatch-automation/`
- 样品业务目录：`modules/sample-automation/`
- 主接口：`POST /api/run-sample-automation-file`
- 兼容接口：`POST /api/run-dispatch-automation-file`
- PDF API：`/api/automation/dispatch-automation/pdf-summary/*`
- 专用 MinIO bucket：`tos-dispatch-automation`

`server.mjs` 只注入浏览器、登录、运行生命周期和页面公共能力。样品请求准备、主流程编排、结果整理和运行记录映射都留在本目录。后续样品业务微调不得修改 VENT 的 `tms-frontend/src/pages/shipping-automation/` 或 `automation-apps/shipping-automation-demo/server.mjs`。

## 文件职责

- `module-definition.mjs`：模块标识和路由。
- `request.mjs`：账号、Excel、Preview PDF 目录、PDF 汇总五列映射等输入准备。
- `checkpoint.mjs`：只向本机后端写入逐 PO 检查点和中断/最终状态。
- `workflow.mjs`：运行生命周期、逐项检查点和产物持久化编排。
- `core-workflow.mjs`：样品专属 Shipment Scan 与 Create Shipment 核心流程。
- `result.mjs`：完成记录映射。
- `index.mjs`：HTTP handler 入口。
