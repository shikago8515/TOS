# Eric Module Boundaries Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在保持 Eric API 和 Excel 可观察行为不变的前提下，将 1,655 行 `eric_module.py` 拆成兼容门面与四个职责单一的内部模块。

**Architecture:** `modules.eric_module.EricModule` 继续作为唯一公共门面，保留现有方法和常量导出。工作簿工具、Pack Size 源文件处理、YTIC 解析、核对计算与写表分别迁移到四个内部模块；内部依赖保持单向，门面只编排流程并组装原返回字典。

**Tech Stack:** Python 3.13、`unittest`、`openpyxl`、`xlrd`、FastAPI、PowerShell、根工程 changed-check 门禁。

## Global Constraints

- 严格保持无行为变化：不修改 API 路径、上传字段、response schema、下载 URL、历史 module id 或结果字典字段。
- 不修改 Excel 字段名、Sheet 名称、Sheet 顺序、公式、样式、列宽、日期格式、标色或业务状态。
- `from modules.eric_module import EricModule, YTIC_DESTINATION_HEADERS, YTIC_SP_HEADERS` 必须继续可用。
- `EricModule` 当前已有的辅助方法名称、位置参数、关键字参数、默认值和调用方式必须保持兼容。
- 内部模块不得导入 `modules.eric_module`，不得形成循环依赖。
- 新增 Python 函数必须有参数和返回类型提示；本轮不引入新依赖或新的领域对象体系。
- 发现既有业务缺陷时只记录，不在本次结构提交中修复。
- 不修改版本、发布配置、前端或其他业务模块。
- 六个既有未跟踪的 2026-08-19 计划/设计文档不得修改、暂存或删除。
- 未经用户选择执行方案并授权计划内提交，不执行计划中的 `git add` 或 `git commit`；不执行 push、merge、rebase、reset 或发布。

---

## File Structure

| File | Responsibility |
| --- | --- |
| `tms-backend/modules/eric_module.py` | 公共 `EricModule` 门面、兼容代理、`process_file()` 与 `process_reconciliation()` 编排 |
| `tms-backend/modules/eric_workbook_utils.py` | 工作簿、日期、列宽、样式、行表和 Eric 输入键规范化 |
| `tms-backend/modules/eric_source_processing.py` | Pack Size 辅助列、拆 Sheet、Unpivot 与 `Final_Data` 读取 |
| `tms-backend/modules/eric_ytic_parser.py` | YTIC 工作簿读取、区块/小节解析、Destination/SP/Size 提取和数量状态常量 |
| `tms-backend/modules/eric_reconciliation.py` | Shipment Mode、PO、尺码、文本核对及结果工作簿写入 |
| `tms-backend/tests/test_eric_module_boundaries.py` | 公共门面、关键签名、端到端单文件结果和内部依赖边界 |
| `tms-backend/tests/test_eric_workbook_utils.py` | 工作簿工具直接测试 |
| `tms-backend/tests/test_eric_source_processing.py` | 源文件处理直接测试 |
| `tms-backend/tests/test_eric_ytic_parser.py` | YTIC 解析直接测试 |
| `tms-backend/tests/test_eric_reconciliation.py` | 核对规则和写表直接测试 |
| `AGENTS.md` | Eric 长期维护边界 |
| `tms-backend/README.md` | Eric 后端模块入口地图 |
| `docs/engineering-closure-roadmap.md` | 将 Eric 标记为已完成首轮职责拆分 |

---

### Task 1: 锁定 Eric 公共表面和单文件输出特征

**Files:**
- Create: `tms-backend/tests/test_eric_module_boundaries.py`
- Verify: `tms-backend/modules/eric_module.py:121-1655`
- Verify: `tms-backend/tests/test_eric_module.py`
- Verify: `tms-backend/tests/test_eric_api_contract.py`

**Interfaces:**
- Consumes: 当前 `EricModule`、`YTIC_DESTINATION_HEADERS`、`YTIC_SP_HEADERS`。
- Produces: 后续四次迁移共同使用的公共表面和端到端输出特征测试。

- [ ] **Step 1: 新增公共表面特征测试**

创建 `test_eric_module_boundaries.py`，使用以下公共方法集合和关键签名断言：

