# OC Workbook Editing and Summary Usability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复 All Styles 与 Factory OC 的编辑缺口，并将 OC Available 汇总改为用户自选工厂、按工厂月份分组和纵向合并的可读视图。

**Architecture:** 第一阶段在现有 `useSpreadsheetRangeSelection.ts` 中增加与业务无关的键盘目标判定，字段清空规则分别留在两个 workspace，页面只编排选区、撤销栈和 DOM 事件。第二阶段复用 OC Available 现有 `details` 作为工厂月份分项、现有 `summary` 作为所选工厂按月合计，通过新的纯函数模块构造展示行与合并跨度；后端仅调整汇总 Excel 展示，不改变矩阵 API 结构或计算口径。

**Tech Stack:** Vue 3 Composition API、TypeScript 5.9、Element Plus 2.14、Vitest 3、SCSS、Playwright 浏览器验收。

## Global Constraints

- 不修改后端 API、数据库字段或 Factory 必填业务契约。
- 输入控件内的 `Delete` / `Backspace` 必须保留原生编辑行为；整行删除只能通过勾选行后点击“删除行”。
- 表格级范围清空仅响应 `Delete`，不响应 `Backspace`。
- All Styles 视图选择器宽度固定为 `148px`；窗口宽度不超过 `1600px` 时，All Styles 工具栏换到标题下方并允许横向滚动。
- Factory Code 清除值必须是 `''`，不得让 `undefined` 进入字符串行模型；清除 Factory Code 必须联动清空 Factory Name。
- OC Available 汇总必须显式选择至少一个 Factory；未选择时不得显示、复制或导出全部工厂合计。
- 汇总列顺序固定为 `Factory`、`Month`、`Factory OC`、`Existing Order Qtty`、`Planned Total Order`、`OC available`；汇总不显示 `#` 列。
- 相同工厂的连续月份必须纵向合并并水平、垂直居中；选择两个及以上工厂时追加同样合并的“所选工厂合计”分组。
- 汇总视图不分页，避免在页边界拆开合并单元格；明细视图保留现有分页和空选 Factory 即查询全部的行为。
- 保持 `OcMatrixResponse`、后端 `/api/oc-available/matrix` 查询参数和数据库结构不变。
- 不新增依赖、不新增 `any`、不新增 `console.log()`，不做无关重构。
- 保留当前工作区全部既有未跟踪文件；未经用户明确授权，不执行 `git add`、`git commit`、`pull`、`merge`、`rebase` 或 `push`。

---

## File Map

- `tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.ts`：新增共享键盘目标判定，不承载业务字段规则。
- `tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.test.ts`：验证 `Delete`、`Backspace` 与编辑控件目标的判定。
- `tms-frontend/src/pages/database-all-styles/allStylesWorkspace.ts`：定义 All Styles 表格列类型、空白行判定和单元格清空规则。
- `tms-frontend/src/pages/database-all-styles/allStylesWorkspace.test.ts`：验证 Factory 联动清除、普通字段清除、只读列与空白草稿。
- `tms-frontend/src/pages/database-all-styles/DatabaseAllStylesPage.vue`：接入共享键盘判定、范围清空、Factory 清除按钮和独立页面样式类。
- `tms-frontend/src/pages/database-all-styles/databaseAllStylesPageSource.test.ts`：锁定页面事件接线、Factory 清除属性与响应式样式契约。
- `tms-frontend/src/pages/database-all-styles/database-all-styles.scss`：保护视图选择器宽度并增加 All Styles 专属响应式工具栏。
- `tms-frontend/src/pages/database-factory-oc/factoryOcWorkspace.ts`：定义 Factory OC 表格列类型、空白行判定和单元格清空规则。
- `tms-frontend/src/pages/database-factory-oc/factoryOcWorkspace.test.ts`：验证 Factory OC 的清空与空白草稿行为。
- `tms-frontend/src/pages/database-factory-oc/DatabaseFactoryOcPage.vue`：接入共享键盘判定、范围清空与 Factory 清除按钮。
- `tms-frontend/src/pages/database-factory-oc/databaseFactoryOcPageSource.test.ts`：锁定 Factory OC 页面接线。
- `tms-frontend/src/pages/sophia-oc-available/ocSummaryTable.ts`：新增工厂分项、所选工厂合计、搜索与合并跨度的纯函数。
- `tms-frontend/src/pages/sophia-oc-available/ocSummaryTable.test.ts`：验证零/单/多工厂展示、稳定排序、搜索和 rowspan。
- `tms-frontend/src/pages/sophia-oc-available/SophiaOcAvailablePage.vue`：接入分组汇总、空选择提示、复制和无分页汇总表。
- `tms-frontend/src/pages/sophia-oc-available/useSophiaOcAvailable.ts`：记录最近一次成功查询所应用的 Factory 快照，并阻止未选 Factory 时导出汇总。
- `tms-frontend/src/pages/sophia-oc-available/useSophiaOcAvailable.test.ts`：验证查询快照与汇总导出选择门禁。
- `tms-frontend/src/pages/sophia-oc-available/sophiaOcAvailablePage.test.ts`：验证真实挂载后的列顺序、合并和空态。
- `tms-frontend/src/pages/sophia-oc-available/sophiaOcAvailablePageSource.test.ts`：锁定汇总页面接线与取消分页。
- `tms-frontend/src/pages/sophia-oc-available/oc-available-workbook.scss`：汇总 Factory 单元格居中样式。
- `tms-backend/modules/oc_available_module.py`：调整汇总 Excel 的分组行、列顺序和 Factory 纵向合并。
- `tms-backend/tests/test_oc_available_module.py`：验证单/多工厂汇总导出、合并范围和数值。

---

### Task 1: 共享删除键目标判定

**Files:**
- Modify: `tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.ts`
- Test: `tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.test.ts`

**Interfaces:**
- Consumes: 浏览器 `KeyboardEvent` 与事件目标 DOM。
- Produces: `shouldHandleSpreadsheetClearKey(event: KeyboardEvent): boolean`；Task 2 和 Task 3 的页面键盘处理器直接调用该函数。

- [ ] **Step 1: 写入失败测试，定义 Delete 与编辑目标边界**

在测试文件的 import 中加入 `shouldHandleSpreadsheetClearKey`，并添加以下辅助函数与测试：

```ts
function dispatchDecision(target: HTMLElement, key: string): boolean {
  let decision = false
  target.addEventListener('keydown', (event) => {
    decision = shouldHandleSpreadsheetClearKey(event)
  }, { once: true })
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  return decision
}

it('handles Delete only when the grid rather than an editor owns the event', () => {
  const grid = document.createElement('div')
  const input = document.createElement('input')
  const textarea = document.createElement('textarea')
  const combobox = document.createElement('div')
  combobox.setAttribute('role', 'combobox')
  const editable = document.createElement('div')
  editable.contentEditable = 'true'

  expect(dispatchDecision(grid, 'Delete')).toBe(true)
  expect(dispatchDecision(grid, 'Backspace')).toBe(false)
  expect(dispatchDecision(input, 'Delete')).toBe(false)
  expect(dispatchDecision(textarea, 'Backspace')).toBe(false)
  expect(dispatchDecision(combobox, 'Delete')).toBe(false)
  expect(dispatchDecision(editable, 'Delete')).toBe(false)
})
```

