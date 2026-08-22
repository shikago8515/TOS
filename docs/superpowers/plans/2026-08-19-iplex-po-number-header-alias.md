# iPlex PO Number Header Alias Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 iPlex 双表核对以 `PO Number` 为汇总表标准关键列标题，同时精确兼容历史标题 `PO #`。

**Architecture:** 表头匹配继续留在前端模型层，扩展现有精确匹配函数以接受有序候选标题；候选顺序决定优先级，后端仍只接收匹配后的列号。页面仅同步缺列提示，不修改上传、处理或结果契约。

**Tech Stack:** Vue 3、TypeScript 5.9、Vitest 3、ESLint、vue-tsc

## Global Constraints

- `PO Number` 是标准标题，`PO #` 仅作为精确兼容别名。
- 两个标题同时存在时必须选择 `PO Number`，不因 `PO #` 位于 A 列而改变优先级。
- 不做包含匹配、符号剥离或模糊匹配，避免误选其他 PO 字段。
- 不修改后端 API、结果工作簿结构、路由、页面布局或其他模块。
- 保护工作区中已有文档改动；未经用户另行授权，不执行 `git add` 或 `git commit`。

---

## File Structure

- Modify: `tms-frontend/src/pages/iplex-dual-table-compare/iplexDualTableCompareModel.ts` — 有序表头候选匹配和缺列错误描述。
- Modify: `tms-frontend/src/pages/iplex-dual-table-compare/iplexDualTableCompareModel.test.ts` — 标准标题、旧别名、优先级和缺失场景回归。
- Modify: `tms-frontend/src/pages/iplex-dual-table-compare/IplexDualTableComparePage.vue` — 用户可见的固定业务列表头说明。
- Modify: `tms-frontend/src/pages/iplex-dual-table-compare/iplexDualTableComparePageSource.test.ts` — 页面提示文案门禁。

### Task 1: 实现有序表头别名匹配

**Files:**
- Modify: `tms-frontend/src/pages/iplex-dual-table-compare/iplexDualTableCompareModel.ts:83-86,140-184`
- Test: `tms-frontend/src/pages/iplex-dual-table-compare/iplexDualTableCompareModel.test.ts`

**Interfaces:**
- Consumes: `IplexDualTableHeader[]`，每项包含 `index`、`letter` 和 `label`。
- Produces: `findSuggestedColumn(headers, expectedLabels, options): number`，其中 `expectedLabels` 为 `string | readonly string[]`；数组按顺序匹配。
- Produces: `buildAutoIplexDualTableCompareProcessRequest(...)` 将选中列号写入现有 `lookup_key_column`。

- [ ] **Step 1: 写入标准标题、旧标题和优先级失败测试**

在 `iplexDualTableCompareModel.test.ts` 中把现有自动配置用例的汇总表关键列改为：

```ts
{ index: 1, letter: 'A', label: 'PO Number', sample_value: '0901' }
```

并增加有序别名断言：

```ts
it('matches PO Number before the legacy PO # alias', () => {
  const headers = [
    { index: 1, label: 'PO #', letter: 'A', sample_value: 'legacy' },
    { index: 5, label: 'PO Number', letter: 'E', sample_value: 'canonical' },
  ]

  expect(findSuggestedColumn(headers, ['PO Number', 'PO #'], { preferredLetter: 'A' })).toBe(5)
  expect(findSuggestedColumn(headers.slice(0, 1), ['PO Number', 'PO #'], { preferredLetter: 'A' })).toBe(1)
})
```

为了让标准标题和旧标题都经过 `buildAutoIplexDualTableCompareProcessRequest`，在测试文件中导入 `IplexDualTableAutoSelection`，并增加以下完整 fixture 工厂：

```ts
function createValidAutoSelection(poKeyLabel: string): IplexDualTableAutoSelection {
  return {
    poFile: new File(['po'], 'PO with Adjustment 3LP.xlsx'),
    rcFile: new File(['rc'], 'RC2620OW014 AD YTIC.xls'),
    poInspection: {
      sheets: [],
      selected_sheet: {
        name: 'PO Sheet',
        header_row: 1,
        max_row: 10,
        max_column: 32,
        data_row_count: 9,
        headers: [
          { index: 1, letter: 'A', label: poKeyLabel, sample_value: '0901' },
          { index: 8, letter: 'H', label: 'Total Adjustment Amount', sample_value: '9.61' },
          { index: 31, letter: 'AE', label: 'Adjustment_per_unit', sample_value: '0.0155' },
          { index: 32, letter: 'AF', label: 'Total Adjustment Amount', sample_value: '9.61' },
        ],
      },
    },
    rcInspection: {
      sheets: [],
      selected_sheet: {
        name: 'RC Sheet',
        header_row: 1,
        max_row: 10,
        max_column: 10,
        data_row_count: 9,
        headers: [
          { index: 3, letter: 'C', label: 'BUYER ORDER NO.', sample_value: '0902893220' },
          { index: 7, letter: 'G', label: 'SHAS PRICE PER UNIT', sample_value: '0.0855' },
          { index: 10, letter: 'J', label: 'TOTAL ADJUSTMENT', sample_value: '31.81' },
        ],
      },
    },
  }
}
```

现有自动配置用例调用 `createValidAutoSelection('PO Number')`。另加历史兼容用例调用 `createValidAutoSelection('PO #')`，然后断言：

```ts
expect(request.config.lookup_key_column).toBe(1)
```

增加缺列用例；`createValidAutoSelection('Unrelated PO Field')` 会保留其他必需列，但不提供任何受支持的 PO 关键列：

