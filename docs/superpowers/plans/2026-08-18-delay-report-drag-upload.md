# Delay Report Drag Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 Delay Report 导入抽屉支持拖入单个 `.xlsx` 文件，并复用项目统一上传组件。

**Architecture:** `FileUploadBox` 作为文件交互与格式校验边界，`DelayReportImportDrawer` 只接收 `File[]` 更新并派生当前单文件。原有识别和导入 API 调用保持不变。

**Tech Stack:** Vue 3 Composition API、TypeScript、Vitest、Vue Test Utils、Playwright CLI

## Global Constraints

- 只接受 `.xlsx`，且一次只保留一个文件。
- 不修改五步导入流程及后端 API 契约。
- 不新增依赖，不执行未授权的 Git commit。

---

### Task 1: 拖拽上传回归测试

**Files:**
- Test: `tms-frontend/src/pages/database-delay-report/DelayReportImportDrawer.test.ts`

**Interfaces:**
- Consumes: DOM `drop` 事件中的 `dataTransfer.files`
- Produces: 合法文件可选中、错误格式被拒绝的行为约束

- [x] **Step 1: 写入失败测试**

  构造带 `dataTransfer.files` 的 `drop` 事件，将 `delay-report.xlsx` 拖入 `.file-upload-box`，断言页面显示文件名且“上传并识别”按钮启用；再以 `delay-report.xls` 验证错误提示和禁用状态。

- [x] **Step 2: 运行测试确认失败**

  Run: `npm --prefix tms-frontend run test -- src/pages/database-delay-report/DelayReportImportDrawer.test.ts`

  Expected: FAIL，因为旧页面不存在 `.file-upload-box` 且没有 `drop` 处理。

### Task 2: 复用共享上传组件

**Files:**
- Modify: `tms-frontend/src/pages/database-delay-report/DelayReportImportDrawer.vue`
- Modify: `tms-frontend/src/pages/database-delay-report/delay-report.scss`

**Interfaces:**
- Consumes: `FileUploadBox` 的 `files: File[]` 与 `update:files(files: File[])`
- Produces: `selectedFile: ComputedRef<File | null>` 供现有识别请求和按钮状态使用

- [x] **Step 1: 最小实现**

  使用 `selectedFiles = ref<File[]>([])` 保存选择结果，以 `computed(() => selectedFiles.value[0] ?? null)` 派生当前文件。`applySelectedFiles(files)` 更新文件数组，并清空 `inspection`、`preview` 和 `message`。

- [x] **Step 2: 替换模板**

  使用 `FileUploadBox`，配置 `:multiple="false"`、`accept=".xlsx"`、`accept-label="仅支持 .xlsx"`，通过 `@update:files="applySelectedFiles"` 同步状态。

- [x] **Step 3: 清理旧样式**

  删除 `.delay-import__file` 及其隐藏 input 规则；不改动抽屉其余布局。

- [x] **Step 4: 运行专项测试确认通过**

  Run: `npm --prefix tms-frontend run test -- src/pages/database-delay-report/DelayReportImportDrawer.test.ts`

  Expected: PASS。

### Task 3: 验证和交付

**Files:**
- Inspect: `tms-frontend/src/pages/database-delay-report/DelayReportImportDrawer.vue`
- Inspect: `tms-frontend/src/pages/database-delay-report/DelayReportImportDrawer.test.ts`

**Interfaces:**
- Consumes: 本地 Vite 页面与 `C:/Users/Jax_shi/Desktop/PODD交期修改/New Sheet.xlsx`
- Produces: 自动化检查结果和真实拖拽验证证据

- [x] **Step 1: 运行静态与构建检查**

  Run: `npm --prefix tms-frontend run lint`

  Run: `npm --prefix tms-frontend run typecheck`

  Run: `npm --prefix tms-frontend run build`

- [x] **Step 2: 真实页面验证**

  在 `http://127.0.0.1:5174` 打开 Delay Report 导入抽屉，将 `New Sheet.xlsx` 拖入上传区，确认显示文件名且按钮启用；再检查点击选择入口和错误格式提示可见。

- [x] **Step 3: 检查工作区差异**

  Run: `git diff --check`

  Run: `git status --short --branch`

  Expected: 无空白错误，仅包含当前功能及用户已有未提交改动。
