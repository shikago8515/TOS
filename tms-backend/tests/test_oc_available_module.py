from __future__ import annotations

import tempfile
import unittest
from datetime import date
from decimal import Decimal
from io import BytesIO
from pathlib import Path

from openpyxl import Workbook, load_workbook

from modules.oc_available_module import (
    build_oc_result_workbook,
    calculate_oc_matrix,
    parse_release_orders_workbook,
)


class OcAvailableCalculationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.styles = [
            {
                "id": 1,
                "pack": "SS26",
                "season": "Spring",
                "working_number": "W-001",
                "factory_code": "F001",
                "factory_name": "Factory One",
                "merch": "Amy",
                "fc_month": "2026-09",
                "fc_quantity": Decimal("100000"),
            },
            {
                "id": 2,
                "pack": "FW26",
                "season": "Fall",
                "working_number": "W-002",
                "factory_code": "F001",
                "factory_name": "Factory One",
                "merch": "Amy",
                "fc_month": "2026-09",
                "fc_quantity": Decimal("50000"),
            },
            {
                "id": 3,
                "pack": "SS26",
                "season": "Spring",
                "working_number": "W-003",
                "factory_code": "F002",
                "factory_name": "Factory Two",
                "merch": "Ben",
                "fc_month": "2026-09",
                "fc_quantity": Decimal("80000"),
            },
        ]
        self.capacities = [
            {
                "factory_code": "F001",
                "factory_name": "Factory One",
                "capacity_month": "2026-09",
                "capacity_value": Decimal("200000"),
            },
            {
                "factory_code": "F002",
                "factory_name": "Factory Two",
                "capacity_month": "2026-09",
                "capacity_value": Decimal("100000"),
            },
        ]
        self.release_orders = [
            {
                "working_number": "W-001",
                "order_quantity": Decimal("40000"),
                "podd": date(2026, 9, 15),
            },
            {
                "working_number": "W-002",
                "order_quantity": Decimal("50000"),
                "podd": date(2026, 9, 20),
            },
        ]

    def test_any_existing_order_marks_pack_completed_by_default(self) -> None:
        result = calculate_oc_matrix(
            styles=self.styles,
            capacities=self.capacities,
            release_orders=self.release_orders,
            overrides=[],
            year=2026,
            factory_codes=[],
            packs=["SS26", "FW26"],
        )

        f001 = next(row for row in result["details"] if row["factory_code"] == "F001")
        self.assertEqual(f001["capacity_value"], Decimal("200000"))
        self.assertEqual(f001["existing_order_quantity"], Decimal("90000"))
        self.assertEqual(f001["planned_total_order"], Decimal("0"))
        self.assertEqual(f001["oc_available"], Decimal("110000"))
        self.assertEqual(f001["packs"]["SS26"]["status"], "Y")
        self.assertEqual(f001["packs"]["SS26"]["planned_quantity"], Decimal("0"))
        self.assertEqual(f001["packs"]["FW26"]["status"], "Y")
        self.assertEqual(f001["packs"]["FW26"]["planned_quantity"], Decimal("0"))

    def test_manual_completed_override_removes_remaining_plan(self) -> None:
        result = calculate_oc_matrix(
            styles=self.styles,
            capacities=self.capacities,
            release_orders=self.release_orders,
            overrides=[
                {
                    "factory_code": "F001",
                    "order_month": "2026-09",
                    "pack": "SS26",
                    "status": "Y",
                }
            ],
            year=2026,
            factory_codes=["F001"],
            packs=["SS26", "FW26"],
        )

        row = result["details"][0]
        self.assertEqual(row["planned_total_order"], Decimal("0"))
        self.assertEqual(row["oc_available"], Decimal("110000"))
        self.assertEqual(row["packs"]["SS26"]["status_source"], "manual")

    def test_summary_combines_selected_factories_by_month(self) -> None:
        result = calculate_oc_matrix(
            styles=self.styles,
            capacities=self.capacities,
            release_orders=self.release_orders,
            overrides=[],
            year=2026,
            factory_codes=[],
            packs=["SS26", "FW26"],
        )

        summary = result["summary"][0]
        self.assertEqual(summary["month"], "2026-09")
        self.assertEqual(summary["factory_count"], 2)
        self.assertEqual(
            summary["factories"],
            [
                {"factory_code": "F001", "factory_name": "Factory One"},
                {"factory_code": "F002", "factory_name": "Factory Two"},
            ],
        )
        self.assertEqual(summary["capacity_value"], Decimal("300000"))
        self.assertEqual(summary["existing_order_quantity"], Decimal("90000"))
        self.assertEqual(summary["planned_total_order"], Decimal("80000"))
        self.assertEqual(summary["oc_available"], Decimal("130000"))

    def test_month_filter_limits_details_summary_capacity_and_release_orders(self) -> None:
        styles = [
            *self.styles,
            {
                **self.styles[0],
                "id": 4,
                "working_number": "W-004",
                "fc_month": "2026-10",
            },
        ]
        capacities = [
            *self.capacities,
            {
                "factory_code": "F001",
                "factory_name": "Factory One",
                "capacity_month": "2026-10",
                "capacity_value": Decimal("250000"),
            },
        ]
        release_orders = [
            *self.release_orders,
            {
                "working_number": "W-004",
                "order_quantity": Decimal("35000"),
                "podd": date(2026, 10, 12),
            },
        ]

        result = calculate_oc_matrix(
            styles=styles,
            capacities=capacities,
            release_orders=release_orders,
            overrides=[],
            year=2026,
            factory_codes=[],
            packs=["SS26", "FW26"],
            months=["2026-10"],
        )

        self.assertEqual({row["month"] for row in result["details"]}, {"2026-10"})
        self.assertEqual([row["month"] for row in result["summary"]], ["2026-10"])
        self.assertEqual(result["details"][0]["existing_order_quantity"], Decimal("35000"))
        self.assertEqual(result["details"][0]["capacity_value"], Decimal("250000"))

    def test_missing_capacity_returns_null_available_and_warning(self) -> None:
        result = calculate_oc_matrix(
            styles=[self.styles[0]],
            capacities=[],
            release_orders=[],
            overrides=[],
            year=2026,
            factory_codes=["F001"],
            packs=["SS26"],
        )

        row = result["details"][0]
        self.assertIsNone(row["capacity_value"])
        self.assertIsNone(row["oc_available"])
        self.assertEqual(result["warnings"][0]["code"], "missing_capacity")

    def test_ambiguous_working_number_is_excluded_from_existing_orders(self) -> None:
        ambiguous_styles = [
            self.styles[0],
            {
                **self.styles[0],
                "id": 4,
                "factory_code": "F002",
                "factory_name": "Factory Two",
            },
        ]
        result = calculate_oc_matrix(
            styles=ambiguous_styles,
            capacities=self.capacities,
            release_orders=[self.release_orders[0]],
            overrides=[],
            year=2026,
            factory_codes=[],
            packs=["SS26"],
        )

        self.assertTrue(all(row["existing_order_quantity"] == 0 for row in result["details"]))
        warning = next(item for item in result["warnings"] if item["code"] == "ambiguous_working_number")
        self.assertEqual(warning["count"], 1)
        self.assertEqual(warning["examples"], ["W-001"])


