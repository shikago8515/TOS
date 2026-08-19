# 近期功能变更文档同步 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 TOS Agent、Delay Report 和 Jane 成品表核对的当前源码事实同步到项目活跃规则及说明文档，清理已失效的 Jessca Agent 当前入口说明。

**Architecture:** 以模块目录、路由目录、后端 API/模块、Hybrid 分流实现和现有测试为唯一事实源，按“项目级硬规则 → 根说明入口 → 前后端模块说明 → Hybrid 运行说明”分层更新。历史设计、恢复和审计文档保持原状，避免把历史语境改写成当前事实。

**Tech Stack:** Markdown、PowerShell、Git whitespace checks、仓库 `check:changed` 文档检查规划器

## Global Constraints

- 全程只修改 `AGENTS.md`、`README.md`、`tms-frontend/README.md`、`tms-backend/README.md`、`docs/development-hybrid-backend.md` 以及本次新增的设计/计划文档。
- 不修改生产源码、测试源码、依赖、版本、发布、Electron 或服务器部署配置。
- 不修改既有 `docs/superpowers/plans/`、历史 `docs/superpowers/specs/`、恢复、parity 或历史审计文档。
- 不写入模型地址、账号、凭据、私有场景路径、业务附件路径或评估报告路径。
- 未经用户另行明确授权，不执行 `git add`、`git commit`、`git push` 或发布操作。
- 文档中的命令、路径、API 名称和测试文件名必须能在当前仓库中找到。

---

### Task 1: 建立项目级模块规则

**Files:**
- Modify: `AGENTS.md`

**Interfaces:**
- Consumes: `tms-frontend/src/domain/moduleCatalog.ts` 的 `/agent` 与兼容重定向；`tms-backend/api/tos_agent_api.py` 的 `/api/agent/*`；`modules/tos_agent/tool_registry.py` 的封闭工具白名单；`modules/tos_agent/service.py` 的附件边界；Jane 和 Delay Report 当前测试文件。
- Produces: 后续开发者必须遵守的 TOS Agent、Jane 共享核对和 Delay Report 可执行边界。

- [ ] **Step 1: 新增 TOS Agent 模块边界**

在前端规则之后加入 `## TOS Agent 模块边界`，写明以下不可变事实：

```text
canonical 前端入口：/#/agent
兼容重定向：/#/jessca/agent -> /#/agent
API prefix：/api/agent/*
前端目录：tms-frontend/src/pages/tos-agent/
后端入口：tms-backend/api/tos_agent_api.py
后端模块：tms-backend/modules/tos_agent/
功能状态：validation，默认关闭，只允许本机私有环境启用
只读工具：classify_business_files、inspect_excel_structure、inspect_pdf_document_type、preview_jessca_requirements
执行工具：execute_jessca_invoice_check，必须经过冻结计划和一次性人工确认
附件类型：.xls、.xlsx、.xlsm、.pdf
附件边界：最多 20 个、单文件 20 MiB、单次 100 MiB
```

同时规定模型配置、场景清单、业务路径和评估报告不得进入仓库；修改 API、状态机、工具注册、确认门禁、附件、SSE、回答展示或 Jessca adapter 时必须运行对应专项测试。

- [ ] **Step 2: 补齐 TOS Agent 专项命令**

加入当前可执行命令：

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_store tests.test_tos_agent_config tests.test_tos_agent_ollama tests.test_tos_agent_file_intelligence tests.test_tos_agent_tool_registry tests.test_tos_agent_jessca_tool tests.test_tos_agent_orchestrator tests.test_tos_agent_service tests.test_tos_agent_api tests.test_tos_agent_evaluator tests.test_jessca_module -v
python -m compileall api/tos_agent_api.py modules/tos_agent scripts/evaluate_tos_agent.py

