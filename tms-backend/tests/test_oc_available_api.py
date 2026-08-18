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
                "season": "SS26",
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

        with patch.object(
            oc_available_api,
            "list_oc_filter_options",
            return_value=store_options,
        ) as mocked_options:
            response = client.get(
                "/api/oc-available/filters",
                params={"year": "2026"},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["packs"], ["ANIMAL PACK", "LIBERTY PACK"])
        self.assertEqual(response.json()["default_packs"], ["ANIMAL PACK", "LIBERTY PACK"])
        self.assertEqual(response.json()["seasons"], ["SS26", "FW26", "SS27"])
        self.assertEqual(response.json()["factories"][0]["factory_code"], "F001")
        mocked_options.assert_called_once_with(2026, ["SS26", "FW26", "SS27"])

    def test_matrix_and_export_share_repeated_filters_and_sorting(self) -> None:
        client = _client()
        matrix_result = {
            "year": 2026,
            "packs": [],
            "details": [],
            "summary": [],
            "warnings": [],
        }
        params = [
            ("year", "2026"),
            ("factory_codes", "F001"),
            ("factory_codes", "F002"),
            ("seasons", "SS27"),
            ("seasons", "FW27"),
            ("packs", "PACK ONE"),
            ("packs", "PACK TWO"),
            ("months", "2026-09"),
            ("months", "2026-10"),
            ("sort_by", "oc_available"),
            ("sort_order", "desc"),
        ]

        with patch.object(
            oc_available_api,
            "_matrix",
            return_value=matrix_result,
        ) as mocked_matrix:
            matrix_response = client.get("/api/oc-available/matrix", params=params)
            export_response = client.get(
                "/api/oc-available/export",
                params=[*params, ("view", "detail")],
            )

        self.assertEqual(matrix_response.status_code, 200)
        self.assertEqual(export_response.status_code, 200)
        self.assertEqual(mocked_matrix.call_count, 2)
        matrix_query = mocked_matrix.call_args_list[0].args[0]
        export_query = mocked_matrix.call_args_list[1].args[0]
        self.assertEqual(matrix_query, export_query)
        self.assertEqual(matrix_query.factory_codes, ["F001", "F002"])
        self.assertEqual(matrix_query.seasons, ["SS27", "FW27"])
        self.assertEqual(matrix_query.packs, ["PACK ONE", "PACK TWO"])
        self.assertEqual(matrix_query.months, ["2026-09", "2026-10"])
        self.assertEqual(matrix_query.sort_by, "oc_available")
        self.assertEqual(matrix_query.sort_order, "desc")

    def test_matrix_rejects_invalid_sort_fields_and_order(self) -> None:
        client = _client()

        invalid_field = client.get(
            "/api/oc-available/matrix",
            params={"year": 2026, "sort_by": "DROP TABLE"},
        )
        invalid_order = client.get(
            "/api/oc-available/matrix",
            params={"year": 2026, "sort_order": "sideways"},
        )

        self.assertEqual(invalid_field.status_code, 422)
        self.assertEqual(invalid_order.status_code, 422)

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
        self.assertEqual(row["planned_total_order"], "60000")
        self.assertEqual(row["oc_available"], "100000")
        self.assertEqual(row["packs"]["SS26"]["status"], "N")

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

    def test_status_override_batch_accepts_y_n_and_null(self) -> None:
        client = _client()
        store_result = {"updated": 2, "deleted": 1, "revision": 9}

        with patch.object(
            oc_available_api,
            "save_status_overrides_batch",
            return_value=store_result,
        ) as mocked_save:
            response = client.put(
                "/api/oc-available/status-overrides/batch",
                headers={"X-TOS-User": "Sophia"},
                json={
                    "cells": [
                        {
                            "factory_code": "F001",
                            "order_month": "2026-09",
                            "pack": "PACK ONE",
                            "status": "Y",
                        },
                        {
                            "factory_code": "F002",
                            "order_month": "2026-10",
                            "pack": "PACK TWO",
                            "status": "N",
                        },
                        {
                            "factory_code": "F003",
                            "order_month": "2026-11",
                            "pack": "PACK THREE",
                            "status": None,
                        },
                    ]
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), store_result)
        saved_cells, actor = mocked_save.call_args.args
        self.assertEqual([cell["status"] for cell in saved_cells], ["Y", "N", None])
        self.assertEqual(actor, "Sophia")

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

    def test_status_override_batch_rejects_duplicate_normalized_keys_before_store(self) -> None:
        client = _client()

        with patch.object(
            oc_available_api,
            "save_status_overrides_batch",
        ) as mocked_save:
            response = client.put(
                "/api/oc-available/status-overrides/batch",
                json={
                    "cells": [
                        {
                            "factory_code": "F001",
                            "order_month": "2026-09",
                            "pack": "PACK ONE",
                            "status": "Y",
                        },
                        {
                            "factory_code": " f001 ",
                            "order_month": "2026-09",
                            "pack": " pack one ",
                            "status": None,
                        },
                    ]
                },
            )

        self.assertEqual(response.status_code, 422)
        mocked_save.assert_not_called()

    def test_single_status_override_delegates_to_batch_and_keeps_response(self) -> None:
        client = _client()

        with patch.object(
            oc_available_api,
            "save_status_overrides_batch",
            return_value={"updated": 1, "deleted": 0, "revision": 10},
        ) as mocked_save:
            response = client.put(
                "/api/oc-available/status-overrides",
                headers={"X-TOS-User": "Sophia"},
                json={
                    "factory_code": "f001",
                    "order_month": "2026-09",
                    "pack": "pack one",
                    "status": "Y",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "factory_code": "F001",
                "order_month": "2026-09",
                "pack": "PACK ONE",
                "status": "Y",
                "updated_by": "Sophia",
            },
        )
        mocked_save.assert_called_once()

    def test_revision_returns_revision_and_timestamp(self) -> None:
        client = _client()

        with patch.object(
            oc_available_api,
            "get_oc_revision",
            return_value={"revision": 11, "updated_at": "2026-08-10T10:00:00"},
        ):
            response = client.get("/api/oc-available/revision")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {"revision": 11, "timestamp": "2026-08-10T10:00:00"},
        )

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
            ("Unit: K", None, None, None, None, None),
        )
        self.assertEqual(
            values[1],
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
            values[2],
            ("2026-09", "F001 - Factory One", 200, 40, 60, 100),
        )


if __name__ == "__main__":
    unittest.main()