class ReleaseWorkbookParsingTests(unittest.TestCase):
    def test_reads_release_headers_after_cover_rows(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "release.xlsx"
            workbook = Workbook()
            sheet = workbook.active
            sheet.title = "Release"
            sheet.append(["Release report"])
            sheet.append([])
            sheet.append(["Working Number", "Order Quantity (Pieces)", "PODD"])
            sheet.append(["W-001", 12500, date(2026, 9, 15)])
            workbook.save(path)
            workbook.close()

            rows = parse_release_orders_workbook(path, "release.xlsx")

        self.assertEqual(rows, [
            {
                "working_number": "W-001",
                "order_quantity": Decimal("12500"),
                "podd": date(2026, 9, 15),
                "source_row_number": 4,
            }
        ])

    def test_rejects_release_negative_quantity(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "bad-release.xlsx"
            workbook = Workbook()
            sheet = workbook.active
            sheet.append(["Working Number", "Order Quantity", "PODD"])
            sheet.append(["W-001", -1, date(2026, 9, 15)])
            workbook.save(path)
            workbook.close()

            with self.assertRaisesRegex(ValueError, "第 2 行.*不能为负数"):
                parse_release_orders_workbook(path, "bad-release.xlsx")


class OcAvailableWorkbookTests(unittest.TestCase):
    def test_detail_export_converts_piece_quantities_to_k_pieces(self) -> None:
        result = {
            "packs": ["SS26"],
            "details": [
                {
                    "factory_code": "F001",
                    "factory_name": "Factory One",
                    "month": "2026-09",
                    "capacity_value": Decimal("200000"),
                    "existing_order_quantity": Decimal("40000"),
                    "planned_total_order": Decimal("60000"),
                    "oc_available": Decimal("100000"),
                    "packs": {
                        "SS26": {
                            "forecast_quantity": Decimal("100000"),
                            "existing_quantity": Decimal("40000"),
                            "status": "N",
                        }
                    },
                }
            ],
        }

        workbook = build_oc_result_workbook(result, "detail")
        loaded = load_workbook(BytesIO(workbook.getvalue()), data_only=True, read_only=True)
        try:
            values = list(loaded.active.iter_rows(values_only=True))
        finally:
            loaded.close()

        self.assertEqual(
            values[0],
            (
                "Factory Code",
                "Factory",
                "Month",
                "OC (K pcs)",
                "Existing Order (K pcs)",
                "Planned Total (K pcs)",
                "OC Available (K pcs)",
                "SS26 FC Quantity (K pcs)",
                "SS26 Existing Quantity (K pcs)",
                "SS26 Status",
            ),
        )
        self.assertEqual(values[1], ("F001", "Factory One", "2026-09", 200, 40, 60, 100, 100, 40, "N"))


if __name__ == "__main__":
    unittest.main()
