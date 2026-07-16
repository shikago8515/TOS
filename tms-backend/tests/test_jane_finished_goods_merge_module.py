import os
import sys
import tempfile
import unittest
from datetime import date
from typing import Any

import openpyxl


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from modules.jane_finished_goods_merge_module import JaneFinishedGoodsMergeModule


class JaneFinishedGoodsMergeModuleTests(unittest.TestCase):
    def setUp(self) -> None:
        self.module = JaneFinishedGoodsMergeModule(
            today_provider=lambda: date(2026, 7, 15),
        )

    def _append_detail_header(self, ws, sizes: list[tuple[str, str]]) -> None:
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
        ws.cell(row=1, column=po_qty_col + 1, value="EACH PO\nTOTAL QTY")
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
            14: "UNITED STATES",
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
        ws.cell(row=row_index, column=po_qty_col + 2, value=category)
        ws.cell(row=row_index, column=po_qty_col + 3, value=po_number)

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
        ws.auto_filter.ref = f"A1:{ws.cell(row=1, column=po_qty_col + 3).column_letter}{subtotal_row}"
        ws.freeze_panes = "A3"

    def _find_header_column(self, ws, header: str) -> int:
        for column_index in range(1, ws.max_column + 1):
            if ws.cell(row=1, column=column_index).value == header:
                return column_index
        raise AssertionError(f"missing header {header}")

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


if __name__ == "__main__":
    unittest.main()