- [ ] **Step 2: 运行测试并确认 RED**

Run:

```powershell
cd tms-frontend
npm run test -- src/features/oc/components/useSpreadsheetRangeSelection.test.ts
```

Expected: FAIL，错误指出 `shouldHandleSpreadsheetClearKey` 未导出。

- [ ] **Step 3: 添加最小共享实现**

在 `useSpreadsheetRangeSelection.ts` 的纯函数区域加入：

```ts
const spreadsheetEditorSelector = [
  'input',
  'textarea',
  'select',
  'button',
  '[role="combobox"]',
  '[contenteditable]:not([contenteditable="false"])',
].join(', ')

export function shouldHandleSpreadsheetClearKey(event: KeyboardEvent): boolean {
  if (event.key !== 'Delete') return false
  if (!(event.target instanceof Element)) return true
  return event.target.closest(spreadsheetEditorSelector) === null
}
```

该函数只判定是否由表格处理，不调用 `preventDefault()`，也不修改数据。

- [ ] **Step 4: 运行测试并确认 GREEN**

Run:

```powershell
cd tms-frontend
npm run test -- src/features/oc/components/useSpreadsheetRangeSelection.test.ts
```

Expected: PASS，原有剪贴板测试与新增键盘判定测试全部通过。

- [ ] **Step 5: 检查 Task 1 变更边界**

Run:

```powershell
git diff -- tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.ts tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.test.ts
```

Expected: 仅包含共享键盘判定及其测试；当前授权下不执行提交。

---

### Task 2: All Styles 单元格清空、Factory 清除与视图布局

**Files:**
- Modify: `tms-frontend/src/pages/database-all-styles/allStylesWorkspace.ts`
- Modify: `tms-frontend/src/pages/database-all-styles/DatabaseAllStylesPage.vue`
- Modify: `tms-frontend/src/pages/database-all-styles/database-all-styles.scss`
- Test: `tms-frontend/src/pages/database-all-styles/allStylesWorkspace.test.ts`
- Test: `tms-frontend/src/pages/database-all-styles/databaseAllStylesPageSource.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `shouldHandleSpreadsheetClearKey(event)`；现有 `EditableAllStyleRow`、选区、撤销栈和 `ensureSpreadsheetDraftRows`。
- Produces: `AllStyleSpreadsheetColumn`、`isBlankAllStyleRow(row)`、`clearAllStyleSpreadsheetCell(row, column)`；页面通过 `handleGridKeydown(event)` 编排范围清空。

- [ ] **Step 1: 为 All Styles 业务清空规则写入失败测试**

在 `allStylesWorkspace.test.ts` 的 import 中加入 `clearAllStyleSpreadsheetCell` 与 `isBlankAllStyleRow`，添加：

```ts
it('clears editable cells and keeps the linked factory fields consistent', () => {
  const row = createEmptyAllStyleRow()
  Object.assign(row, {
    factoryCode: '1L8006',
    factoryName: 'DDSLT',
    merch: 'Maggie',
    fcQuantity: 100,
    dirty: false,
  })

  expect(clearAllStyleSpreadsheetCell(row, 'factoryCode')).toBe(true)
  expect(row).toMatchObject({ factoryCode: '', factoryName: '', dirty: true })
  expect(clearAllStyleSpreadsheetCell(row, 'factoryName')).toBe(false)
  expect(clearAllStyleSpreadsheetCell(row, 'fcQuantity')).toBe(true)
  expect(row.fcQuantity).toBeNull()
  expect(clearAllStyleSpreadsheetCell(row, 'merch')).toBe(true)
  expect(isBlankAllStyleRow(row)).toBe(true)
})

it('does not clear readonly summary rows', () => {
  const row = toEditableAllStyleSummaryRow({
    pack: 'PACK-A',
    season: 'SS27',
    working_number: 'WN-001',
    factory_code: '1L8006',
    factory_name: 'DDSLT',
    merch: 'Maggie',
    fc_month: null,
    fc_quantity: '100',
    source_count: 1,
  }, 0)

  expect(clearAllStyleSpreadsheetCell(row, 'pack')).toBe(false)
  expect(row.pack).toBe('PACK-A')
})

it('keeps Factory Code required after clearing it from a nonblank row', () => {
  const row = createEmptyAllStyleRow()
  Object.assign(row, {
    pack: 'PACK-A',
    season: 'SS27',
    workingNumber: 'WN-001',
    factoryCode: '1L8006',
    factoryName: 'DDSLT',
    merch: 'Maggie',
  })

  clearAllStyleSpreadsheetCell(row, 'factoryCode')

  expect(validateEditableRow(row, factories)).toContain('Factory Code')
})
```

- [ ] **Step 2: 为页面事件接线与布局写入失败测试**

在 `databaseAllStylesPageSource.test.ts` 中读取 `./database-all-styles.scss`：

```ts
const workbookStyleSource = readFileSync(
  fileURLToPath(new URL('./database-all-styles.scss', import.meta.url)),
  'utf8',
)
```

新增测试：

```ts
it('keeps editing keys, factory clearing, and the view selector usable', () => {
  const factorySelectStart = pageSource.indexOf('v-model="row.factoryCode"')
  const factorySelectEnd = pageSource.indexOf('</ElSelect>', factorySelectStart)
  const factorySelectSource = pageSource.slice(factorySelectStart, factorySelectEnd)

  expect(pageSource).toContain('page-class="database-all-styles-workbook"')
  expect(pageSource).toContain('@keydown="handleGridKeydown"')
  expect(pageSource).not.toContain('@keydown.delete.prevent="deleteSelectedRows"')
  expect(factorySelectSource).toContain('clearable')
  expect(factorySelectSource).toContain(':value-on-clear="\'\'"')
  expect(workbookStyleSource).toContain('flex: 0 0 148px')
  expect(workbookStyleSource).toContain('min-width: 148px')
  expect(workbookStyleSource).toContain('@media (max-width: 1600px)')
  expect(workbookStyleSource).toContain('.database-all-styles-workbook .workbook-toolbar')
})
```

- [ ] **Step 3: 运行 All Styles 测试并确认 RED**

Run:

```powershell
cd tms-frontend
npm run test -- src/pages/database-all-styles/allStylesWorkspace.test.ts src/pages/database-all-styles/databaseAllStylesPageSource.test.ts
```

Expected: FAIL，分别指出清空函数未导出、旧 `@keydown.delete.prevent` 仍存在、Factory Select 缺少清除属性、视图宽度和 `1600px` 布局规则不存在。

- [ ] **Step 4: 在 workspace 中实现类型安全的 All Styles 清空规则**

在 `allStylesWorkspace.ts` 中新增以下接口，字段赋值使用显式 `switch`，不使用宽泛索引写入：

```ts
export type AllStyleSpreadsheetColumn =
  | 'pack'
  | 'season'
  | 'workingNumber'
  | 'factoryCode'
  | 'factoryName'
  | 'merch'
  | 'fcMonth'
  | 'fcQuantity'

export function isBlankAllStyleRow(row: EditableAllStyleRow): boolean {
  return !row.pack.trim()
    && !row.season.trim()
    && !row.workingNumber.trim()
    && !row.factoryCode.trim()
    && !row.merch.trim()
    && !row.fcMonth.trim()
    && row.fcQuantity === null
}

