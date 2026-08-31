# Jane Comparison Formatting Performance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 消除 Jane 核对 Sheet 格式整理中的 `Worksheet.max_column` 重复全表扫描，使真实双文件合并在反向代理超时前完成，同时保持现有 Excel 内容和格式契约。

**Architecture:** 仅优化 `JaneWorkbookCompareModule._finish_diagnostic_sheet()`。缓存最大列号和两种对齐对象，并在一次单元格遍历中同时设置公开样式和统计列宽；不访问 openpyxl 私有样式注册表，不改变调用方或返回值。

**Tech Stack:** Python 3、openpyxl、unittest。

**Spec:** `docs/superpowers/plans/2026-08-18-jane-finished-goods-comparison.md`（保持既有核对 Sheet 契约）

## Global Constraints

- `PO_Text_Compare` 与 `Details_Compare` 的值、Sheet 名、列顺序、筛选、冻结窗格、边框、差异填充、换行和列宽规则保持不变。
- 只使用 openpyxl 公开的单元格样式赋值接口；不得直接写 `_style`、`borderId`、`alignmentId` 或 workbook 私有样式表。
- 不修改 FastAPI、前端、Nginx、下载响应或处理历史契约。
- 不新增依赖，不做无关重构。
- 未经用户明确授权，不执行 `git add`、`git commit`、`push`、`merge` 或 `rebase`。

---

### Task 1: Bound diagnostic formatting to linear work

**Files:**
- Modify: `tms-backend/tests/test_jane_workbook_compare_module.py`
- Modify: `tms-backend/modules/jane_workbook_compare_module.py:769-791`

**Interfaces:**
- Consumes: `JaneWorkbookCompareModule._normalize_text()`、`_THIN_BORDER` 和 openpyxl `Alignment`。
- Produces: 保持原签名的 `_finish_diagnostic_sheet(worksheet) -> None`，最大列属性访问次数不随单元格数量增长。

- [ ] **Step 1: Write the failing regression test**

```python
from unittest.mock import PropertyMock, patch


def test_finish_diagnostic_sheet_does_not_rescan_max_column_per_cell(
    self,
) -> None:
    workbook = openpyxl.Workbook()
    worksheet = workbook.active
    worksheet.append(["A", "B", "C", "Remarks"])
    worksheet.append([1, 2, 3, "alpha"])
    worksheet.append([4, 5, 6, "beta"])

    original_max_column = worksheet.__class__.max_column
    access_count = 0

    def read_real_max_column() -> int:
        nonlocal access_count
        access_count += 1
        return original_max_column.fget(worksheet)

    with patch.object(
        worksheet.__class__,
        "max_column",
        new_callable=PropertyMock,
    ) as mocked_max_column:
        mocked_max_column.side_effect = read_real_max_column
        self.module._finish_diagnostic_sheet(worksheet)

    self.assertLessEqual(access_count, 2)
    self.assertEqual("thin", worksheet["A2"].border.left.style)
    self.assertFalse(worksheet["A2"].alignment.wrap_text)
    self.assertTrue(worksheet["D2"].alignment.wrap_text)
    self.assertEqual("A2", worksheet.freeze_panes)
    self.assertEqual("A1:D3", worksheet.auto_filter.ref)
```

- [ ] **Step 2: Run the focused test and verify RED**

```powershell
Set-Location D:\project\TOS-main\tms-backend
python -m unittest tests.test_jane_workbook_compare_module.JaneWorkbookCompareModuleTests.test_finish_diagnostic_sheet_does_not_rescan_max_column_per_cell -v
```

Expected: FAIL because the current inner loop reads `worksheet.max_column` once per body cell, so `access_count` exceeds `2`.

- [ ] **Step 3: Implement the minimal public-API optimization**

```python
max_column = worksheet.max_column
normal_alignment = Alignment(vertical="top", wrap_text=False)
remarks_alignment = Alignment(vertical="top", wrap_text=True)
max_lengths = [0] * max_column

for row in worksheet.iter_rows(max_col=max_column):
    is_body_row = row[0].row >= 2
    for cell in row:
        max_lengths[cell.column - 1] = max(
            max_lengths[cell.column - 1],
            len(cls._normalize_text(cell.value)),
        )
        if is_body_row:
            cell.border = cls._THIN_BORDER
            cell.alignment = (
                remarks_alignment
                if cell.column == max_column
                else normal_alignment
            )

for column_index, max_length in enumerate(max_lengths, start=1):
    worksheet.column_dimensions[get_column_letter(column_index)].width = min(
        max(max_length + 2, 12),
        48,
    )
```

- [ ] **Step 4: Run the focused test and module tests; verify GREEN**

```powershell
Set-Location D:\project\TOS-main\tms-backend
python -m unittest tests.test_jane_workbook_compare_module -v
```

Expected: all tests PASS with no errors or warnings.

- [ ] **Step 5: Run the required Jane regression matrix**

```powershell
Set-Location D:\project\TOS-main\tms-backend
python -m unittest tests.test_jane_workbook_compare_module tests.test_jane_module tests.test_jane_finished_goods_merge_module tests.test_jane_finished_goods_merge_api -v
python -m compileall modules/jane_workbook_compare_module.py
```

Expected: zero failures and zero errors.

- [ ] **Step 6: Verify the real workbook pair and output contract**

Run `JaneFinishedGoodsMergeModule.process_reports()` with the user-provided `0818` original workbook and `0831 - 1L8012 0831下单部分` workbook in a temporary output directory. Assert success, reopen the generated workbook, and verify:

```python
assert workbook["Details_Compare"].freeze_panes == "A2"
assert workbook["Details_Compare"].auto_filter.ref
assert workbook["Details_Compare"].cell(2, 1).border.left.style == "thin"
assert workbook["Details_Compare"].cell(
    2,
    workbook["Details_Compare"].max_column,
).alignment.wrap_text is True
```

Record total elapsed time and `write_comparison_sheets()` elapsed time; do not modify either input workbook.

- [ ] **Step 7: Review scope; do not commit without separate authorization**

```powershell
Set-Location D:\project\TOS-main
git status --short --branch
git diff --check
git diff -- docs/superpowers/plans/2026-08-31-jane-comparison-formatting-performance.md tms-backend/modules/jane_workbook_compare_module.py tms-backend/tests/test_jane_workbook_compare_module.py
```

Expected scope: exactly the plan, shared Jane comparison module, and its focused test.
