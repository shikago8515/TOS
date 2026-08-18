# Jane Finished Goods Comparison Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking.

**Goal:** 为 Jane 成品表生成和成品表合并统一增加 PO_Text_Compare 与逐字段成对展示的 Details_Compare，使用 PO Number + PO Line Item # 核对全部来源和结果明细。

**Architecture:** 新增 JaneWorkbookCompareModule 作为 Jane 专用共享比较模块，负责规范化、唯一键索引、款号明细提取、公式业务值计算、差异模型和两个核对 Sheet 的写入。JaneModule 负责把 Result Set 转成预期记录并接入生成流程；JaneFinishedGoodsMergeModule 负责在合并前提取“原表 + 新下单表”预期记录并在合并后写入核对结果。

**Tech Stack:** Python 3、dataclasses、openpyxl、pandas、unittest。

## Global Constraints

- 唯一键固定为 PO Number + PO Line Item #，不得汇总后匹配。
- 所有可见业务明细列参与比较；隐藏 _Jane_* 辅助列、汇总行和公式字符串不比较。
- 公式列比较独立计算的业务值，不依赖 Excel 缓存。
- 一致内容不着色；字段差异仅标对应原值/新值；缺失或重复键仅标关键诊断单元格。
- 核对异常不得阻断主处理流程。
- 不改变前端上传字段、FastAPI 路径、下载 URL 或现有响应字段。
- 不新增依赖，不修改 Electron、发布、部署或版本链路。
- 未经用户明确授权，不执行 git add、git commit、push、merge 或 rebase；提交步骤仅在取得授权后执行。

---

## File Map

- Create: tms-backend/modules/jane_workbook_compare_module.py
  - 定义比较记录、状态、统计模型。
  - 提取款号明细、独立计算公式业务值、比较记录并写入核对 Sheet。
- Create: tms-backend/tests/test_jane_workbook_compare_module.py
  - 覆盖规范化、动态尺码、缺失、重复键、标色和旧 Sheet 覆盖。
- Modify: tms-backend/modules/jane_module.py
  - 从规范化 Result Set 构造预期明细，在保存前生成核对 Sheet。
- Modify: tms-backend/tests/test_jane_module.py
  - 增加生成流程集成测试，更新完整 Sheet 顺序断言。
- Modify: tms-backend/modules/jane_finished_goods_merge_module.py
  - 忽略核对 Sheet，合并前保存来源记录，合并后写核对结果。
- Modify: tms-backend/tests/test_jane_finished_goods_merge_module.py
  - 增加合并流程集成和旧核对 Sheet 忽略测试。

---

### Task 1: Core comparison model and semantic normalization

**Files:**
- Create: tms-backend/modules/jane_workbook_compare_module.py
- Create: tms-backend/tests/test_jane_workbook_compare_module.py

**Interfaces:**
- Produces: JaneDetailRecord、JaneFieldDifference、JaneDetailComparison、JaneComparisonStats。
- Produces: JaneWorkbookCompareModule.compare_records(source_records, generated_records)。
- Produces: JaneWorkbookCompareModule.normalize_key_identifier(value)。

- [ ] **Step 1: Write failing tests for key matching, normalization, missing rows, and duplicate keys**

~~~python
from datetime import date, datetime

from modules.jane_workbook_compare_module import (
    JaneDetailRecord,
    JaneWorkbookCompareModule,
)


def record(po, line, *, sheet="WN-1", role="source", **fields):
    return JaneDetailRecord(
        working_sheet=sheet,
        po_number=po,
        po_line_item=line,
        fields=fields,
        source_role=role,
    )


def test_matches_excel_identifier_and_value_types(self):
    source = [record("000001001", "10.0", mode="Ocean", podd=date(2026, 8, 31))]
    generated = [record(1001, 10, role="generated", mode="Ocean", podd=datetime(2026, 8, 31))]
    result = self.module.compare_records(source, generated)
    self.assertEqual("OK", result[0].status)