export function clearAllStyleSpreadsheetCell(
  row: EditableAllStyleRow,
  column: AllStyleSpreadsheetColumn,
): boolean {
  if (row.readonly || column === 'factoryName') return false

  if (column === 'fcQuantity') {
    if (row.fcQuantity === null) return false
    row.fcQuantity = null
  } else if (column === 'factoryCode') {
    if (!row.factoryCode && !row.factoryName) return false
    row.factoryCode = ''
    row.factoryName = ''
  } else {
    if (!row[column]) return false
    row[column] = ''
  }
  row.dirty = true
  return true
}
```

将页面本地 `isBlankRow` 的调用统一改为导入的 `isBlankAllStyleRow`，删除重复的页面本地实现。

- [ ] **Step 5: 接入 All Styles 页面键盘与 Factory 清除行为**

在页面中：

1. 给 `OcWorkbookShell` 增加 `page-class="database-all-styles-workbook"`。
2. 将容器事件改为 `@keydown="handleGridKeydown"`。
3. 给行内 `v-model="row.factoryCode"` 的 `ElSelect` 增加：

```vue
clearable
:value-on-clear="''"
```

4. 导入 Task 1 与 Step 4 的新接口，并令 `SortKey` 复用 `AllStyleSpreadsheetColumn`。
5. 在 `deleteSelectedRows` 前增加以下页面编排函数：

```ts
function clearSelectedCells(): boolean {
  const selection = cellRange.rangeSlice.value
  if (!selection || isSummaryView.value) return false

  const hasClearableValue = selection.rows.some((row) => !row.readonly && selection.columns.some((column) => {
    if (column === 'factoryName') return false
    const value = readCellValue(row, column)
    return value !== '' && value !== null
  }))
  if (!hasClearableValue) return false

  pushHistory()
  selection.rows.forEach((row) => {
    selection.columns.forEach((column) => {
      clearAllStyleSpreadsheetCell(row, column)
    })
  })
  ensureDraftRows()
  lastEditToken.value = ''
  return true
}

function handleGridKeydown(event: KeyboardEvent): void {
  if (!shouldHandleSpreadsheetClearKey(event)) return
  if (!clearSelectedCells()) return
  event.preventDefault()
}
```

保持 `deleteSelectedRows()` 仅由工具栏 `@delete` 调用。

- [ ] **Step 6: 修复视图选择器与 All Styles 专属响应式布局**

将 `.workbook-data-view` 改为：

```scss
.workbook-data-view {
  flex: 0 0 148px;
  width: 148px;
  min-width: 148px;
  margin-right: 5px;
}
```

在现有 `@media (max-width: 1380px)` 之前增加：

```scss
@media (max-width: 1600px) {
  .database-all-styles-workbook .workbook-titlebar {
    align-items: flex-start;
    flex-direction: column;
  }

  .database-all-styles-workbook .workbook-toolbar {
    justify-content: flex-start;
    width: 100%;
    overflow-x: auto;
  }
}
```

- [ ] **Step 7: 运行 All Styles 测试并确认 GREEN**

Run:

```powershell
cd tms-frontend
npm run test -- src/features/oc/components/useSpreadsheetRangeSelection.test.ts src/pages/database-all-styles/allStylesWorkspace.test.ts src/pages/database-all-styles/databaseAllStylesPageSource.test.ts
```

Expected: PASS，新增清空规则、键盘接线和布局契约全部通过。

- [ ] **Step 8: 检查 Task 2 变更边界**

Run:

```powershell
git diff -- tms-frontend/src/pages/database-all-styles tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.ts tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.test.ts
```

Expected: 不包含后端、路由、发布文件或其他工作簿改动；当前授权下不执行提交。

---

### Task 3: Factory OC 键盘与 Factory 清除一致性

**Files:**
- Modify: `tms-frontend/src/pages/database-factory-oc/factoryOcWorkspace.ts`
- Modify: `tms-frontend/src/pages/database-factory-oc/DatabaseFactoryOcPage.vue`
- Test: `tms-frontend/src/pages/database-factory-oc/factoryOcWorkspace.test.ts`
- Test: `tms-frontend/src/pages/database-factory-oc/databaseFactoryOcPageSource.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `shouldHandleSpreadsheetClearKey(event)`；现有 `EditableFactoryOcRow`、选区、撤销栈与草稿补齐逻辑。
- Produces: `FactoryOcSpreadsheetColumn`、`isBlankFactoryOcRow(row)`、`clearFactoryOcSpreadsheetCell(row, column)`；Factory OC 页面不依赖 All Styles 业务函数。

- [ ] **Step 1: 为 Factory OC 清空规则写入失败测试**

在 `factoryOcWorkspace.test.ts` 的 import 中加入 `clearFactoryOcSpreadsheetCell`、`createEmptyFactoryOcRow` 和 `isBlankFactoryOcRow`，添加：

```ts
it('clears factory cells safely and recognizes the restored blank draft', () => {
  const row = createEmptyFactoryOcRow()
  Object.assign(row, {
    factoryCode: '1L8006',
    factoryName: 'DDSLT',
    capacity: 100,
    dirty: false,
  })

  expect(clearFactoryOcSpreadsheetCell(row, 'factoryCode')).toBe(true)
  expect(row).toMatchObject({ factoryCode: '', factoryName: '', dirty: true })
  expect(clearFactoryOcSpreadsheetCell(row, 'factoryName')).toBe(false)
  expect(clearFactoryOcSpreadsheetCell(row, 'capacity')).toBe(true)
  expect(row.capacity).toBeNull()
  expect(isBlankFactoryOcRow(row)).toBe(true)
})

it('keeps Factory Code required after clearing it from a nonblank Factory OC row', () => {
  const row = createEmptyFactoryOcRow()
  Object.assign(row, {
    factoryCode: '1L8006',
    factoryName: 'DDSLT',
    month: '2026-09',
    capacity: 100,
  })

  clearFactoryOcSpreadsheetCell(row, 'factoryCode')

  expect(validateFactoryOcRow(row, factories)).toContain('Factory Code')
})
```

- [ ] **Step 2: 为 Factory OC 页面接线写入失败测试**

在 `databaseFactoryOcPageSource.test.ts` 中新增：

```ts
it('keeps editor deletion native and exposes safe factory clearing', () => {
  const factorySelectStart = pageSource.indexOf('v-model="row.factoryCode"')
  const factorySelectEnd = pageSource.indexOf('</ElSelect>', factorySelectStart)
  const factorySelectSource = pageSource.slice(factorySelectStart, factorySelectEnd)

  expect(pageSource).toContain('@keydown="handleGridKeydown"')
  expect(pageSource).not.toContain('@keydown.delete.prevent="deleteSelectedRows"')
  expect(factorySelectSource).toContain('clearable')
  expect(factorySelectSource).toContain(':value-on-clear="\'\'"')
})
```

- [ ] **Step 3: 运行 Factory OC 测试并确认 RED**

Run:

```powershell
cd tms-frontend
npm run test -- src/pages/database-factory-oc/factoryOcWorkspace.test.ts src/pages/database-factory-oc/databaseFactoryOcPageSource.test.ts
```

