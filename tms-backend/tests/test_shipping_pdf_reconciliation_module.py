from __future__ import annotations

import tempfile
import unittest
from datetime import datetime
from decimal import Decimal
from pathlib import Path

import openpyxl
from reportlab.pdfgen import canvas

from modules.shipping_pdf_reconciliation_module import (
    ShippingPdfReconciliationModule,
    parse_shipping_pdf_text,
)


class ShippingPdfReconciliationModuleTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.runtime_dir = Path(self.temp_dir.name)
        self.module = ShippingPdfReconciliationModule()

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_parse_shipping_pdf_text_reads_real_preview_layout(self) -> None:
        text = """TMS FASHION (H.K.) LIMITED Packing List
Shipment Number Invoice Number
Phone: +85285221484699 ..
572716323177 10-07-26-0803
Actual Manufacturer Consignee
GPS Customer Number Loading Type Ex-Factory Date
960026 CFS: LCL, consolidator load 2026-07-07
Origin From Shipment Country Destination To
Total Quantity 380
Total Cartons 27
"""
        record = parse_shipping_pdf_text(text, file_name="preview.pdf")

        self.assertEqual(record.invoice_number, "10-07-26-0803")
        self.assertEqual(record.shipment_number, "572716323177")
        self.assertEqual(record.total_quantity, Decimal("380"))
        self.assertEqual(record.total_cartons, Decimal("27"))
        self.assertEqual(record.ex_factory_date, "2026-07-07")
        self.assertEqual(record.issues, ())

    def test_parse_shipping_pdf_text_identifies_non_packing_list_document(self) -> None:
        record = parse_shipping_pdf_text(
            """Commercial Invoice
Invoice Number INV-2026-001
Total Amount 1250.00
Payment Terms NET 30
""",
            file_name="commercial-invoice.pdf",
        )

        self.assertFalse(record.is_packing_list)
        self.assertEqual(record.invoice_number, "")
        diagnostic = "；".join(record.issues)
        self.assertIn("不是可识别的 Packing List PDF", diagnostic)
        self.assertIn("Shipment Number", diagnostic)
        self.assertNotIn("INV-2026-001", diagnostic)

    def test_process_groups_fill_down_rows_and_marks_missing_shipment_with_invoice(self) -> None:
        workbook_path = self.runtime_dir / "source.xlsx"
        self._write_source_workbook(workbook_path)
        pdf_path = self.runtime_dir / "preview.pdf"
        self._write_preview_pdf(pdf_path, shipment_number="-")

        result = self.module.process(
            excel_path=workbook_path,
            pdf_paths=[pdf_path],
            output_dir=self.runtime_dir,
            source_module_id="xinlongtai-shipping-automation",
            merge_with_source=True,
        )

        self.assertEqual(result.excel_invoice_count, 1)
        self.assertEqual(result.pdf_file_count, 1)
        self.assertEqual(result.matched_count, 1)
        self.assertEqual(result.failed_count, 1)
        self.assertRegex(
            result.output_filename,
            r"^YUEN_TAI_XO_final_result_\d{8}_\d{6}_\d{6}_[a-f0-9]{32}\.xlsx$",
        )
        row = result.rows[0]
        self.assertEqual(row.excel_quantity, Decimal("380"))
        self.assertEqual(row.excel_cartons, Decimal("27"))
        self.assertTrue(row.quantity_matches)
        self.assertTrue(row.cartons_match)
        self.assertTrue(row.date_matches)
        self.assertFalse(row.shipment_present)
        self.assertIn("Invoice Number 10-07-26-0803", "；".join(row.errors))

        output = openpyxl.load_workbook(result.output_path, data_only=False)
        try:
            self.assertEqual(output.sheetnames, ["Sheet", "自动化结果", "PDF结果校对"])
            self.assertEqual(output["自动化结果"]["A1"].value, "Shipping执行结果")
            overview = output["PDF结果校对"]
            self.assertEqual(overview.max_column, 6)
            self.assertEqual(overview.cell(row=2, column=4).value, "X")
            self.assertEqual(overview.cell(row=2, column=6).value, "X")
            self.assertEqual(overview.cell(row=2, column=4).fill.fgColor.rgb, "00FF0000")
        finally:
            output.close()

    def test_process_marks_all_checks_passed_when_values_match(self) -> None:
        workbook_path = self.runtime_dir / "source.xlsx"
        self._write_source_workbook(workbook_path)
        pdf_path = self.runtime_dir / "preview.pdf"
        self._write_preview_pdf(pdf_path, shipment_number="572716323177")

        result = self.module.process(
            excel_path=workbook_path,
            pdf_paths=[pdf_path],
            output_dir=self.runtime_dir,
            source_module_id="shipping-automation",
            merge_with_source=True,
        )

        self.assertEqual(result.passed_count, 1)
        self.assertEqual(result.failed_count, 0)
        self.assertTrue(result.rows[0].overall_passed)
        self.assertRegex(
            result.output_filename,
            r"^VENT_final_result_\d{8}_\d{6}_\d{6}_[a-f0-9]{32}\.xlsx$",
        )

        output = openpyxl.load_workbook(result.output_path, data_only=False)
        try:
            overview = output["PDF结果校对"]
            self.assertEqual(
                [overview.cell(row=1, column=column).value for column in range(1, 7)],
                ["发票号", "数量核对", "箱数核对", "Shipment Number", "日期核对", "总体结果"],
            )
            for column in range(2, 7):
                self.assertEqual(overview.cell(row=2, column=column).value, "✓")
                self.assertEqual(overview.cell(row=2, column=column).fill.fgColor.rgb, "0092D050")
        finally:
            output.close()

    def test_process_keeps_working_when_one_pdf_is_corrupt(self) -> None:
        workbook_path = self.runtime_dir / "source.xlsx"
        self._write_source_workbook(workbook_path)
        corrupt_pdf_path = self.runtime_dir / "corrupt.pdf"
        corrupt_pdf_path.write_bytes(b"not a pdf")

        result = self.module.process(
            excel_path=workbook_path,
            pdf_paths=[corrupt_pdf_path],
            output_dir=self.runtime_dir,
            source_module_id="shipping-automation",
        )

        self.assertEqual(result.pdf_file_count, 1)
        self.assertGreaterEqual(result.failed_count, 1)
        self.assertTrue(any("corrupt.pdf" in "；".join(row.errors) for row in result.rows))

    def test_process_ignores_semantically_identical_duplicate_pdfs(self) -> None:
        workbook_path = self.runtime_dir / "source.xlsx"
        self._write_source_workbook(workbook_path)
        first_pdf = self.runtime_dir / "preview-a.pdf"
        second_pdf = self.runtime_dir / "preview-b.pdf"
        self._write_preview_pdf(first_pdf, shipment_number="572716323177")
        self._write_preview_pdf(second_pdf, shipment_number="572716323177")

        result = self.module.process(
            excel_path=workbook_path,
            pdf_paths=[first_pdf, second_pdf],
            output_dir=self.runtime_dir,
            source_module_id="shipping-automation",
        )

        self.assertEqual(result.pdf_file_count, 2)
        self.assertEqual(result.passed_count, 1)
        self.assertEqual(result.failed_count, 0)
        self.assertTrue(result.rows[0].overall_passed)
        self.assertEqual(result.rows[0].errors, ())

    def test_conflicting_duplicate_pdfs_explain_overall_failure_in_cell_comment(self) -> None:
        workbook_path = self.runtime_dir / "source.xlsx"
        self._write_source_workbook(workbook_path)
        first_pdf = self.runtime_dir / "preview-a.pdf"
        second_pdf = self.runtime_dir / "preview-b.pdf"
        self._write_preview_pdf(first_pdf, shipment_number="572716323177")
        self._write_preview_pdf(second_pdf, shipment_number="572716323178")

        result = self.module.process(
            excel_path=workbook_path,
            pdf_paths=[first_pdf, second_pdf],
            output_dir=self.runtime_dir,
            source_module_id="shipping-automation",
        )

        row = result.rows[0]
        self.assertTrue(row.quantity_matches)
        self.assertTrue(row.cartons_match)
        self.assertTrue(row.shipment_present)
        self.assertTrue(row.date_matches)
        self.assertFalse(row.overall_passed)
        self.assertIn("同一个 Invoice Number", "；".join(row.errors))

        output = openpyxl.load_workbook(result.output_path, data_only=False)
        try:
            overall_cell = output["PDF结果校对"].cell(row=2, column=6)
            self.assertEqual(overall_cell.value, "X")
            self.assertIsNotNone(overall_cell.comment)
            self.assertIn("同一个 Invoice Number", overall_cell.comment.text)
        finally:
            output.close()

    @staticmethod
    def _write_source_workbook(target: Path) -> None:
        workbook = openpyxl.Workbook()
        worksheet = workbook.active
        worksheet.append(["change equipment ID", "PO NUMBER", "QTY", "cartons", "PODD DATE", "inv number"])
        worksheet.append([111, "0902599822", 180, 13, datetime(2026, 7, 7), "10-07-26-0803"])
        worksheet.append([111, "0902599823", 200, 14, datetime(2026, 7, 7), ""])
        result_sheet = workbook.create_sheet("自动化结果")
        result_sheet["A1"] = "Shipping执行结果"
        workbook.save(target)
        workbook.close()

    @staticmethod
    def _write_preview_pdf(target: Path, *, shipment_number: str) -> None:
        document = canvas.Canvas(str(target))
        lines = [
            "Shipment Number Invoice Number",
            f"{shipment_number} 10-07-26-0803",
            "Actual Manufacturer Consignee",
            "GPS Customer Number Loading Type Ex-Factory Date",
            "960026 CFS: LCL, consolidator load 2026-07-07",
            "Origin From Shipment Country Destination To",
            "Total Quantity 380",
            "Total Cartons 27",
        ]
        y = 800
        for line in lines:
            document.drawString(48, y, line)
            y -= 24
        document.save()


if __name__ == "__main__":
    unittest.main()
