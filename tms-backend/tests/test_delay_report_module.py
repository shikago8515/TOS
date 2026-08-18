from __future__ import annotations

import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import patch

from openpyxl import Workbook, load_workbook

from modules.delay_report_module import (
    DELAY_REPORT_FIELDS,
    DETAIL_REASON_OPTIONS,
    build_delay_report_workbook,
    inspect_delay_report_workbook,
    preview_delay_report_import,
)


class DelayReportModuleTests(unittest.TestCase):
    def _save_workbook(self, rows: list[list[object]]) -> tuple[tempfile.TemporaryDirectory[str], Path]:
        temp_dir = tempfile.TemporaryDirectory()
        workbook_path = Path(temp_dir.name) / "source.xlsx"
        workbook = Workbook()
        worksheet = workbook.active
        worksheet.title = "Source"
        for row in rows:
            worksheet.append(row)
        workbook.save(workbook_path)
        workbook.close()
        return temp_dir, workbook_path

    def test_defines_the_24_delay_report_fields_in_workbook_order(self) -> None:
        self.assertEqual(len(DELAY_REPORT_FIELDS), 24)
        self.assertEqual(DELAY_REPORT_FIELDS[0].key, "factory_code")
        self.assertEqual(DELAY_REPORT_FIELDS[1].key, "po_number")
        self.assertEqual(DELAY_REPORT_FIELDS[14].key, "new_podd")
        self.assertEqual(DELAY_REPORT_FIELDS[-1].key, "fill_in_date")
        self.assertEqual(sum(field.required for field in DELAY_REPORT_FIELDS), 1)

    def test_inspect_selects_the_header_and_suggests_alias_mappings(self) -> None:
        temp_dir, workbook_path = self._save_workbook(
            [
                ["Delay export", None, None],
                ["PO No.", "修改后交期", "供应商确认"],
                ["000123", datetime(2026, 7, 21), "YES"],
            ]
        )
        self.addCleanup(temp_dir.cleanup)

        result = inspect_delay_report_workbook(workbook_path)

        self.assertEqual(result["selected_sheet"]["name"], "Source")
        self.assertEqual(result["selected_sheet"]["header_row"], 2)
        suggestions = {
            suggestion["target_field"]: suggestion
            for suggestion in result["suggestions"]
        }
        self.assertEqual(suggestions["po_number"]["source_column"], 1)
        self.assertEqual(suggestions["new_podd"]["source_column"], 2)
        self.assertEqual(suggestions["supplier_confirmed"]["source_column"], 3)
        self.assertEqual(len(result["fingerprint"]), 64)

    def test_preview_normalizes_identifiers_dates_and_reason_codes(self) -> None:
        reason = "02    0006    FACTORY GENERAL CAPACITY PROBLEM"
        temp_dir, workbook_path = self._save_workbook(
            [
                ["PO No.", "New PODD", "PODD Delay Reason", "Supplier Confirmed", "PO Qty"],
                ["000123", datetime(2026, 7, 21), reason, "yes", "1,250"],
            ]
        )
        self.addCleanup(temp_dir.cleanup)

        result = preview_delay_report_import(
            workbook_path,
            sheet_name="Source",
            header_row=1,
            mapping={
                "po_number": 1,
                "new_podd": 2,
                "podd_detail_reason": 3,
                "supplier_confirmed": 4,
                "po_qty": 5,
            },
            duplicate_mode="append",
            match_fields=[],
        )

        self.assertTrue(result["commit_ready"])
        self.assertEqual(result["summary"]["valid_rows"], 1)
        row = result["normalized_rows"][0]
        self.assertEqual(row["po_number"], "000123")
        self.assertEqual(row["new_podd"], "2026-07-21")
        self.assertEqual(row["drc_new_podd"], 6)
        self.assertEqual(row["supplier_confirmed"], "Yes")
        self.assertEqual(row["po_qty"], "1250")

    def test_preview_streams_rows_without_random_cell_access(self) -> None:
        temp_dir, workbook_path = self._save_workbook(
            [
                ["PO Number", "New PODD"],
                ["000123", datetime(2026, 7, 21)],
                ["000124", datetime(2026, 7, 22)],
            ]
        )
        self.addCleanup(temp_dir.cleanup)

        # ReadOnlyWorksheet.cell 会从工作表开头重新扫描；逐单元格调用会让真实台账近似平方级变慢。
        with patch(
            "openpyxl.worksheet._read_only.ReadOnlyWorksheet.cell",
            side_effect=AssertionError("预览必须使用流式行迭代"),
        ):
            result = preview_delay_report_import(
                workbook_path,
                sheet_name="Source",
                header_row=1,
                mapping={"po_number": 1, "new_podd": 2},
                duplicate_mode="append",
                match_fields=[],
            )

        self.assertTrue(result["commit_ready"])
        self.assertEqual(result["summary"]["valid_rows"], 2)

    def test_preview_reports_formula_without_cached_result_and_reason_conflict(self) -> None:
        reason = "01    0001    T2/T3 MATERIAL / COMPONENT QUALITY ISSUE"
        temp_dir, workbook_path = self._save_workbook(
            [
                ["PO Number", "New PODD", "DRC for New PODD", "PODD Detail Reason"],
                ["0902600538", "=TODAY()", 6, reason],
            ]
        )
        self.addCleanup(temp_dir.cleanup)

        result = preview_delay_report_import(
            workbook_path,
            sheet_name="Source",
            header_row=1,
            mapping={
                "po_number": 1,
                "new_podd": 2,
                "drc_new_podd": 3,
                "podd_detail_reason": 4,
            },
            duplicate_mode="append",
            match_fields=[],
        )

        self.assertFalse(result["commit_ready"])
        error_codes = {error["code"] for error in result["errors"]}
        self.assertIn("formula_result_missing", error_codes)
        self.assertIn("reason_code_conflict", error_codes)

    def test_preview_requires_nonempty_unique_match_fields_for_update(self) -> None:
        temp_dir, workbook_path = self._save_workbook(
            [
                ["PO Number", "Salesline"],
                ["0902600538", "10"],
                ["0902600538", "10"],
            ]
        )
        self.addCleanup(temp_dir.cleanup)

        result = preview_delay_report_import(
            workbook_path,
            sheet_name="Source",
            header_row=1,
            mapping={"po_number": 1, "salesline": 2},
            duplicate_mode="update",
            match_fields=["po_number", "salesline"],
        )

        self.assertFalse(result["commit_ready"])
        self.assertIn("duplicate_match_key", {error["code"] for error in result["errors"]})

    def test_export_preserves_header_order_and_cell_types(self) -> None:
        content = build_delay_report_workbook(
            [
                {
                    "po_number": "000123",
                    "po_qty": "1250.5",
                    "new_podd": "2026-07-21",
                    "supplier_confirmed": "No",
                }
            ]
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "delay-report.xlsx"
            path.write_bytes(content)
            workbook = load_workbook(path, data_only=True)
            worksheet = workbook["Delay Report"]
            self.assertEqual(
                [worksheet.cell(1, index).value for index in range(1, 25)],
                [field.label for field in DELAY_REPORT_FIELDS],
            )
            self.assertEqual(worksheet["B2"].value, "000123")
            self.assertEqual(worksheet["F2"].value, 1250.5)
            self.assertIsInstance(worksheet["O2"].value, (date, datetime))
            workbook.close()

    def test_reference_reason_dictionary_contains_all_source_options(self) -> None:
        self.assertEqual(len(DETAIL_REASON_OPTIONS), 30)
        self.assertEqual(DETAIL_REASON_OPTIONS[0].code, 1)
        self.assertEqual(DETAIL_REASON_OPTIONS[-1].code, 83)


if __name__ == "__main__":
    unittest.main()