Expected: FAIL，指出 Factory OC 清空函数未导出、旧键盘绑定仍存在且 Factory Select 缺少清除属性。

- [ ] **Step 4: 在 workspace 中实现 Factory OC 清空规则**

在 `factoryOcWorkspace.ts` 中新增：

```ts
export type FactoryOcSpreadsheetColumn = 'factoryCode' | 'factoryName' | 'month' | 'capacity'

export function isBlankFactoryOcRow(row: EditableFactoryOcRow): boolean {
  return !row.factoryCode.trim()
    && !row.factoryName.trim()
    && !row.month.trim()
    && row.capacity === null
}

export function clearFactoryOcSpreadsheetCell(
  row: EditableFactoryOcRow,
  column: FactoryOcSpreadsheetColumn,
): boolean {
  if (column === 'factoryName') return false
  if (column === 'capacity') {
    if (row.capacity === null) return false
    row.capacity = null
  } else if (column === 'factoryCode') {
    if (!row.factoryCode && !row.factoryName) return false
    row.factoryCode = ''
    row.factoryName = ''
  } else {
    if (!row.month) return false
    row.month = ''
  }
  row.dirty = true
  return true
}
```

将页面本地 `isBlankRow` 调用统一改为 `isBlankFactoryOcRow`，删除重复实现。

- [ ] **Step 5: 接入 Factory OC 页面键盘与清除行为**

执行以下页面改动：

1. 将表格容器的 `@keydown.delete.prevent="deleteSelectedRows"` 改为 `@keydown="handleGridKeydown"`。
2. 给行内 Factory Code `ElSelect` 增加 `clearable` 与 `:value-on-clear="''"`。
3. 导入 `shouldHandleSpreadsheetClearKey`、`FactoryOcSpreadsheetColumn`、`clearFactoryOcSpreadsheetCell` 与 `isBlankFactoryOcRow`，令 `SortKey` 复用 `FactoryOcSpreadsheetColumn`。
4. 在 `deleteSelectedRows` 前增加：

```ts
function clearSelectedCells(): boolean {
  const selection = cellRange.rangeSlice.value
  if (!selection) return false

  const hasClearableValue = selection.rows.some((row) => selection.columns.some((column) => {
    if (column === 'factoryName') return false
    const value = readCellValue(row, column)
    return value !== '' && value !== null
  }))
  if (!hasClearableValue) return false

  pushHistory()
  selection.rows.forEach((row) => {
    selection.columns.forEach((column) => {
      clearFactoryOcSpreadsheetCell(row, column)
    })
  })
  ensureDraftRows()
  lastEditToken.value = ''
  return true
}

function handleGridKeydown(event: KeyboardEvent): void {
  if (!shouldHandleSpreadsheetClearKey(event)) return
  if (!clearSelectedCells()) return
  event.preventDefault()
}
```

- [ ] **Step 6: 运行 Factory OC 测试并确认 GREEN**

Run:

```powershell
cd tms-frontend
npm run test -- src/features/oc/components/useSpreadsheetRangeSelection.test.ts src/pages/database-factory-oc/factoryOcWorkspace.test.ts src/pages/database-factory-oc/databaseFactoryOcPageSource.test.ts
```

Expected: PASS，Factory OC 清空规则与页面接线测试全部通过。

- [ ] **Step 7: 检查 Task 3 变更边界**

Run:

```powershell
git diff -- tms-frontend/src/pages/database-factory-oc tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.ts tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.test.ts
```

Expected: 不包含后端、Factory 必填契约或批量清空改动；当前授权下不执行提交。

---

### Task 4: OC Available 自选工厂分组汇总

**Files:**
- Create: `tms-frontend/src/pages/sophia-oc-available/ocSummaryTable.ts`
- Create: `tms-frontend/src/pages/sophia-oc-available/ocSummaryTable.test.ts`
- Modify: `tms-frontend/src/pages/sophia-oc-available/SophiaOcAvailablePage.vue`
- Modify: `tms-frontend/src/pages/sophia-oc-available/useSophiaOcAvailable.ts`
- Modify: `tms-frontend/src/pages/sophia-oc-available/useSophiaOcAvailable.test.ts`
- Modify: `tms-frontend/src/pages/sophia-oc-available/sophiaOcAvailablePage.test.ts`
- Modify: `tms-frontend/src/pages/sophia-oc-available/sophiaOcAvailablePageSource.test.ts`
- Modify: `tms-frontend/src/pages/sophia-oc-available/oc-available-workbook.scss`

**Interfaces:**
- Consumes: 现有 `OcDetailRow[]` 工厂月份分项、`OcSummaryRow[]` 按月总计、`selectedFactoryCodes` 与 `formatQuantityInK()`。
- Produces: `OcSummaryDisplayRow`、`buildOcSummaryDisplayRows()`、`filterOcSummaryDisplayRows()`、`getSummaryFactorySpan()` 与 composable 的 `appliedFactoryCodes: Ref<string[]>`；页面使用成功查询快照构造汇总，不改变 `OcMatrixResponse`。

- [ ] **Step 1: 为汇总展示行和合并跨度写入失败测试**

创建 `ocSummaryTable.test.ts`：

```ts
import { describe, expect, it } from 'vitest'

import type { OcDetailRow, OcSummaryRow } from '../../features/oc/ocTypes'
import {
  buildOcSummaryDisplayRows,
  filterOcSummaryDisplayRows,
  getSummaryFactorySpan,
} from './ocSummaryTable'

function detail(factoryCode: string, factoryName: string, month: string, capacity: number): OcDetailRow {
  return {
    factory_code: factoryCode,
    factory_name: factoryName,
    month,
    capacity_value: capacity,
    existing_order_quantity: 20_000,
    planned_total_order: 30_000,
    oc_available: capacity - 50_000,
    packs: {},
  }
}

const details = [
  detail('F002', 'Factory Two', '2026-10', 220_000),
  detail('F001', 'Factory One', '2026-10', 210_000),
  detail('F001', 'Factory One', '2026-09', 200_000),
  detail('F002', 'Factory Two', '2026-09', 215_000),
]

const totals: OcSummaryRow[] = [
  {
    month: '2026-09',
    factories: [
      { factory_code: 'F001', factory_name: 'Factory One' },
      { factory_code: 'F002', factory_name: 'Factory Two' },
    ],
    factory_count: 2,
    capacity_value: 415_000,
    existing_order_quantity: 40_000,
    planned_total_order: 60_000,
    oc_available: 315_000,
  },
  {
    month: '2026-10',
    factories: [
      { factory_code: 'F001', factory_name: 'Factory One' },
      { factory_code: 'F002', factory_name: 'Factory Two' },
    ],
    factory_count: 2,
    capacity_value: 430_000,
    existing_order_quantity: 40_000,
    planned_total_order: 60_000,
    oc_available: 330_000,
  },
]

it('requires an explicit factory selection and does not expose all-factory totals', () => {
  expect(buildOcSummaryDisplayRows(details, totals, [])).toEqual([])
})

it('sorts one factory by month without a duplicate total group', () => {
  const rows = buildOcSummaryDisplayRows(details, totals, ['F001'])
  expect(rows.map((row) => [row.groupKey, row.month])).toEqual([
    ['factory:F001', '2026-09'],
    ['factory:F001', '2026-10'],
  ])
  expect(rows[0]?.factoryLabel).toBe('F001 - Factory One')
})

it('appends monthly totals after multiple selected factory groups', () => {
  const rows = buildOcSummaryDisplayRows(details, totals, ['F002', 'F001'])
  expect(rows.map((row) => [row.groupKey, row.month])).toEqual([
    ['factory:F001', '2026-09'],
    ['factory:F001', '2026-10'],
    ['factory:F002', '2026-09'],
    ['factory:F002', '2026-10'],
    ['selected-total', '2026-09'],
    ['selected-total', '2026-10'],
  ])
  expect(rows.at(-1)?.factoryLabel).toBe('所选工厂合计')
})

it('filters before calculating merged Factory spans', () => {
  const rows = buildOcSummaryDisplayRows(details, totals, ['F001', 'F002'])
  const filtered = filterOcSummaryDisplayRows(rows, '2026-10')
  expect(filtered).toHaveLength(3)
  expect(getSummaryFactorySpan(filtered, 0, 0)).toEqual([1, 1])
  expect(getSummaryFactorySpan(filtered, 1, 0)).toEqual([1, 1])
  expect(getSummaryFactorySpan(filtered, 2, 0)).toEqual([1, 1])
  expect(getSummaryFactorySpan(rows, 0, 0)).toEqual([2, 1])
  expect(getSummaryFactorySpan(rows, 1, 0)).toEqual([0, 0])
  expect(getSummaryFactorySpan(rows, 0, 1)).toEqual([1, 1])
})
```

