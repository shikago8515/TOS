from __future__ import annotations

import io
import unittest
from datetime import date
from decimal import Decimal
from unittest.mock import patch

import openpyxl
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import oc_available_api


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(oc_available_api.router, prefix="/api")
    return TestClient(app)


def _calculation_inputs() -> dict[str, list[dict[str, object]]]:
    return {
        "styles": [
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
            }
        ],
        "capacities": [
            {
                "id": 1,
                "factory_code": "F001",
                "factory_name": "Factory One",
                "capacity_month": "2026-09",
                "capacity_value": Decimal("200000"),
            }
        ],
        "release_orders": [
            {
                "working_number": "W-001",
                "order_quantity": Decimal("40000"),
                "podd": date(2026, 9, 15),
            }
        ],
        "overrides": [],
    }


def _release_workbook_bytes() -> bytes:
    output = io.BytesIO()
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.append(["Working Number", "Order Quantity", "PODD"])
    sheet.append(["W-001", 40000, date(2026, 9, 15)])
    workbook.save(output)
    workbook.close()
    return output.getvalue()


class OcAvailableApiTests(unittest.TestCase):
    def test_filters_map_season_windows_to_real_pack_names(self) -> None:
        client = _client()
        store_options = {
            "factories": [{"factory_code": "F001", "factory_name": "Factory One"}],
            "packs": ["ANIMAL PACK", "LIBERTY PACK", "FUTURE PACK"],
            "pack_options": [
                {"pack": "ANIMAL PACK", "season": "2026SS"},
                {"pack": "LIBERTY PACK", "season": "2026AW"},
                {"pack": "FUTURE PACK", "season": "2028AW"},
            ],
        }

        with patch.object(oc_available_api, "list_oc_filter_options", return_value=store_options):
            response = client.get("/api/oc-available/filters", params={"year": 2026})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["packs"], ["ANIMAL PACK", "LIBERTY PACK"])
        self.assertEqual(response.json()["default_packs"], ["ANIMAL PACK", "LIBERTY PACK"])
        self.assertEqual(response.json()["seasons"], ["SS26", "FW26", "SS27"])
        self.assertEqual(response.json()["factories"][0]["factory_code"], "F001")

    def test_matrix_uses_real_partial_order_calculation(self) -> None:
        client = _client()

        with patch.object(
            oc_available_api,
            "load_oc_calculation_inputs",
            return_value=_calculation_inputs(),
        ):
            response = client.get(
                "/api/oc-available/matrix",
                params=[("year", "2026"), ("factory_codes", "F001"), ("packs", "SS26")],
            )

        self.assertEqual(response.status_code, 200)
        row = response.json()["details"][0]
        self.assertEqual(row["existing_order_quantity"], "40000")
        self.assertEqual(row["planned_total_order"], "0")
        self.assertEqual(row["oc_available"], "160000")
        self.assertEqual(row["packs"]["SS26"]["status"], "Y")

    def test_release_upload_parses_workbook_and_replaces_snapshot(self) -> None:
        client = _client()
        store_result = {"batch_id": "batch-1", "imported_count": 1, "duplicate": False}

        with patch.object(oc_available_api, "find_import_batch", return_value=None), patch.object(
            oc_available_api,
            "replace_release_orders",
            return_value=store_result,
        ):
            response = client.post(
                "/api/oc-available/release-orders/import",
                files={
                    "file": (
                        "release.xlsx",
                        _release_workbook_bytes(),
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    )
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), store_result)

    def test_status_override_rejects_values_other_than_y_or_n(self) -> None:
        client = _client()

        response = client.put(
            "/api/oc-available/status-overrides",
            json={
                "factory_code": "F001",
                "order_month": "2026-09",
                "pack": "SS26",
                "status": "PARTIAL",
            },
        )

        self.assertEqual(response.status_code, 422)

    def test_batch_status_override_updates_a_pack_in_one_request(self) -> None:
        client = _client()
        expected = {"updated_count": 2, "updated_by": "tester"}

        with patch.object(
            oc_available_api,
            "upsert_status_overrides_batch",
            return_value=expected,
        ) as save_batch:
            response = client.put(
                "/api/oc-available/status-overrides/batch",
                headers={"x-tos-user": "tester"},
                json={
                    "items": [
                        {
                            "factory_code": "F001",
                            "order_month": "2026-09",
                            "pack": "ANIMAL PACK",
                            "status": "Y",
                        },
                        {
                            "factory_code": "F002",
                            "order_month": "2026-09",
                            "pack": "ANIMAL PACK",
                            "status": "Y",
                        },
                    ]
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), expected)
        saved_items, actor = save_batch.call_args.args
        self.assertEqual(actor, "tester")
        self.assertEqual(len(saved_items), 2)
        self.assertTrue(all(item["status"] == "Y" for item in saved_items))

    def test_matrix_accepts_multiple_month_filters(self) -> None:
        client = _client()
        matrix_result = {
            "year": 2026,
            "packs": [],
            "details": [],
            "summary": [],
            "warnings": [],
        }

        with patch.object(oc_available_api, "_matrix", return_value=matrix_result) as matrix:
            response = client.get(
                "/api/oc-available/matrix",
                params=[
                    ("year", "2026"),
                    ("months", "2026-09"),
                    ("months", "2026-10"),
                ],
            )

        self.assertEqual(response.status_code, 200)
        matrix.assert_called_once_with(2026, [], [], ["2026-09", "2026-10"])

    def test_summary_export_contains_calculated_values(self) -> None:
        client = _client()

        with patch.object(
            oc_available_api,
            "load_oc_calculation_inputs",
            return_value=_calculation_inputs(),
        ):
            response = client.get(
                "/api/oc-available/export",
                params=[("year", "2026"), ("packs", "SS26"), ("view", "summary")],
            )

        self.assertEqual(response.status_code, 200)
        workbook = openpyxl.load_workbook(io.BytesIO(response.content), data_only=True, read_only=True)
        try:
            values = list(workbook.active.iter_rows(values_only=True))
        finally:
            workbook.close()
        self.assertEqual(
            values[0],
            (
                "Month",
                "Factories",
                "OC (K pcs)",
                "Existing Order (K pcs)",
                "Planned Total (K pcs)",
                "OC Available (K pcs)",
            ),
        )
        self.assertEqual(
            values[1],
            ("2026-09", "F001 · Factory One", 200, 40, 0, 160),
        )


if __name__ == "__main__":
    unittest.main()
