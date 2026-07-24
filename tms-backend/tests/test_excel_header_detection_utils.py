import os
import sys
import unittest

import openpyxl


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from utils.excel_header_detection import (  # noqa: E402
    HeaderDetectionError,
    locate_openpyxl_header,
    normalize_compact_header,
    normalize_whitespace_header,
    scan_rows_for_header,
)


class ExcelHeaderDetectionUtilsTests(unittest.TestCase):
    def test_normalizes_nbsp_newline_and_repeated_spaces(self):
        self.assertEqual(normalize_whitespace_header(" Material\xa0Reference\n  # "), "material reference #")
        self.assertEqual(normalize_compact_header(" *Sales  Invoice\nAmt (Net) "), "SALESINVOICEAMT(NET)")

    def test_locates_preferred_sheet_before_active_and_reports_columns(self):
        workbook = openpyxl.Workbook()
        active = workbook.active
        active.title = "Cover"
        active.append(["Style Number", "PO Number"])
        data_sheet = workbook.create_sheet("OUTBOUND")
        data_sheet.append(["Style\nNumber", "Invoice Date/Delivery Date", "PO\xa0Number"])

        result = locate_openpyxl_header(
            workbook,
            ["Style Number", "Invoice Date/Delivery Date", "PO Number"],
            file_label="outbound.xlsx",
            role_label="T1 OUTBOUND",
            preferred_sheet_names=["OUTBOUND"],
            max_scan_rows=10,
        )

        self.assertEqual(result.sheet_name, "OUTBOUND")
        self.assertEqual(result.header_row, 1)
        self.assertEqual(result.columns["style number"], 1)
        self.assertEqual(result.columns["po number"], 3)

    def test_hidden_sheet_is_used_only_as_last_candidate_and_marked(self):
        workbook = openpyxl.Workbook()
        workbook.active.title = "Cover"
        hidden = workbook.create_sheet("Data")
        hidden.sheet_state = "hidden"
        hidden.append(["A", "B"])

        result = locate_openpyxl_header(
            workbook,
            ["A", "B"],
            file_label="hidden.xlsx",
            role_label="测试表",
            max_scan_rows=5,
        )

        self.assertEqual(result.sheet_name, "Data")
        self.assertEqual(result.sheet_state, "hidden")

    def test_error_contains_file_sheet_missing_headers_and_candidate_limit(self):
        workbook = openpyxl.Workbook()
        workbook.active.title = "Sheet1"
        workbook.active.append(["A"])
        for index in range(2, 14):
            sheet = workbook.create_sheet(f"Sheet{index}")
            sheet.append(["A"])

        with self.assertRaises(HeaderDetectionError) as ctx:
            locate_openpyxl_header(
                workbook,
                ["A", "B", "C"],
                file_label="bad.xlsx",
                role_label="测试表",
                max_scan_rows=5,
            )

        message = str(ctx.exception)
        self.assertIn("bad.xlsx", message)
        self.assertIn("Sheet1", message)
        self.assertIn("B", message)
        self.assertIn("C", message)
        self.assertIn("仅显示前 10 个候选", message)

    def test_scans_row_arrays_with_alias_groups(self):
        rows = [
            ["cover"],
            ["Style\nNumber", "BUYER\xa0 UNIT PX", "Ship Qty"],
            ["LD1813", 1.2, 10],
        ]

        result = scan_rows_for_header(
            rows,
            [
                ["STYLE NUMBER"],
                ["BUYER UNIT PX", "BUYER  UNIT PX"],
                ["SHIP QTY", "SHIP QUANTITY"],
            ],
            sheet_name="Bulk Sales",
            max_scan_rows=5,
            normalizer=normalize_compact_header,
        )

        self.assertEqual(result.header_row, 2)
        self.assertEqual(result.columns["STYLENUMBER"], 1)
        self.assertEqual(result.columns["BUYERUNITPX"], 2)
        self.assertEqual(result.columns["SHIPQTY"], 3)


if __name__ == "__main__":
    unittest.main()