- [ ] **Step 2: 为汇总导出选择门禁写入失败测试**

在 `useSophiaOcAvailable.test.ts` 增加：

```ts
it('requires an explicit Factory selection before exporting the summary', async () => {
  const { model, calls } = createHarness()
  await model.initialize()

  await model.exportView('summary')
  expect(calls.exportMatrix).not.toHaveBeenCalled()
  expect(calls.notifyError).toHaveBeenCalledWith('请先选择需要汇总的工厂。')

  model.selectedFactoryCodes.value = ['F001', 'F002']
  await model.exportView('summary')
  expect(calls.exportMatrix).toHaveBeenCalledWith(
    expect.objectContaining({ factoryCodes: ['F001', 'F002'] }),
    'summary',
  )
})
```

同时在 `createHarness()` 的 `calls` 中加入 `notifyError: vi.fn()`，并给 `useSophiaOcAvailable()` 传入 `notifyError: calls.notifyError`；不创建第二套通知机制。

再增加查询快照测试：

```ts
it('publishes Factory selection only after its matrix query succeeds', async () => {
  const pending = deferred<OcMatrixResponse>()
  const { model } = createHarness({
    getMatrix: vi.fn()
      .mockResolvedValueOnce(matrix)
      .mockImplementationOnce(() => pending.promise),
  })
  await model.initialize()
  expect(model.appliedFactoryCodes.value).toEqual([])

  model.selectedFactoryCodes.value = ['F001', 'F002']
  const reload = model.loadMatrix()
  expect(model.appliedFactoryCodes.value).toEqual([])
  pending.resolve(matrix)
  await reload

  expect(model.appliedFactoryCodes.value).toEqual(['F001', 'F002'])
})
```

- [ ] **Step 3: 为页面列顺序、空态、合并和分页边界写入失败测试**

将 `sophiaOcAvailablePageSource.test.ts` 中旧的 `Factories` 汇总断言替换为：

```ts
it('renders a non-paginated Factory-first summary with merged groups', () => {
  const summaryStart = pageSource.indexOf('v-else-if="hasSummaryFactorySelection"')
  const summaryEnd = pageSource.indexOf('</ElTable>', summaryStart)
  const summarySource = pageSource.slice(summaryStart, summaryEnd)

  expect(summarySource).toContain(':data="filteredSummaryRows"')
  expect(summarySource).toContain(':span-method="summarySpanMethod"')
  expect(summarySource.indexOf('label="Factory"')).toBeLessThan(summarySource.indexOf('label="Month"'))
  expect(summarySource).not.toContain('type="index"')
  expect(pageSource).toContain('请先选择需要汇总的工厂')
  expect(pageSource).toContain("v-if=\"activeView === 'detail'\"")
  expect(pageSource).not.toContain(':data="pagedSummary"')
})
```

在 `sophiaOcAvailablePage.test.ts` 增加一个挂载测试；复用现有 `click()`、`controlledPopup()`、`findButton()` 和 `flushUi()`：

```ts
it('shows a selection prompt before rendering the Factory-first summary', async () => {
  await mountPage()
  click(findTextControl('汇总'))
  await flushUi()

  expect(document.body.textContent).toContain('请先选择需要汇总的工厂')
  expect(document.querySelector('.workbook-pagination')).toBeNull()
  expect(apiMocks.getOcMatrix).toHaveBeenCalledTimes(1)
})
```

在已有 `findButton()` 后新增精确的 Radio Button 测试辅助函数：

```ts
function findTextControl(text: string): HTMLElement {
  const control = Array.from(document.querySelectorAll<HTMLElement>('.el-radio-button'))
    .find((candidate) => candidate.textContent?.trim() === text)
  if (!control) throw new Error(`Missing text control: ${text}`)
  return control
}
```

- [ ] **Step 4: 运行汇总前端测试并确认 RED**

Run:

```powershell
cd tms-frontend
npm run test -- src/pages/sophia-oc-available/ocSummaryTable.test.ts src/pages/sophia-oc-available/useSophiaOcAvailable.test.ts src/pages/sophia-oc-available/sophiaOcAvailablePageSource.test.ts src/pages/sophia-oc-available/sophiaOcAvailablePage.test.ts
```

Expected: FAIL，指出纯函数模块不存在、未选 Factory 仍会导出、汇总仍使用 `pagedSummary` 与 `Factories` 列。

- [ ] **Step 5: 实现汇总展示行纯函数**

创建 `ocSummaryTable.ts`：

