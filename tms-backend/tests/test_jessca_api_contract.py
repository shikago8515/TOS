from __future__ import annotations

import os
import sys
import unittest

from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

import main  # noqa: E402
from api import jessca_api  # noqa: E402
from modules.jessca_execution_service import JesscaExecutionResult  # noqa: E402


class JesscaApiContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.previous_upload_backup_setting = os.environ.get("TOS_EXCEL_UPLOAD_BACKUP_ENABLED")
        os.environ["TOS_EXCEL_UPLOAD_BACKUP_ENABLED"] = "false"
        main.app.openapi_schema = None
        self.client = TestClient(main.app)

    def tearDown(self) -> None:
        if self.previous_upload_backup_setting is None:
            os.environ.pop("TOS_EXCEL_UPLOAD_BACKUP_ENABLED", None)
        else:
            os.environ["TOS_EXCEL_UPLOAD_BACKUP_ENABLED"] = self.previous_upload_backup_setting
        main.app.openapi_schema = None

    def test_process_route_declares_typed_response_schema(self) -> None:
        payload = self.client.get("/openapi.json").json()

        response_schema = (
            payload["paths"]["/api/jessca/process"]["post"]["responses"]["200"]["content"]["application/json"]["schema"]
        )
        self.assertEqual(response_schema["$ref"], "#/components/schemas/JesscaProcessResponse")

        process_schema = payload["components"]["schemas"]["JesscaProcessResponse"]
        properties = process_schema["properties"]
        for key in [
            "success",
            "message",
            "logs",
            "invoice_count",
            "total_items",
            "matches",
            "diagnostics",
            "tc_count",
            "tc_total_issue_count",
            "amount_words_count",
            "amount_words_matched_count",
            "amount_words_issue_count",
            "output_file",
            "history_warnings",
            "result_download_path",
        ]:
            self.assertIn(key, properties)

    def test_process_route_keeps_legacy_multipart_fields(self) -> None:
        payload = self.client.get("/openapi.json").json()
        operation = payload["paths"]["/api/jessca/process"]["post"]
        request_schema_ref = operation["requestBody"]["content"]["multipart/form-data"]["schema"]["$ref"]
        request_schema = payload["components"]["schemas"][request_schema_ref.rsplit("/", 1)[-1]]

        self.assertEqual(set(request_schema["required"]), {"invoices", "reference_file"})
        self.assertIn("invoices", request_schema["properties"])
        self.assertIn("reference_file", request_schema["properties"])
        self.assertIn("tc_invoice_file", request_schema["properties"])
        self.assertIn("packing_file", request_schema["properties"])
        self.assertIn("output_dir", request_schema["properties"])

    def test_process_route_delegates_validated_temporary_paths(self) -> None:
        fake_service = _FakeExecutionService()
        original_service = jessca_api.jessca_execution_service
        jessca_api.jessca_execution_service = fake_service
        self.addCleanup(setattr, jessca_api, "jessca_execution_service", original_service)

        response = self.client.post(
            "/api/jessca/process",
            files=[
                (
                    "invoices",
                    ("invoice.xlsx", b"invoice", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                ),
                (
                    "reference_file",
                    ("reference.xlsx", b"reference", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                ),
                ("tc_invoice_file", ("invoice.pdf", b"pdf", "application/pdf")),
            ],
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["output_file"], "jessca-result.xlsx")
        self.assertEqual(len(fake_service.requests), 1)
        request = fake_service.requests[0]
        self.assertEqual(len(request.invoice_paths), 1)
        self.assertEqual(len(request.tc_invoice_paths), 1)
        self.assertEqual(request.output_dir, jessca_api.UPLOAD_DIR)
        for path in (*request.invoice_paths, request.reference_path, *request.tc_invoice_paths):
            self.assertEqual(os.path.commonpath([os.path.abspath(jessca_api.UPLOAD_DIR), os.path.abspath(path)]), os.path.abspath(jessca_api.UPLOAD_DIR))
        self.assertTrue(fake_service.paths_existed_when_executed)

    def test_process_route_uses_packing_file_as_tc_invoice_fallback(self) -> None:
        fake_service = _FakeExecutionService()
        original_service = jessca_api.jessca_execution_service
        jessca_api.jessca_execution_service = fake_service
        self.addCleanup(setattr, jessca_api, "jessca_execution_service", original_service)

        response = self.client.post(
            "/api/jessca/process",
            files=[
                (
                    "invoices",
                    ("invoice.xlsx", b"invoice", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                ),
                (
                    "reference_file",
                    ("reference.xlsx", b"reference", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                ),
                ("packing_file", ("packing.pdf", b"pdf", "application/pdf")),
            ],
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(fake_service.requests), 1)
        request = fake_service.requests[0]
        self.assertEqual(len(request.tc_invoice_paths), 1)
        self.assertTrue(request.tc_invoice_paths[0].endswith("tc_invoice_packing.pdf"))


class _FakeExecutionService:
    def __init__(self) -> None:
        self.requests = []
        self.paths_existed_when_executed = False

    def execute(self, request):
        self.requests.append(request)
        self.paths_existed_when_executed = all(
            os.path.exists(path)
            for path in (*request.invoice_paths, request.reference_path, *request.tc_invoice_paths)
        )
        return JesscaExecutionResult(
            success=True,
            output_filename="jessca-result.xlsx",
            response_payload={
                "success": True,
                "message": "处理完成",
                "logs": [],
                "output_file": "jessca-result.xlsx",
            },
        )


if __name__ == "__main__":
    unittest.main()