```python
from __future__ import annotations

import inspect
import tempfile
import unittest
from datetime import date
from pathlib import Path

from openpyxl import Workbook, load_workbook

from modules.eric_module import (
    EricModule,
    YTIC_DESTINATION_HEADERS,
    YTIC_SP_HEADERS,
)


EXPECTED_METHODS = {
    "get_actual_data_rows", "is_header_row", "is_empty_row",
    "copy_cell_style", "copy_column_widths", "estimate_text_width",
    "autofit_columns", "apply_final_data_column_widths", "add_auto_filter",
    "format_date_value", "is_output_date_header", "normalize_date_output_value",
    "apply_date_column_formats", "format_ytic_date", "convert_text_to_number",
    "normalize_size_name", "normalize_output_value", "prepare_openpyxl_input",
    "add_and_fill_columns", "process_split", "process_unpivot",
    "normalize_text_key", "normalize_po_key", "normalize_quantity",
    "is_meaningful_row", "clean_header", "read_sheet_table", "index_headers",
    "row_value", "normalize_ship_mode", "build_final_shipment_mode_index",
    "standardize_ytic_headers", "read_workbook_rows", "read_final_data",
    "find_ytic_blocks", "find_row_containing", "find_exact_section_label",
    "find_section_header", "find_first_section_data_row", "calculate_date_margin",
    "normalize_destination_count_flag", "extract_ytic_size_rows_from_source",
    "extract_ytic_size_rows_from_sheet", "extract_destination_rows_from_source",
    "normalize_destination_name", "to_processed_ytic_row",
    "first_meaningful_row_after", "extract_sp_rows_from_source",
    "extract_ytic_tables", "status_for_quantities", "size_check_remark",
    "build_size_check_rows", "build_po_check_rows", "normalize_compare_text",
    "ordered_unique_text", "build_po_text_compare_rows",
    "po_text_compare_status_label", "write_table_sheet",
    "build_ytic_sp_row_fill_resolver", "build_final_data_rows_for_reconciliation",
    "build_final_podd_by_po", "build_destination_rows_for_reconciliation",
    "write_reconciliation_workbook", "process_reconciliation", "process_file",
}


class EricModuleBoundaryTests(unittest.TestCase):
    def test_public_method_surface_and_entrypoint_parameters_are_stable(self) -> None:
        for method_name in EXPECTED_METHODS:
            with self.subTest(method_name=method_name):
                self.assertTrue(callable(getattr(EricModule, method_name, None)))

        self.assertEqual(
            list(inspect.signature(EricModule.process_file).parameters),
            ["self", "input_file", "output_dir"],
        )
        self.assertEqual(
            list(inspect.signature(EricModule.process_reconciliation).parameters),
            ["self", "pack_file", "ytic_file", "output_dir"],
        )

    def test_ytic_header_exports_keep_the_current_contract(self) -> None:
        self.assertEqual(YTIC_DESTINATION_HEADERS[0], "CUSTOMER PO NUMBER")
        self.assertEqual(YTIC_DESTINATION_HEADERS[-1], "UOM")
        self.assertEqual(len(YTIC_DESTINATION_HEADERS), 18)
        self.assertEqual(YTIC_SP_HEADERS[0], "CUSTOMER PO NUMBER")
        self.assertEqual(YTIC_SP_HEADERS[-1], "UOM")
        self.assertEqual(len(YTIC_SP_HEADERS), 15)
```

- [ ] **Step 2: 增加最小 Pack Size 端到端特征测试**

在同一测试类增加：

```python
    def test_process_file_keeps_final_data_headers_order_and_rows(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "pack.xlsx"
            workbook = Workbook()
            sheet = workbook.active
            sheet.title = "Pack"
            sheet.append([
                "PO Number", "Working Number", "Article Number", "PODD",
                "Shipment Mode", "Gps Customer Number", "Country", "A/XS", "M",
            ])
            sheet.append([
                "0000000123", "WORK-1", "ARTICLE-1", date(2026, 1, 2),
                "Ocean", "0001", "US", 2, 3,
            ])
            workbook.save(source_path)

            result = EricModule().process_file(str(source_path), temp_dir)

            self.assertTrue(result["success"], result)
            self.assertEqual(result["row_count"], 2)
            self.assertEqual(
                set(result),
                {"success", "message", "logs", "output_path", "row_count"},
            )
            output_workbook = load_workbook(result["output_path"], data_only=False)
            try:
                self.assertEqual(output_workbook.sheetnames, ["Final_Data"])
                rows = list(output_workbook["Final_Data"].iter_rows(values_only=True))
            finally:
                output_workbook.close()

            self.assertEqual(rows[0], (
                "PO Number", "Working Number", "Article Number", "PODD",
                "Shipment Mode", "Gps Customer Number", "Country",
                "PO Number1", "Article Number1", "Size", "Quantity",
            ))
            self.assertEqual((rows[1][9], rows[1][10]), ("A/XS", 2))
            self.assertEqual((rows[2][9], rows[2][10]), ("M", 3))
            self.assertIsNone(rows[2][0])
```

- [ ] **Step 3: 运行特征测试并确认当前基线为 GREEN**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_module_boundaries tests.test_eric_module tests.test_eric_api_contract -v
```

Expected: 全部通过。若新特征断言与当前事实不一致，只根据当前源码和现有工作簿语义修正测试，不修改生产代码。

- [ ] **Step 4: 提交特征测试检查点**

用户已授权计划内提交时执行：

```powershell
git add tms-backend/tests/test_eric_module_boundaries.py
git commit -m "test: 锁定 Eric 模块公共行为"
```

---

### Task 2: 提取工作簿与输入值工具

**Files:**
- Create: `tms-backend/modules/eric_workbook_utils.py`
- Create: `tms-backend/tests/test_eric_workbook_utils.py`
- Modify: `tms-backend/modules/eric_module.py:12-324`
- Verify: `tms-backend/tests/test_eric_module_boundaries.py`

**Interfaces:**
- Produces: `SheetRows`、`WorkbookRows`、`QuantityKey`、`ensure_dir()` 以及下列工作簿和规范化函数。
- Consumes: `utils.excel_legacy_conversion.ensure_openpyxl_workbook_path`、`openpyxl` 样式和日期类型。

- [ ] **Step 1: 写工作簿工具的失败测试**

创建 `test_eric_workbook_utils.py`：

```python
from __future__ import annotations