```ts
import type { QuantityValue } from '../../features/oc/ocFormatters'
import type { OcDetailRow, OcSummaryRow } from '../../features/oc/ocTypes'

export type OcSummaryDisplayRowKind = 'factory' | 'selected-total'

export interface OcSummaryDisplayRow {
  kind: OcSummaryDisplayRowKind
  groupKey: string
  factoryLabel: string
  month: string
  capacity_value: QuantityValue
  existing_order_quantity: QuantityValue
  planned_total_order: QuantityValue
  oc_available: QuantityValue
}

function factoryLabel(row: Pick<OcDetailRow, 'factory_code' | 'factory_name'>): string {
  return [row.factory_code, row.factory_name].filter((value) => value.trim()).join(' - ')
}

function metrics(
  row: Pick<OcDetailRow, 'month' | 'capacity_value' | 'existing_order_quantity' | 'planned_total_order' | 'oc_available'>,
): Pick<OcSummaryDisplayRow, 'month' | 'capacity_value' | 'existing_order_quantity' | 'planned_total_order' | 'oc_available'> {
  return {
    month: row.month,
    capacity_value: row.capacity_value,
    existing_order_quantity: row.existing_order_quantity,
    planned_total_order: row.planned_total_order,
    oc_available: row.oc_available,
  }
}

export function buildOcSummaryDisplayRows(
  details: readonly OcDetailRow[],
  totals: readonly OcSummaryRow[],
  selectedFactoryCodes: readonly string[],
): OcSummaryDisplayRow[] {
  const selected = new Set(
    selectedFactoryCodes.map((code) => code.trim().toLocaleUpperCase()).filter(Boolean),
  )
  if (selected.size === 0) return []

  const factoryRows = details
    .filter((row) => selected.has(row.factory_code.toLocaleUpperCase()))
    .slice()
    .sort((left, right) => left.factory_code.localeCompare(right.factory_code)
      || left.month.localeCompare(right.month))
    .map((row): OcSummaryDisplayRow => ({
      kind: 'factory',
      groupKey: `factory:${row.factory_code.toLocaleUpperCase()}`,
      factoryLabel: factoryLabel(row),
      ...metrics(row),
    }))

  if (selected.size < 2) return factoryRows
  const totalRows = totals
    .slice()
    .sort((left, right) => left.month.localeCompare(right.month))
    .map((row): OcSummaryDisplayRow => ({
      kind: 'selected-total',
      groupKey: 'selected-total',
      factoryLabel: '所选工厂合计',
      ...metrics(row),
    }))
  return [...factoryRows, ...totalRows]
}

export function filterOcSummaryDisplayRows(
  rows: readonly OcSummaryDisplayRow[],
  search: string,
): OcSummaryDisplayRow[] {
  const term = search.trim().toLocaleLowerCase()
  if (!term) return [...rows]
  return rows.filter((row) => `${row.factoryLabel} ${row.month}`.toLocaleLowerCase().includes(term))
}

export function getSummaryFactorySpan(
  rows: readonly OcSummaryDisplayRow[],
  rowIndex: number,
  columnIndex: number,
): [number, number] {
  if (columnIndex !== 0) return [1, 1]
  const groupKey = rows[rowIndex]?.groupKey
  if (!groupKey) return [1, 1]
  if (rows[rowIndex - 1]?.groupKey === groupKey) return [0, 0]

  let rowspan = 1
  while (rows[rowIndex + rowspan]?.groupKey === groupKey) rowspan += 1
  return [rowspan, 1]
}
```

- [ ] **Step 6: 在 composable 中记录成功查询快照并阻止无选择汇总导出**

在 `SophiaOcAvailablePageModel` 中增加 `appliedFactoryCodes: Ref<string[]>`，与其他筛选 ref 一起初始化：

```ts
const appliedFactoryCodes = ref<string[]>([])
```

在 `invalidateMatrixForQuery()` 中先执行 `appliedFactoryCodes.value = []`；在 `loadMatrixForToken()` 的响应通过 token/epoch 检查后，与 `matrix.value = response` 相邻执行：

```ts
appliedFactoryCodes.value = [...requestedQuery.factoryCodes]
```

把 `appliedFactoryCodes` 加入 composable 返回对象。这样待提交筛选不会与旧矩阵混合，新请求失败也不会继续显示旧的所选合计。

在 `exportView()` 的 loading 状态设置之前增加：

```ts
if (view === 'summary' && selectedFactoryCodes.value.length === 0) {
  notifyError('请先选择需要汇总的工厂。')
  return
}
```

保留明细导出及其空 Factory 查询语义不变。

- [ ] **Step 7: 接入 Factory-first 汇总表、复制和空态**

在 `SophiaOcAvailablePage.vue` 中：

1. 导入 Task 4 Step 5 的三个纯函数与 `OcSummaryDisplayRow`，从 composable 解构 `appliedFactoryCodes`，移除不再使用的 `OcSummaryRow` 和 `formatSummaryFactories` 解构。
2. 增加以下计算属性与 span handler：

```ts
const hasSummaryFactorySelection = computed(() => appliedFactoryCodes.value.length > 0)
const summaryRows = computed(() => buildOcSummaryDisplayRows(
  matrix.value.details,
  matrix.value.summary,
  appliedFactoryCodes.value,
))
const filteredSummaryRows = computed(() => filterOcSummaryDisplayRows(
  summaryRows.value,
  matrixSearch.value,
))

function summarySpanMethod({ rowIndex, columnIndex }: { rowIndex: number; columnIndex: number }): [number, number] {
  return getSummaryFactorySpan(filteredSummaryRows.value, rowIndex, columnIndex)
}

function summaryRowKey(row: OcSummaryDisplayRow): string {
  return `${row.groupKey}-${row.month}`
}
```

3. 将汇总表替换为：

```vue
<ElTable
  v-else-if="hasSummaryFactorySelection"
  :data="filteredSummaryRows"
  :span-method="summarySpanMethod"
  :row-key="summaryRowKey"
  class="workbook-data-table oc-summary-table"
  border
  height="100%"
  empty-text="当前筛选条件下暂无汇总数据"
>
  <ElTableColumn prop="factoryLabel" label="Factory" min-width="210" fixed align="center" />
  <ElTableColumn prop="month" label="Month" width="130" fixed />
  <ElTableColumn label="Factory OC" min-width="140" align="right">
    <template #default="scope">{{ formatQuantityInK(scope.row.capacity_value) }}</template>
  </ElTableColumn>
  <ElTableColumn label="Existing Order Qtty" min-width="185" align="right">
    <template #default="scope">{{ formatQuantityInK(scope.row.existing_order_quantity) }}</template>
  </ElTableColumn>
  <ElTableColumn label="Planned Total Order" min-width="185" align="right">
    <template #default="scope">{{ formatQuantityInK(scope.row.planned_total_order) }}</template>
  </ElTableColumn>
  <ElTableColumn label="OC available" min-width="170" align="right">
    <template #default="scope">
      <span :class="availableClass(scope.row.oc_available)">{{ formatQuantityInK(scope.row.oc_available) }}</span>
    </template>
  </ElTableColumn>
</ElTable>
<ElEmpty v-else description="请先选择需要汇总的工厂" />
```

`summaryRowKey()` 使用 `groupKey + month`，保证同一工厂的每个月份行仍有唯一键。

4. 汇总分支直接使用 `filteredSummaryRows`，删除 `pagedSummary`；`ElPagination` 增加 `v-if="activeView === 'detail'"`。
5. `activeTotal`、`OcWorkbookTabs.total-text` 与 `selectedRangeLabel` 的汇总分支改用 `filteredSummaryRows.length`，汇总范围末列由 `G` 改为 `F`。
6. `summaryClipboardText()` 使用 `OcSummaryDisplayRow`，表头与行顺序固定为 `Factory`、`Month` 和四个数值列；没有 Factory 选择时 `copyCurrentView()` 提示“请先选择需要汇总的工厂。”并不写剪贴板。
7. 在 `oc-available-workbook.scss` 增加：

```scss
.oc-summary-table .el-table__body td:first-child .cell {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  text-align: center;
}
```

- [ ] **Step 8: 运行汇总前端测试并确认 GREEN**

Run:

```powershell
cd tms-frontend
npm run test -- src/pages/sophia-oc-available/ocSummaryTable.test.ts src/pages/sophia-oc-available/useSophiaOcAvailable.test.ts src/pages/sophia-oc-available/sophiaOcAvailablePageSource.test.ts src/pages/sophia-oc-available/sophiaOcAvailablePage.test.ts
```

