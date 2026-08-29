from __future__ import annotations

import os
import sys
import unittest
from io import BytesIO
from unittest.mock import patch

from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

import main  # noqa: E402
from api import sophia_tina_api  # noqa: E402
from utils.public_error_utils import PROCESSING_ERROR_MESSAGE  # noqa: E402


EXCEL_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class SophiaTinaApiContractTests(unittest.TestCase):
    def setUp(self) -> None:
        main.app.openapi_schema = None
        self.client = TestClient(main.app)

    def tearDown(self) -> None:
        main.app.openapi_schema = None

    def test_process_route_declares_typed_response_schema(self) -> None:
        payload = self.client.get("/openapi.json").json()

        response_schema = payload["paths"]["/api/sophia-tina/process"]["post"]["responses"]["200"][
            "content"
        ]["application/json"]["schema"]
        self.assertEqual(response_schema["$ref"], "#/components/schemas/SophiaTinaProcessResponse")

        process_schema = payload["components"]["schemas"]["SophiaTinaProcessResponse"]
        properties = process_schema["properties"]
        for key in [
            "success",
            "message",
            "logs",
            "working_count",
            "result_count",
            "diagnostics_count",
            "output_file",
            "history_warnings",
            "result_download_path",
            "result_download_backend_target",
            "result_file",
        ]:
            self.assertIn(key, properties)

    def test_result_file_schema_keeps_existing_download_fields(self) -> None:
        payload = self.client.get("/openapi.json").json()

        result_file_properties = payload["components"]["schemas"]["SophiaTinaResultFile"]["properties"]
        for key in ["id", "filename", "contentType", "fileSize", "sha256", "downloadPath"]:
            self.assertIn(key, result_file_properties)

    def test_process_unknown_failure_is_sanitized(self) -> None:
        failure_result = {
            "success": False,
            "message": "Sophia Tina failed",
            "logs": ["bad input"],
        }

        with patch.object(sophia_tina_api.st_module, "process_reports", return_value=failure_result):
            response = self.client.post(
                "/api/sophia-tina/process",
                files=[
                    (
                        "tms_files",
                        (
                            "tms.xlsx",
                            BytesIO(b"placeholder tms workbook"),
                            EXCEL_CONTENT_TYPE,
                        ),
                    ),
                    (
                        "tms_price_files",
                        (
                            "tms-price.xlsx",
                            BytesIO(b"placeholder tms price workbook"),
                            EXCEL_CONTENT_TYPE,
                        ),
                    ),
                    (
                        "price_files",
                        (
                            "price.xlsx",
                            BytesIO(b"placeholder price workbook"),
                            EXCEL_CONTENT_TYPE,
                        ),
                    ),
                ],
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "success": False,
                "message": PROCESSING_ERROR_MESSAGE,
                "logs": [PROCESSING_ERROR_MESSAGE],
            },
        )


if __name__ == "__main__":
    unittest.main()