import importlib
import unittest
from datetime import date

from modules.eric_module import EricModule


class EricWorkbookUtilsTests(unittest.TestCase):
    def test_date_key_and_table_normalization_match_the_facade(self) -> None:
        workbook_utils = importlib.import_module("modules.eric_workbook_utils")

        self.assertEqual(
            workbook_utils.normalize_date_output_value(45292),
            date(2024, 1, 1),
        )
        self.assertEqual(workbook_utils.normalize_po_key("123.0"), "0000000123")
        self.assertEqual(workbook_utils.normalize_size_name("A2XL"), "A/2XL")
        self.assertEqual(
            workbook_utils.read_sheet_table([
                [None, None],
                ["PO Number", None],
                ["123", 5],
            ]),
            (["PO Number", "Column 2"], [["123", 5]]),
        )
        self.assertEqual(
            EricModule.normalize_po_key("123.0"),
            workbook_utils.normalize_po_key("123.0"),
        )
```

- [ ] **Step 2: 运行测试并确认 RED 原因正确**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_workbook_utils -v
```

Expected: 因 `modules.eric_workbook_utils` 尚不存在而以 `ModuleNotFoundError` 失败。

- [ ] **Step 3: 创建工具模块并迁移精确函数集合**

从 `eric_module.py` 迁移下列定义，保留函数体和常量值：

```text
DATE_FORMAT, EXCEL_DATE_FORMAT, DATE_INPUT_FORMATS,
DATE_SERIAL_MIN, DATE_SERIAL_MAX, SIZE_COL_START, SIZE_NAME_ALIASES,
FINAL_DATA_MIN_WIDTHS, FINAL_DATA_MAX_WIDTH,
MAX_AUTOFIT_SCAN_ROWS, MAX_AUTOFIT_SCAN_COLS,
SheetRows, WorkbookRows, QuantityKey,
ensure_dir, get_actual_data_rows, is_header_row, is_empty_row,
copy_cell_style, copy_column_widths, estimate_text_width, autofit_columns,
apply_final_data_column_widths, add_auto_filter, format_date_value,
is_output_date_header, normalize_date_output_value, apply_date_column_formats,
format_ytic_date, convert_text_to_number, normalize_size_name,
normalize_output_value, prepare_openpyxl_input, normalize_text_key,
normalize_po_key, normalize_quantity, is_meaningful_row, clean_header,
read_sheet_table, index_headers, row_value
```

模块内部调用必须改为同模块函数，不得引用 `EricModule`。关键形式如下：

```python
def autofit_columns(ws: Any, min_width: int = 8, max_width: int = 50) -> None:
    max_row = min(ws.max_row, MAX_AUTOFIT_SCAN_ROWS)
    max_column = min(ws.max_column, MAX_AUTOFIT_SCAN_COLS)
    for col_idx in range(1, max_column + 1):
        max_length = 0
        column_letter = get_column_letter(col_idx)
        for row_idx in range(1, max_row + 1):
            try:
                cell = ws.cell(row=row_idx, column=col_idx)
                if cell.data_type == "f":
                    continue
                max_length = max(max_length, estimate_text_width(cell.value))
            except Exception:
                pass
        adjusted_width = min(max(max_length + 2, min_width), max_width)
        ws.column_dimensions[column_letter].width = adjusted_width


def format_date_value(value: Any) -> Any:
    if value is None or value == "":
        return ""
    return normalize_date_output_value(value)


def read_sheet_table(rows: SheetRows) -> tuple[list[str], list[list[Any]]]:
    if not rows:
        return [], []

    header_index = 0
    for index, row in enumerate(rows):
        if is_meaningful_row(row):
            header_index = index
            break

    headers = [clean_header(value, index) for index, value in enumerate(rows[header_index])]
    data_rows = [list(row) for row in rows[header_index + 1:] if is_meaningful_row(row)]
    return headers, data_rows
```

- [ ] **Step 4: 在门面保留静态兼容代理**

`eric_module.py` 从新模块导入上述函数，并在 `EricModule` 类中保留静态方法调用方式：

