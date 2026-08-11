# Eric Reconciliation Output Rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Preserve the Size Breakdown shipment mode in `Final_Data`, generate `SHIP MODE NOTE` from the two ship-mode columns, and prevent formula source text from distorting Eric output column widths.

**Architecture:** Keep all behavior inside the existing Eric processing module. `Final_Data` remains owned by Size Breakdown data, while `Destination_Extract` remains owned by Check Excel data plus explicitly derived reconciliation fields. Reuse the existing width helper but make it formula-aware so every Eric output sheet receives consistent bounded widths.

**Tech Stack:** Python 3, `openpyxl`, `unittest`, existing `EricModule` processing pipeline.

## Global Constraints

- Keep existing API paths, response fields, sheet names, column names, column order, filters, freeze panes, and download behavior.
- `Final_Data.Shipment Mode` must preserve the Size Breakdown source value exactly.
- `SHIP MODE NOTE` is a static boolean `TRUE` or an empty cell.
- Ship-mode note comparisons are case-insensitive and ignore surrounding whitespace.
- Formula source text must not participate in width estimation; existing width bounds remain active.
- Do not commit, push, merge, or deploy without explicit user authorization.

---

### Task 1: Preserve the Size Breakdown Shipment Mode

**Files:**
- Modify: `tms-backend/tests/test_eric_module.py:253`
- Modify: `tms-backend/modules/eric_module.py:1212-1270`

**Interfaces:**
- Consumes: `final_data: Dict[str, Any]` returned by `read_final_data`.
- Produces: `build_final_data_rows_for_reconciliation(final_data: Dict[str, Any]) -> List[List[Any]]` containing source-owned values without Check Excel overwrite.

- [x] **Step 1: Change the existing regression test to require source preservation**

Rename `test_reconciliation_final_data_overrides_shipment_mode_from_check_excel_by_po` to `test_reconciliation_final_data_preserves_size_breakdown_shipment_mode`. Keep its existing `final_data` and `ytic_data` fixtures unchanged, then replace the three shipment-mode assertions with:

```python
self.assertEqual(rows[1][shipment_mode_index], "Air")
self.assertEqual(rows[2][shipment_mode_index], "Air")
self.assertEqual(rows[3][shipment_mode_index], "Air")
```

- [x] **Step 2: Run the focused test and verify RED**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_module.EricModuleYticSourceTests.test_reconciliation_final_data_preserves_size_breakdown_shipment_mode -v
```

Expected: FAIL because the first two output rows are currently overwritten to `Ocean`.

- [x] **Step 3: Remove the Check Excel override path**

Delete `build_shipment_mode_by_po`, remove the unused `ytic_data` parameter, and return records in the original header order:

```python
@staticmethod
def build_final_data_rows_for_reconciliation(
    final_data: Dict[str, Any],
) -> List[List[Any]]:
    final_headers = final_data["headers"]
    return [
        [record.get(header) for header in final_headers]
        for record in final_data["records"]
    ]
```

Update `write_reconciliation_workbook` to call:

```python
final_rows = self.build_final_data_rows_for_reconciliation(final_data)
```

- [x] **Step 4: Run the focused test and verify GREEN**

Run the Step 2 command again. Expected: PASS.

### Task 2: Generate SHIP MODE NOTE

**Files:**
- Modify: `tms-backend/tests/test_eric_module.py:361-642`
- Modify: `tms-backend/modules/eric_module.py:1284-1333`

**Interfaces:**
- Consumes: `*SHIP MODE` and `SHIP MODE` values in each `Destination_Extract` row.
- Produces: `SHIP MODE NOTE` value `True` only for normalized keys `BY SEA` and `OCEAN`; otherwise `None`.

- [x] **Step 1: Add matching, non-matching, and normalization cases to the workbook test**

Use three destination rows in the existing reconciliation workbook fixture:

```python
# Row 2
"By Sea", "Ocean", "",
# Row 3
"By Truck", "By Truck", "",
# Row 4
" by sea ", "oCeAn", "",
```

Assert observable workbook values:

```python
self.assertIs(destination_sheet["L2"].value, True)
self.assertIsNone(destination_sheet["L3"].value)
self.assertIs(destination_sheet["L4"].value, True)
```

- [x] **Step 2: Run the focused workbook test and verify RED**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_module.EricModuleYticSourceTests.test_reconciliation_workbook_contains_required_sheets_and_text_compare -v
```

Expected: FAIL because `SHIP MODE NOTE` is currently copied as blank.

- [x] **Step 3: Derive the note during Destination_Extract export**

Resolve the three indexes once in `build_destination_rows_for_reconciliation`:

```python
source_ship_mode_index = header_index.get("*SHIP MODE")
ship_mode_index = header_index.get("SHIP MODE")
ship_mode_note_index = header_index.get("SHIP MODE NOTE")
```

