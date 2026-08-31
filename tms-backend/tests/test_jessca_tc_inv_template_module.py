from __future__ import annotations

import os
import sys
import tempfile
import unittest
from copy import copy
from datetime import date
from pathlib import Path
from typing import Any, Iterable

import openpyxl
from openpyxl.cell.cell import MergedCell
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from modules.jessca_tc_inv_template_module import (  # noqa: E402
    JesscaTcInvTemplateModule,
    TcInvTemplateDocument,
    TcInvTemplateExtractedPage,
    TcInvTemplateLine,
    TcInvTemplateSummary,
)


SAMPLE_PAGE_1 = """
DANDONG SLT GARMENT INDUSTRY CO. Shipment Invoice as of Mon Feb 2 04:12:09 UTC 2026
LTD Invoice Number Log No
QIANYANG ECONOMIC DEVELOPMENT ZONE
Dalian Dayaowan,21,118300 FS2602006 531398787707
CHINA Document Date Invoice Date
2026-02-02 2026-02-02
Payment Method Incoterm 2010 Currency
OAC 60 Days FOB - DALIAN, LIAONING, CHINA CNY
FCR Date Ex-Factory Date Ship Mode
2026-02-02 2026-02-02 Air Express
Forwarder VAT Rate Brand
DHL Express 13 11
Goods Description WOMEN'S WOVEN PANTS,MAIN MATERIAL 63% POLYESTER(100% RECYCLED) 34% VISCOSE,3% ELASTANE
PO No PO Line Sales Order No Working No Article No Article Description Gender Category Total
Aggregator Qty
4501263290 1 RC2610OW001 KX1870 CLASSIC TP CRSK W ORIGINALS 3
Customer Size 36 Total Quantity Price Total Amount
QTY 3 3 218.08 654.24
Adjustments
PO Lines Customer Size Sourcing Size / Code Description Amount Per Unit Total Quantity Amount Per
Manufacturing Size Charge
10 36 36 ZPSH SHAS price 0.327753 CNY per 3 0.98
Unit
Page 1 of 4
"""

SAMPLE_PAGE_2 = """
Net Amount
655.22
Goods Description WOMEN'S WOVEN T-SHIRT ,MAIN MATERIAL 100% POLYESTER(100% RECYCLED)
PO No PO Line Sales Order No Working No Article No Article Description Gender Category Total
Aggregator Qty
4501263810 1 RC2610OW014 KX1897 STN JRSY LINEN/MAGBEI W ORIGINALS 3
Customer Size 36 Total Quantity Price Total Amount
QTY 3 3 218.08 654.24
10 36 36 ZPSH SHAS price 0.327753 CNY per 3 0.98
Unit
Net Amount
655.22
Goods Description WOMEN'S WOVEN T-SHIRT ,MAIN MATERIAL 100% POLYESTER(100% RECYCLED)
PO No PO Line Sales Order No Working No Article No Article Description Gender Category Total
Aggregator Qty
4501262664 1 RC2610OW014 KX1898 STN JRSY EARSTR/AUCO W ORIGINALS 3
Customer Size 36 Total Quantity Price Total Amount
QTY 3 3 218.08 654.24
10 36 36 ZPSH SHAS price 0.327753 CNY per 3 0.98
Unit
Page 2 of 4
"""

SAMPLE_PAGE_3 = """
Net Amount
655.22
Goods Description WOMEN'S WOVEN PANTS,MAIN MATERIAL 63% POLYESTER(100% RECYCLED) 34% VISCOSE,3% ELASTANE
PO No PO Line Sales Order No Working No Article No Article Description Gender Category Total
Aggregator Qty
4501263297 1 RC2610OW001 KX1869 CLASSIC TP LBROWN W ORIGINALS 3
Customer Size 36 Total Quantity Price Total Amount
QTY 3 3 218.08 654.24
10 36 36 ZPSH SHAS price 0.327753 CNY per 3 0.98
Unit
Net Amount
655.22
Goods Description WOMEN'S WOVEN JACKET,MAIN MATERIAL 63% POLYESTER(100% RECYCLED) 34% VISCOSE,3% ELASTANE,RIB 100% POLYESTER(100% RECYCLED)
PO No PO Line Sales Order No Working No Article No Article Description Gender Category Total
Aggregator Qty
4501263398 1 RC2610OW000 KX1868 CLASSIC TT LBROWN W ORIGINALS 3
Customer Size 36 Total Quantity Price Total Amount
QTY 3 3 218.08 654.24
10 36 36 ZPSH SHAS price 0.327753 CNY per 3 0.98
Unit
Page 3 of 4
"""