```python
class EricModule:
    get_actual_data_rows = staticmethod(get_actual_data_rows)
    is_header_row = staticmethod(is_header_row)
    is_empty_row = staticmethod(is_empty_row)
    copy_cell_style = staticmethod(copy_cell_style)
    copy_column_widths = staticmethod(copy_column_widths)
    estimate_text_width = staticmethod(estimate_text_width)
    autofit_columns = staticmethod(autofit_columns)
    apply_final_data_column_widths = staticmethod(apply_final_data_column_widths)
    add_auto_filter = staticmethod(add_auto_filter)
    format_date_value = staticmethod(format_date_value)
    is_output_date_header = staticmethod(is_output_date_header)
    normalize_date_output_value = staticmethod(normalize_date_output_value)
    apply_date_column_formats = staticmethod(apply_date_column_formats)
    format_ytic_date = staticmethod(format_ytic_date)
    convert_text_to_number = staticmethod(convert_text_to_number)
    normalize_size_name = staticmethod(normalize_size_name)
    normalize_output_value = staticmethod(normalize_output_value)
    prepare_openpyxl_input = staticmethod(prepare_openpyxl_input)
    normalize_text_key = staticmethod(normalize_text_key)
    normalize_po_key = staticmethod(normalize_po_key)
    normalize_quantity = staticmethod(normalize_quantity)
    is_meaningful_row = staticmethod(is_meaningful_row)
    clean_header = staticmethod(clean_header)
    read_sheet_table = staticmethod(read_sheet_table)
    index_headers = staticmethod(index_headers)
    row_value = staticmethod(row_value)
```

- [ ] **Step 5: 运行工具、公共门面和 Eric 回归测试**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_workbook_utils tests.test_eric_module_boundaries tests.test_eric_module -v
```

Expected: 全部通过；`EricModule` 旧调用方式和输出保持。

- [ ] **Step 6: 提交工具拆分检查点**

用户已授权计划内提交时执行：

```powershell
git add tms-backend/modules/eric_workbook_utils.py tms-backend/modules/eric_module.py tms-backend/tests/test_eric_workbook_utils.py
git commit -m "refactor: 提取 Eric 工作簿工具"
```

---

### Task 3: 提取 Pack Size 源文件处理

**Files:**
- Create: `tms-backend/modules/eric_source_processing.py`
- Create: `tms-backend/tests/test_eric_source_processing.py`
- Modify: `tms-backend/modules/eric_module.py:326-484,613-689`
- Verify: `tms-backend/tests/test_eric_module_boundaries.py`

**Interfaces:**
- Consumes: `eric_workbook_utils` 中的文件准备、行判断、日期/数量/尺码规范化和输出格式函数。
- Produces: `add_and_fill_columns(input_file: str, output_file: str) -> str`、`process_split(input_file: str, output_file: str) -> str`、`process_unpivot(input_file: str, output_file: str) -> str`、`read_final_data(final_file: str) -> dict[str, Any]`。

- [ ] **Step 1: 写源文件处理的失败测试**

创建 `test_eric_source_processing.py`：

```python
from __future__ import annotations

import importlib
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook

from modules.eric_module import EricModule


class EricSourceProcessingTests(unittest.TestCase):
    def test_read_final_data_preserves_order_and_aggregates_quantity(self) -> None:
        source_processing = importlib.import_module("modules.eric_source_processing")
        with tempfile.TemporaryDirectory() as temp_dir:
            final_path = Path(temp_dir) / "final.xlsx"
            workbook = Workbook()
            sheet = workbook.active
            sheet.title = "Final_Data"
            sheet.append([
                "PO Number", "Working Number", "Article Number", "PODD",
                "Shipment Mode", "Gps Customer Number", "Country",
                "PO Number1", "Article Number1", "Size", "Quantity",
            ])
            sheet.append(["123", "WORK-1", "A1", None, "Ocean", "1", "US", "123", "A1", "M", 2])
            sheet.append([None, "WORK-1", "A1", None, "Ocean", "1", "US", "123", "A1", "M", 3])
            workbook.save(final_path)

            result = source_processing.read_final_data(str(final_path))
            facade_result = EricModule().read_final_data(str(final_path))

            key = ("0000000123", "A1", "M")
            self.assertEqual(result["quantity_map"], {key: 5})
            self.assertEqual(result["quantity_order"], [key])
            self.assertEqual(result["po_order"], ["0000000123"])
            self.assertEqual(facade_result, result)
```

- [ ] **Step 2: 运行测试并确认 RED 原因正确**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_source_processing -v
```

Expected: 因 `modules.eric_source_processing` 尚不存在而以 `ModuleNotFoundError` 失败。

- [ ] **Step 3: 创建源文件模块并迁移四个函数**

把原方法体迁移为以下四个模块级函数，保持输出、日志文本和文件名不变，并在模块中声明明确导出：

```python
__all__ = [
    "add_and_fill_columns",
    "process_split",
    "process_unpivot",
    "read_final_data",
]
```

四个函数签名必须分别为 `add_and_fill_columns(input_file: str, output_file: str) -> str`、`process_split(input_file: str, output_file: str) -> str`、`process_unpivot(input_file: str, output_file: str) -> str`、`read_final_data(final_file: str) -> dict[str, Any]`；函数体从当前 `eric_module.py:326-484,641-689` 逐行迁移，不改变分支、日志或返回字段。

函数体中的调用按以下映射替换：