def test_reports_mismatch_and_bidirectional_missing_rows(self):
    source = [record("1001", "10", mode="Ocean"), record("1002", "10", mode="Air")]
    generated = [record("1001", "10", role="generated", mode="Sea"), record("1003", "10", role="generated", mode="Air")]
    by_po = {item.display_po_number: item for item in self.module.compare_records(source, generated)}
    self.assertEqual("DIFFERENT", by_po["1001"].status)
    self.assertEqual("MISSING_IN_OUTPUT", by_po["1002"].status)
    self.assertEqual("MISSING_IN_SOURCE", by_po["1003"].status)


def test_duplicate_key_is_not_aggregated(self):
    result = self.module.compare_records(
        [record("1001", "10", qty=2), record("1001", "10", qty=3)],
        [],
    )
    self.assertEqual("DUPLICATE_KEY", result[0].status)
    self.assertIn("来源出现 2 条重复记录", result[0].remarks)
~~~

- [ ] **Step 2: Run the new test module and verify RED**

~~~powershell
Set-Location tms-backend
python -m unittest tests.test_jane_workbook_compare_module -v
~~~

Expected: FAIL with ModuleNotFoundError for modules.jane_workbook_compare_module.

- [ ] **Step 3: Implement the dataclasses and pure comparison engine**

~~~python
@dataclass(frozen=True)
class JaneDetailRecord:
    working_sheet: str
    po_number: Any
    po_line_item: Any
    fields: Mapping[str, Any]
    source_role: str


@dataclass(frozen=True)
class JaneFieldDifference:
    field_name: str
    source_value: Any
    generated_value: Any


@dataclass
class JaneDetailComparison:
    working_sheet: str
    display_po_number: str
    display_po_line_item: str
    source_record: JaneDetailRecord | None
    generated_record: JaneDetailRecord | None
    status: str
    remarks: str
    differences: list[JaneFieldDifference] = field(default_factory=list)


@dataclass(frozen=True)
class JaneComparisonStats:
    source_po_count: int
    generated_po_count: int
    detail_count: int
    different_field_count: int
    missing_record_count: int
    duplicate_key_count: int


class JaneWorkbookCompareModule:
    PO_SHEET = "PO_Text_Compare"
    DETAILS_SHEET = "Details_Compare"
    IGNORED_SHEETS = {"Summary", "Sheet1", "错误信息", PO_SHEET, DETAILS_SHEET}

    def compare_records(self, source_records, generated_records):
        source_index = self._index_records(source_records)
        generated_index = self._index_records(generated_records)
        keys = sorted(set(source_index).union(generated_index), key=self._detail_key_sort)
        return [
            self._compare_key(key, source_index.get(key, []), generated_index.get(key, []))
            for key in keys
        ]
~~~

Implementation details:

- Key identifiers trim whitespace, remove numeric .0 and non-business leading zeroes, and uppercase nonnumeric identifiers.
- Comparable values normalize dates to yyyy-mm-dd, numeric values to Decimal, and empty Excel values to one empty sentinel.
- Text trims only outer whitespace; content and case remain significant.
- _index_records returns dict[tuple[str, str], list[JaneDetailRecord]] and never aggregates duplicates.
- Missing and duplicate statuses take precedence over field differences.
- Remarks name the field and show source/generated values, truncating each value to 120 characters.

- [ ] **Step 4: Run the focused tests and verify GREEN**

~~~powershell
Set-Location tms-backend
python -m unittest tests.test_jane_workbook_compare_module -v
~~~

- [ ] **Step 5: Review scope; commit only when explicitly authorized**

~~~powershell
git status --short --branch
git diff -- tms-backend/modules/jane_workbook_compare_module.py tms-backend/tests/test_jane_workbook_compare_module.py
~~~

Authorized commit command:

