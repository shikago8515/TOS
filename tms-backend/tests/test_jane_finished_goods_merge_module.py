import os
import sys
import tempfile
import unittest
from base64 import b64decode
from datetime import date
from typing import Any
from unittest.mock import patch

import openpyxl
from openpyxl.drawing.image import Image


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from modules.jane_finished_goods_merge_module import JaneFinishedGoodsMergeModule


class JaneFinishedGoodsMergeModuleTests(unittest.TestCase):
    def setUp(self) -> None:
        self.module = JaneFinishedGoodsMergeModule(
            today_provider=lambda: date(2026, 7, 15),
        )

    def _append_detail_header(
        self,
        ws,
        sizes: list[tuple[str, str]],
        *,
        include_jane_columns: bool = True,
        each_po_total_header: str = "EACH PO\nTOTAL QTY",
    ) -> None:
        headers = [
            "PO Number",
            "Market PO Number",
            "PO Line Item #",
            "Company Code",
            "Working Number",
            "Article Number",
            "Customer Request Date (CRD)",
            "PODD",
            "Plant Code",
            "Customer Size Run",
            "Technical Notation",
            "Shipment Mode",
            "Gps Customer Number",
            "sourcing size",
        ]
        for column_index, header in enumerate(headers, 1):
            ws.cell(row=1, column=column_index, value=header)
        ws.cell(row=2, column=14, value="customer size")
        for offset, (technical_size, customer_size) in enumerate(sizes, 15):
            ws.cell(row=1, column=offset, value=technical_size)
            ws.cell(row=2, column=offset, value=customer_size)
        po_qty_col = 15 + len(sizes)
        ws.cell(row=1, column=po_qty_col, value="PO QTY")
        ws.cell(row=1, column=po_qty_col + 1, value=each_po_total_header)
        if include_jane_columns:
            ws.cell(row=1, column=po_qty_col + 2, value="_Jane_CATEGORY")
            ws.cell(row=1, column=po_qty_col + 3, value="_Jane_PO")

    def _append_detail_row(
        self,
        ws,
        row_index: int,
        *,
        po_number: str | None,
        line_item: str,
        working: str,
        article: str,
        size_values: dict[str, int],
        category: str = "Europe",
        country: str | None = "UNITED STATES",
    ) -> None:
        row_values: dict[int, Any] = {
            1: po_number,
            2: f"M{po_number}" if po_number else None,
            3: line_item,
            4: "CH01",
            5: working,
            6: article,
            7: "2026-09-30",
            8: "2026-09-30",
            9: "CH90",
            10: "2X",
            11: "B3",
            12: "Ocean",
            13: "600000",
            14: country,
        }
        for column_index, value in row_values.items():
            ws.cell(row=row_index, column=column_index, value=value)

        po_qty_col = self._find_header_column(ws, "PO QTY")
        for column_index in range(15, po_qty_col):
            technical_size = str(ws.cell(row=1, column=column_index).value)
            if technical_size in size_values:
                ws.cell(row=row_index, column=column_index, value=size_values[technical_size])
        ws.cell(row=row_index, column=po_qty_col, value=f"=SUM(O{row_index}:{ws.cell(row=1, column=po_qty_col - 1).column_letter}{row_index})")
        ws.cell(row=row_index, column=po_qty_col + 1, value=f"=SUMIFS(${ws.cell(row=1, column=po_qty_col).column_letter}:${ws.cell(row=1, column=po_qty_col).column_letter},${ws.cell(row=1, column=po_qty_col + 3).column_letter}:${ws.cell(row=1, column=po_qty_col + 3).column_letter},${ws.cell(row=1, column=po_qty_col + 3).column_letter}{row_index})")
        jane_category_col = self._find_header_column(ws, "_Jane_CATEGORY", required=False)
        jane_po_col = self._find_header_column(ws, "_Jane_PO", required=False)
        if jane_category_col:
            ws.cell(row=row_index, column=jane_category_col, value=category)
        if jane_po_col:
            ws.cell(row=row_index, column=jane_po_col, value=po_number)

    def _finish_detail_sheet(self, ws, first_data_row: int, last_data_row: int) -> None:
        po_qty_col = self._find_header_column(ws, "PO QTY")
        subtotal_row = last_data_row + 1
        ws.cell(row=subtotal_row, column=14, value="Sub. Total ")
        for column_index in range(15, po_qty_col + 1):
            letter = ws.cell(row=1, column=column_index).column_letter
            ws.cell(row=subtotal_row, column=column_index, value=f"=SUM({letter}{first_data_row}:{letter}{last_data_row})")
        total_row = subtotal_row + 1
        ws.cell(row=total_row, column=1, value="Total")
        ws.cell(row=total_row, column=po_qty_col + 1, value=f"=SUM({ws.cell(row=1, column=po_qty_col + 1).column_letter}{first_data_row}:{ws.cell(row=1, column=po_qty_col + 1).column_letter}{subtotal_row})")
        ws.auto_filter.ref = f"A1:{ws.cell(row=1, column=ws.max_column).column_letter}{subtotal_row}"
        ws.freeze_panes = "A3"

    def _find_header_column(self, ws, header: str, *, required: bool = True) -> int | None:
        for column_index in range(1, ws.max_column + 1):
            if ws.cell(row=1, column=column_index).value == header:
                return column_index
        if not required:
            return None
        raise AssertionError(f"missing header {header}")

    def _add_test_image(self, ws, folder: str) -> None:
        image_path = os.path.join(folder, "summary-sketch.png")
        png_bytes = b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII="
        )
        with open(image_path, "wb") as image_file:
            image_file.write(png_bytes)
        ws.add_image(Image(image_path), "A3")

    def _build_original_workbook(self) -> openpyxl.Workbook:
        wb = openpyxl.Workbook()
        summary = wb.active
        summary.title = "Summary"
        summary.append([])
        summary.append(["Sketch", "Working#", "Article#", "Color", "Factory", "QTY", "Remark"])
        summary.append([None, "WN-1", "ART-1", "OLD COLOR", "1L8012", 5, 5])

        sheet1 = wb.create_sheet("Sheet1")
        sheet1["A1"] = "do-not-touch"

        ws = wb.create_sheet("WN-1")
        self._append_detail_header(ws, [("36", "S")])
        self._append_detail_row(
            ws,
            3,
            po_number="1001",
            line_item="10",
            working="WN-1",
            article="ART-1",
            size_values={"36": 5},
        )
        self._finish_detail_sheet(ws, 3, 3)
        return wb

    def _build_new_order_workbook(self) -> openpyxl.Workbook:
        wb = openpyxl.Workbook()
        summary = wb.active
        summary.title = "Summary"
        summary.append([])
        summary.append(["Sketch", "Working#", "Article#", "Color", "Factory", "QTY", "Remark"])
        summary.append([None, "WN-1", "ART-1", "OLD COLOR", "1L8012", 2, 2])
        summary.append([None, "WN-1", "ART-2", "NEW COLOR", "1L8012", 7, 7])

        ws = wb.create_sheet("WN-1")
        self._append_detail_header(ws, [("36", "S"), ("40", "M")])
        self._append_detail_row(
            ws,
            3,
            po_number="1001",
            line_item="20",
            working="WN-1",
            article="ART-1",
            size_values={"36": 2},
        )
        self._append_detail_row(
            ws,
            4,
            po_number="1002",
            line_item="10",
            working="WN-1",
            article="ART-2",
            size_values={"40": 7},
        )
        self._finish_detail_sheet(ws, 3, 4)

        new_sheet = wb.create_sheet("WN-2")
        self._append_detail_header(new_sheet, [("A38", "A/XS")])
        self._append_detail_row(
            new_sheet,
            3,
            po_number="2001",
            line_item="10",
            working="WN-2",
            article="ART-3",
            size_values={"A38": 11},
            category="Asia",
        )
        self._finish_detail_sheet(new_sheet, 3, 3)
        return wb

    def _save_workbook(self, wb: openpyxl.Workbook, folder: str, filename: str) -> str:
        path = os.path.join(folder, filename)
        wb.save(path)
        return path

    def test_merges_new_orders_updates_summary_and_marks_duplicate_po(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            original_path = self._save_workbook(self._build_original_workbook(), folder, "original.xlsx")
            new_order_path = self._save_workbook(self._build_new_order_workbook(), folder, "new-order.xlsx")

            result = self.module.process_reports(
                original_path=original_path,
                new_order_path=new_order_path,
                output_dir=folder,
            )

            self.assertTrue(result["success"], result["message"])
            self.assertEqual(2, result["appended_row_count"])
            self.assertEqual(1, result["new_sheet_count"])
            self.assertEqual(1, result["duplicate_po_count"])

            output_wb = openpyxl.load_workbook(result["output_path"], data_only=False)
            self.assertEqual("do-not-touch", output_wb["Sheet1"]["A1"].value)
            self.assertIn("WN-2", output_wb.sheetnames)
            self.assertIn("错误信息", output_wb.sheetnames)

            merged_ws = output_wb["WN-1"]
            self.assertEqual("40", merged_ws.cell(row=1, column=16).value)
            po_qty_col = self._find_header_column(merged_ws, "PO QTY")
            self.assertEqual("=SUM(O4:P4)", merged_ws.cell(row=4, column=po_qty_col).value)
            self.assertEqual(2, merged_ws.cell(row=4, column=15).value)
            self.assertEqual(7, merged_ws.cell(row=5, column=16).value)
            self.assertEqual("7/15下单", merged_ws.cell(row=4, column=po_qty_col + 4).value)
            self.assertEqual("7/15下单", merged_ws.cell(row=5, column=po_qty_col + 4).value)
            self.assertEqual("00FFC7CE", merged_ws.cell(row=4, column=1).fill.fgColor.rgb)

            summary = output_wb["Summary"]
            header_values = [summary.cell(row=2, column=column).value for column in range(1, summary.max_column + 1)]
            self.assertEqual(["7/15前下单", "7/15下单"], header_values[7:9])
            summary_rows = [
                tuple(summary.cell(row=row, column=column).value for column in range(2, 10))
                for row in range(3, summary.max_row)
            ]
            self.assertEqual(
                [
                    ("WN-1", "ART-1", "OLD COLOR", "1L8012", "=SUMIFS('WN-1'!$Q:$Q,'WN-1'!$F:$F,C3)", "=SUM(F3:F4)", 5, 2),
                    (None, "ART-2", "NEW COLOR", "1L8012", "=SUMIFS('WN-1'!$Q:$Q,'WN-1'!$F:$F,C4)", None, None, 7),
                    ("WN-2", "ART-3", None, None, "=SUMIFS('WN-2'!$P:$P,'WN-2'!$F:$F,C5)", "=SUM(F5:F5)", None, 11),
                ],
                summary_rows,
            )

            error_rows = list(output_wb["错误信息"].iter_rows(values_only=True))
            self.assertEqual("PO Number", error_rows[0][2])
            self.assertEqual("1001", error_rows[1][2])

    def test_uses_explicit_order_date_label(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            original_path = self._save_workbook(self._build_original_workbook(), folder, "original.xlsx")
            new_order_path = self._save_workbook(self._build_new_order_workbook(), folder, "new-order.xlsx")

            result = self.module.process_reports(
                original_path=original_path,
                new_order_path=new_order_path,
                output_dir=folder,
                order_date="2026-06-29",
            )

            self.assertTrue(result["success"], result["message"])
            output_wb = openpyxl.load_workbook(result["output_path"], data_only=False)
            summary = output_wb["Summary"]
            header_values = [summary.cell(row=2, column=column).value for column in range(1, summary.max_column + 1)]
            self.assertEqual(["6/29前下单", "6/29下单"], header_values[7:9])

    def test_new_sheet_duplicate_po_is_reported_and_highlighted(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            original_path = self._save_workbook(self._build_original_workbook(), folder, "original.xlsx")
            new_order_wb = self._build_new_order_workbook()
            new_sheet = new_order_wb["WN-2"]
            jane_po_col = self._find_header_column(new_sheet, "_Jane_PO")
            new_sheet.cell(row=3, column=1, value="1001")
            new_sheet.cell(row=3, column=jane_po_col, value="1001")
            new_order_path = self._save_workbook(new_order_wb, folder, "new-order.xlsx")

            result = self.module.process_reports(
                original_path=original_path,
                new_order_path=new_order_path,
                output_dir=folder,
            )

            self.assertTrue(result["success"], result["message"])
            self.assertEqual(1, result["duplicate_po_count"])
            output_wb = openpyxl.load_workbook(result["output_path"], data_only=False)
            self.assertIn("错误信息", output_wb.sheetnames)
            self.assertEqual("00FFC7CE", output_wb["WN-2"].cell(row=3, column=1).fill.fgColor.rgb)
            error_rows = list(output_wb["错误信息"].iter_rows(values_only=True))
            issue_keys = {(row[0], row[2]) for row in error_rows[1:]}
            self.assertIn(("WN-2", "1001"), issue_keys)

    def test_missing_detail_header_reports_file_sheet_and_current_headers(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            original_path = self._save_workbook(self._build_original_workbook(), folder, "original.xlsx")
            new_order_wb = self._build_new_order_workbook()
            detail = new_order_wb["WN-1"]
            each_po_col = self._find_header_column(detail, "EACH PO\nTOTAL QTY")
            detail.cell(row=1, column=each_po_col, value="BAD TOTAL HEADER")
            new_order_path = self._save_workbook(new_order_wb, folder, "new-order.xlsx")

            result = self.module.process_reports(
                original_path=original_path,
                new_order_path=new_order_path,
                output_dir=folder,
            )

        self.assertFalse(result["success"])
        self.assertIn("new-order.xlsx / WN-1", result["message"])
        self.assertIn("EACH PO TOTAL QTY", result["message"])
        self.assertIn("当前第1行列", result["message"])

    def test_legacy_original_preserves_summary_and_hides_helper_columns(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            original_wb = openpyxl.Workbook()
            summary = original_wb.active
            summary.title = "Summary"
            summary.append([])
            summary.append(["Sketch", "Working#", "Article#", "Color", "Factory", "QTY", "Remark", "6/12下单"])
            summary.append([None, "WN-1", "ART-1", "OLD COLOR", "1L8012", 5, 5, 5])
            summary.column_dimensions["A"].width = 31
            summary.merge_cells("B3:B4")
            summary.merge_cells("G3:G4")
            self._add_test_image(summary, folder)

            sheet1 = original_wb.create_sheet("Sheet1")
            sheet1["A1"] = "keep"
            sheet1["A3"] = "Row Labels"
            sheet1["B3"] = "Sum of PO QTY"
            sheet1["A4"] = "WN-1"
            sheet1["B4"] = 0

            original_detail = original_wb.create_sheet("WN-1")
            self._append_detail_header(
                original_detail,
                [("36", "S")],
                include_jane_columns=False,
                each_po_total_header="EACH PO TOTAL QTY",
            )
            self._append_detail_row(
                original_detail,
                3,
                po_number="1001",
                line_item="10",
                working="WN-1",
                article="ART-1",
                size_values={"36": 5},
            )
            self._finish_detail_sheet(original_detail, 3, 3)

            original_path = self._save_workbook(original_wb, folder, "legacy-original.xlsx")
            new_order_path = self._save_workbook(self._build_new_order_workbook(), folder, "new-order.xlsx")

            result = self.module.process_reports(
                original_path=original_path,
                new_order_path=new_order_path,
                output_dir=folder,
                order_date="2026-06-29",
            )

            self.assertTrue(result["success"], result["message"])
            output_wb = openpyxl.load_workbook(result["output_path"], data_only=False)

            output_summary = output_wb["Summary"]
            self.assertEqual(1, len(output_summary._images))
            self.assertEqual(31, output_summary.column_dimensions["A"].width)
            self.assertIn("A3:A4", {str(merged_range) for merged_range in output_summary.merged_cells.ranges})
            self.assertIn("B3:B4", {str(merged_range) for merged_range in output_summary.merged_cells.ranges})
            summary_headers = [
                output_summary.cell(row=2, column=column).value
                for column in range(1, output_summary.max_column + 1)
            ]
            self.assertIn("6/12下单", summary_headers)
            self.assertIn("6/29下单", summary_headers)

            merged_ws = output_wb["WN-1"]
            category_col = self._find_header_column(merged_ws, "_Jane_CATEGORY")
            jane_po_col = self._find_header_column(merged_ws, "_Jane_PO")
            batch_col = self._find_header_column(merged_ws, self.module.BATCH_HEADER)
            check_col = self._find_header_column(merged_ws, self.module.DATE_CHECK_HEADER)
            po_qty_col = self._find_header_column(merged_ws, "PO QTY")
            each_po_col = self._find_header_column(merged_ws, "EACH PO TOTAL QTY")

            self.assertTrue(merged_ws.column_dimensions[merged_ws.cell(1, category_col).column_letter].hidden)
            self.assertTrue(merged_ws.column_dimensions[merged_ws.cell(1, jane_po_col).column_letter].hidden)
            for visible_col in [15, po_qty_col, each_po_col, batch_col, check_col]:
                self.assertFalse(
                    merged_ws.column_dimensions[merged_ws.cell(1, visible_col).column_letter].hidden,
                    f"column {visible_col} should be visible",
                )

            sheet1 = output_wb["Sheet1"]
            self.assertEqual("keep", sheet1["A1"].value)
            self.assertGreater(sheet1["B4"].value, 0)

    def test_legacy_inferred_category_carries_to_blank_country_rows(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            original_wb = openpyxl.Workbook()
            summary = original_wb.active
            summary.title = "Summary"
            summary.append([])
            summary.append(["Sketch", "Working#", "Article#", "Color", "Factory", "QTY", "Remark"])
            summary.append([None, "WN-1", "ART-1", "OLD COLOR", "1L8012", 8, 8])

            sheet1 = original_wb.create_sheet("Sheet1")
            sheet1["A3"] = "Row Labels"
            sheet1["B3"] = "Sum of PO QTY"

            original_detail = original_wb.create_sheet("WN-1")
            self._append_detail_header(
                original_detail,
                [("36", "S")],
                include_jane_columns=False,
                each_po_total_header="EACH PO TOTAL QTY",
            )
            self._append_detail_row(
                original_detail,
                3,
                po_number="1001",
                line_item="10",
                working="WN-1",
                article="ART-1",
                size_values={"36": 5},
                country="UNITED STATES",
            )
            self._append_detail_row(
                original_detail,
                4,
                po_number=None,
                line_item="20",
                working="WN-1",
                article="ART-1",
                size_values={"36": 3},
                country=None,
            )
            self._finish_detail_sheet(original_detail, 3, 4)

            result = self.module.process_reports(
                original_path=self._save_workbook(original_wb, folder, "legacy-original.xlsx"),
                new_order_path=self._save_workbook(self._build_new_order_workbook(), folder, "new-order.xlsx"),
                output_dir=folder,
                order_date="2026-06-29",
            )

            self.assertTrue(result["success"], result["message"])
            output_wb = openpyxl.load_workbook(result["output_path"], data_only=False)
            merged_ws = output_wb["WN-1"]
            category_col = self._find_header_column(merged_ws, "_Jane_CATEGORY")
            self.assertEqual("欧美单", merged_ws.cell(row=3, column=category_col).value)
            self.assertEqual("欧美单", merged_ws.cell(row=4, column=category_col).value)

    def test_sheet1_merged_cells_are_unmerged_before_sync(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            original_wb = self._build_original_workbook()
            sheet1 = original_wb["Sheet1"]
            sheet1["A3"] = "Row Labels"
            sheet1["B3"] = "Sum of PO QTY"
            sheet1["A4"] = "WN-1"
            sheet1["B4"] = 0
            sheet1.merge_cells("A4:B4")

            result = self.module.process_reports(
                original_path=self._save_workbook(original_wb, folder, "original.xlsx"),
                new_order_path=self._save_workbook(self._build_new_order_workbook(), folder, "new-order.xlsx"),
                output_dir=folder,
                order_date="2026-06-29",
            )

            self.assertTrue(result["success"], result["message"])
            output_wb = openpyxl.load_workbook(result["output_path"], data_only=False)
            self.assertNotIn("A4:B4", {str(merged_range) for merged_range in output_wb["Sheet1"].merged_cells.ranges})
            self.assertGreater(output_wb["Sheet1"]["B4"].value, 0)

    def test_merge_adds_po_and_field_comparison_sheets(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            result = self.module.process_reports(
                original_path=self._save_workbook(
                    self._build_original_workbook(),
                    folder,
                    "original.xlsx",
                ),
                new_order_path=self._save_workbook(
                    self._build_new_order_workbook(),
                    folder,
                    "new-order.xlsx",
                ),
                output_dir=folder,
                order_date="2026-06-29",
            )

            self.assertTrue(result["success"], result["message"])
            workbook = openpyxl.load_workbook(
                result["output_path"],
                data_only=False,
            )
            self.assertIn("PO_Text_Compare", workbook.sheetnames)
            self.assertIn("Details_Compare", workbook.sheetnames)
            details = workbook["Details_Compare"]
            headers = [cell.value for cell in details[1]]
            self.assertIn("Source - 下单批次", headers)
            self.assertIn("Generated - CRD/PODD一致", headers)
            status_col = headers.index("Status") + 1
            statuses = [
                details.cell(row_index, status_col).value
                for row_index in range(2, details.max_row + 1)
            ]
            self.assertTrue(statuses)
            self.assertEqual({"OK"}, set(statuses))

    def test_old_comparison_sheets_are_replaced_not_read_as_details(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as folder:
            original_workbook = self._build_original_workbook()
            original_workbook.create_sheet("PO_Text_Compare").append(
                ["stale"]
            )
            original_workbook.create_sheet("Details_Compare").append(
                ["stale"]
            )
            result = self.module.process_reports(
                original_path=self._save_workbook(
                    original_workbook,
                    folder,
                    "original-with-diagnostics.xlsx",
                ),
                new_order_path=self._save_workbook(
                    self._build_new_order_workbook(),
                    folder,
                    "new-order.xlsx",
                ),
                output_dir=folder,
                order_date="2026-06-29",
            )

            self.assertTrue(result["success"], result["message"])
            workbook = openpyxl.load_workbook(
                result["output_path"],
                data_only=False,
            )
            self.assertEqual(
                1,
                workbook.sheetnames.count("PO_Text_Compare"),
            )
            self.assertEqual(
                1,
                workbook.sheetnames.count("Details_Compare"),
            )
            self.assertEqual(
                "PO Number",
                workbook["PO_Text_Compare"]["A1"].value,
            )

    def test_pivot_cache_load_error_uses_safe_loader_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            workbook_path = self._save_workbook(self._build_original_workbook(), folder, "pivot-like.xlsx")
            logs: list[str] = []
            with patch("modules.jane_finished_goods_merge_module.openpyxl.load_workbook") as load_workbook:
                loaded_workbook = object()
                load_workbook.side_effect = [
                    TypeError("Nested.from_tree() missing 1 required positional argument: 'node'"),
                    loaded_workbook,
                ]

                result = self.module._load_workbook(workbook_path, logs, "original", folder)

            self.assertIs(loaded_workbook, result)
            self.assertEqual(2, load_workbook.call_count)
            self.assertTrue(any("PivotCache" in log for log in logs))


if __name__ == "__main__":
    unittest.main()