Expected: PASS；空选择不泄露全工厂合计，单工厂不重复，多工厂合计位于末尾，Factory 列跨度和页面结构正确。

- [ ] **Step 9: 检查 Task 4 变更边界**

Run:

```powershell
git diff -- tms-frontend/src/pages/sophia-oc-available
```

Expected: 不修改 `ocTypes.ts`、`ocApi.ts`、矩阵 API 契约或明细分页；当前授权下不执行提交。

---

### Task 5: 汇总 Excel 与页面分组语义一致

**Files:**
- Modify: `tms-backend/modules/oc_available_module.py`
- Test: `tms-backend/tests/test_oc_available_module.py`

**Interfaces:**
- Consumes: 未修改结构的 `result["details"]` 与 `result["summary"]`。
- Produces: `build_oc_result_workbook(result, "summary")` 输出 Factory-first、按工厂月份分组并合并 Factory 单元格的 `.xlsx`；对外函数签名不变。

- [ ] **Step 1: 将旧汇总导出测试改为新契约并确认失败**

将 `test_summary_export_displays_factory_codes_and_names` 替换为以下完整数据与断言：

```python
result = {
    "details": [
        {
            "factory_code": "F002",
            "factory_name": "Factory Two",
            "month": "2026-10",
            "capacity_value": Decimal("220000"),
            "existing_order_quantity": Decimal("20000"),
            "planned_total_order": Decimal("30000"),
            "oc_available": Decimal("170000"),
        },
        {
            "factory_code": "F001",
            "factory_name": "Factory One",
            "month": "2026-09",
            "capacity_value": Decimal("200000"),
            "existing_order_quantity": Decimal("40000"),
            "planned_total_order": Decimal("60000"),
            "oc_available": Decimal("100000"),
        },
        {
            "factory_code": "F002",
            "factory_name": "Factory Two",
            "month": "2026-09",
            "capacity_value": Decimal("215000"),
            "existing_order_quantity": Decimal("20000"),
            "planned_total_order": Decimal("30000"),
            "oc_available": Decimal("165000"),
        },
        {
            "factory_code": "F001",
            "factory_name": "Factory One",
            "month": "2026-10",
            "capacity_value": Decimal("210000"),
            "existing_order_quantity": Decimal("30000"),
            "planned_total_order": Decimal("50000"),
            "oc_available": Decimal("130000"),
        },
    ],
    "summary": [
        {
            "month": "2026-10",
            "capacity_value": Decimal("430000"),
            "existing_order_quantity": Decimal("50000"),
            "planned_total_order": Decimal("80000"),
            "oc_available": Decimal("300000"),
        },
        {
            "month": "2026-09",
            "capacity_value": Decimal("415000"),
            "existing_order_quantity": Decimal("60000"),
            "planned_total_order": Decimal("90000"),
            "oc_available": Decimal("265000"),
        },
    ],
}
workbook = build_oc_result_workbook(result, "summary")
loaded = load_workbook(BytesIO(workbook.getvalue()), data_only=True)
try:
    sheet = loaded.active
    values = list(sheet.iter_rows(values_only=True))
    merged_ranges = {str(cell_range) for cell_range in sheet.merged_cells.ranges}
finally:
    loaded.close()

self.assertEqual(
    values[1],
    (
        "Factory",
        "Month",
        "OC (K pcs)",
        "Existing Order (K pcs)",
        "Planned Total (K pcs)",
        "OC Available (K pcs)",
    ),
)
self.assertEqual(values[2], ("F001 - Factory One", "2026-09", 200, 40, 60, 100))
self.assertEqual(values[3], (None, "2026-10", 210, 30, 50, 130))
self.assertEqual(values[4], ("F002 - Factory Two", "2026-09", 215, 20, 30, 165))
self.assertEqual(values[5], (None, "2026-10", 220, 20, 30, 170))
self.assertEqual(values[6], ("所选工厂合计", "2026-09", 415, 60, 90, 265))
self.assertEqual(values[7], (None, "2026-10", 430, 50, 80, 300))
self.assertEqual(merged_ranges, {"A3:A4", "A5:A6", "A7:A8"})
self.assertEqual(sheet["A3"].alignment.horizontal, "center")
self.assertEqual(sheet["A3"].alignment.vertical, "center")
```

另加单工厂测试：

```python
def test_summary_export_does_not_duplicate_single_factory_total(self) -> None:
    result = {
        "details": [
            {
                "factory_code": "F001",
                "factory_name": "Factory One",
                "month": "2026-09",
                "capacity_value": Decimal("200000"),
                "existing_order_quantity": Decimal("40000"),
                "planned_total_order": Decimal("60000"),
                "oc_available": Decimal("100000"),
            },
            {
                "factory_code": "F001",
                "factory_name": "Factory One",
                "month": "2026-10",
                "capacity_value": Decimal("210000"),
                "existing_order_quantity": Decimal("30000"),
                "planned_total_order": Decimal("50000"),
                "oc_available": Decimal("130000"),
            },
        ],
        "summary": [],
    }

    workbook = build_oc_result_workbook(result, "summary")
    loaded = load_workbook(BytesIO(workbook.getvalue()), data_only=True)
    try:
        sheet = loaded.active
        values = list(sheet.iter_rows(values_only=True))
        merged_ranges = {str(cell_range) for cell_range in sheet.merged_cells.ranges}
    finally:
        loaded.close()

    self.assertEqual(len(values), 4)
    self.assertEqual(values[2][0], "F001 - Factory One")
    self.assertEqual(values[3][0], None)
    self.assertNotIn("所选工厂合计", {row[0] for row in values})
    self.assertEqual(merged_ranges, {"A3:A4"})
```

- [ ] **Step 2: 运行后端模块测试并确认 RED**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_oc_available_module -v
```

Expected: FAIL，旧导出仍以 `Month`、`Factories` 开头，且不存在 Factory 分组合并范围。

- [ ] **Step 3: 实现 Factory-first 汇总工作簿**

在 `build_oc_result_workbook()` 上方增加两个私有辅助函数：

```python
def _summary_factory_label(row: dict[str, Any]) -> str:
    code = str(row.get("factory_code", "")).strip()
    name = str(row.get("factory_name", "")).strip()
    return " - ".join(value for value in (code, name) if value)


def _append_summary_group(
    sheet: openpyxl.worksheet.worksheet.Worksheet,
    label: str,
    rows: Sequence[dict[str, Any]],
) -> None:
    start_row = sheet.max_row + 1
    for index, row in enumerate(rows):
        sheet.append(
            [
                label if index == 0 else None,
                row.get("month", ""),
                _to_k_pieces(row.get("capacity_value")),
                _to_k_pieces(row.get("existing_order_quantity", 0)),
                _to_k_pieces(row.get("planned_total_order", 0)),
                _to_k_pieces(row.get("oc_available")),
            ]
        )
    end_row = sheet.max_row
    if end_row > start_row:
        sheet.merge_cells(start_row=start_row, start_column=1, end_row=end_row, end_column=1)
    sheet.cell(start_row, 1).alignment = Alignment(horizontal="center", vertical="center")