~~~powershell
git add tms-backend/modules/jane_workbook_compare_module.py tms-backend/tests/test_jane_workbook_compare_module.py
git commit -m "feat: 添加Jane成品表核对引擎"
~~~

---

### Task 2: Workbook detail extraction and comparison Sheet writer

**Files:**
- Modify: tms-backend/modules/jane_workbook_compare_module.py
- Modify: tms-backend/tests/test_jane_workbook_compare_module.py

**Interfaces:**
- Produces: extract_detail_records(workbook, source_role, field_defaults=None, field_overrides=None)。
- Produces: write_comparison_sheets(workbook, source_records, generated_records) -> JaneComparisonStats。

- [ ] **Step 1: Write failing extraction tests**

Create a workbook fixture with:

- WN-1 headers in columns A:T.
- Size columns 36 and 40.
- Two detail rows keyed by 1001/10 and 1001/20, with the second row PO display blank.
- Formula text in PO QTY and EACH PO TOTAL QTY.
- Hidden _Jane_CATEGORY and _Jane_PO.
- Sub. Total and Total rows.

Assert:

~~~python
records = self.module.extract_detail_records(workbook, source_role="generated")
self.assertEqual([("1001", "10"), ("1001", "20")], [
    (str(item.po_number), str(item.po_line_item)) for item in records
])
self.assertEqual(2, records[0].fields["36"])
self.assertEqual(3, records[1].fields["40"])
self.assertEqual(2, records[0].fields["PO QTY"])
self.assertEqual(3, records[1].fields["PO QTY"])
self.assertEqual(5, records[0].fields["EACH PO TOTAL QTY"])
self.assertIsNone(records[1].fields["EACH PO TOTAL QTY"])
self.assertNotIn("_Jane_CATEGORY", records[0].fields)
~~~

- [ ] **Step 2: Write failing writer and color tests**

~~~python
stats = self.module.write_comparison_sheets(
    workbook,
    source_records=[record("1001", "10", mode="Ocean", podd="2026-08-31")],
    generated_records=[record("1001", "10", role="generated", mode="Air", podd="2026-08-31")],
)
details = workbook["Details_Compare"]
headers = [cell.value for cell in details[1]]
source_mode = headers.index("Source - mode") + 1
generated_mode = headers.index("Generated - mode") + 1
source_podd = headers.index("Source - podd") + 1
self.assertTrue(details.cell(2, source_mode).fill.fgColor.rgb.endswith("FFC7CE"))
self.assertTrue(details.cell(2, generated_mode).fill.fgColor.rgb.endswith("FFC7CE"))
self.assertNotEqual("solid", details.cell(2, source_podd).fill.fill_type)
self.assertEqual(1, stats.different_field_count)
~~~

Add a second test that starts with stale PO_Text_Compare and Details_Compare sheets, writes a source-only record, and asserts:

- exactly one copy of each diagnostic Sheet remains;
- status is MISSING_IN_OUTPUT;
- key, Status, and Remarks use FCE4D6;
- ordinary empty value-pair cells remain unfilled.

- [ ] **Step 3: Run the test module and verify RED**

~~~powershell
Set-Location tms-backend
python -m unittest tests.test_jane_workbook_compare_module -v
~~~

Expected: FAIL because the extraction and writer APIs do not exist.

- [ ] **Step 4: Implement header-driven extraction**

~~~python
def extract_detail_records(
    self,
    workbook: openpyxl.Workbook,
    *,
    source_role: str,
    field_defaults: Mapping[str, Any] | None = None,
    field_overrides: Mapping[str, Any] | None = None,
) -> list[JaneDetailRecord]:
    records = []
    for worksheet in workbook.worksheets:
        if worksheet.title in self.IGNORED_SHEETS:
            continue
        records.extend(self._extract_worksheet_records(
            worksheet,
            source_role=source_role,
            field_defaults=field_defaults or {},
            field_overrides=field_overrides or {},
        ))
    self._apply_each_po_totals(records)
    return records