cd ..\tms-frontend
npm run test -- src/pages/tos-agent src/shared/api/backendClient.test.ts src/domain/moduleCatalog.test.ts src/app/router.test.ts
```

- [ ] **Step 3: 扩充 Jane 模块边界**

在现有 Jane 规则中增加 `tms-backend/modules/jane_workbook_compare_module.py`，并写明：

```text
成品表生成来源：Result Set
成品表合并来源：原成品表 + 新下单部分表
明细唯一键：规范化后的 PO Number + PO Line Item #
核对 Sheet：PO_Text_Compare、Details_Compare
异常状态：MISSING_IN_SOURCE、MISSING_IN_OUTPUT、DIFFERENT、DUPLICATE_KEY
处理语义：覆盖旧核对 Sheet；核对异常不阻断主业务结果；核对 Sheet 不参与后续款号合并
```

加入必跑命令：

```powershell
cd tms-backend
python -m unittest tests.test_jane_workbook_compare_module tests.test_jane_module tests.test_jane_finished_goods_merge_module tests.test_jane_finished_goods_merge_api -v
```

- [ ] **Step 4: 细化 Delay Report 前端边界**

在现有 Delay Report 规则中说明导入抽屉复用 `tms-frontend/src/shared/ui/FileUploadBox.vue` 的点击和拖放能力，并把“对应前端 Vitest”替换为：

```powershell
cd tms-frontend
npm run test -- src/pages/database-delay-report/DatabaseDelayReportPage.test.ts src/pages/database-delay-report/DelayReportImportDrawer.test.ts src/pages/database-delay-report/delayReportApi.test.ts src/pages/database-delay-report/delayReportModel.test.ts
```

- [ ] **Step 5: 验证项目级规则内部一致性**

运行：

```powershell
Select-String -Path AGENTS.md -Pattern 'TOS Agent 模块边界','execute_jessca_invoice_check','PO_Text_Compare','Details_Compare','DelayReportImportDrawer.test.ts'
git diff --check -- AGENTS.md
```

预期：五个模式均有命中，`git diff --check` 无输出且退出码为 0。

---

### Task 2: 同步根说明和前后端 README

**Files:**
- Modify: `README.md`
- Modify: `tms-frontend/README.md`
- Modify: `tms-backend/README.md`

**Interfaces:**
- Consumes: Task 1 已确定的模块边界和测试命令。
- Produces: 面向开发者的入口定位、前端使用说明和后端模块/API 说明；Task 3 的 Hybrid 说明引用这些边界但不复制实现细节。

- [ ] **Step 1: 更新根 README 的当前工程事实**

在 `README.md` 保持高层说明，只增加三项：

```text
TOS Agent：/#/agent，本地 validation，默认关闭；旧 /#/jessca/agent 只重定向。
Delay Report：/#/database/delay-report，使用独立 MySQL 台账，不与 OC 主数据共表。
Jane：成品表生成与成品表合并结果统一包含 PO_Text_Compare 和 Details_Compare。
```

在“开发规则摘要”中补充 TOS Agent 的模型/场景配置不得入库，以及 Jane 核对异常不阻断结果生成的定位入口；不复制完整测试命令。

- [ ] **Step 2: 替换前端 README 的旧 Jessca Agent 说明**

在 canonical 工具入口中加入 `/agent`。将 `## Jessca Agent 本地试点` 整节替换为 `## TOS Agent 本地验证工作台`，准确描述：

```text
页面与模型目录：src/pages/tos-agent/
canonical 路由：/#/agent
兼容路由：/#/jessca/agent
API：本地 /api/agent/*
UI：持续会话、历史切换、会话区拖放、SSE、冻结计划、人工确认、结果下载、安全化回答展示
当前执行能力：Jessca 发票核对
人工回退：/#/jessca
```

删除以下已失效的当前事实：

```text
src/pages/jessca-agent/
jesscaAgentApi.ts
/api/agent/jessca/*
刷新后不能恢复会话
```

加入当前前端专项命令：

```powershell
npm run test -- src/pages/tos-agent src/shared/api/backendClient.test.ts src/domain/moduleCatalog.test.ts src/app/router.test.ts
```

- [ ] **Step 3: 完善前端 Delay Report 说明**

在现有 Delay Report 段落补充：导入抽屉使用共享 `FileUploadBox`，点击选择和拖放走同一文件校验；页面复用 All Styles 的工作簿工具栏、表格、筛选和分页语言，不另建平行 UI。

- [ ] **Step 4: 更新后端模块表和 TOS Agent 说明**

将后端模块表的 Jane 两行改为：

```text
Jane：modules/jane_module.py、modules/jane_workbook_compare_module.py
Jane Finished Goods Merge：modules/jane_finished_goods_merge_module.py、modules/jane_workbook_compare_module.py
```

保留 TOS Agent 默认关闭和私有配置边界，并补充会话创建/列表/详情、消息提交、SSE、确认 challenge、确认执行、取消和 artifact 下载均使用 `/api/agent/*`。明确只有确认后的执行路径可以调用 Jessca adapter，模型不能直接触发副作用工具。

- [ ] **Step 5: 新增 Jane 共享核对后端说明**

新增 `## Jane 成品表共享核对`，包含：

```text
适用流程：成品表生成、成品表合并
输出：PO_Text_Compare、Details_Compare
唯一键：PO Number + PO Line Item #
状态：OK、DIFFERENT、MISSING_IN_SOURCE、MISSING_IN_OUTPUT、DUPLICATE_KEY
展示：只标记差异值或关键结构异常，不整行着色
兼容：上传字段、API 响应和下载 URL 不变；异常不阻断结果；旧核对 Sheet 会被覆盖并从款号 Sheet 识别中排除
验证：python -m unittest tests.test_jane_workbook_compare_module tests.test_jane_module tests.test_jane_finished_goods_merge_module tests.test_jane_finished_goods_merge_api -v
```

- [ ] **Step 6: 验证三份 README**

运行：

