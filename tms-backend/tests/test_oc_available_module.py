from __future__ import annotations

import tempfile
import unittest
from datetime import date
from decimal import Decimal
from io import BytesIO
from pathlib import Path

from openpyxl import Workbook, load_workbook

from modules import oc_available_module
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
                "season": "SS26",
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
                "season": "FW26",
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
                "season": "SS26",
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
                "order_quantity": Decimal("30000"),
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
            seasons=["SS26", "FW26"],
            packs=["SS26", "FW26"],
        )

        f001 = next(row for row in result["details"] if row["factory_code"] == "F001")
        self.assertEqual(f001["capacity_value"], Decimal("200000"))
        self.assertEqual(f001["existing_order_quantity"], Decimal("80000"))
        self.assertEqual(f001["planned_total_order"], Decimal("70000"))
        self.assertEqual(f001["oc_available"], Decimal("50000"))
        self.assertEqual(f001["packs"]["SS26"]["status"], "N")
        self.assertEqual(f001["packs"]["SS26"]["planned_quantity"], Decimal("70000"))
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
            seasons=["SS26", "FW26"],
            packs=["SS26", "FW26"],
        )

        row = result["details"][0]
        self.assertEqual(row["planned_total_order"], Decimal("0"))
        self.assertEqual(row["oc_available"], Decimal("120000"))
        self.assertEqual(row["packs"]["SS26"]["status_source"], "manual")

    def test_default_seasons_select_actual_database_packs(self) -> None:
        styles = [
            {
                **self.styles[0],
                "id": 10,
                "season": "SS27",
                "pack": "SS27 RC LIBERTY PACK",
                "working_number": "W-010",
            },
            {
                **self.styles[0],
                "id": 11,
                "season": "SS27",
                "pack": "SS27 RC ANIMAL PACK- WOMEN",
                "working_number": "W-011",
            },
        ]

        result = calculate_oc_matrix(
            styles=styles,
            capacities=self.capacities[:1],
            release_orders=[],
            overrides=[],
            year=2026,
            factory_codes=["F001"],
            seasons=["SS27"],
            packs=[],
        )

        self.assertTrue(hasattr(oc_available_module, "default_seasons_for_year"))
        self.assertEqual(
            oc_available_module.default_seasons_for_year(2026),
            ["SS26", "FW26", "SS27"],
        )
        self.assertEqual(
            result["packs"],
            ["SS27 RC ANIMAL PACK- WOMEN", "SS27 RC LIBERTY PACK"],
        )
        self.assertNotIn("SS27", result["packs"])

    def test_null_forecast_rows_are_excluded_with_one_warning(self) -> None:
        incomplete_style = {
            **self.styles[0],
            "id": 10,
            "working_number": "W-MISSING",
            "fc_month": None,
            "fc_quantity": None,
        }

        result = calculate_oc_matrix(
            styles=[self.styles[0], incomplete_style],
            capacities=self.capacities[:1],
            release_orders=[],
            overrides=[],
            year=2026,
            factory_codes=["F001"],
            seasons=["SS26"],
            packs=["SS26"],
        )

        warning = next(item for item in result["warnings"] if item["code"] == "incomplete_forecast")
        self.assertEqual(warning["count"], 1)
        self.assertEqual(warning["examples"], ["W-MISSING"])
        self.assertEqual(result["details"][0]["packs"]["SS26"]["forecast_quantity"], Decimal("100000"))

    def test_null_forecast_pack_remains_visible_and_maps_release_orders(self) -> None:
        incomplete_style = {
            **self.styles[0],
            "id": 10,
            "pack": "SS26 LATE PACK",
            "working_number": "W-LATE",
            "fc_month": None,
            "fc_quantity": None,
        }

        result = calculate_oc_matrix(
            styles=[incomplete_style],
            capacities=self.capacities[:1],
            release_orders=[
                {
                    "working_number": "W-LATE",
                    "order_quantity": Decimal("25000"),
                    "podd": date(2026, 9, 15),
                }
            ],
            overrides=[],
            year=2026,
            factory_codes=["F001"],
            seasons=["SS26"],
            packs=[],
        )

        self.assertEqual(result["packs"], ["SS26 LATE PACK"])
        self.assertEqual(result["details"][0]["existing_order_quantity"], Decimal("25000"))
        self.assertEqual(
            result["details"][0]["packs"]["SS26 LATE PACK"]["forecast_quantity"],
            Decimal("0"),
        )
        self.assertEqual(
            result["details"][0]["packs"]["SS26 LATE PACK"]["existing_quantity"],
            Decimal("25000"),
        )
        self.assertNotIn(
            "unmatched_working_number",
            {warning["code"] for warning in result["warnings"]},
        )

    def test_other_year_styles_do_not_pollute_empty_forecast_release_mapping(self) -> None:
        incomplete_style = {
            **self.styles[0],
            "id": 10,
            "pack": "SS26 LATE PACK",
            "working_number": "W-SHARED",
            "fc_month": None,
            "fc_quantity": None,
        }
        prior_year_style = {
            **self.styles[0],
            "id": 11,
            "pack": "SS26 OLD PACK",
            "working_number": "W-SHARED",
            "fc_month": "2025-09",
        }
        result = calculate_oc_matrix(
            styles=[incomplete_style, prior_year_style],
            capacities=self.capacities[:1],
            release_orders=[
                {
                    "working_number": "W-SHARED",
                    "order_quantity": Decimal("25000"),
                    "podd": date(2026, 9, 15),
                }
            ],
            overrides=[],
            year=2026,
            factory_codes=["F001"],
            seasons=["SS26"],
            packs=[],
            months=["2026-09"],
        )

        self.assertEqual(result["packs"], ["SS26 LATE PACK"])
        self.assertEqual(result["details"][0]["existing_order_quantity"], Decimal("25000"))
        self.assertEqual(
            result["details"][0]["packs"]["SS26 LATE PACK"]["existing_quantity"],
            Decimal("25000"),
        )
        self.assertNotIn(
            "ambiguous_working_number",
            {warning["code"] for warning in result["warnings"]},
        )

    def test_page_filters_do_not_change_ambiguous_release_attribution(self) -> None:
        shared_working_styles = [
            {
                **self.styles[0],
                "id": 10,
                "pack": "PACK A",
                "season": "SS26",
                "working_number": "W-SHARED",
                "factory_code": "F001",
                "factory_name": "Factory One",
                "fc_month": "2026-09",
            },
            {
                **self.styles[0],
                "id": 11,
                "pack": "PACK B",
                "season": "FW26",
                "working_number": "W-SHARED",
                "factory_code": "F002",
                "factory_name": "Factory Two",
                "fc_month": "2026-10",
            },
        ]
        release_orders = [
            {
                "working_number": "W-SHARED",
                "order_quantity": Decimal("25000"),
                "podd": date(2026, 9, 15),
            }
        ]

        unfiltered = calculate_oc_matrix(
            styles=shared_working_styles,
            capacities=self.capacities,
            release_orders=release_orders,
            overrides=[],
            year=2026,
            factory_codes=[],
        )
        filtered = calculate_oc_matrix(
            styles=shared_working_styles,
            capacities=self.capacities,
            release_orders=release_orders,
            overrides=[],
            year=2026,
            factory_codes=["F001"],
            seasons=["SS26"],
            packs=["PACK A"],
            months=["2026-09"],
        )

        for result in (unfiltered, filtered):
            warning_codes = {warning["code"] for warning in result["warnings"]}
            self.assertIn("ambiguous_working_number", warning_codes)
            self.assertTrue(
                all(row["existing_order_quantity"] == 0 for row in result["details"])
            )
        self.assertEqual(
            [(row["factory_code"], row["month"]) for row in filtered["details"]],
            [("F001", "2026-09")],
        )

    def test_month_filter_keeps_existing_orders_owned_by_another_forecast_month(self) -> None:
        october_style = {
            **self.styles[0],
            "pack": "PACK A",
            "working_number": "W-OCTOBER",
            "fc_month": "2026-10",
            "fc_quantity": Decimal("40000"),
        }

        result = calculate_oc_matrix(
            styles=[october_style],
            capacities=self.capacities[:1],
            release_orders=[
                {
                    "working_number": "W-OCTOBER",
                    "order_quantity": Decimal("25000"),
                    "podd": date(2026, 9, 15),
                }
            ],
            overrides=[],
            year=2026,
            factory_codes=["F001"],
            seasons=["SS26"],
            packs=["PACK A"],
            months=["2026-09"],
        )

        self.assertEqual(result["packs"], ["PACK A"])
        self.assertEqual(result["details"][0]["existing_order_quantity"], Decimal("25000"))
        self.assertEqual(
            result["details"][0]["packs"]["PACK A"]["existing_quantity"],
            Decimal("25000"),
        )

    def test_default_sort_is_factory_then_month(self) -> None:
        capacities = [
            *self.capacities,
            {
                **self.capacities[0],
                "capacity_month": "2026-10",
            },
            {
                **self.capacities[1],
                "capacity_month": "2026-08",
            },
        ]

        result = calculate_oc_matrix(
            styles=self.styles,
            capacities=capacities,
            release_orders=[],
            overrides=[],
            year=2026,
            factory_codes=[],
            seasons=["SS26", "FW26"],
            packs=["SS26", "FW26"],
        )

        self.assertEqual(
            [(row["factory_code"], row["month"]) for row in result["details"]],
            [
                ("F001", "2026-09"),
                ("F001", "2026-10"),
                ("F002", "2026-08"),
                ("F002", "2026-09"),
            ],
        )

    def test_reverse_factory_sort_keeps_months_ascending_within_factory(self) -> None:
        capacities = [
            *self.capacities,
            {**self.capacities[0], "capacity_month": "2026-10"},
            {**self.capacities[1], "capacity_month": "2026-08"},
        ]

        result = calculate_oc_matrix(
            styles=self.styles,
            capacities=capacities,
            release_orders=[],
            overrides=[],
            year=2026,
            factory_codes=[],
            seasons=["SS26", "FW26"],
            packs=["SS26", "FW26"],
            sort_by="factory_code",
            sort_order="desc",
        )

        self.assertEqual(
            [(row["factory_code"], row["month"]) for row in result["details"]],
            [
                ("F002", "2026-08"),
                ("F002", "2026-09"),
                ("F001", "2026-09"),
                ("F001", "2026-10"),
            ],
        )
        self.assertEqual([row["month"] for row in result["summary"]], ["2026-08", "2026-09", "2026-10"])

    def test_month_desc_sort_keeps_matrix_order_but_summary_export_groups_by_factory(self) -> None:
        capacities = [
            *self.capacities,
            {**self.capacities[0], "capacity_month": "2026-10"},
            {**self.capacities[1], "capacity_month": "2026-08"},
        ]

        result = calculate_oc_matrix(
            styles=self.styles,
            capacities=capacities,
            release_orders=[],
            overrides=[],
            year=2026,
            factory_codes=[],
            seasons=["SS26", "FW26"],
            packs=["SS26", "FW26"],
            sort_by="month",
            sort_order="desc",
        )
        detail_months = list(dict.fromkeys(row["month"] for row in result["details"]))
        summary_months = [row["month"] for row in result["summary"]]

        workbook = build_oc_result_workbook(result, "summary")
        loaded = load_workbook(BytesIO(workbook.getvalue()), data_only=True, read_only=True)
        try:
            workbook_groups = [row[:2] for row in list(loaded.active.iter_rows(values_only=True))[2:]]
        finally:
            loaded.close()

        self.assertEqual(detail_months, ["2026-10", "2026-09", "2026-08"])
        self.assertEqual(summary_months, detail_months)
        self.assertEqual(
            workbook_groups,
            [
                ("F001 - Factory One", "2026-09"),
                (None, "2026-10"),
                ("F002 - Factory Two", "2026-08"),
                (None, "2026-09"),
                ("所选工厂合计", "2026-08"),
                (None, "2026-09"),
                (None, "2026-10"),
            ],
        )

    def test_summary_numeric_sort_keeps_missing_values_last(self) -> None:
        capacities = [
            {**self.capacities[0], "capacity_month": "2026-10", "capacity_value": Decimal("100000")},
            {**self.capacities[0], "capacity_month": "2026-11", "capacity_value": Decimal("200000")},
        ]

        result = calculate_oc_matrix(
            styles=self.styles,
            capacities=capacities,
            release_orders=[],
            overrides=[],
            year=2026,
            factory_codes=[],
            seasons=["SS26", "FW26"],
            packs=["SS26", "FW26"],
            sort_by="capacity_value",
            sort_order="desc",
        )

        self.assertEqual([row["month"] for row in result["summary"]], ["2026-11", "2026-10", "2026-09"])
        self.assertIsNone(result["summary"][-1]["capacity_value"])

    def test_summary_combines_selected_factories_by_month(self) -> None:
        result = calculate_oc_matrix(
            styles=self.styles,
            capacities=self.capacities,
            release_orders=self.release_orders,
            overrides=[],
            year=2026,
            factory_codes=[],
            seasons=["SS26", "FW26"],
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
        self.assertEqual(summary["existing_order_quantity"], Decimal("80000"))
        self.assertEqual(summary["planned_total_order"], Decimal("150000"))
        self.assertEqual(summary["oc_available"], Decimal("70000"))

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
            seasons=["SS26"],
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
            seasons=["SS26"],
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
    def test_detail_export_uses_exact_headers_and_k_units(self) -> None:
        pack = "SS27 RC LIBERTY PACK"
        result = {
            "packs": [pack],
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
                        pack: {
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
            values[1],
            (
                "Factory Code",
                "Factory",
                "Month",
                "OC (K pcs)",
                "Existing Order (K pcs)",
                "Planned Total (K pcs)",
                "OC Available (K pcs)",
                f"{pack} FC Quantity (K pcs)",
                f"{pack} Existing Quantity (K pcs)",
                f"{pack} Status",
            ),
        )
        self.assertEqual(values[0][0], "Unit: K")
        self.assertEqual(
            values[2],
            ("F001", "Factory One", "2026-09", 200, 40, 60, 100, 100, 40, "N"),
        )

    def test_summary_export_groups_selected_factories_and_appends_selected_total(self) -> None:
        result = {
            "details": [
                {
                    "factory_code": "F002",
                    "factory_name": "Factory Two",
                    "month": "2026-10",
                    "capacity_value": Decimal("200000"),
                    "existing_order_quantity": Decimal("20000"),
                    "planned_total_order": Decimal("30000"),
                    "oc_available": Decimal("150000"),
                },
                {
                    "factory_code": "F001",
                    "factory_name": "Factory One",
                    "month": "2026-10",
                    "capacity_value": Decimal("100000"),
                    "existing_order_quantity": Decimal("10000"),
                    "planned_total_order": Decimal("20000"),
                    "oc_available": Decimal("70000"),
                },
                {
                    "factory_code": "F002",
                    "factory_name": "Factory Two",
                    "month": "2026-09",
                    "capacity_value": Decimal("300000"),
                    "existing_order_quantity": Decimal("30000"),
                    "planned_total_order": Decimal("40000"),
                    "oc_available": Decimal("230000"),
                },
                {
                    "factory_code": "F001",
                    "factory_name": "Factory One",
                    "month": "2026-09",
                    "capacity_value": Decimal("400000"),
                    "existing_order_quantity": Decimal("40000"),
                    "planned_total_order": Decimal("50000"),
                    "oc_available": Decimal("310000"),
                },
            ],
            "summary": [
                {
                    "month": "2026-09",
                    "capacity_value": Decimal("700000"),
                    "existing_order_quantity": Decimal("70000"),
                    "planned_total_order": Decimal("90000"),
                    "oc_available": Decimal("540000"),
                },
                {
                    "month": "2026-10",
                    "capacity_value": Decimal("300000"),
                    "existing_order_quantity": Decimal("30000"),
                    "planned_total_order": Decimal("50000"),
                    "oc_available": Decimal("220000"),
                },
            ],
        }

        workbook = build_oc_result_workbook(result, "summary")
        loaded = load_workbook(BytesIO(workbook.getvalue()), data_only=True)
        try:
            values = list(loaded.active.iter_rows(values_only=True))
            merged_ranges = {str(cell_range) for cell_range in loaded.active.merged_cells.ranges}
            first_factory_alignment = loaded.active["A3"].alignment
        finally:
            loaded.close()

        self.assertEqual(values[0][0], "Unit: K")
        self.assertEqual(
            values[1],
            (
                "Factory",
                "Month",
                "OC (K pcs)",
                "Existing Order (K pcs)",
                "Planned Total (K pcs)",
                "OC Available (K pcs)",
            ),
        )
        self.assertEqual(
            values[2:],
            [
                ("F001 - Factory One", "2026-09", 400, 40, 50, 310),
                (None, "2026-10", 100, 10, 20, 70),
                ("F002 - Factory Two", "2026-09", 300, 30, 40, 230),
                (None, "2026-10", 200, 20, 30, 150),
                ("所选工厂合计", "2026-09", 700, 70, 90, 540),
                (None, "2026-10", 300, 30, 50, 220),
            ],
        )
        self.assertEqual(merged_ranges, {"A3:A4", "A5:A6", "A7:A8"})
        self.assertEqual(first_factory_alignment.horizontal, "center")
        self.assertEqual(first_factory_alignment.vertical, "center")

    def test_summary_export_omits_total_group_for_one_factory(self) -> None:
        result = {
            "details": [
                {
                    "factory_code": "F001",
                    "factory_name": "Factory One",
                    "month": "2026-10",
                    "capacity_value": Decimal("100000"),
                    "existing_order_quantity": Decimal("10000"),
                    "planned_total_order": Decimal("20000"),
                    "oc_available": Decimal("70000"),
                },
                {
                    "factory_code": "F001",
                    "factory_name": "Factory One",
                    "month": "2026-09",
                    "capacity_value": Decimal("200000"),
                    "existing_order_quantity": Decimal("20000"),
                    "planned_total_order": Decimal("30000"),
                    "oc_available": Decimal("150000"),
                },
            ],
            "summary": [],
        }

        workbook = build_oc_result_workbook(result, "summary")
        loaded = load_workbook(BytesIO(workbook.getvalue()), data_only=True)
        try:
            values = list(loaded.active.iter_rows(values_only=True))
            merged_ranges = {str(cell_range) for cell_range in loaded.active.merged_cells.ranges}
        finally:
            loaded.close()

        self.assertEqual(
            values[2:],
            [
                ("F001 - Factory One", "2026-09", 200, 20, 30, 150),
                (None, "2026-10", 100, 10, 20, 70),
            ],
        )
        self.assertEqual(merged_ranges, {"A3:A4"})


if __name__ == "__main__":
    unittest.main()
