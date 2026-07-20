from __future__ import annotations

import os
import sys
import unittest

from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

import main  # noqa: E402


class JasonResultSetExcelApiContractTests(unittest.TestCase):
    def setUp(self) -> None:
        main.app.openapi_schema = None
        self.client = TestClient(main.app)

    def tearDown(self) -> None:
        main.app.openapi_schema = None

    def test_process_route_declares_typed_response_schema(self) -> None:
        payload = self.client.get("/openapi.json").json()

        response_schema = payload["paths"]["/api/jason/result-set-excel/process"]["post"][
            "responses"
        ]["200"]["content"]["application/json"]["schema"]
        self.assertEqual(
            response_schema["$ref"],
            "#/components/schemas/JasonResultSetExcelProcessResponse",
        )

        process_schema = payload["components"]["schemas"]["JasonResultSetExcelProcessResponse"]
        properties = process_schema["properties"]
        for key in [
            "success",
            "message",
            "output_file",
            "target_month",
            "date_filter_mode",
            "date_from",
            "date_to",
            "date_filter_label",
            "order_type_filter",
            "order_type_label",
            "written_row_count",
            "not_shipped_row_count",
            "partial_row_count",
            "unknown_lookup_count",
            "warnings",
            "request_id",
            "history_id",
            "result_file_id",
            "result_download_path",
            "result_download_backend_target",
            "result_file",
            "history_warnings",
            "requestId",
            "historyId",
            "resultFileId",
            "resultDownloadPath",
            "resultDownloadBackendTarget",
            "resultFile",
            "historyWarnings",
        ]:
            self.assertIn(key, properties)

    def test_result_file_schema_keeps_existing_download_fields(self) -> None:
        payload = self.client.get("/openapi.json").json()

        result_file_properties = payload["components"]["schemas"][
            "JasonResultSetExcelResultFile"
        ]["properties"]
        for key in ["id", "filename", "contentType", "fileSize", "sha256", "downloadPath"]:
            self.assertIn(key, result_file_properties)

    def test_bad_upload_filename_keeps_http_exception_shape(self) -> None:
        response = self.client.post(
            "/api/jason/result-set-excel/process",
            files={
                "result_set_file": (
                    "../source.xlsx",
                    b"fake",
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
            data={"target_month": "2026-07"},
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(set(response.json().keys()), {"detail"})


if __name__ == "__main__":
    unittest.main()
