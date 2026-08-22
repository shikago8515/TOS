# 近期功能变更规则与说明文档同步设计

**日期：** 2026-08-19
**状态：** 已确认，已实施

## 1. 目标

根据 2026-08-17 至 2026-08-18 已合入 `main` 的近期功能变更，修正当前活跃规则和说明文档中的漂移，重点覆盖：

- 受监督的本地 TOS Agent 工作台及回答展示优化。
- Delay Report 数据台账、动态 Excel 映射、拖放导入和工作簿界面对齐。
- Jane 成品表生成与成品表合并共用的逐行逐列核对能力。

文档内容必须以当前源码、测试和 `package.json` scripts 为准，不把历史设计稿改写成当前说明。

## 2. 已确认的漂移

1. `tms-frontend/README.md` 仍描述已删除的 `Jessca Agent` 页面、`/api/agent/jessca/*` 接口和旧测试文件；当前 canonical 入口已经是 `/#/agent`，旧 `/#/jessca/agent` 仅保留重定向。
2. `AGENTS.md` 尚未建立 TOS Agent 的本地运行、安全门禁、工具白名单和专项验证边界。
3. Jane 的 `modules/jane_workbook_compare_module.py` 已同时接入成品表生成与合并，但活跃规则和后端模块说明尚未记录该共享能力及两个核对 Sheet。
4. `docs/development-hybrid-backend.md` 尚未明确 `/api/agent/*` 属于本地执行接口。
5. Delay Report 的核心说明已存在，但拖放上传、共享工作簿 UI 边界和前端专项测试仍可进一步明确。

## 3. 权威事实来源

- 模块与路由：`tms-frontend/src/domain/moduleCatalog.ts`、`tms-frontend/src/app/routeCatalog.ts`、`tms-frontend/src/app/router.ts`。
- TOS Agent 前端：`tms-frontend/src/pages/tos-agent/`。
- TOS Agent 后端：`tms-backend/api/tos_agent_api.py`、`tms-backend/modules/tos_agent/`。
- Delay Report：`tms-frontend/src/pages/database-delay-report/`、`tms-backend/api/delay_report_api.py`、`tms-backend/modules/delay_report_module.py`、`tms-backend/utils/delay_report_store.py`。
- Jane 核对：`tms-backend/modules/jane_workbook_compare_module.py`、`tms-backend/modules/jane_module.py`、`tms-backend/modules/jane_finished_goods_merge_module.py` 及对应测试。
- Hybrid 分流：`tms-frontend/src/shared/api/backendClient.ts` 及其测试。
- 工程命令：根目录和前端 `package.json`。

## 4. 文档改动设计

### 4.1 `AGENTS.md`

新增 TOS Agent 模块边界，明确：

- canonical 前端入口为 `/#/agent`，API prefix 为 `/api/agent/*`，旧 `/#/jessca/agent` 只保留兼容重定向。
- 前端源码位于 `tms-frontend/src/pages/tos-agent/`，后端位于 `tms-backend/api/tos_agent_api.py` 与 `tms-backend/modules/tos_agent/`。
- 功能默认关闭，只允许通过本机私有环境启用；模型地址、模型名、场景清单、附件路径和评估报告不得进入仓库。
- 工具注册表保持封闭白名单；四个只读工具不得产生业务副作用，当前唯一执行工具 `execute_jessca_invoice_check` 必须经过冻结计划和一次性人工确认。
- 附件只接受 `.xls`、`.xlsx`、`.xlsm`、`.pdf`；沿用源码的最多 20 个、单文件 20 MiB、单次 100 MiB 边界，文件名和结果路径继续执行安全校验。
- 修改 Agent API、状态机、工具定义、确认门禁、附件、事件流或回答展示时，运行前后端对应专项测试。

扩充 Jane 模块边界，明确：

- `jane_workbook_compare_module.py` 是成品表生成与成品表合并的共享核对模块。
- 两种流程都覆盖写入唯一一份 `PO_Text_Compare` 与 `Details_Compare`。
- 明细唯一键为规范化后的 `PO Number + PO Line Item #`；异常状态包括双向缺失、字段差异和重复键。
- 核对异常只进入结果诊断，不阻断主业务文件生成；旧核对 Sheet 不得被再次合并识别为款号 Sheet。
- 必须运行 Jane 共享核对、生成、合并和合并 API 专项测试。

