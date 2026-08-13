from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

import main  # noqa: E402
from api import jessca_api  # noqa: E402
from modules.jessca_execution_service import (  # noqa: E402
    JesscaExecutionResult,
    JesscaExecutionService,
)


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

    def test_custom_output_dir_still_delivers_legacy_download_file(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output_dir = Path(temp_dir)
            archive_calls: list[dict[str, object]] = []
            service = JesscaExecutionService(
                module=_EndpointJesscaModule(),
                upload_dir=jessca_api.UPLOAD_DIR,
                archive_output_history=lambda **kwargs: archive_calls.append(kwargs) or {},
            )
            output_path = Path(jessca_api.UPLOAD_DIR) / "endpoint-custom-output.xlsx"
            output_path.unlink(missing_ok=True)
            original_service = jessca_api.jessca_execution_service
            jessca_api.jessca_execution_service = service
            self.addCleanup(setattr, jessca_api, "jessca_execution_service", original_service)
            self.addCleanup(output_path.unlink, missing_ok=True)

            response = self.client.post(
                "/api/jessca/process",
                data={"output_dir": str(output_dir)},
                files=[
                    (
                        "invoices",
                        ("invoice.xlsx", b"invoice", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                    ),
                    (
                        "reference_file",
                        ("reference.xlsx", b"reference", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                    ),
                ],
            )

            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["output_file"], output_path.name)
            self.assertTrue(output_path.is_file())
            self.assertEqual(self.client.get(f"/api/jessca/download/{output_path.name}").status_code, 200)
            self.assertEqual(archive_calls[0]["upload_dir"], jessca_api.UPLOAD_DIR)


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


class _EndpointJesscaModule:
    def process_invoices(self, _invoice_paths, _reference_path, output_dir, **_kwargs):
        output_path = Path(output_dir) / "endpoint-custom-output.xlsx"
        output_path.write_bytes(b"synthetic workbook")
        return {
            "success": True,
            "message": f"处理完成：{output_path}",
            "logs": [f"输出：{output_path}"],
            "invoice_count": 1,
            "total_items": 1,
            "matches": {},
            "output_path": str(output_path),
        }


if __name__ == "__main__":
    unittest.main()