```

将 `view == "summary"` 分支替换为：

```python
headers = [
    "Factory",
    "Month",
    "OC (K pcs)",
    "Existing Order (K pcs)",
    "Planned Total (K pcs)",
    "OC Available (K pcs)",
]
sheet.append(headers)
details = sorted(
    result.get("details", []),
    key=lambda row: (str(row.get("factory_code", "")).casefold(), str(row.get("month", ""))),
)
groups: dict[str, list[dict[str, Any]]] = {}
for row in details:
    factory_code = str(row.get("factory_code", "")).strip().upper()
    groups.setdefault(factory_code, []).append(row)
for rows in groups.values():
    _append_summary_group(sheet, _summary_factory_label(rows[0]), rows)
if len(groups) > 1:
    totals = sorted(result.get("summary", []), key=lambda row: str(row.get("month", "")))
    _append_summary_group(sheet, "所选工厂合计", totals)
```

在 `_append_summary_group()` 开头增加 `if not rows: return`，避免空合计组访问不存在的单元格。保留现有 header 样式、冻结窗格、自动筛选和数值格式；汇总数值仍从第 3 列开始。

- [ ] **Step 4: 运行后端模块与 API 测试并确认 GREEN**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_oc_available_module tests.test_oc_available_api -v
```

Expected: PASS；矩阵筛选、汇总计算和 API 查询契约测试保持通过，新导出列顺序与合并断言通过。

- [ ] **Step 5: 检查 Task 5 变更边界**

Run:

```powershell
git diff -- tms-backend/modules/oc_available_module.py tms-backend/tests/test_oc_available_module.py
```

Expected: 仅汇总 Excel 展示及测试改变；`calculate_oc_matrix()`、API schema、数据库和明细导出不变；当前授权下不执行提交。

---

### Task 6: 完整静态检查与真实页面验收

**Files:**
- Verify only: Tasks 1–5 的全部修改文件。
- No production file changes are planned in this task；若验证发现缺陷，返回对应 Task 的 RED→GREEN 循环。

**Interfaces:**
- Consumes: Tasks 1–5 的实现与本地 FastAPI/Vite 开发入口。
- Produces: 可复查的测试、类型、构建和浏览器验收结果；不保存或修改服务器业务数据。

- [ ] **Step 1: 运行全部相关 Vitest**

Run:

```powershell
cd tms-frontend
npm run test -- src/features/oc/components/useSpreadsheetRangeSelection.test.ts src/pages/database-all-styles/allStylesWorkspace.test.ts src/pages/database-all-styles/databaseAllStylesPageSource.test.ts src/pages/database-factory-oc/factoryOcWorkspace.test.ts src/pages/database-factory-oc/databaseFactoryOcPageSource.test.ts src/pages/database-delay-report/DatabaseDelayReportPage.test.ts src/pages/sophia-oc-available/ocSummaryTable.test.ts src/pages/sophia-oc-available/useSophiaOcAvailable.test.ts src/pages/sophia-oc-available/sophiaOcAvailablePageSource.test.ts src/pages/sophia-oc-available/sophiaOcAvailablePage.test.ts
```

Expected: 全部 PASS；Delay Report 回归测试证明共享样式与工作簿组件未破坏该页面，OC Available 测试证明汇总选择门禁、分组和页面合并正确。

- [ ] **Step 2: 运行 OC Available 后端回归测试**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_oc_available_module tests.test_oc_available_api -v
```

Expected: 全部 PASS，矩阵 API、计算、明细导出和新汇总导出契约一致。

- [ ] **Step 3: 运行 lint**

Run:

```powershell
cd tms-frontend
npm run lint
```

Expected: exit code 0，无新增 ESLint error。

- [ ] **Step 4: 运行 TypeScript 类型检查**

Run:

```powershell
cd tms-frontend
npm run typecheck
```

Expected: exit code 0，无 `undefined` 写入字符串模型或联合类型索引赋值错误。

- [ ] **Step 5: 运行前端构建**

Run:

```powershell
cd tms-frontend
npm run build
```

Expected: exit code 0，Vite 产物生成成功；不修改或提交 `dist`。

- [ ] **Step 6: 启动本地页面进行浏览器验收**

先确认 `5174` 与 `8000` 端口未被旧进程占用；若已有本项目进程，复用并记录启动模式，不强制终止。否则分别启动：

```powershell
npm run dev:backend:restart
npm run dev:frontend:local
```

使用 Playwright 打开：

```text
http://127.0.0.1:5174/#/database/all-styles
```

在 `1600x900` 与 `1366x768` 两种 viewport 下检查：

- `.workbook-data-view` 计算宽度不小于 `148px`。
- 当前选项完整显示 `Forecast View` 或 `Style Identity`。
- `1600px` 及以下工具栏位于标题下方，所有操作可通过横向滚动访问。
- 在文本单元格输入临时文字后，`Backspace` 和 `Delete` 只编辑文字，不出现“请先选择需要删除的行”，行数不变。
- 让表格容器持有焦点并保留单元格选区后按 `Delete`，目标可编辑单元格清空；点击“撤销”后恢复。
- 在空白草稿行选择 Factory Code，再点击清除图标；Factory Code 与 Factory Name 同时恢复为空，保存其他行不受该空白草稿阻断。
- 不点击最终“保存更改”，避免浏览器验收写入本地或服务器业务数据。

然后打开：

```text
http://127.0.0.1:5174/#/database/factory-oc
```

重复检查输入控件删除键、范围 `Delete`、Factory 清除联动和撤销。

最后打开：

```text
http://127.0.0.1:5174/#/sophia/oc-available
```

该路径是 `moduleCatalog.ts` 与 `router.test.ts` 锁定的 canonical path。浏览器验收：

- 切换到“汇总”且 Factory 空选时，只显示“请先选择需要汇总的工厂”，不显示全部工厂合计，分页控件隐藏。
- 选择一个工厂并点击“查询”后，Factory 是最左列、Month 是第二列，没有 `#` 列，也没有重复的“所选工厂合计”。
- 选择两个及以上工厂并点击“查询”后，各工厂按月份成组，Factory 单元格纵向合并且水平、垂直居中；表尾出现按月份排列的“所选工厂合计”分组。
- 在搜索框输入一个月份后，保留行的 Factory 合并跨度重新计算，不跨工厂合并。
- 点击“复制当前视图”，剪贴板首行从 `Factory`、`Month` 开始，行顺序与页面一致。
- Factory 清空后点击“导出汇总”，页面提示先选择工厂且不发起下载。
- 选择多个工厂后导出汇总，打开结果 Excel 核对 Factory-first 列顺序、工厂分组、合计分组和纵向合并。

- [ ] **Step 7: 检查最终 diff 与工作区状态**

Run:

```powershell
git diff --check
git status --short --branch
git diff -- tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.ts tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.test.ts tms-frontend/src/pages/database-all-styles tms-frontend/src/pages/database-factory-oc tms-frontend/src/pages/sophia-oc-available tms-backend/modules/oc_available_module.py tms-backend/tests/test_oc_available_module.py
```

Expected:

- `git diff --check` 无输出。
- 既有未跟踪文档仍然保留，没有被覆盖或加入提交。
- 变更仅包含本计划列出的前端源码、测试、规格与计划文档。
- 当前授权下不执行提交、推送或部署。