细化 Delay Report 边界，将“对应前端 Vitest”改为包含页面、导入抽屉、API model 和业务 model 的可执行命令，并记录拖放上传继续复用共享上传组件。

### 4.2 `README.md`

在当前工程事实或开发规则摘要中加入简洁入口说明：

- TOS Agent 是 `/#/agent` 下默认关闭的本地 validation 功能，旧 Jessca Agent 路径只是兼容重定向。
- Delay Report 是独立 MySQL 台账，不与 OC 主数据共表。
- Jane 两个成品表流程统一在结果工作簿中生成核对 Sheet。

根 README 只提供定位和边界，不复制子项目 README 的完整 API、字段和测试细节。

### 4.3 `tms-frontend/README.md`

- 把 `/agent` 加入当前 canonical 工具入口。
- 删除已失效的 `Jessca Agent 本地试点` 说明，改为 `TOS Agent 本地验证工作台`。
- 说明当前页面具备持续会话、历史切换、会话区拖放附件、SSE 状态更新、冻结计划确认、结果下载和安全化回答展示。
- 明确现阶段只有 Jessca 发票核对可执行；页面不绕过后端确认门禁，也不保存确认 token。
- 给出当前 `src/pages/tos-agent/` 专项测试命令，并保留 `/jessca` 作为确定性人工流程回退入口。
- 补充 Delay Report 导入抽屉复用 `FileUploadBox` 的点击和拖放能力，以及与 All Styles 共用工作簿交互语言的边界。

### 4.4 `tms-backend/README.md`

- 在模块表中把 `modules/jane_workbook_compare_module.py` 同时列入 Jane 与 Jane Finished Goods Merge。
- 在 API 兼容说明中补充两个 Jane 流程不改变现有上传字段、下载 URL 和响应结构，只在结果工作簿中新增或覆盖核对 Sheet。
- 新增 Jane 成品表共享核对说明，记录来源范围、唯一键、状态、标色诊断、异常不阻断和必跑测试。
- 校准 TOS Agent 说明，使其与当前 `/api/agent/*`、会话列表、SSE、确认挑战、结果下载、默认关闭和本地评估器保持一致。

### 4.5 `docs/development-hybrid-backend.md`

- 将 `/api/agent/*` 明确列入本地后端接口。
- 说明 Hybrid 模式下 Agent 的 JSON、上传、SSE 和结果下载都使用同一本地后端目标；服务器共享数据后端不承接本地 Agent 会话或模型调用。
- 提醒启用 Agent 前应配置本机私有环境并重启本地后端。

## 5. 明确不做

- 不修改生产源码、测试源码、依赖、工程脚本或 API 契约。
- 不修改 `docs/superpowers/plans/`、既有历史 `docs/superpowers/specs/`、恢复、parity 或历史审计文档。
- 不修改 `releaseNotes.json`、`releaseManifest.json`、`releaseHistory.json`、`app-version.json` 或后端版本 seed。
- 不修改 Electron、自动化 registry、打包、发布或服务器部署配置。
- 不执行 `git add`、`git commit`、`git push` 或发布操作，除非用户另行明确授权。

## 6. 验证设计

文档修改完成后运行：

```powershell
npm run check:changed:dry-run
npm run check:changed
git diff --check
```

另外执行定向一致性搜索，确认：

- 活跃说明中不再把 `/jessca/agent`、`/api/agent/jessca/*` 或 `src/pages/jessca-agent/` 描述为当前入口。
- TOS Agent、Delay Report 和 Jane 核对的路径、模块名、测试文件名与源码一致。
- 历史设计和计划文件保持不变。

docs-only 变更预期由 `check:changed` 规划为 whitespace 检查；如果规划器建议了更高等级检查，按实际输出执行并报告。

## 7. 验收标准

1. 五份活跃文档中的入口、模块和测试命令与当前源码一致。
2. TOS Agent 的本地运行、安全、确认门禁和 Hybrid 分流边界清楚且可执行。
3. Delay Report 的拖放上传、共享 UI 和前后端验证边界完整。
4. Jane 两个流程的共享核对规则、输出 Sheet 和非阻断行为得到明确记录。
5. 旧 Jessca Agent 当前入口说明被清理，但兼容重定向和历史设计记录得到保留。
6. 文档检查和 whitespace 检查通过，无版本或发布文件被改动。