~~~

Extraction rules:

- Base headers come from row 1; repeated size sections are detected by sourcing size in column 14.
- Each section begins two rows after its size header and ends before Sub. Total.
- Column 14 is exposed as DESTINATION.
- Dynamic headers use the active section's technical-size row.
- Header newlines and repeated spaces collapse, so EACH PO TOTAL QTY has one stable name.
- Hidden columns and headers beginning _Jane_ are excluded.
- PO is forward-filled only within the current detail section.
- Rows without PO Line Item # and all subtotal/total/statistic rows are excluded.
- PO QTY equals the numeric sum of dynamic-size cells.
- EACH PO TOTAL QTY is computed by PO but populated only where its visible cell is nonempty.
- CRD/PODD一致 is calculated as y/n when requested by defaults, overrides, or an existing header.
- Defaults fill blank values; overrides replace values.

- [ ] **Step 5: Implement the two Sheet writers**

~~~python
def write_comparison_sheets(
    self,
    workbook,
    *,
    source_records,
    generated_records,
) -> JaneComparisonStats:
    source_list = list(source_records)
    generated_list = list(generated_records)
    comparisons = self.compare_records(source_list, generated_list)
    self._remove_existing_comparison_sheets(workbook)
    self._write_po_sheet(workbook, source_list, generated_list)
    self._write_details_sheet(workbook, comparisons)
    return self._build_stats(source_list, generated_list, comparisons)
~~~

Writer rules:

- PO_Text_Compare columns: PO Number, In Source Excel, In Generated Excel, Status, Remarks.
- Details_Compare columns: Working Sheet, PO Number, PO Line Item #, paired ordered-union fields, Status, Remarks.
- Header uses dark blue fill, white bold font, thin borders, filter, and A2 freeze pane.
- Value mismatch fill is FFC7CE and applies only to the differing source/generated pair.
- Missing/duplicate fill is FCE4D6 and applies only to Working Sheet, key, Status, and Remarks.
- Column widths cap at 48; Remarks wraps.
- Both sheets use stable natural ordering.

- [ ] **Step 6: Run shared-module tests and verify GREEN**

~~~powershell
Set-Location tms-backend
python -m unittest tests.test_jane_workbook_compare_module -v
~~~

- [ ] **Step 7: Review scope; commit only when explicitly authorized**

~~~powershell
git status --short --branch
git diff -- tms-backend/modules/jane_workbook_compare_module.py tms-backend/tests/test_jane_workbook_compare_module.py
~~~

Authorized commit:

~~~powershell
git add tms-backend/modules/jane_workbook_compare_module.py tms-backend/tests/test_jane_workbook_compare_module.py
git commit -m "feat: 生成Jane逐字段核对工作表"
~~~

---

### Task 3: Integrate Jane finished-goods generation

**Files:**
- Modify: tms-backend/modules/jane_module.py
- Modify: tms-backend/tests/test_jane_module.py

**Interfaces:**
- Produces: JaneModule._build_generation_comparison_records(df, country_lookup)。
- Consumes: shared extractor and writer from Task 2.

- [ ] **Step 1: Add a failing generation integration test**

~~~python
def test_process_adds_po_and_field_comparison_sheets(self):
    rows = [
        self._tms_row("WN-1", "ART-1", "GERMANY", "1001", 1001, 10, 2),
        self._tms_row("WN-1", "ART-1", "GERMANY", "1001", 1001, 20, 3),
    ]
    wb = self._process_rows(rows)
    self.assertIn("PO_Text_Compare", wb.sheetnames)
    self.assertIn("Details_Compare", wb.sheetnames)
    headers = [cell.value for cell in wb["Details_Compare"][1]]
    self.assertIn("Source - Shipment Mode", headers)
    self.assertIn("Generated - Shipment Mode", headers)
    self.assertIn("Source - 36", headers)
    status_col = headers.index("Status") + 1
    self.assertEqual(["OK", "OK"], [
        wb["Details_Compare"].cell(row, status_col).value for row in (2, 3)
    ])