SAMPLE_PAGE_4 = """
Net Amount
655.22
Goods Description WOMEN'S WOVEN JACKET,MAIN MATERIAL 63% POLYESTER(100% RECYCLED) 34% VISCOSE,3% ELASTANE,RIB 100% POLYESTER(100% RECYCLED)
PO No PO Line Sales Order No Working No Article No Article Description Gender Category Total
Aggregator Qty
4501264386 1 RC2610OW000 KX1867 CLASSIC TT CRSK W ORIGINALS 3
Customer Size 36 Total Quantity Price Total Amount
QTY 3 3 218.08 654.24
10 36 36 ZPSH SHAS price 0.327753 CNY per 3 0.98
Unit
Net Amount
655.22
Goods Description WOMEN'S WOVEN JACKET,MAIN MATERIAL 63% POLYESTER(100% RECYCLED) 34% VISCOSE,3% ELASTANE,RIB 100% POLYESTER(100% RECYCLED)
Total Quantity 18
Total Carton 1
Total Gross Weight 8.270 KG
Total Net Weight 7.140 KG
Total Net Net Weight 6.960 KG
Total PO Net Amount 3,931.32
Total VAT 511.07
Invoice Total 4,442.39
Page 4 of 4
"""


class JesscaTcInvTemplateModuleTests(unittest.TestCase):
    def setUp(self) -> None:
        self.module = JesscaTcInvTemplateModule()

    def test_parse_pdf_pages_extracts_header_lines_adjustment_and_summary(self) -> None:
        document = self.module.parse_pdf_pages(self._sample_pages(), "TC INV FS2602006.pdf")

        self.assertEqual(document.source_file, "TC INV FS2602006.pdf")
        self.assertEqual(document.invoice_number, "FS2602006")
        self.assertEqual(document.invoice_date, date(2026, 2, 2))
        self.assertEqual(document.delivery_date, date(2026, 2, 2))
        self.assertEqual(len(document.lines), 6)
        self.assertEqual(document.lines[0].po_number, "4501263290")
        self.assertEqual(document.lines[0].working_number, "RC2610OW001")
        self.assertEqual(document.lines[0].article_number, "KX1870")
        self.assertEqual(document.lines[0].goods_description, "WOMEN'S WOVEN PANTS,MAIN MATERIAL 63% POLYESTER(100% RECYCLED) 34% VISCOSE,3% ELASTANE")
        self.assertEqual(document.lines[0].quantity, 3)
        self.assertEqual(document.lines[0].price, 218.08)
        self.assertEqual(document.lines[0].total_amount, 654.24)
        self.assertEqual(document.lines[-1].po_number, "4501264386")
        self.assertEqual(document.lines[-1].working_number, "RC2610OW000")
        self.assertEqual(document.lines[-1].article_number, "KX1867")
        self.assertEqual(document.summary.total_quantity, 18)
        self.assertEqual(document.summary.total_carton, 1)
        self.assertEqual(document.summary.total_vat, 511.07)
        self.assertEqual(document.summary.invoice_total, 4442.39)
        self.assertEqual(document.shas_rate, 0.327753)
        self.assertEqual(document.shas_charge, 5.88)

    def test_parse_pdf_pages_keeps_qty_price_amount_on_same_qty_line(self) -> None:
        page_text = """
Invoice Number FS2602006 Invoice Date 2026-02-03 Ex-Factory Date 2026-02-04
Goods Description WOMEN'S WOVEN PANTS,MAIN MATERIAL 100% POLYESTER
PO No PO Line Sales Order No Working No Article No Article Description Gender Category Total
Aggregator Qty
4501263290 1 RC2610OW001 KX1870 CLASSIC TP CRSK W ORIGINALS 3
Customer Size 36 Total Quantity Price Total Amount
QTY 3 3 218.08 654.24
PO Lines Customer Size Sourcing Size / Code Description Amount Per Unit Total Quantity Amount Per
Manufacturing Size Charge
10 36 36 ZPSH SHAS price 0.327753 CNY per 3 0.98
Unit
Goods Description WOMEN'S WOVEN T-SHIRT ,MAIN MATERIAL 100% POLYESTER
PO No PO Line Sales Order No Working No Article No Article Description Gender Category Total
Aggregator Qty
4501263810 1 RC2610OW014 KX1897 STN JRSY LINEN/MAGBEI W ORIGINALS 3
Customer Size 36 Total Quantity Price Total Amount
QTY 3 3 218.08 654.24
Total Quantity 6
Total Carton 1
Total VAT 170.36
Invoice Total 1478.84
"""

        document = self.module.parse_pdf_pages(
            [TcInvTemplateExtractedPage(text=page_text, tables=[])],
            "TC INV FS2602006.pdf",
        )

        self.assertEqual(len(document.lines), 2)
        self.assertEqual(document.lines[0].quantity, 3)
        self.assertEqual(document.lines[0].price, 218.08)
        self.assertEqual(document.lines[0].total_amount, 654.24)
        self.assertEqual(document.lines[1].quantity, 3)
        self.assertEqual(document.lines[1].price, 218.08)
        self.assertEqual(document.lines[1].total_amount, 654.24)
        self.assertEqual(document.invoice_date, date(2026, 2, 3))
        self.assertEqual(document.delivery_date, date(2026, 2, 4))
        self.assertEqual(document.warnings, [])

    def test_extract_date_after_label_rejects_non_date_token_suffixes(self) -> None:
        self.assertIsNone(
            self.module._extract_date_after_label(
                "Invoice Date 2026-08-040",
                "Invoice Date",
            )
        )
        self.assertIsNone(
            self.module._extract_date_after_label(
                "Invoice Date 2026-08-04T12:00:00",
                "Invoice Date",
            )
        )
        self.assertIsNone(
            self.module._extract_date_after_label(
                "Invoice Date 2026-08-04_suffix",
                "Invoice Date",
            )
        )

    def test_parse_pdf_pages_falls_back_to_invoice_date_without_ex_factory_date(self) -> None:
        page_text = SAMPLE_PAGE_1.replace(
            "2026-02-02 2026-02-02",
            "2026-03-02 2026-03-03",
            1,
        ).replace(
            "FCR Date Ex-Factory Date Ship Mode\n2026-02-02 2026-02-02 Air Express\n",
            "",
            1,
        )

        document = self.module.parse_pdf_pages(
            [TcInvTemplateExtractedPage(text=page_text, tables=[])],
            "TC INV FS2603003.pdf",
        )

        self.assertEqual(document.invoice_date, date(2026, 3, 3))
        self.assertEqual(document.delivery_date, date(2026, 3, 3))

    def test_parse_pdf_pages_maps_invoice_and_ex_factory_dates_by_header_column(self) -> None:
        document = self.module.parse_pdf_pages(
            self._date_regression_pages(),
            "TC INV FS2608005.pdf",
        )

        self.assertEqual(document.invoice_date, date(2026, 8, 4))
        self.assertEqual(document.delivery_date, date(2026, 8, 5))

    def test_fill_template_writes_distinct_invoice_and_delivery_dates(self) -> None:
        document = self.module.parse_pdf_pages(
            self._date_regression_pages(),
            "TC INV FS2608005.pdf",
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_template_workbook(template_path)
            module = JesscaTcInvTemplateModule(template_path=template_path)
            result = module.fill_template(document, temp_dir)
            workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                sheet = workbook["TMS INV"]
                self.assertEqual(sheet["C17"].value.date(), date(2026, 8, 4))
                self.assertEqual(sheet["J17"].value.date(), date(2026, 8, 5))
            finally:
                workbook.close()

    def test_fill_template_writes_sample_values_and_preserves_formulas_and_merges(self) -> None:
        document = self.module.parse_pdf_pages(self._sample_pages(), "TC INV FS2602006.pdf")

        with tempfile.TemporaryDirectory() as temp_dir:
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_template_workbook(template_path)
            module = JesscaTcInvTemplateModule(template_path=template_path)

            result = module.fill_template(document, temp_dir)
            workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                sheet = workbook["TMS INV"]
                self.assertEqual(result["invoice_number"], "FS2602006")
                self.assertRegex(
                    Path(result["output_path"]).name,
                    r"^TMS_INV_FS2602006_\d{8}_\d{6}_\d{6}_[a-f0-9]{32}\.xlsx$",
                )
                self.assertEqual(result["line_count"], 6)
                self.assertEqual(sheet["A17"].value, "FS2602006")
                self.assertEqual(sheet["C17"].value.date().isoformat(), "2026-02-02")
                self.assertEqual(sheet["J17"].value.date().isoformat(), "2026-02-02")
                self.assertEqual(sheet["B26"].value, "RC2610OW001/\n4501263290")
                self.assertEqual(sheet["D26"].value, "WOMEN'S WOVEN PANTS")
                self.assertEqual(sheet["F26"].value, 3)
                self.assertEqual(sheet["I26"].value, 218.08)
                self.assertEqual(sheet["J26"].value, "=I26*F26")
                self.assertEqual(sheet["B31"].value, "RC2610OW000/\n4501264386")
                self.assertEqual(sheet["D36"].value, "TOTAL \n18 pcs. only = 1 Carton")
                self.assertEqual(sheet["F37"].value, 18)
                self.assertEqual(sheet["J37"].value, "=SUM(J26:J35)")
                self.assertEqual(sheet["D39"].value, "SHAS price 0.327753  CNY per unit")
                self.assertEqual(sheet["J39"].value, 5.88)
                self.assertEqual(sheet["J40"].value, 511.07)
                self.assertEqual(sheet["J41"].value, "=SUM(J37:J40)")
                self.assertEqual(sheet["A43"].value, "SAY TOTAL RMB FOUR THOUSAND FOUR HUNDRED FORTY TWO  AND CENTS THIRTY NINE ONLY")
                self.assertIn("B26:C26", {str(range_ref) for range_ref in sheet.merged_cells.ranges})
                self.assertIn("J26:L26", {str(range_ref) for range_ref in sheet.merged_cells.ranges})
            finally:
                workbook.close()

    def test_fill_template_inserts_detail_rows_when_pdf_exceeds_template_capacity(self) -> None:
        document = self._build_document_with_line_count(12)

        with tempfile.TemporaryDirectory() as temp_dir:
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_template_workbook(template_path)
            module = JesscaTcInvTemplateModule(template_path=template_path)

            result = module.fill_template(document, temp_dir)
            workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                sheet = workbook["TMS INV"]
                self.assertEqual(result["line_count"], 12)
                self.assertRegex(
                    Path(result["output_path"]).name,
                    r"^TMS_INV_FS2602999_\d{8}_\d{6}_\d{6}_[a-f0-9]{32}\.xlsx$",
                )
                self.assertEqual(sheet["B36"].value, "WN011/\nPO011")
                self.assertEqual(sheet["B37"].value, "WN012/\nPO012")
                self.assertEqual(sheet["D38"].value, "TOTAL \n36 pcs. only = 2 Cartons")
                self.assertEqual(sheet["F39"].value, 36)
                self.assertEqual(sheet["J39"].value, "=SUM(J26:J37)")
                self.assertIn("B37:C37", {str(range_ref) for range_ref in sheet.merged_cells.ranges})
                self.assertIn("J37:L37", {str(range_ref) for range_ref in sheet.merged_cells.ranges})
            finally:
                workbook.close()

    def test_fill_template_preserves_summary_layout_when_one_detail_row_is_inserted(self) -> None:
        document = self._build_document_with_line_count(11)

        with tempfile.TemporaryDirectory() as temp_dir:
            result = self.module.fill_template(document, temp_dir)
            workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                sheet = workbook["TMS INV"]
                merged_ranges = {str(range_ref) for range_ref in sheet.merged_cells.ranges}

                self.assertEqual(sheet["J38"].value, "=SUM(J26:J36)")
                self.assertEqual(sheet["D41"].value, "VAT")
                self.assertEqual(sheet["J42"].value, "=SUM(J38:J41)")
                self.assertIn("D38:E38", merged_ranges)
                self.assertIn("F38:I38", merged_ranges)
                self.assertIn("J38:L38", merged_ranges)
                self.assertIn("A42:E42", merged_ranges)
                self.assertIn("J42:L42", merged_ranges)
                self.assertIn("A44:L44", merged_ranges)
                self.assertNotIn("F38:L38", merged_ranges)
                self.assertNotIn("A43:L43", merged_ranges)
            finally:
                workbook.close()

    def test_fill_template_expands_print_area_when_detail_rows_are_inserted(self) -> None:
        document = self._build_document_with_line_count(11)

        with tempfile.TemporaryDirectory() as temp_dir:
            result = self.module.fill_template(document, temp_dir)
            workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                sheet = workbook["TMS INV"]
                self.assertEqual(sheet.print_area, "'TMS INV'!$A$1:$L$91")
            finally:
                workbook.close()

    def test_fill_template_rebuilds_merged_placeholders_across_inserted_rows(self) -> None:
        document = self._build_document_with_line_count(11)

        class InspectingModule(JesscaTcInvTemplateModule):
            inserted_cell_was_merged = False

            def _apply_row_template(
                self,
                sheet: openpyxl.worksheet.worksheet.Worksheet,
                row_index: int,
                row_template: dict[str, Any],
            ) -> None:
                if row_index == 36:
                    self.inserted_cell_was_merged = isinstance(sheet["A36"], MergedCell)
                super()._apply_row_template(sheet, row_index, row_template)

        with tempfile.TemporaryDirectory() as temp_dir:
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_template_workbook(template_path)
            workbook = openpyxl.load_workbook(template_path)
            try:
                workbook["TMS INV"].merge_cells("A35:A36")
                workbook.save(template_path)
            finally:
                workbook.close()

            module = InspectingModule(template_path=template_path)
            module.fill_template(document, temp_dir)

            self.assertTrue(module.inserted_cell_was_merged)

    def test_fill_template_preserves_single_cell_print_area_ranges(self) -> None:
        document = self._build_document_with_line_count(11)

        with tempfile.TemporaryDirectory() as temp_dir:
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_template_workbook(template_path)
            workbook = openpyxl.load_workbook(template_path)
            try:
                workbook["TMS INV"].print_area = ["A1:L90", "N40"]
                workbook.save(template_path)
            finally:
                workbook.close()

            module = JesscaTcInvTemplateModule(template_path=template_path)
            result = module.fill_template(document, temp_dir)
            workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                print_area = workbook["TMS INV"].print_area
                self.assertIn("$A$1:$L$91", print_area)
                self.assertIn("$N$41", print_area)
                self.assertEqual(print_area.count(","), 1)
            finally:
                workbook.close()

    def _sample_pages(self) -> list[TcInvTemplateExtractedPage]:
        return [
            TcInvTemplateExtractedPage(text=SAMPLE_PAGE_1, tables=[]),
            TcInvTemplateExtractedPage(text=SAMPLE_PAGE_2, tables=[]),
            TcInvTemplateExtractedPage(text=SAMPLE_PAGE_3, tables=[]),
            TcInvTemplateExtractedPage(text=SAMPLE_PAGE_4, tables=[]),
        ]

    def _date_regression_pages(self) -> list[TcInvTemplateExtractedPage]:
        first_page = SAMPLE_PAGE_1.replace(
            "2026-02-02 2026-02-02",
            "2026-08-03 2026-08-04",
            1,
        ).replace(
            "2026-02-02 2026-02-02",
            "2026-08-06 2026-08-05",
            1,
        )
        return [
            TcInvTemplateExtractedPage(text=first_page, tables=[]),
            TcInvTemplateExtractedPage(text=SAMPLE_PAGE_2, tables=[]),
            TcInvTemplateExtractedPage(text=SAMPLE_PAGE_3, tables=[]),
            TcInvTemplateExtractedPage(text=SAMPLE_PAGE_4, tables=[]),
        ]

    def _build_document_with_line_count(self, count: int) -> TcInvTemplateDocument:
        lines = [
            TcInvTemplateLine(
                po_number=f"PO{index:03d}",
                working_number=f"WN{index:03d}",
                article_number=f"ART{index:03d}",
                goods_description="WOMEN'S WOVEN PANTS,MAIN MATERIAL 100% COTTON",
                quantity=3,
                price=100,
                total_amount=300,
            )
            for index in range(1, count + 1)
        ]
        return TcInvTemplateDocument(
            source_file="overflow.pdf",
            invoice_number="FS2602999",
            invoice_date=date(2026, 2, 2),
            delivery_date=date(2026, 2, 3),
            lines=lines,
            summary=TcInvTemplateSummary(
                total_quantity=36,
                total_carton=2,
                total_vat=468,
                invoice_total=4074,
            ),
            shas_rate=0.327753,
            shas_charge=6,
            warnings=[],
        )

    def _write_template_workbook(self, path: Path) -> None:
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.title = "TMS INV"
        thin = Side(style="thin", color="000000")
        border = Border(left=thin, right=thin, top=thin, bottom=thin)
        fill = PatternFill(fill_type="solid", fgColor="FFFFFF")
        alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

        for row_index in range(1, 91):
            for column_index in range(1, 13):
                cell = sheet.cell(row=row_index, column=column_index)
                cell.border = copy(border)
                cell.fill = copy(fill)
                cell.alignment = copy(alignment)
                cell.font = Font(name="Arial", size=9)

        sheet["A17"] = "TEMPLATE"
        sheet["C17"] = date(2026, 1, 1)
        sheet["J17"] = date(2026, 1, 1)
        sheet["D36"] = "TOTAL \n0 pcs. only = 0 Cartons"
        sheet["D37"] = "Invoice Total"
        sheet["F37"] = 0
        sheet["J37"] = "=SUM(J26:J36)"
        sheet["D39"] = "SHAS price 0  CNY per unit"
        sheet["J39"] = 0
        sheet["D40"] = "VAT"
        sheet["F40"] = 0.13
        sheet["J40"] = 0
        sheet["A41"] = "Invoice Total"
        sheet["J41"] = "=SUM(J37:J40)"
        sheet["A43"] = "SAY TOTAL RMB ZERO ONLY"

        for row_index in range(26, 36):
            sheet[f"J{row_index}"] = f"=I{row_index}*F{row_index}"

        self._merge_template_rows(sheet, range(24, 42))
        sheet.merge_cells("A43:L43")
        workbook.save(path)
        workbook.close()

    def _merge_template_rows(self, sheet: openpyxl.worksheet.worksheet.Worksheet, rows: Iterable[int]) -> None:
        for row_index in rows:
            if row_index in {37, 41}:
                sheet.merge_cells(f"A{row_index}:E{row_index}" if row_index == 41 else f"D{row_index}:E{row_index}")
                sheet.merge_cells(f"F{row_index}:H{row_index}")
                sheet.merge_cells(f"J{row_index}:L{row_index}")
                continue
            sheet.merge_cells(f"B{row_index}:C{row_index}")
            sheet.merge_cells(f"D{row_index}:E{row_index}")
            sheet.merge_cells(f"F{row_index}:G{row_index}")
            sheet.merge_cells(f"J{row_index}:L{row_index}")


if __name__ == "__main__":
    unittest.main()
