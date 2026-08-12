# Code Comment Clarity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为高风险业务规则和状态机补充可维护的中文注释，且不改变运行时行为。

**Architecture:** 注释按业务计算、持久化完整性、自动化状态机、更新信任边界和前端编排分组。只在函数入口或决策分支前解释不变量与原因，不抽象、不移动代码。

**Tech Stack:** Python、FastAPI、Vue 3、Node.js、Electron、Playwright、OpenXML。

## Global Constraints

- 只添加中文函数说明和分段注释；不得改动逻辑、接口、类型、文件格式或配置。
- 不新增依赖、测试用例、日志或临时输出。
- 先运行既有专项检查建立基线；基线失败时停止并报告。
- 未获授权不得执行 `git add`、`git commit`、`git push`。

---

### Task 1: 固化已确认的注释设计

**Files:**
- Create: `docs/superpowers/specs/2026-08-12-comment-clarity-design.md`
- Create: `docs/superpowers/plans/2026-08-12-comment-clarity.md`

**Interfaces:**
- Consumes: 已确认的方案 B 和项目 `AGENTS.md`。
- Produces: 后续任务的范围、约束和验收标准。

- [x] **Step 1: 记录范围和非目标**

在设计文档中明确八个目标源文件、只改注释的约束，以及不处理历史巨型 `server.mjs` 的原因。

- [x] **Step 2: 记录验证边界**

在计划中列出后端、Electron 和前端的专项检查命令，禁止用无关全量重构替代注释改动。

### Task 2: 为高风险后端规则增加说明

**Files:**
- Modify: `tms-backend/modules/oc_available_module.py:122-411`
- Modify: `tms-backend/api/sample_automation_pdf_api.py:91-288`
- Modify: `tms-backend/modules/sophia_tina_module.py:1939-2191`
- Test: `tms-backend/tests/test_oc_available_module.py`
- Test: `tms-backend/tests/test_oc_available_api.py`
- Test: `tms-backend/tests/test_sample_automation_pdf_module.py`
- Test: `tms-backend/tests/test_sample_automation_pdf_api.py`
- Test: `tms-backend/tests/test_sophia_tina_module.py`

**Interfaces:**
- Consumes: 现有输入输出契约和 Excel/PDF 处理规则。
- Produces: 不改变返回值的可读性改进。

- [x] **Step 1: 建立基线**

Run: `cd tms-backend && python -m unittest tests.test_oc_available_module tests.test_oc_available_api tests.test_sample_automation_pdf_module tests.test_sample_automation_pdf_api tests.test_sophia_tina_module -v`

Expected: 所有既有测试通过；否则停止并报告失败测试。

- [x] **Step 2: 注释 OC 可用量计算**

为 `calculate_oc_matrix` 增加函数说明，并解释三类 style 集合、Working Number 唯一归属、手工 override、缺失产能和空值排序。

- [x] **Step 3: 注释 PDF 确认归档完整性**

在 `confirm_pdf_summary` 的重解析、源文件持久化和 checkpoint 构建区块前，说明其防错配与断点续跑作用。

- [x] **Step 4: 注释同比 XML 生成规则**

为 `_y2y_formula_sheet_xml` 解释 OpenXML 生成原因、可见表与辅助区关系、`NA()` 的图表语义。

- [x] **Step 5: 重跑基线命令**

Run: `cd tms-backend && python -m unittest tests.test_oc_available_module tests.test_oc_available_api tests.test_sample_automation_pdf_module tests.test_sample_automation_pdf_api tests.test_sophia_tina_module -v`

Expected: 与基线一致且退出码为 0。

### Task 3: 注释 Electron 自动化状态机与更新边界

