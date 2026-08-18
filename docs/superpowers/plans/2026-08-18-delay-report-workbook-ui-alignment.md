# Delay Report Workbook UI Alignment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 Delay Report 复用 All Styles 的工作簿操作栏、表格基础样式和分页规格，消除同类页面之间的视觉与交互漂移。

**Architecture:** 新建一个只负责标准台账操作按钮及状态的 `OcWorkbookActionToolbar.vue`，All Styles 与 Delay Report 通过插槽保留各自的前置控件、显示列和“更多”菜单。Delay Report 继续使用现有 `OcWorkbookShell`、`OcWorkbookTabs` 和业务数据模型，仅把动态表头映射到现有 spreadsheet CSS 类，并启用现有表格外观 composable。

**Tech Stack:** Vue 3、TypeScript、Element Plus、Vitest、SCSS、Playwright CLI。

## Global Constraints

- 不修改 Delay Report 后端字段、API、数据库或 Excel 导入映射流程。
- 不新增第三方依赖。
- 保持 All Styles 现有行为和按钮顺序。
- 保留 Delay Report 的加载、错误、空状态和未保存状态。
- 未经用户明确要求，不执行 `git add`、`commit`、`push`。

---

### Task 1: 标准台账操作栏

**Files:**
- Create: `tms-frontend/src/features/oc/components/OcWorkbookActionToolbar.vue`
- Modify: `tms-frontend/src/pages/database-all-styles/DatabaseAllStylesPage.vue`
- Modify: `tms-frontend/src/pages/database-all-styles/databaseAllStylesPageSource.test.ts`
- Modify: `tms-frontend/src/pages/database-delay-report/DatabaseDelayReportPage.vue`
- Modify: `tms-frontend/src/pages/database-delay-report/DatabaseDelayReportPage.test.ts`

**Interfaces:**
- Consumes: `WorkbookAppearance`、`OcWorkbookAppearancePopover` 和 Element Plus 图标。
- Produces: `OcWorkbookActionToolbar`，通过 props 接收 loading/disabled/fullscreen/appearance 状态，通过 emits 暴露保存、撤销、重做、复制、粘贴、删除、批量修改、导入、导出、更多和全屏动作，通过 `leading`、`after-appearance`、`more-menu` 插槽保留页面差异。

- [ ] **Step 1: 写失败测试**

  通过真实 Delay Report 页面集成测试断言标准按钮顺序、图标、禁用状态和表格样式入口；现有 All Styles 源码边界测试改为接受共享组件承载这些操作。

- [ ] **Step 2: 运行测试并确认 RED**

  Run: `npm --prefix tms-frontend run test -- src/pages/database-delay-report/DatabaseDelayReportPage.test.ts src/pages/database-all-styles/databaseAllStylesPageSource.test.ts`

  Expected: FAIL，因为共享组件尚不存在，页面也尚未引用它。

- [ ] **Step 3: 实现最小共享组件并迁移两个页面**

  共享组件固定使用 `size="small"` 和统一图标；All Styles 通过插槽保留 Forecast View、显示列和现有菜单；Delay Report 使用同一按钮布局并恢复表格样式能力。

- [ ] **Step 4: 运行测试并确认 GREEN**

  Run: `npm --prefix tms-frontend run test -- src/pages/database-delay-report/DatabaseDelayReportPage.test.ts src/pages/database-all-styles/databaseAllStylesPageSource.test.ts`

  Expected: PASS。

### Task 2: Delay Report 表格、筛选和分页对齐

**Files:**
- Modify: `tms-frontend/src/pages/database-delay-report/DatabaseDelayReportPage.vue`
- Modify: `tms-frontend/src/pages/database-delay-report/delay-report.scss`
- Modify: `tms-frontend/src/pages/database-delay-report/DatabaseDelayReportPage.test.ts`

**Interfaces:**
- Consumes: `database-all-styles.scss` 中既有的 `sheet-corner`、`sheet-select-all`、`row-number-heading`、`sheet-row-select`、`sheet-row-number`、`filter-search` 和分页样式。
- Produces: 与 All Styles 同构的两行表头、选择列、行号列、筛选按钮和分页 DOM。

- [ ] **Step 1: 写失败测试**

  断言 Delay Report 使用标准表头/行号类、日期范围固定 `flex-basis: 260px`、筛选按钮为 small + Search 图标、筛选区不再放“新增行”、分页使用 `total, sizes, prev, pager, next`。

- [ ] **Step 2: 运行测试并确认 RED**

  Run: `npm --prefix tms-frontend run test -- src/pages/database-delay-report/DatabaseDelayReportPage.test.ts`

  Expected: FAIL，暴露当前专用 DOM 与标准工作簿结构的差异。

- [ ] **Step 3: 复用现有结构和样式类**

  将左上角合并为 `colspan="2"`，首列字母从 A 开始；选择列和行号列使用标准类；日期范围设为 `flex: 0 0 260px`；移除筛选区“新增行”，保留“更多 > 新增行”；分页采用 All Styles 相同布局。

- [ ] **Step 4: 运行测试并确认 GREEN**

  Run: `npm --prefix tms-frontend run test -- src/pages/database-delay-report/DatabaseDelayReportPage.test.ts`

  Expected: PASS。

### Task 3: 回归和真实页面检查

**Files:**
- Verify only.

**Interfaces:**
- Consumes: 前两项实现结果和当前 Vite 服务。
- Produces: 自动化检查结果与桌面宽度下的视觉验收截图。

- [ ] **Step 1: 运行前端专项测试、lint、typecheck 和 build**

  Run: `npm --prefix tms-frontend run test -- src/pages/database-delay-report/DatabaseDelayReportPage.test.ts src/pages/database-all-styles/databaseAllStylesPageSource.test.ts`

  Run: `npm --prefix tms-frontend run lint`

  Run: `npm --prefix tms-frontend run typecheck`

  Run: `npm --prefix tms-frontend run build`

- [ ] **Step 2: Playwright 实际检查**

  在 `2230 × 1200` 视口打开 `/#/database/all-styles` 与 `/#/database/delay-report`，核对标准按钮图标、表格样式入口、筛选单行布局、表头、空态、错误提示、分页和横向滚动。

- [ ] **Step 3: 检查工作区差异**

  Run: `git diff --check`

  Run: `git status --short --branch`

  确认只包含本次功能及其 UI 对齐改动，不提交、不推送。