```text
self.prepare_openpyxl_input        → prepare_openpyxl_input
self.get_actual_data_rows          → get_actual_data_rows
self.is_header_row                 → is_header_row
self.is_empty_row                  → is_empty_row
self.normalize_output_value        → normalize_output_value
self.normalize_size_name           → normalize_size_name
self.format_date_value             → format_date_value
self.convert_text_to_number        → convert_text_to_number
self.apply_final_data_column_widths→ apply_final_data_column_widths
self.add_auto_filter               → add_auto_filter
self.is_meaningful_row             → is_meaningful_row
self.normalize_po_key              → normalize_po_key
self.normalize_text_key            → normalize_text_key
self.normalize_quantity            → normalize_quantity
```

- [ ] **Step 4: 用显式实例代理保持原签名**

`eric_module.py` 保留：

```python
    def add_and_fill_columns(self, input_file: str, output_file: str) -> str:
        return add_and_fill_columns(input_file, output_file)

    def process_split(self, input_file: str, output_file: str) -> str:
        return process_split(input_file, output_file)

    def process_unpivot(self, input_file: str, output_file: str) -> str:
        return process_unpivot(input_file, output_file)

    def read_final_data(self, final_file: str) -> dict[str, Any]:
        return read_final_data(final_file)
```

`process_file()` 继续调用这些门面方法，保证日志顺序和可替换性不变。

- [ ] **Step 5: 运行源处理和公共回归测试**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_source_processing tests.test_eric_module_boundaries tests.test_eric_module -v
```

Expected: 全部通过；最小 Pack Size 端到端测试仍输出两条 `Final_Data` 明细。

- [ ] **Step 6: 提交源处理拆分检查点**

用户已授权计划内提交时执行：

```powershell
git add tms-backend/modules/eric_source_processing.py tms-backend/modules/eric_module.py tms-backend/tests/test_eric_source_processing.py
git commit -m "refactor: 提取 Eric 源文件处理"
```

---

### Task 4: 提取 YTIC 只读解析

**Files:**
- Create: `tms-backend/modules/eric_ytic_parser.py`
- Create: `tms-backend/tests/test_eric_ytic_parser.py`
- Modify: `tms-backend/modules/eric_module.py:555-567,608-640,691-1054`
- Verify: `tms-backend/tests/test_eric_module.py:21-215`

**Interfaces:**
- Consumes: `eric_workbook_utils` 的行表、键、日期和值规范化函数。
- Produces: `YTIC_DESTINATION_HEADERS`、`YTIC_SP_HEADERS`、`CHECK_OK`、`CHECK_FINAL_ONLY`、`CHECK_YTIC_ONLY`、`CHECK_QTY_DIFF`、`status_for_quantities()` 及 YTIC 解析函数。
- Produces: `extract_ytic_tables(ytic_file: str, final_quantity_map: dict[QuantityKey, int]) -> dict[str, Any]`。

- [ ] **Step 1: 写 YTIC 解析器的失败测试**

创建 `test_eric_ytic_parser.py`：

```python
from __future__ import annotations

import importlib
import unittest

from modules.eric_module import EricModule


class EricYticParserTests(unittest.TestCase):
    def test_block_status_and_ship_mode_rules_match_the_facade(self) -> None:
        parser = importlib.import_module("modules.eric_ytic_parser")
        rows = [
            ["header"],
            ["123"],
            ["detail"],
            ["456"],
            ["detail"],
        ]

        self.assertEqual(parser.find_ytic_blocks(rows), [(1, 3), (3, 5)])
        self.assertEqual(parser.status_for_quantities(5, 5), parser.CHECK_OK)
        self.assertEqual(parser.status_for_quantities(None, 5), parser.CHECK_YTIC_ONLY)
        self.assertEqual(parser.status_for_quantities(5, None), parser.CHECK_FINAL_ONLY)
        self.assertEqual(parser.status_for_quantities(5, 3), parser.CHECK_QTY_DIFF)
        self.assertEqual(parser.normalize_ship_mode("BY COURIER", "Germany"), "Ocean")
        self.assertEqual(parser.normalize_ship_mode("BY COURIER", "Peru"), "Air Express")
        self.assertEqual(EricModule.normalize_ship_mode("BY COURIER", "Germany"), "Ocean")
```

- [ ] **Step 2: 运行测试并确认 RED 原因正确**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_ytic_parser -v
```

Expected: 因 `modules.eric_ytic_parser` 尚不存在而以 `ModuleNotFoundError` 失败。

- [ ] **Step 3: 创建解析器并迁移精确函数集合**

迁移并保留以下常量和函数行为：

```text
YTIC_DESTINATION_HEADERS, YTIC_SP_HEADERS,
CHECK_OK, CHECK_FINAL_ONLY, CHECK_YTIC_ONLY, CHECK_QTY_DIFF,
normalize_ship_mode, standardize_ytic_headers, read_workbook_rows,
find_ytic_blocks, find_row_containing, find_exact_section_label,
find_section_header, find_first_section_data_row, calculate_date_margin,
normalize_destination_count_flag, extract_ytic_size_rows_from_source,
extract_ytic_size_rows_from_sheet, extract_destination_rows_from_source,
normalize_destination_name, to_processed_ytic_row,
first_meaningful_row_after, extract_sp_rows_from_source,
extract_ytic_tables, status_for_quantities
```

