from __future__ import annotations

import io
import unittest
from decimal import Decimal
from unittest.mock import patch

import openpyxl
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import oc_master_data_api


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(oc_master_data_api.router, prefix="/api")
    return TestClient(app)


def _all_style_row() -> dict[str, object]:
    return {
        "id": 1,
        "pack": "SS26",
        "season": "Spring",
        "working_number": "W-001",
        "factory_code": "F001",
        "factory_name": "Factory One",
        "merch": "Amy",
        "fc_month": "2026-09",
        "fc_quantity": Decimal("125000"),
        "source_system": "manual",
        "created_by": "tester",
        "updated_by": "tester",
        "created_at": "2026-08-06T10:00:00",
        "updated_at": "2026-08-06T10:00:00",
    }


class OcMasterDataApiTests(unittest.TestCase):
    def test_lists_all_styles_with_filters_and_pagination(self) -> None:
        client = _client()
        store_result = {"items": [_all_style_row()], "total": 1, "page": 2, "page_size": 20}

        with patch.object(oc_master_data_api, "list_all_styles", return_value=store_result):
            response = client.get(
                "/api/oc-master-data/all-styles",
                params={"page": 2, "page_size": 20, "pack": "SS26", "factory_code": "F001"},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["items"][0]["working_number"], "W-001")
        self.assertEqual(payload["items"][0]["fc_quantity"], "125000")
        self.assertEqual(payload["total"], 1)

    def test_summarizes_all_styles_by_visible_dimensions(self) -> None:
        client = _client()
        store_result = {
            "items": [{**_all_style_row(), "fc_month": None, "fc_quantity": "205000", "source_count": 2}],
            "total": 1,
            "page": 1,
            "page_size": 50,
            "group_by": ["pack", "factory_code", "factory_name"],
        }

        with patch.object(oc_master_data_api, "list_all_styles_summary", return_value=store_result) as summary:
            response = client.get(
                "/api/oc-master-data/all-styles/summary",
                params=[
                    ("group_by", "pack"),
                    ("group_by", "factory_code"),
                    ("group_by", "factory_name"),
                    ("factory_code", "1L8006"),
                ],
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["items"][0]["fc_quantity"], "205000")
        self.assertEqual(response.json()["items"][0]["source_count"], 2)
        self.assertEqual(
            summary.call_args.kwargs["group_by"],
            ["pack", "factory_code", "factory_name"],
        )

    def test_batch_saves_user_managed_factory_directory(self) -> None:
        client = _client()
        store_result = {
            "items": [
                {"factory_code": "1L8006", "factory_name": "DDSLT"},
                {"factory_code": "4LP009", "factory_name": "NEW FACTORY"},
            ],
            "saved_count": 2,
        }

        with patch.object(
            oc_master_data_api,
            "save_factory_directory_batch",
            return_value=store_result,
        ) as save:
            response = client.post(
                "/api/oc-master-data/factories/batch",
                headers={"X-TOS-User": "Sophia"},
                json={"items": store_result["items"]},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["saved_count"], 2)
        self.assertEqual(save.call_args.args[1], "Sophia")
        self.assertEqual(save.call_args.args[0][1]["factory_code"], "4LP009")

    def test_deletes_an_unused_factory_directory_record(self) -> None:
        client = _client()
        store_result = {
            "factory_code": "4LP009",
            "deleted": True,
            "all_styles_count": 0,
            "capacity_count": 0,
        }

        with patch.object(oc_master_data_api, "delete_factory_directory", return_value=store_result):
            response = client.delete("/api/oc-master-data/factories/4LP009")

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["deleted"])

    def test_rejects_deleting_a_referenced_factory(self) -> None:
        client = _client()
        store_result = {
            "factory_code": "1L8006",
            "deleted": False,
            "all_styles_count": 3,
            "capacity_count": 1,
        }

        with patch.object(oc_master_data_api, "delete_factory_directory", return_value=store_result):
            response = client.delete("/api/oc-master-data/factories/1L8006")

        self.assertEqual(response.status_code, 409)
        self.assertIn("All Styles 3 条", response.json()["detail"])
        self.assertIn("Factory OC 1 条", response.json()["detail"])

    def test_creates_all_style_and_uses_actor_header(self) -> None:
        client = _client()
        payload = {
            "pack": "SS26",
            "season": "Spring",
            "working_number": "W-001",
            "factory_code": "F001",
            "factory_name": "Factory One",
            "merch": "Amy",
            "fc_month": "2026-09",
            "fc_quantity": 125000,
        }

        with patch.object(oc_master_data_api, "create_all_style", return_value=_all_style_row()) as save:
            response = client.post(
                "/api/oc-master-data/all-styles",
                json=payload,
                headers={"X-TOS-User": "Sophia"},
            )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["factory_code"], "F001")
        self.assertEqual(save.call_args.args[1], "Sophia")

    def test_server_mode_ignores_spoofed_actor_and_uses_trusted_identity(self) -> None:
        client = _client()
        payload = {
            "pack": "SS26",
            "season": "Spring",
            "working_number": "W-001",
            "factory_code": "F001",
            "factory_name": "Factory One",
            "merch": "Amy",
            "fc_month": "2026-09",
            "fc_quantity": 125000,
        }
        headers = {
            "X-TOS-Proxy-Secret": "test-proxy-secret",
            "X-TOS-User-Id": "11111111-1111-1111-1111-111111111111",
            "X-TOS-Tenant-Id": "22222222-2222-2222-2222-222222222222",
            "X-TOS-Username": "trusted.user@example.com",
            "X-TOS-Roles": "TOS_BUSINESS",
            "X-TOS-Permissions": "tos.portal.use,cloud.drive.open",
            "X-TOS-User": "spoofed-user",
        }

        with (
            patch.dict(
                "os.environ",
                {
                    "TOS_FASTAPI_IDENTITY_MODE": "server",
                    "TOS_FASTAPI_PROXY_SECRET": "test-proxy-secret",
                },
                clear=False,
            ),
            patch.object(oc_master_data_api, "create_all_style", return_value=_all_style_row()) as save,
        ):
            response = client.post(
                "/api/oc-master-data/all-styles",
                json=payload,
                headers=headers,
            )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(save.call_args.args[1], "trusted.user@example.com")

    def test_all_styles_allows_optional_month_and_quantity(self) -> None:
        client = _client()
        payload = {
            "pack": "SS27 RC ANIMAL PACK-WOMEN",
            "season": "SS27",
            "working_number": "RC27010W007",
            "factory_code": "1L8012",
            "factory_name": "VENT",
            "merch": "Maggie",
            "fc_month": None,
            "fc_quantity": None,
        }
        saved = {**_all_style_row(), **payload}

        with patch.object(oc_master_data_api, "create_all_style", return_value=saved) as save:
            response = client.post("/api/oc-master-data/all-styles", json=payload)

        self.assertEqual(response.status_code, 201)
        self.assertIsNone(save.call_args.args[0]["fc_month"])
        self.assertIsNone(save.call_args.args[0]["fc_quantity"])

    def test_batch_saves_all_styles_in_one_store_call(self) -> None:
        client = _client()
        payload = {
            "upserts": [
                {
                    "id": 7,
                    "pack": "SS27 RC ANIMAL PACK-WOMEN",
                    "season": "SS27",
                    "working_number": "RC27010W007",
                    "factory_code": "1L8012",
                    "factory_name": "VENT",
                    "merch": "Maggie",
                    "fc_month": None,
                    "fc_quantity": None,
                }
            ],
            "delete_ids": [8, 9],
        }

        with patch.object(
            oc_master_data_api,
            "save_all_styles_batch",
            return_value={"saved_count": 1, "deleted_count": 2},
        ) as save:
            response = client.post("/api/oc-master-data/all-styles/batch", json=payload)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"saved_count": 1, "deleted_count": 2})
        self.assertEqual(save.call_args.kwargs["delete_ids"], [8, 9])

    def test_rejects_negative_capacity_before_store_write(self) -> None:
        client = _client()

        response = client.post(
            "/api/oc-master-data/factory-capacities",
            json={
                "factory_code": "F001",
                "factory_name": "Factory One",
                "capacity_month": "2026-09",
                "capacity_value": -1,
            },
        )

        self.assertEqual(response.status_code, 422)

    def test_rejects_non_xlsx_import(self) -> None:
        client = _client()

        response = client.post(
            "/api/oc-master-data/all-styles/import",
            files={"file": ("styles.csv", b"Pack,Working Number", "text/csv")},
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn(".xlsx", response.json()["detail"])

    def test_all_styles_template_contains_expected_headers(self) -> None:
        client = _client()

        response = client.get("/api/oc-master-data/all-styles/template")

        self.assertEqual(response.status_code, 200)
        workbook = openpyxl.load_workbook(io.BytesIO(response.content), read_only=True)
        try:
            headers = [cell.value for cell in workbook.active[1]]
        finally:
            workbook.close()
        self.assertEqual(
            headers,
            [
                "Pack",
                "Season",
                "Working Number",
                "Factory Code",
                "Factory",
                "Merch",
                "FC Month",
                "FC Quantity (Pieces)",
            ],
        )

    def test_factory_capacity_export_contains_store_rows(self) -> None:
        client = _client()
        rows = [
            {
                "id": 1,
                "factory_code": "F001",
                "factory_name": "Factory One",
                "capacity_month": "2026-09",
                "capacity_value": Decimal("230000"),
            }
        ]
        store_result = {"items": rows, "total": 1, "page": 1, "page_size": 100000}

        with patch.object(oc_master_data_api, "list_factory_capacities", return_value=store_result):
            response = client.get("/api/oc-master-data/factory-capacities/export")

        self.assertEqual(response.status_code, 200)
        workbook = openpyxl.load_workbook(io.BytesIO(response.content), data_only=True, read_only=True)
        try:
            values = list(workbook.active.iter_rows(values_only=True))
        finally:
            workbook.close()
        self.assertEqual(values[0], ("Factory Code", "Factory", "Month", "OC (Pieces)"))
        self.assertEqual(values[1], ("F001", "Factory One", "2026-09", 230000))


if __name__ == "__main__":
    unittest.main()