For every export row, set the note after ensuring the row is long enough:

```python
if ship_mode_note_index is not None:
    while len(export_row) <= ship_mode_note_index:
        export_row.append(None)
    is_by_sea_ocean = (
        source_ship_mode_index is not None
        and ship_mode_index is not None
        and self.normalize_text_key(self.row_value(export_row, source_ship_mode_index)) == "BY SEA"
        and self.normalize_text_key(self.row_value(export_row, ship_mode_index)) == "OCEAN"
    )
    export_row[ship_mode_note_index] = True if is_by_sea_ocean else None
```

- [x] **Step 4: Run the focused workbook test and verify GREEN**

Run the Step 2 command again. Expected: PASS.

### Task 3: Make Eric Autofit Formula-Aware

**Files:**
- Modify: `tms-backend/tests/test_eric_module.py:1-20`
- Modify: `tms-backend/tests/test_eric_module.py` near the existing formatting tests
- Modify: `tms-backend/modules/eric_module.py:167-187`

**Interfaces:**
- Consumes: an `openpyxl` worksheet with headers, ordinary values, and formula cells.
- Produces: bounded column widths based on displayed content candidates, excluding formula expression text.

- [x] **Step 1: Add a focused formula-width regression test**

Import `Workbook` and exercise the real helper:

```python
from openpyxl import Workbook, load_workbook

def test_autofit_columns_ignores_formula_source_text(self):
    wb = Workbook()
    ws = wb.active
    ws.append(["DATE MARGIN", "DESCRIPTION"])
    ws.append(['=IF(OR(G2="",H2=""),"",G2-H2)', "ordinary value controls width"])

    self.module.autofit_columns(ws, min_width=8, max_width=42)

    self.assertEqual(ws.column_dimensions["A"].width, 13)
    self.assertEqual(ws.column_dimensions["B"].width, 31)
```

- [x] **Step 2: Run the focused width test and verify RED**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_module.EricModuleYticSourceTests.test_autofit_columns_ignores_formula_source_text -v
```

Expected: FAIL because column A currently uses the formula string and expands beyond 13.

- [x] **Step 3: Exclude formula cells from width estimation**

Adjust the existing scan without changing its bounds:

```python
cell = ws.cell(row=row_idx, column=col_idx)
if cell.data_type == "f":
    continue
max_length = max(max_length, EricModule.estimate_text_width(cell.value))
```

- [x] **Step 4: Run the focused width test and verify GREEN**

Run the Step 2 command again. Expected: PASS.

### Task 4: Regression and Real Workbook Verification

**Files:**
- Verify: `tms-backend/modules/eric_module.py`
- Verify: `tms-backend/tests/test_eric_module.py`
- Source fixture: `C:/Users/Jax_shi/Documents/xwechat_files/wxid_3evca3d6xwvp22_a3e5/msg/file/2026-08/SS27 Pack bulk order breakdown 0720-1L8012-新增826010 PO 汇总 - 2.xlsx`

**Interfaces:**
- Consumes: Eric API/module contracts and the supplied SS27 workbook.
- Produces: verified tests plus a temporary generated `Final_Data` workbook outside the repository.

- [x] **Step 1: Run Eric module and API contract tests**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_module tests.test_eric_api_contract -v
```

Expected: all tests PASS with no errors.

- [x] **Step 2: Process the supplied SS27 workbook into a temporary directory**

Use `EricModule.process_file` with a temporary output directory and load the generated `_final.xlsx` with `openpyxl`.

- [x] **Step 3: Verify representative source-owned values**

Check `Final_Data` rows whose `PO Number1` is `902885740` or `902885741`:

```python
assert all(row[4] == "SPEED TRUCK" for row in target_rows)
```

Also verify the generated `Final_Data` widths remain within `FINAL_DATA_MAX_WIDTH`.

- [x] **Step 4: Verify the reconciliation workbook behavior through the integration fixture**

Confirm the workbook test covers:

```text
Final_Data.Shipment Mode: source value preserved
Destination_Extract.L2: TRUE
Destination_Extract.L3: blank
Destination_Extract.L4: TRUE
Destination_Extract.I width: based on DATE MARGIN header, not formula text
```

- [x] **Step 5: Review the final diff and working tree**

Run:

```powershell
git diff --check
git diff -- tms-backend/modules/eric_module.py tms-backend/tests/test_eric_module.py docs/superpowers/specs/2026-08-11-eric-reconciliation-output-rules-design.md docs/superpowers/plans/2026-08-11-eric-reconciliation-output-rules.md
git status --short --branch
```

Expected: no whitespace errors; only the four in-scope files are modified or added. Do not stage or commit unless the user explicitly authorizes it.
