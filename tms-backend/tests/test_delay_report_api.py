from __future__ import annotations

import io
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import delay_report_api


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(delay_report_api.router, prefix="/api")
    return TestClient(app)


class DelayReportApiTests(unittest.TestCase):
    def setUp(self) -> None:
        delay_report_api._import_sessions.clear()

    def tearDown(self) -> None:
        delay_report_api._import_sessions.clear()

    def test_lists_records_with_repeated_filters(self) -> None:
        client = _client()
        result = {"items": [], "total": 0, "page": 1, "page_size": 50}
        with patch.object(delay_report_api, "list_delay_reports", return_value=result) as listing:
            response = client.get(
                "/api/delay-reports",
                params=[("factory_code", "1L8006"), ("factory_code", "1L8012"), ("supplier_confirmed", "Yes")],
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(listing.call_args.kwargs["factory_codes"], ["1L8006", "1L8012"])
        self.assertEqual(listing.call_args.kwargs["supplier_confirmed"], ["Yes"])

    def test_batch_returns_conflict_without_internal_details(self) -> None:
        client = _client()
        payload = {
            "creates": [],
            "updates": [
                {
                    "id": 7,
                    "expected_row_version": 2,
                    "values": {"po_number": "000123"},
                }
            ],
            "deletes": [],
        }
        with patch.object(
            delay_report_api,
            "save_delay_report_batch",
            side_effect=delay_report_api.DelayReportOptimisticLockError(7),
        ):
            response = client.post("/api/delay-reports/batch", json=payload)

        self.assertEqual(response.status_code, 409)
        self.assertIn("其他用户", response.json()["detail"])
        self.assertNotIn("DelayReportOptimisticLockError", response.text)

    def test_inspect_rejects_unsafe_or_unsupported_filename(self) -> None:
        client = _client()
        response = client.post(
            "/api/delay-reports/import/inspect",
            files={"excel_file": ("../source.xlsm", io.BytesIO(b"not-excel"), "application/octet-stream")},
        )

        self.assertEqual(response.status_code, 400)
        self.assertNotIn("source.xlsm", str(delay_report_api.IMPORT_SESSION_DIR.glob("*")))

    def test_inspect_forwards_selected_sheet_and_header_row(self) -> None:
        client = _client()
        inspection = {
            "sheets": [],
            "selected_sheet": {"name": "Data", "header_row": 2, "headers": []},
            "suggestions": [],
            "fingerprint": "a" * 64,
        }
        with patch.object(delay_report_api, "inspect_delay_report_workbook", return_value=inspection) as inspect:
            response = client.post(
                "/api/delay-reports/import/inspect",
                files={"excel_file": ("source.xlsx", io.BytesIO(b"xlsx"), "application/octet-stream")},
                data={"sheet_name": "Data", "header_row": "2"},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(inspect.call_args.kwargs, {"sheet_name": "Data", "header_row": 2})

    def test_inspect_preview_and_commit_use_an_opaque_session(self) -> None:
        client = _client()
        inspection = {
            "sheets": [{"name": "Delay", "max_row": 2, "max_column": 1}],
            "selected_sheet": {
                "name": "Delay",
                "header_row": 1,
                "max_row": 2,
                "max_column": 1,
                "headers": [{"index": 1, "label": "PO Number", "sample_value": "000123"}],
                "candidate_header_rows": [{"row": 1, "matches": 1, "nonempty": 1}],
            },
            "suggestions": [],
            "fingerprint": "b" * 64,
        }
        preview = {
            "commit_ready": True,
            "summary": {"total_rows": 1, "valid_rows": 1, "error_rows": 0, "warning_rows": 0},
            "rows": [{"row_number": 2, "values": {"po_number": "000123"}}],
            "errors": [],
            "warnings": [],
            "normalized_rows": [{"po_number": "000123"}],
        }
        with (
            patch.object(delay_report_api, "inspect_delay_report_workbook", return_value=inspection),
            patch.object(delay_report_api, "preview_delay_report_import", return_value=preview),
            patch.object(
                delay_report_api,
                "commit_delay_report_import",
                return_value={"batch_id": "batch", "created": 1, "updated": 0, "skipped": 0},
            ) as commit,
        ):
            inspected = client.post(
                "/api/delay-reports/import/inspect",
                files={
                    "excel_file": (
                        "source.xlsx",
                        io.BytesIO(b"PK\x03\x04fake-xlsx"),
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    )
                },
            )
            self.assertEqual(inspected.status_code, 200)
            token = inspected.json()["upload_token"]
            self.assertGreaterEqual(len(token), 32)
            self.assertNotIn("path", inspected.text.lower())

            previewed = client.post(
                "/api/delay-reports/import/preview",
                json={
                    "upload_token": token,
                    "sheet_name": "Delay",
                    "header_row": 1,
                    "mapping": {"po_number": 1},
                    "duplicate_mode": "append",
                    "match_fields": [],
                },
            )
            self.assertEqual(previewed.status_code, 200)
            self.assertNotIn("normalized_rows", previewed.json())

            committed = client.post(
                "/api/delay-reports/import/commit",
                json={"upload_token": token},
                headers={"X-TOS-User": "Jessica"},
            )

        self.assertEqual(committed.status_code, 200)
        self.assertEqual(committed.json()["created"], 1)
        self.assertEqual(commit.call_args.kwargs["rows"], [{"po_number": "000123"}])
        self.assertNotIn(token, delay_report_api._import_sessions)

    def test_preview_rejects_missing_session_token(self) -> None:
        client = _client()
        response = client.post(
            "/api/delay-reports/import/preview",
            json={
                "upload_token": "missing-token-that-is-long-enough",
                "sheet_name": "Delay",
                "header_row": 1,
                "mapping": {"po_number": 1},
                "duplicate_mode": "append",
                "match_fields": [],
            },
        )
        self.assertEqual(response.status_code, 404)
        self.assertIn("已失效", response.json()["detail"])

    def test_export_returns_xlsx_with_safe_filename(self) -> None:
        client = _client()
        with (
            patch.object(
                delay_report_api,
                "list_delay_reports",
                return_value={"items": [{"po_number": "000123"}], "total": 1, "page": 1, "page_size": 5000},
            ),
            patch.object(delay_report_api, "build_delay_report_workbook", return_value=b"xlsx"),
        ):
            response = client.get("/api/delay-reports/export")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, b"xlsx")
        self.assertIn("delay-report.xlsx", response.headers["content-disposition"])


if __name__ == "__main__":
    unittest.main()