~~~

Update the three existing exact wb.sheetnames assertions to append PO_Text_Compare and Details_Compare.

- [ ] **Step 2: Run the new test and verify RED**

~~~powershell
Set-Location tms-backend
python -m unittest tests.test_jane_module.JaneModuleWorkbookTests.test_process_adds_po_and_field_comparison_sheets -v
~~~

- [ ] **Step 3: Build expected generation records independently from Result Set**

~~~python
def _build_generation_comparison_records(self, df, country_lookup):
    destination_col = self._find_column(
        df, ["Country/Region", "DESTINATION", "Destination"]
    )
    po_totals = self._comparison_po_totals(df)
    records = []
    seen_po = set()
    for _, row in df.iterrows():
        po_key = JaneWorkbookCompareModule.normalize_key_identifier(row.get("PO Number"))
        quantity = self._to_number(row.get("Ordered Quantity"))
        technical_size = self._normalize_size(row.get("Technical Size"))
        fields = self._generation_comparison_fields(
            row,
            destination=self._resolve_auto_destination(row, destination_col, country_lookup),
            technical_size=technical_size,
            quantity=quantity,
            each_po_total=po_totals[po_key] if po_key not in seen_po else None,
        )
        seen_po.add(po_key)
        records.append(JaneDetailRecord(
            working_sheet=self._normalize_text(row.get("Working Number")),
            po_number=row.get("PO Number"),
            po_line_item=row.get("PO Line Item #"),
            fields=fields,
            source_role="Result Set",
        ))
    return records
~~~

Fields must include all fixed visible business headers, DESTINATION, the active Technical Size column, PO QTY, and EACH PO TOTAL QTY. PO Number and PO Line Item # remain key columns and are not duplicated in fields.

- [ ] **Step 4: Generate diagnostics immediately before save**

~~~python
comparison_module = JaneWorkbookCompareModule()
source_records = self._build_generation_comparison_records(df_filtered, country_lookup)
generated_records = comparison_module.extract_detail_records(wb, source_role="生成结果")
comparison_stats = comparison_module.write_comparison_sheets(
    wb,
    source_records=source_records,
    generated_records=generated_records,
)
log(
    f"核对完成：来源 PO {comparison_stats.source_po_count}，"
    f"结果 PO {comparison_stats.generated_po_count}，"
    f"字段差异 {comparison_stats.different_field_count}，"
    f"缺失记录 {comparison_stats.missing_record_count}，"
    f"重复键 {comparison_stats.duplicate_key_count}"
)
~~~

Keep the existing API result object unchanged.

- [ ] **Step 5: Run generation regression tests**

~~~powershell
Set-Location tms-backend
python -m unittest tests.test_jane_workbook_compare_module tests.test_jane_module -v
~~~

- [ ] **Step 6: Review scope; commit only when explicitly authorized**

~~~powershell
git status --short --branch
git diff -- tms-backend/modules/jane_module.py tms-backend/tests/test_jane_module.py
~~~

Authorized commit:

~~~powershell
git add tms-backend/modules/jane_module.py tms-backend/tests/test_jane_module.py
git commit -m "feat: 为Jane成品表生成添加核对"
~~~

---

### Task 4: Integrate Jane finished-goods merge

**Files:**
- Modify: tms-backend/modules/jane_finished_goods_merge_module.py
- Modify: tms-backend/tests/test_jane_finished_goods_merge_module.py

**Interfaces:**
- Consumes: shared extractor and writer from Task 2.
- Produces: merged workbook with refreshed PO_Text_Compare and Details_Compare.

- [ ] **Step 1: Add failing merge integration tests**