全部改为带类型提示的模块级函数。`read_workbook_rows()` 保留 `xlrd.open_workbook(file_path, on_demand=True)` 与 `finally: book.release_resources()`；`.xlsx/.xlsm` 保留 `finally: wb.close()`。函数之间直接调用，不实例化 `EricModule`。

- [ ] **Step 4: 保持解析器方法与常量兼容导出**

`eric_module.py` 从解析器导入常量；静态函数使用 `staticmethod`，原实例方法使用显式代理。导入和兼容导出采用：

```python
from modules.eric_ytic_parser import (
    CHECK_FINAL_ONLY,
    CHECK_OK,
    CHECK_QTY_DIFF,
    CHECK_YTIC_ONLY,
    YTIC_DESTINATION_HEADERS as parser_destination_headers,
    YTIC_SP_HEADERS as parser_sp_headers,
    calculate_date_margin,
    extract_ytic_tables,
    normalize_destination_count_flag,
    normalize_ship_mode,
    read_workbook_rows,
    status_for_quantities,
)

YTIC_DESTINATION_HEADERS = parser_destination_headers
YTIC_SP_HEADERS = parser_sp_headers


class EricModule:
    normalize_ship_mode = staticmethod(normalize_ship_mode)
    calculate_date_margin = staticmethod(calculate_date_margin)
    normalize_destination_count_flag = staticmethod(normalize_destination_count_flag)
    status_for_quantities = staticmethod(status_for_quantities)

    def read_workbook_rows(self, file_path: str) -> WorkbookRows:
        return read_workbook_rows(file_path)

    def extract_ytic_tables(
        self,
        ytic_file: str,
        final_quantity_map: dict[QuantityKey, int],
    ) -> dict[str, Any]:
        return extract_ytic_tables(ytic_file, final_quantity_map)
```

对其余原实例方法使用相同的显式参数代理，不能改成接受 `*args`、`**kwargs` 的模糊包装。

- [ ] **Step 5: 运行解析器和现有 YTIC 回归测试**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_ytic_parser tests.test_eric_module_boundaries tests.test_eric_module -v
```

Expected: 全部通过；YTIC 区块、小节顺序、Destination、SP、Size 和 Shipment Mode 现有断言保持。

- [ ] **Step 6: 提交 YTIC 解析拆分检查点**

用户已授权计划内提交时执行：

```powershell
git add tms-backend/modules/eric_ytic_parser.py tms-backend/modules/eric_module.py tms-backend/tests/test_eric_ytic_parser.py
git commit -m "refactor: 提取 Eric YTIC 解析"
```

---

### Task 5: 提取核对计算和工作簿写入

**Files:**
- Create: `tms-backend/modules/eric_reconciliation.py`
- Create: `tms-backend/tests/test_eric_reconciliation.py`
- Modify: `tms-backend/modules/eric_module.py:121-126,568-607,1056-1523`
- Verify: `tms-backend/tests/test_eric_module.py:217-882`

**Interfaces:**
- Consumes: `eric_workbook_utils` 的键、日期、行值和工作簿格式函数。
- Consumes: `eric_ytic_parser` 的 `CHECK_*` 常量和 `status_for_quantities()`。
- Produces: `ShipmentModeResolution`、Shipment Mode 索引、PO/尺码/文本核对、Destination 输出和 `write_reconciliation_workbook()`。

- [ ] **Step 1: 写核对模块的失败测试**

创建 `test_eric_reconciliation.py`：

```python
from __future__ import annotations

import importlib
import unittest

from modules.eric_module import EricModule


class EricReconciliationTests(unittest.TestCase):
    def test_conflict_and_quantity_rows_match_the_public_facade(self) -> None:
        reconciliation = importlib.import_module("modules.eric_reconciliation")
        final_data = {
            "records": [
                {"PO Number1": "123", "Working Number": "STYLE-1", "Shipment Mode": "Ocean"},
                {"PO Number1": "123", "Working Number": "STYLE-1", "Shipment Mode": "Air"},
            ]
        }
        key = ("0000000123", "STYLE-1")
        resolution = reconciliation.build_final_shipment_mode_index(final_data)[key]
        self.assertEqual(resolution.status, "conflict")
        self.assertEqual(resolution.diagnostic, "运输方式冲突：Air / Ocean")

        quantity_key = ("0000000123", "STYLE-1", "M")
        rows = reconciliation.build_size_check_rows(
            {quantity_key: 5},
            {quantity_key: 3},
            [quantity_key],
        )
        self.assertEqual(rows, [[
            "0000000123", "STYLE-1", "M", 5, 3, 2,
            reconciliation.CHECK_QTY_DIFF,
        ]])
        self.assertEqual(
            EricModule().build_size_check_rows(
                {quantity_key: 5}, {quantity_key: 3}, [quantity_key]
            ),
            rows,
        )
```

- [ ] **Step 2: 运行测试并确认 RED 原因正确**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_reconciliation -v
```

Expected: 因 `modules.eric_reconciliation` 尚不存在而以 `ModuleNotFoundError` 失败。

- [ ] **Step 3: 创建核对模块并迁移精确定义**

迁移：