```ts
const selection = createValidAutoSelection('Unrelated PO Field')

expect(() => buildAutoIplexDualTableCompareProcessRequest(selection))
  .toThrow('汇总表 Key 列：未找到 A / PO Number（兼容 PO #）')
```

- [ ] **Step 2: 运行模型测试并确认失败原因**

Run:

```powershell
cd tms-frontend
npm run test -- src/pages/iplex-dual-table-compare/iplexDualTableCompareModel.test.ts
```

Expected: FAIL；标准 `PO Number` 自动配置无法找到旧硬编码的 `PO #`，并且 `findSuggestedColumn` 尚不能接受有序标题数组。

- [ ] **Step 3: 实现最小的有序精确匹配**

在 `iplexDualTableCompareModel.ts` 中将汇总表调用改为：

```ts
poKeyColumn: findRequiredSuggestedColumn(poSheet.headers, ['PO Number', 'PO #'], {
  fieldLabel: '汇总表 Key 列',
  preferredLetter: 'A',
}),
```

扩展匹配函数，按候选标题顺序逐个执行原有精确匹配：

```ts
type ExpectedHeaderLabels = string | readonly string[]

export function findSuggestedColumn(
  headers: readonly Pick<IplexDualTableHeader, 'index' | 'label' | 'letter'>[],
  expectedLabels: ExpectedHeaderLabels,
  options: SuggestedColumnOptions = {},
): number {
  for (const expectedLabel of toExpectedHeaderLabels(expectedLabels)) {
    const normalizedExpected = normalizeHeaderLabel(expectedLabel)
    const matchedHeaders = headers.filter(
      (entry) => normalizeHeaderLabel(entry.label) === normalizedExpected,
    )
    const preferredLetter = options.preferredLetter?.trim().toUpperCase()
    const preferredHeader = preferredLetter
      ? matchedHeaders.find((entry) => entry.letter.toUpperCase() === preferredLetter)
      : undefined
    const header = preferredHeader
      ?? (options.preferLast ? matchedHeaders[matchedHeaders.length - 1] : matchedHeaders[0])

    if (header) return header.index
  }

  return 0
}

function toExpectedHeaderLabels(expectedLabels: ExpectedHeaderLabels): readonly string[] {
  return typeof expectedLabels === 'string' ? [expectedLabels] : expectedLabels
}
```

让 `findRequiredSuggestedColumn` 接受同一类型，并用以下规则生成错误标题：

```ts
const [primaryLabel = '', ...aliases] = toExpectedHeaderLabels(expectedLabels)
const expectedDescription = aliases.length > 0
  ? `${primaryLabel}（兼容 ${aliases.join('、')}）`
  : primaryLabel
```

最终错误保持现有格式：

```ts
throw new Error(`${options.fieldLabel}：未找到 ${preferred}${expectedDescription}`)
```

- [ ] **Step 4: 运行模型测试并确认通过**

Run:

```powershell
cd tms-frontend
npm run test -- src/pages/iplex-dual-table-compare/iplexDualTableCompareModel.test.ts
```

Expected: PASS；标准标题、历史别名、并存优先级及缺列诊断均通过。

### Task 2: 同步页面提示并完成前端验证

**Files:**
- Modify: `tms-frontend/src/pages/iplex-dual-table-compare/IplexDualTableComparePage.vue:346-354`
- Test: `tms-frontend/src/pages/iplex-dual-table-compare/iplexDualTableComparePageSource.test.ts`

**Interfaces:**
- Consumes: Task 1 的标准标题和兼容规则。
- Produces: 用户可见提示 `PO Number（兼容 PO #）`，不改变页面状态或 API 请求。

- [ ] **Step 1: 写入页面文案失败测试**

在 `iplexDualTableComparePageSource.test.ts` 增加：

```ts
it('describes the canonical PO Number header and legacy alias', () => {
  const pageSource = readPageSource()

  expect(pageSource).toContain('PO Number（兼容 PO #）')
  expect(pageSource).not.toContain('汇总表的 PO #、Adjustment_per_unit')
})
```

- [ ] **Step 2: 运行页面源码测试并确认失败**

Run:

```powershell
cd tms-frontend
npm run test -- src/pages/iplex-dual-table-compare/iplexDualTableComparePageSource.test.ts
```

Expected: FAIL；页面仍显示旧的 `PO #` 固定字段说明。

- [ ] **Step 3: 修改用户可见提示**

将失败摘要中的 `note` 改为：

```ts
note: '请检查汇总表的 PO Number（兼容 PO #）、Adjustment_per_unit、Total Adjustment Amount，以及目标表的 BUYER ORDER NO.、SHAS PRICE PER UNIT、TOTAL ADJUSTMENT',
```

- [ ] **Step 4: 运行 iPlex 专项测试**

Run:

```powershell
cd tms-frontend
npm run test -- src/pages/iplex-dual-table-compare
```

Expected: iPlex 页面、模型和 API 专项测试全部 PASS。

- [ ] **Step 5: 运行静态检查**

Run:

```powershell
cd tms-frontend
npm run lint
npm run typecheck
```

Expected: 两个命令均以退出码 0 完成。

- [ ] **Step 6: 检查最终差异范围**

Run:

```powershell
git diff --check
git diff -- tms-frontend/src/pages/iplex-dual-table-compare
```

Expected: 无空白错误；业务代码差异仅包含四个 iPlex 前端文件，设计和计划文件作为未提交文档单独保留。