~~~python
def test_merge_adds_po_and_field_comparison_sheets(self):
    with tempfile.TemporaryDirectory() as folder:
        result = self.module.process_reports(
            original_path=self._save_workbook(
                self._build_original_workbook(), folder, "original.xlsx"
            ),
            new_order_path=self._save_workbook(
                self._build_new_order_workbook(), folder, "new-order.xlsx"
            ),
            output_dir=folder,
            order_date="2026-06-29",
        )
        self.assertTrue(result["success"], result["message"])
        workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
        self.assertIn("PO_Text_Compare", workbook.sheetnames)
        self.assertIn("Details_Compare", workbook.sheetnames)
        headers = [cell.value for cell in workbook["Details_Compare"][1]]
        status_col = headers.index("Status") + 1
        statuses = [
            workbook["Details_Compare"].cell(row, status_col).value
            for row in range(2, workbook["Details_Compare"].max_row + 1)
        ]
        self.assertEqual({"OK"}, set(statuses))


def test_old_comparison_sheets_are_replaced_not_read_as_details(self):
    with tempfile.TemporaryDirectory() as folder:
        original = self._build_original_workbook()
        original.create_sheet("PO_Text_Compare").append(["stale"])
        original.create_sheet("Details_Compare").append(["stale"])
        result = self.module.process_reports(
            original_path=self._save_workbook(
                original, folder, "original-with-diagnostics.xlsx"
            ),
            new_order_path=self._save_workbook(
                self._build_new_order_workbook(), folder, "new-order.xlsx"
            ),
            output_dir=folder,
            order_date="2026-06-29",
        )
        self.assertTrue(result["success"], result["message"])
        workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
        self.assertEqual(1, workbook.sheetnames.count("PO_Text_Compare"))
        self.assertEqual(1, workbook.sheetnames.count("Details_Compare"))
        self.assertEqual("PO Number", workbook["PO_Text_Compare"]["A1"].value)
~~~

Use existing save/process helpers rather than adding production-only test hooks.

- [ ] **Step 2: Run the new tests and verify RED**

~~~powershell
Set-Location tms-backend
python -m unittest tests.test_jane_finished_goods_merge_module.JaneFinishedGoodsMergeModuleTests.test_merge_adds_po_and_field_comparison_sheets tests.test_jane_finished_goods_merge_module.JaneFinishedGoodsMergeModuleTests.test_old_comparison_sheets_are_replaced_not_read_as_details -v
~~~

- [ ] **Step 3: Exclude diagnostics and capture sources before mutation**

~~~python
IGNORED_DETAIL_SHEETS = {
    "Summary",
    "Sheet1",
    "错误信息",
    JaneWorkbookCompareModule.PO_SHEET,
    JaneWorkbookCompareModule.DETAILS_SHEET,
}

comparison_module = JaneWorkbookCompareModule()
original_records = comparison_module.extract_detail_records(
    original_wb,
    source_role="原成品表",
    field_defaults={
        self.BATCH_HEADER: context.history_label,
        self.DATE_CHECK_HEADER: None,
    },
)
new_order_records = comparison_module.extract_detail_records(
    new_order_wb,
    source_role="新下单部分表",
    field_overrides={
        self.BATCH_HEADER: context.order_label,
        self.DATE_CHECK_HEADER: None,
    },
)
source_records = [*original_records, *new_order_records]
~~~

Capture these records after load/annotation but before helper-column insertion, row insertion, or formula rewriting. The extractor computes CRD/PODD一致 from CRD and PODD when requested.

- [ ] **Step 4: Write diagnostics after final detail normalization**

~~~python
generated_records = comparison_module.extract_detail_records(
    original_wb,
    source_role="合并结果",
)
comparison_stats = comparison_module.write_comparison_sheets(
    original_wb,
    source_records=source_records,
    generated_records=generated_records,
)
logs.append(
    f"核对完成：来源 PO {comparison_stats.source_po_count}，"
    f"结果 PO {comparison_stats.generated_po_count}，"
    f"字段差异 {comparison_stats.different_field_count}，"
    f"缺失记录 {comparison_stats.missing_record_count}，"
    f"重复键 {comparison_stats.duplicate_key_count}"
)
~~~