```powershell
Select-String -Path README.md,tms-frontend/README.md,tms-backend/README.md -Pattern '/#/agent','PO_Text_Compare','Details_Compare','jane_workbook_compare_module.py'
Select-String -Path tms-frontend/README.md -Pattern 'src/pages/jessca-agent/','/api/agent/jessca/'
git diff --check -- README.md tms-frontend/README.md tms-backend/README.md
```

预期：第一条命令命中新事实；第二条命令无输出；`git diff --check` 无输出且退出码为 0。

---

### Task 3: 明确 Hybrid 本地 Agent 分流

**Files:**
- Modify: `docs/development-hybrid-backend.md`

**Interfaces:**
- Consumes: `tms-frontend/src/shared/api/backendClient.ts` 的 Hybrid 默认分流和 TOS Agent 前端显式 `local` target。
- Produces: 开发者启动 TOS Agent 时可直接判断应连接本机还是共享服务器后端。

- [ ] **Step 1: 将 Agent API 加入本地后端清单**

在“本地后端”下增加：

```text
TOS Agent 的 /api/agent/* 会话、消息、附件上传、SSE、确认、取消和结果下载接口
```

- [ ] **Step 2: 说明同一目标和启用方式**

补充说明：Hybrid 模式下 TOS Agent 的 JSON 请求、multipart 上传、SSE 和 artifact 下载都显式使用同一本地后端目标，不会把同一会话拆分到共享服务器。启用前在本机私有环境配置 Agent，执行：

```powershell
$env:TOS_AGENT_ENABLED='true'
npm run dev:backend:restart
npm run dev:frontend
```

不得在文档中写入真实 `TOS_AGENT_BASE_URL`、模型账号、凭据或私有场景路径。

- [ ] **Step 3: 验证 Hybrid 说明**

运行：

```powershell
Select-String -Path docs/development-hybrid-backend.md -Pattern '/api/agent/','SSE','TOS_AGENT_ENABLED'
git diff --check -- docs/development-hybrid-backend.md
```

预期：三个模式均有命中，`git diff --check` 无输出且退出码为 0。

---

### Task 4: 全局一致性和 docs-only 验证

**Files:**
- Verify: `AGENTS.md`
- Verify: `README.md`
- Verify: `tms-frontend/README.md`
- Verify: `tms-backend/README.md`
- Verify: `docs/development-hybrid-backend.md`
- Verify: `docs/superpowers/specs/2026-08-19-recent-changes-documentation-sync-design.md`
- Verify: `docs/superpowers/plans/2026-08-19-recent-changes-documentation-sync.md`

**Interfaces:**
- Consumes: Tasks 1-3 的全部文档改动。
- Produces: 可交付的 docs-only 工作区和验证证据。

- [ ] **Step 1: 确认只修改授权范围**

运行：

```powershell
git status --short
git diff --name-only
```

预期：只出现 Global Constraints 列出的七个文档文件；不得出现源码、测试、版本或发布文件。

- [ ] **Step 2: 搜索失效当前入口说明**

只检查活跃说明文件，不扫描历史 plans/specs：

```powershell
Select-String -Path AGENTS.md,README.md,tms-frontend/README.md,tms-backend/README.md,docs/development-hybrid-backend.md -Pattern 'src/pages/jessca-agent/','/api/agent/jessca/'
```

预期：无输出。`/#/jessca/agent` 可以出现，但只能明确标记为兼容重定向。

- [ ] **Step 3: 校验文档引用的关键文件和测试存在**

运行：

```powershell
Test-Path tms-frontend/src/pages/tos-agent/TosAgentPage.vue
Test-Path tms-backend/api/tos_agent_api.py
Test-Path tms-backend/modules/jane_workbook_compare_module.py
Test-Path tms-frontend/src/pages/database-delay-report/DelayReportImportDrawer.test.ts
Test-Path tms-backend/tests/test_jane_workbook_compare_module.py
```

预期：五项均返回 `True`。

- [ ] **Step 4: 运行文档变更规划与检查**

运行：

```powershell
npm run check:changed:dry-run
npm run check:changed
git diff --check
```

预期：`check:changed:dry-run` 将本次改动识别为 docs-only whitespace 检查，`check:changed` 和 `git diff --check` 退出码均为 0。如果规划器根据当前分支基线建议额外检查，执行其实际建议并在交付中报告。

- [ ] **Step 5: 复核最终差异**

运行：

```powershell
git diff --stat
git diff -- AGENTS.md README.md tms-frontend/README.md tms-backend/README.md docs/development-hybrid-backend.md docs/superpowers/specs/2026-08-19-recent-changes-documentation-sync-design.md docs/superpowers/plans/2026-08-19-recent-changes-documentation-sync.md
```

预期：差异仅包含经确认的规则和说明更新，没有凭据、真实模型地址、内部业务路径、版本记录或无关重写。保持工作区未暂存、未提交，等待用户决定后续 Git 操作。