**Files:**
- Modify: `tms-electron-app/automation-apps/shipping-automation-demo/modules/xo-tc-inv-automation/workflow.mjs:926-1145`
- Modify: `tms-electron-app/automation-launcher/core.js:933-1115`
- Test: `tms-electron-app/automation-apps/shipping-automation-demo/modules/xo-tc-inv-automation/artifacts.test.mjs`
- Test: `tms-electron-app/automation-apps/shipping-automation-demo/modules/xo-tc-inv-automation/workflow.test.mjs`
- Test: `tms-electron-app/scripts/automation-launcher-core.test.js`

**Interfaces:**
- Consumes: 既有 XO TC INV 处理结果和 automation module manifest。
- Produces: 对分支、恢复信息和模块安装约束的维护说明。

- [x] **Step 1: 注释单票自动化分支**

在 `processTcInvInvoiceWorkItem` 前说明 Preview、No-charge、常规费用分支和错误状态保留规则；保留既有的已在 Preview 无法补费用说明。

- [x] **Step 2: 注释模块运行时选择与同步**

在运行时选择、Helper 版本门禁、远端模块安装和运行中实例检测前，说明版本与 SHA-256 信任边界。

- [x] **Step 3: 运行 Electron 专项检查**

Run: `node --test tms-electron-app/automation-apps/shipping-automation-demo/modules/xo-tc-inv-automation/artifacts.test.mjs tms-electron-app/automation-apps/shipping-automation-demo/modules/xo-tc-inv-automation/workflow.test.mjs tms-electron-app/scripts/automation-launcher-core.test.js`

Expected: 所有测试通过且退出码为 0。

### Task 4: 注释业务编排和结果展示逻辑

**Files:**
- Modify: `tms-backend/modules/excel_smart_dispatch/service.py:77-305`
- Modify: `tms-backend/modules/jessca_module.py:2822-2964`
- Modify: `tms-frontend/src/pages/packing-list-auto-download/components/PackingListAutoDownloadWorkspace.vue:1235-1538`
- Test: `tms-backend/tests/test_excel_smart_dispatch_module.py`
- Test: `tms-backend/tests/test_jessca_module.py`

**Interfaces:**
- Consumes: 既有临时会话、归档、TC INV 工作簿和箱单批次 API。
- Produces: 不改变批次、运行记录或下载结果的说明性改动。

- [x] **Step 1: 注释 Excel 智能分发的生命周期**

为检测会话、输入备份、结果归档以及成功/失败清理策略增加分段注释，明确归档失败不阻断当前下载。

- [x] **Step 2: 注释 Jessca 结果表的分组模型**

说明 Invoice 分组、Summary/Detail 缺失补行、身份诊断和色块含义。

- [x] **Step 3: 注释箱单下载的运行编排**

说明新建、继续、重试、重启的批次来源，Run Record/Batch/Attempt 关联，以及 finally 刷新状态的目的。

- [x] **Step 4: 运行后端和前端专项检查**

Run: `cd tms-backend && python -m unittest tests.test_excel_smart_dispatch_module tests.test_jessca_module -v`

Expected: 所有测试通过且退出码为 0。

Run: `cd tms-frontend && npm run lint && npm run typecheck`

Expected: lint 和 typecheck 均以退出码 0 结束。

### Task 5: 审阅 diff 并交付

**Files:**
- Modify: 本计划中列出的文档和八个源文件。

**Interfaces:**
- Consumes: 每项专项检查输出。
- Produces: 经验证的注释改动和准确的交付摘要。

- [x] **Step 1: 检查 diff 范围**

Run: `git diff --check`

Expected: 退出码为 0，且无空白错误。

- [x] **Step 2: 审阅语义**

逐项确认新增文字均解释原因、不变量或恢复语义；确认无 API、字符串字面量、逻辑运算或配置改动。

- [x] **Step 3: 获取建议检查集**

Run: `npm run check:changed:dry-run`

Expected: 输出与当前变更相关的检查映射，不执行发布。

- [x] **Step 4: 交付**

报告修改文件、实际运行的验证命令、测试结果和未包含的历史注释债务；不执行 Git 提交或推送。
