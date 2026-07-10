from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

import openpyxl


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from modules.draft_packing_compare_module import ExtractedRecord, PackingExtractedPage  # noqa: E402
from modules.jessca_packing_goods_description_module import (  # noqa: E402
    JesscaPackingGoodsDescriptionModule,
    PackingGoodsDescriptionCheckRow,
    STATUS_MISSING,
    STATUS_OK,
    STATUS_UNRECOGNIZED,
)


class FakePackingParser:
    def _extract_packing_pages(self, packing_path: str) -> list[PackingExtractedPage]:
        filename = os.path.basename(packing_path)
        return [
            PackingExtractedPage(
                text=(
                    f"Invoice Number\n{filename}\n"
                    "4501910682 RC2623OM001 LI5277\n"
                    "4501749181 RC2620OW019 LG4264"
                ),
                tables=[],
            )
        ]

    def parse_packing_pages(self, pages: list[PackingExtractedPage]) -> list[ExtractedRecord]:
        text = pages[0].text
        if "mixed.pdf" in text:
            return [
                ExtractedRecord(
                    source="Packing List",
                    invoice_number="TS2607018",
                    po_number="4501910682",
                    working_number="RC2623OM001",
                    article_number="LI5277",
                    customer_number="0305844058",
                    quantity=1,
                    cartons=1,
                    hs_code="610230900000",
                    goods_description="",
                    issues=["Packing List Goods Description 字段缺失或定位困难"],
                ),
                ExtractedRecord(
                    source="Packing List",
                    invoice_number="TS2607018",
                    po_number="4501749181",
                    working_number="RC2620OW019",
                    article_number="LG4264",
                    customer_number="0305844056",
                    quantity=2,
                    cartons=1,
                    hs_code="610910001000",
                    goods_description="WOMEN'S KNITTED TEE SHIRT,MAIN MATERIAL:94% COTTON",
                ),
            ]
        if "empty.pdf" in text:
            return [
                ExtractedRecord(
                    source="Packing List",
                    invoice_number="TS2607018",
                    po_number="4501910682",
                    working_number="RC2623OM001",
                    article_number="LI5277",
                    quantity=1,
                    cartons=1,
                    hs_code="610230900000",
                    goods_description="",
                    issues=["Packing List Goods Description 字段缺失或定位困难"],
                )
            ]
        if "normal.pdf" in text:
            return [
                ExtractedRecord(
                    source="Packing List",
                    invoice_number="TS2607013",
                    po_number="4501749181",
                    working_number="RC2620OW019",
                    article_number="LG4264",
                    quantity=1,
                    cartons=0,
                    hs_code="610910001000",
                    goods_description="WOMEN'S KNITTED TEE SHIRT,MAIN MATERIAL:94% COTTON",
                )
            ]
        return []


def workbook_records(workbook: openpyxl.Workbook, sheet_name: str) -> list[dict[str, Any]]:
    rows = list(workbook[sheet_name].iter_rows(values_only=True))
    headers = list(rows[1])
    return [
        dict(zip(headers, row))
        for row in rows[2:]
        if any(value is not None for value in row)
    ]


