from __future__ import annotations

import tempfile
import unittest
from datetime import datetime
from decimal import Decimal
from pathlib import Path

from openpyxl import Workbook

from modules.oc_master_data_module import (
    parse_all_styles_workbook,
    parse_factory_capacity_workbook,
)


class OcMasterDataWorkbookTests(unittest.TestCase):
    def test_reads_all_styles_headers_and_normalizes_month(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "all-styles.xlsx"
            workbook = Workbook()
            sheet = workbook.active
            sheet.title = "Forecast view"
            sheet.append(["All Styles"])
            sheet.append([])
            sheet.append(
                [
                    "Pack",
                    "Season",
                    "Working Number",
                    "Factory Code",
                    "Factory",
                    "Merch",
                    "FC Month",
                    "FC Quantity (Pieces)",
                ]
            )
            sheet.append(
                ["SS26", "Spring", "W-001", "F001", "Factory One", "Amy", datetime(2026, 9, 1), 125000]
            )
            workbook.save(path)
            workbook.close()

            rows = parse_all_styles_workbook(path, "all-styles.xlsx")

        self.assertEqual(rows, [
            {
                "pack": "SS26",
                "season": "Spring",
                "working_number": "W-001",
                "factory_code": "F001",
                "factory_name": "Factory One",
                "merch": "Amy",
                "fc_month": "2026-09",
                "fc_quantity": Decimal("125000"),
                "source_row_number": 4,
            }
        ])

    def test_reads_factory_capacity_with_oc_alias(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "factory-oc.xlsx"
            workbook = Workbook()
            sheet = workbook.active
            sheet.title = "Factory OC"
            sheet.append(["Factory Code", "Factory", "Month", "OC (Pieces)"])
            sheet.append(["F001", "Factory One", "2026-09", "230,000"])
            workbook.save(path)
            workbook.close()

            rows = parse_factory_capacity_workbook(path, "factory-oc.xlsx")

        self.assertEqual(rows, [
            {
                "factory_code": "F001",
                "factory_name": "Factory One",
                "capacity_month": "2026-09",
                "capacity_value": Decimal("230000"),
                "source_row_number": 2,
            }
        ])

    def test_all_styles_import_keeps_forecast_month_and_quantity_optional(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "optional-forecast.xlsx"
            workbook = Workbook()
            sheet = workbook.active
            sheet.append(
                [
                    "Pack",
                    "Season",
                    "Working Number",
                    "Factory Code",
                    "Factory",
                    "Merch",
                    "FC Month",
                    "FC Quantity (Pieces)",
                ]
            )
            sheet.append(
                ["SS27 RC ANIMAL PACK-WOMEN", "SS27", "RC27010W007", "1L8012", "VENT", "Maggie", None, None]
            )
            workbook.save(path)
            workbook.close()

            rows = parse_all_styles_workbook(path, "optional-forecast.xlsx")

        self.assertIsNone(rows[0]["fc_month"])
        self.assertIsNone(rows[0]["fc_quantity"])

    def test_rejects_all_styles_missing_required_header_with_diagnostics(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "bad-styles.xlsx"
            workbook = Workbook()
            sheet = workbook.active
            sheet.title = "Data"
            sheet.append(["Pack", "Working Number", "Factory Code"])
            workbook.save(path)
            workbook.close()

            with self.assertRaises(ValueError) as context:
                parse_all_styles_workbook(path, "bad-styles.xlsx")

        message = str(context.exception)
        self.assertIn("bad-styles.xlsx", message)
        self.assertIn("Data", message)
        self.assertIn("FC Quantity", message)

    def test_rejects_invalid_month_and_negative_capacity(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            invalid_month_path = Path(temp_dir) / "invalid-month.xlsx"
            negative_path = Path(temp_dir) / "negative-oc.xlsx"

            workbook = Workbook()
            sheet = workbook.active
            sheet.append(["Factory Code", "Factory", "Month", "OC"])
            sheet.append(["F001", "Factory One", "September 2026", 100])
            workbook.save(invalid_month_path)
            workbook.close()

            workbook = Workbook()
            sheet = workbook.active
            sheet.append(["Factory Code", "Factory", "Month", "OC"])
            sheet.append(["F001", "Factory One", "2026-09", -100])
            workbook.save(negative_path)
            workbook.close()

            with self.assertRaisesRegex(ValueError, "第 2 行.*YYYY-MM"):
                parse_factory_capacity_workbook(invalid_month_path, "invalid-month.xlsx")
            with self.assertRaisesRegex(ValueError, "第 2 行.*不能为负数"):
                parse_factory_capacity_workbook(negative_path, "negative-oc.xlsx")


if __name__ == "__main__":
    unittest.main()