Call this after Summary/Sheet1/error-sheet updates and detail visibility normalization, but before save. Do not change the API response fields.

- [ ] **Step 5: Run merge module and API tests**

~~~powershell
Set-Location tms-backend
python -m unittest tests.test_jane_workbook_compare_module tests.test_jane_finished_goods_merge_module tests.test_jane_finished_goods_merge_api -v
~~~

- [ ] **Step 6: Review scope; commit only when explicitly authorized**

~~~powershell
git status --short --branch
git diff -- tms-backend/modules/jane_finished_goods_merge_module.py tms-backend/tests/test_jane_finished_goods_merge_module.py
~~~

Authorized commit:

~~~powershell
git add tms-backend/modules/jane_finished_goods_merge_module.py tms-backend/tests/test_jane_finished_goods_merge_module.py
git commit -m "feat: 为Jane成品表合并添加核对"
~~~

---

### Task 5: Cross-flow regression and final verification

**Files:**
- Modify only files from Tasks 1–4 if a verified defect is found.

**Interfaces:**
- Consumes all implementation from Tasks 1–4.
- Produces a verified backend-only change with no API or unrelated-module drift.

- [ ] **Step 1: Run the required focused test matrix**

~~~powershell
Set-Location tms-backend
python -m unittest tests.test_jane_workbook_compare_module tests.test_jane_module tests.test_jane_finished_goods_merge_module tests.test_jane_finished_goods_merge_api -v
~~~

Expected: zero failures and zero errors.

- [ ] **Step 2: Run Jane API contracts**

~~~powershell
Set-Location tms-backend
python -m unittest tests.test_jane_api_contract tests.test_jane_subflow_api_contract -v
~~~

Expected: all tests PASS and existing response fields remain unchanged.

- [ ] **Step 3: Run the repository backend entrypoint**

~~~powershell
Set-Location D:\project\TOS-main
npm run check:backend
~~~

Expected: exit code 0. If it reports an unrelated baseline failure, record the exact failing test and do not modify unrelated code.

- [ ] **Step 4: Inspect one generated workbook from each flow**

~~~python
for workbook_path in (generation_output_path, merge_output_path):
    workbook = openpyxl.load_workbook(workbook_path, data_only=False)
    assert workbook.sheetnames[-2:] == ["PO_Text_Compare", "Details_Compare"]
    assert workbook["PO_Text_Compare"].freeze_panes == "A2"
    assert workbook["Details_Compare"].freeze_panes == "A2"
    assert workbook["PO_Text_Compare"].auto_filter.ref
    assert workbook["Details_Compare"].auto_filter.ref
~~~

Also verify readable headers, wrapped Remarks, no duplicate diagnostics, and targeted fills only.

- [ ] **Step 5: Run final diff and scope audit**

~~~powershell
git status --short --branch
git diff --check
git diff --stat
~~~

Expected scope:

- docs/superpowers design and plan;
- one new comparison module and test;
- two Jane modules and their focused tests;
- no frontend, Electron, release, deployment, version, lockfile, or dependency changes.

- [ ] **Step 6: Commit the complete feature only when explicitly requested**

~~~powershell
git add docs/superpowers/specs/2026-08-18-jane-finished-goods-comparison-design.md docs/superpowers/plans/2026-08-18-jane-finished-goods-comparison.md tms-backend/modules/jane_workbook_compare_module.py tms-backend/modules/jane_module.py tms-backend/modules/jane_finished_goods_merge_module.py tms-backend/tests/test_jane_workbook_compare_module.py tms-backend/tests/test_jane_module.py tms-backend/tests/test_jane_finished_goods_merge_module.py
git commit -m "feat: 添加Jane成品表逐行逐列核对"
~~~

Do not push unless the user explicitly requests it.