```text
ShipmentModeStatus, ShipmentModeKey, RowFillResolver,
ShipmentModeResolution,
ERIC_SP_COUNTRY_HIGHLIGHT_COLOR,
ERIC_SP_COUNTRY_HIGHLIGHT_DESTINATIONS,
build_final_shipment_mode_index, size_check_remark,
build_size_check_rows, build_po_check_rows, normalize_compare_text,
ordered_unique_text, build_po_text_compare_rows,
po_text_compare_status_label, write_table_sheet,
build_ytic_sp_row_fill_resolver,
build_final_data_rows_for_reconciliation,
build_final_podd_by_po,
build_destination_rows_for_reconciliation,
write_reconciliation_workbook
```

所有函数改为模块级函数并补齐参数/返回类型。保留现有常量值、排序、公式和样式。关键依赖形式：

```python
from modules.eric_ytic_parser import (
    CHECK_FINAL_ONLY,
    CHECK_OK,
    CHECK_QTY_DIFF,
    CHECK_YTIC_ONLY,
    normalize_destination_count_flag,
    status_for_quantities,
)
from modules.eric_workbook_utils import (
    EXCEL_DATE_FORMAT,
    QuantityKey,
    autofit_columns,
    index_headers,
    is_output_date_header,
    normalize_date_output_value,
    normalize_po_key,
    normalize_text_key,
    row_value,
)
```

`write_table_sheet()` 和 `write_reconciliation_workbook()` 继续直接创建工作簿；不得改变 Sheet 删除顺序、冻结窗格、公式或保存时机。

- [ ] **Step 4: 在门面保留核对代理与 dataclass 导出**

静态方法直接 alias，原实例方法显式代理。示例：

```python
class EricModule:
    size_check_remark = staticmethod(size_check_remark)
    normalize_compare_text = staticmethod(normalize_compare_text)
    ordered_unique_text = staticmethod(ordered_unique_text)
    po_text_compare_status_label = staticmethod(po_text_compare_status_label)
    build_ytic_sp_row_fill_resolver = staticmethod(build_ytic_sp_row_fill_resolver)
    build_final_data_rows_for_reconciliation = staticmethod(
        build_final_data_rows_for_reconciliation
    )

    def build_final_shipment_mode_index(
        self,
        final_data: dict[str, Any],
    ) -> dict[ShipmentModeKey, ShipmentModeResolution]:
        return build_final_shipment_mode_index(final_data)

    def write_reconciliation_workbook(
        self,
        output_file: str,
        final_data: dict[str, Any],
        ytic_data: dict[str, Any],
        size_check_rows: list[list[Any]],
        po_check_rows: list[list[Any]],
        summary_rows: list[list[Any]],
    ) -> str:
        return write_reconciliation_workbook(
            output_file,
            final_data,
            ytic_data,
            size_check_rows,
            po_check_rows,
            summary_rows,
        )
```

- [ ] **Step 5: 运行核对、工作簿和公共回归测试**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_reconciliation tests.test_eric_module_boundaries tests.test_eric_module -v
```

Expected: 全部通过；现有 Destination、SP、Size Check、PO Text、公式、样式和标色断言保持。

- [ ] **Step 6: 提交核对拆分检查点**

用户已授权计划内提交时执行：

```powershell
git add tms-backend/modules/eric_reconciliation.py tms-backend/modules/eric_module.py tms-backend/tests/test_eric_reconciliation.py
git commit -m "refactor: 提取 Eric 核对逻辑"
```

---

### Task 6: 收口兼容门面、文档和最终门禁

**Files:**
- Modify: `tms-backend/modules/eric_module.py`
- Modify: `tms-backend/tests/test_eric_module_boundaries.py`
- Modify: `tms-backend/tests/test_excel_upload_format_policy.py`
- Modify: `AGENTS.md`
- Modify: `tms-backend/README.md:51,215-216`
- Modify: `docs/engineering-closure-roadmap.md:8-32,46-47`
- Include: `docs/superpowers/plans/2026-08-24-eric-module-boundaries.md`
- Verify: `tms-backend/api/eric_api.py`
- Verify: `tms-backend/modules/__init__.py`

**Interfaces:**
- Consumes: Tasks 2-5 的四个内部模块。
- Produces: 不超过 450 行的兼容门面、无循环导入约束和更新后的长期维护文档。

**最终状态：** 已完成；`test_excel_upload_format_policy.py` 的 legacy `.xls` 门禁已从兼容门面同步到真实 owner `eric_workbook_utils.py`，避免为通过门禁而恢复无用依赖。边界门禁同时解析绝对/相对 `Import` 和 `ImportFrom`，并对五个 Eric 模块的依赖图显式断言无环。

- [ ] **Step 1: 写内部边界的失败测试**

在 `test_eric_module_boundaries.py` 增加：

```python
import ast
import importlib


    def test_internal_modules_are_acyclic_and_facade_is_thin(self) -> None:
        backend_root = Path(__file__).resolve().parents[1]
        module_paths = {
            "modules.eric_module": backend_root / "modules" / "eric_module.py",
            "modules.eric_workbook_utils": backend_root / "modules" / "eric_workbook_utils.py",
            "modules.eric_source_processing": backend_root / "modules" / "eric_source_processing.py",
            "modules.eric_ytic_parser": backend_root / "modules" / "eric_ytic_parser.py",
            "modules.eric_reconciliation": backend_root / "modules" / "eric_reconciliation.py",
        }
        graph = _build_eric_module_import_graph({
            module_name: module_path.read_text(encoding="utf-8")
            for module_name, module_path in module_paths.items()
        })
        facade_module = "modules.eric_module"
        for module_name in sorted(set(module_paths) - {facade_module}):
            with self.subTest(module=module_name):
                self.assertNotIn(facade_module, graph[module_name])
                importlib.import_module(module_name)

        self.assertIsNone(_find_directed_cycle(graph), graph)

        facade_path = module_paths[facade_module]
        self.assertLessEqual(len(facade_path.read_text(encoding="utf-8").splitlines()), 450)