class JesscaPackingGoodsDescriptionModuleTests(unittest.TestCase):
    def test_process_pdfs_writes_all_records_and_counts_missing_and_unrecognized_rows(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            for filename in ["empty.pdf", "normal.pdf", "unknown.pdf"]:
                Path(temp_dir, filename).write_bytes(b"%PDF-1.4\nfake\n%%EOF")

            module = JesscaPackingGoodsDescriptionModule(packing_parser=FakePackingParser())
            result = module.process_pdfs(
                [
                    os.path.join(temp_dir, "empty.pdf"),
                    os.path.join(temp_dir, "normal.pdf"),
                    os.path.join(temp_dir, "unknown.pdf"),
                ],
                temp_dir,
            )

            workbook = openpyxl.load_workbook(result["output_path"])
            try:
                all_records = workbook_records(workbook, "全部PO明细")
                issue_records = workbook_records(workbook, "缺失货描PO")
            finally:
                workbook.close()

        self.assertTrue(result["success"])
        self.assertEqual(result["file_count"], 3)
        self.assertEqual(result["record_count"], 3)
        self.assertEqual(result["ok_count"], 1)
        self.assertEqual(result["missing_count"], 1)
        self.assertEqual(result["unrecognized_count"], 1)
        self.assertEqual(result["issue_count"], 2)
        self.assertEqual([record["状态"] for record in all_records], [STATUS_MISSING, STATUS_OK, STATUS_UNRECOGNIZED])
        self.assertEqual([record["状态"] for record in issue_records], [STATUS_MISSING, STATUS_UNRECOGNIZED])
        self.assertEqual(all_records[0]["PO No"], "4501910682")
        self.assertEqual(all_records[0]["Goods Description"] or "", "")
        self.assertEqual(all_records[1]["Goods Description"], "WOMEN'S KNITTED TEE SHIRT,MAIN MATERIAL:94% COTTON")
        self.assertEqual(all_records[2]["问题说明"], "未识别到 PO Details 明细")

    def test_process_pdfs_writes_missing_po_sheet_first_and_all_po_detail_sheet(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            packing_path = os.path.join(temp_dir, "mixed.pdf")
            Path(packing_path).write_bytes(b"%PDF-1.4\nfake\n%%EOF")

            module = JesscaPackingGoodsDescriptionModule(packing_parser=FakePackingParser())
            result = module.process_pdfs([packing_path], temp_dir)

            workbook = openpyxl.load_workbook(result["output_path"])
            try:
                self.assertEqual(workbook.sheetnames[:2], ["缺失货描PO", "全部PO明细"])
                issue_records = workbook_records(workbook, "缺失货描PO")
                all_records = workbook_records(workbook, "全部PO明细")
            finally:
                workbook.close()

        self.assertEqual(len(issue_records), 1)
        self.assertEqual(issue_records[0]["状态"], STATUS_MISSING)
        self.assertEqual(issue_records[0]["源 PDF"], "mixed.pdf")
        self.assertEqual(issue_records[0]["PO No"], "4501910682")
        self.assertEqual(issue_records[0]["Market PO"], "0305844058")
        self.assertEqual(issue_records[0]["Goods Description"] or "", "")
        self.assertEqual([record["PO No"] for record in all_records], ["4501749181", "4501910682"])

    def test_write_result_workbook_sorts_missing_rows_by_source_page_and_po(self) -> None:
        rows = [
            PackingGoodsDescriptionCheckRow(
                status=STATUS_MISSING,
                issue_detail="Goods Description 为空",
                source_pdf="b.pdf",
                page_number=2,
                po_number="4501910682",
            ),
            PackingGoodsDescriptionCheckRow(
                status=STATUS_MISSING,
                issue_detail="Goods Description 为空",
                source_pdf="a.pdf",
                page_number=3,
                po_number="4501910683",
            ),
            PackingGoodsDescriptionCheckRow(
                status=STATUS_MISSING,
                issue_detail="Goods Description 为空",
                source_pdf="a.pdf",
                page_number=1,
                po_number="4501910681",
            ),
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "result.xlsx"
            JesscaPackingGoodsDescriptionModule()._write_result_workbook(rows, output_path)

            workbook = openpyxl.load_workbook(output_path)
            try:
                issue_records = workbook_records(workbook, "缺失货描PO")
            finally:
                workbook.close()

        self.assertEqual(
            [(record["源 PDF"], record["页码"], record["PO No"]) for record in issue_records],
            [
                ("a.pdf", 1, "4501910681"),
                ("a.pdf", 3, "4501910683"),
                ("b.pdf", 2, "4501910682"),
            ],
        )

    def test_write_result_workbook_shows_empty_state_when_no_missing_goods_description(self) -> None:
        rows = [
            PackingGoodsDescriptionCheckRow(
                status=STATUS_OK,
                issue_detail="",
                source_pdf="normal.pdf",
                invoice_number="TS2607013",
                page_number=1,
                po_number="4501749181",
                goods_description="WOMEN'S KNITTED TEE SHIRT,MAIN MATERIAL:94% COTTON",
            )
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "result.xlsx"
            JesscaPackingGoodsDescriptionModule()._write_result_workbook(rows, output_path)

            workbook = openpyxl.load_workbook(output_path)
            try:
                sheet = workbook["缺失货描PO"]
                self.assertEqual(sheet["A3"].value, "未发现 Goods Description 缺失")
                all_records = workbook_records(workbook, "全部PO明细")
            finally:
                workbook.close()

        self.assertEqual(len(all_records), 1)

    def test_write_result_workbook_puts_unrecognized_rows_on_missing_po_sheet(self) -> None:
        rows = [
            PackingGoodsDescriptionCheckRow(
                status=STATUS_UNRECOGNIZED,
                issue_detail="PDF 解析失败，需要人工复核",
                source_pdf="bad.pdf",
            )
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "result.xlsx"
            JesscaPackingGoodsDescriptionModule()._write_result_workbook(rows, output_path)

            workbook = openpyxl.load_workbook(output_path)
            try:
                issue_records = workbook_records(workbook, "缺失货描PO")
            finally:
                workbook.close()

        self.assertEqual(len(issue_records), 1)
        self.assertEqual(issue_records[0]["状态"], STATUS_UNRECOGNIZED)
        self.assertEqual(issue_records[0]["源 PDF"], "bad.pdf")
        self.assertEqual(issue_records[0]["问题说明"], "PDF 解析失败，需要人工复核")

    def test_inspect_packing_file_marks_missing_when_goods_description_is_blank(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            packing_path = os.path.join(temp_dir, "empty.pdf")
            Path(packing_path).write_bytes(b"%PDF-1.4\nfake\n%%EOF")

            module = JesscaPackingGoodsDescriptionModule(packing_parser=FakePackingParser())
            rows = module.inspect_packing_file(packing_path)

        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0].status, STATUS_MISSING)
        self.assertEqual(rows[0].issue_detail, "Goods Description 为空")
        self.assertEqual(rows[0].page_number, 1)


if __name__ == "__main__":
    unittest.main()
