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
    STATUS_MISSING,
    STATUS_OK,
    STATUS_UNRECOGNIZED,
)


class FakePackingParser:
    def _extract_packing_pages(self, packing_path: str) -> list[PackingExtractedPage]:
        filename = os.path.basename(packing_path)
        return [
            PackingExtractedPage(
                text=f"Invoice Number\n{filename}\n4501910682 RC2623OM001 LI5277",
                tables=[],
            )
        ]

    def parse_packing_pages(self, pages: list[PackingExtractedPage]) -> list[ExtractedRecord]:
        text = pages[0].text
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
                rows = list(workbook["检测结果"].iter_rows(values_only=True))
            finally:
                workbook.close()

        headers = list(rows[1])
        records = [dict(zip(headers, row)) for row in rows[2:]]
        self.assertTrue(result["success"])
        self.assertEqual(result["file_count"], 3)
        self.assertEqual(result["record_count"], 3)
        self.assertEqual(result["ok_count"], 1)
        self.assertEqual(result["missing_count"], 1)
        self.assertEqual(result["unrecognized_count"], 1)
        self.assertEqual(result["issue_count"], 2)
        self.assertEqual([record["状态"] for record in records], [STATUS_MISSING, STATUS_OK, STATUS_UNRECOGNIZED])
        self.assertEqual(records[0]["PO No"], "4501910682")
        self.assertEqual(records[0]["Goods Description"] or "", "")
        self.assertEqual(records[1]["Goods Description"], "WOMEN'S KNITTED TEE SHIRT,MAIN MATERIAL:94% COTTON")
        self.assertEqual(records[2]["问题说明"], "未识别到 PO Details 明细")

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