```

测试辅助函数必须在测试文件内解析 `ast.Import` 与绝对/相对 `ast.ImportFrom`，只保留五个 Eric 模块之间的边并运行有向环检测；额外用合成源码覆盖 `import modules.eric_module`、`from modules import eric_source_processing`、相对导入，并用人工环覆盖检测失败路径。

- [ ] **Step 2: 运行边界测试并确认 RED 原因正确**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_module_boundaries.EricModuleBoundaryTests.test_internal_modules_are_acyclic_and_facade_is_thin -v
```

Expected: 四个内部模块应已能导入；测试只因 `eric_module.py` 仍超过 450 行而失败。若失败原因为内部模块反向导入门面，先移除循环依赖再继续。

- [ ] **Step 3: 收缩门面并清理不再需要的导入**

`eric_module.py` 最终只保留：

```text
- 四个内部模块的明确 import；
- YTIC 表头、CHECK 状态和 ShipmentModeResolution 兼容导出；
- EricModule 的静态 alias 与显式实例代理；
- process_file()；
- process_reconciliation()。
```

保留两个流程方法的现有日志捕获、时间戳文件名、统计字段和异常返回。删除已经迁移的函数体和无用 `openpyxl`、`xlrd`、样式、正则、copy 导入。不得用动态 `__getattr__` 或 `*args/**kwargs` 缩短门面。

- [ ] **Step 4: 更新长期维护文档**

在 `AGENTS.md` 的 Eric 边界中增加：

```markdown
Eric Excel 后端公共门面保持 `tms-backend/modules/eric_module.py`；工作簿工具、Pack Size 源文件处理、YTIC 解析和核对输出分别位于 `eric_workbook_utils.py`、`eric_source_processing.py`、`eric_ytic_parser.py` 和 `eric_reconciliation.py`。后续业务调整放入对应内部模块，不把实现重新堆回门面。
```

把 `tms-backend/README.md` 的 Eric 模块表更新为门面和四个内部文件，并把治理状态说明更新为 Eric 已完成首轮拆分。

把 `docs/engineering-closure-roadmap.md` 的当前状态和 P1 行更新为 Eric 已完成，下一批仍按 Jason Result Set、Lucia Finance、iPlex、Excel Template Mapper 单模块推进。

- [ ] **Step 5: 运行完整 Eric 专项验证**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_module_boundaries tests.test_eric_workbook_utils tests.test_eric_source_processing tests.test_eric_ytic_parser tests.test_eric_reconciliation tests.test_eric_module tests.test_eric_api_contract -v
python -m unittest tests.test_file_security_utils.LegacyApiSecurityTests.test_eric_process_returns_sanitized_500_detail -v
python -m compileall modules/eric_module.py modules/eric_workbook_utils.py modules/eric_source_processing.py modules/eric_ytic_parser.py modules/eric_reconciliation.py api/eric_api.py
```

Expected: 全部测试通过，`compileall` 退出 0；安全错误测试仍返回脱敏文案。

- [ ] **Step 6: 运行变更范围门禁和工作区检查**

Run:

```powershell
cd ..
npm run check:changed:dry-run
npm run check:changed
git diff --check
git status --short --branch
```

Expected: changed-check 至少覆盖 Eric 后端专项、工程 whitespace 和当前分支已有质量门禁；全部退出 0。Git 状态只包含本计划列出的文件与六个未触碰的 2026-08-19 未跟踪文档。

- [ ] **Step 7: 提交门面和文档收口检查点**

用户已授权计划内提交时执行：

```powershell
git add AGENTS.md tms-backend/README.md docs/engineering-closure-roadmap.md docs/superpowers/plans/2026-08-24-eric-module-boundaries.md tms-backend/modules/eric_module.py tms-backend/tests/test_eric_module_boundaries.py tms-backend/tests/test_excel_upload_format_policy.py
git commit -m "refactor: 收口 Eric 模块门面"
```

- [ ] **Step 8: 最终核对提交范围**

Run:

```powershell
git status --short --branch
git log --oneline --decorate -8
git diff --stat main...HEAD
```

Expected: 当前分支包含设计提交和本计划的独立实现检查点；没有版本、发布、前端、其他业务模块或六个 2026-08-19 文档变更。
