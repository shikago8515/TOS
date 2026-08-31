import asyncio
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import Mock, patch

import openpyxl
from fastapi import HTTPException
from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from api import excel_template_mapper_api  # noqa: E402
from main import app  # noqa: E402
from modules.excel_smart_dispatch import (  # noqa: E402
    BusinessProcessingError,
    ExcelSmartDispatchService,
    PublicBusinessProcessingError,
)
from modules.excel_smart_dispatch.archive_outbox import ExcelSmartArchiveOutbox  # noqa: E402


class ApiFakeJaneAdapter:
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        output_path = output_dir / "smart-jane-result.xlsx"
        output_path.write_bytes(b"smart-result")
        return {
            "success": True,
            "message": "Jane OUTBOUND 核对完成",
            "output_path": str(output_path),
            "summary": [{"label": "核对行", "value": "2"}],
            "warnings": [],
            "logs": [],
        }


class ApiFailingDispatchService:
    def dispatch(self, **kwargs: Any) -> dict[str, Any]:
        raise BusinessProcessingError(r"D:\private\customers\secret.xlsx")


class ApiPublicFailingDispatchService:
    def __init__(self, message: str) -> None:
        self.message = message

    def dispatch(self, **kwargs: Any) -> dict[str, Any]:
        raise PublicBusinessProcessingError(self.message)


class ApiSuccessfulDispatchService:
    def __init__(
        self,
        output_path: Path,
        *,
        archive_status: str = "queued",
        archive_message: str = "结果已生成，历史归档正在后台处理",
        history_warnings: list[str] | None = None,
    ) -> None:
        self.output_path = output_path
        self.archive_status = archive_status
        self.archive_message = archive_message
        self.history_warnings = history_warnings or []

    def dispatch(self, **kwargs: Any) -> dict[str, Any]:
        return {
            "success": True,
            "message": "处理完成",
            "module_id": "jane-outbound-compare",
            "module_name": "Jane Outbound Compare",
            "request_id": "1" * 32,
            "output_file": self.output_path.name,
            "output_path": str(self.output_path),
            "summary": [],
            "warnings": [],
            "logs": [],
            "duration_ms": 10,
            "timings_ms": {
                "backup": 1,
                "source_spool": 1,
                "dispatch": 8,
                "archive": 1,
                "result_spool": 1,
            },
            "archive_job_id": "1" * 32 if self.archive_status == "queued" else None,
            "archive_status": self.archive_status,
            "archive_message": self.archive_message,
            "history_warnings": self.history_warnings,
        }


class ExcelTemplateMapperApiTests(unittest.TestCase):
    def test_smart_dispatch_returns_service_archive_state_without_sync_archive(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "result.xlsx"
            output_path.write_bytes(b"result")
            original_service = excel_template_mapper_api.excel_smart_dispatch_service
            excel_template_mapper_api.excel_smart_dispatch_service = ApiSuccessfulDispatchService(output_path)
            try:
                with patch.object(
                    excel_template_mapper_api,
                    "archive_process_output_history",
                ) as synchronous_archive:
                    response = TestClient(app).post(
                        "/api/excel-template-mapper/dispatch",
                        json={
                            "detection_id": "0" * 32,
                            "module_id": "jane-outbound-compare",
                            "role_assignments": [],
                            "parameters": {},
                        },
                    )
            finally:
                excel_template_mapper_api.excel_smart_dispatch_service = original_service

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["output_file"], "result.xlsx")
        self.assertEqual(payload["archive_job_id"], "1" * 32)
        self.assertEqual(payload["archive_status"], "queued")
        self.assertIn("result_spool", payload["timings_ms"])
        synchronous_archive.assert_not_called()

    def test_smart_dispatch_keeps_current_result_when_result_spool_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "result.xlsx"
            output_path.write_bytes(b"result")
            original_service = excel_template_mapper_api.excel_smart_dispatch_service
            warning = "历史结果未进入后台归档队列"
            excel_template_mapper_api.excel_smart_dispatch_service = ApiSuccessfulDispatchService(
                output_path,
                archive_status="failed",
                archive_message=warning,
                history_warnings=[warning],
            )
            try:
                response = TestClient(app).post(
                    "/api/excel-template-mapper/dispatch",
                    json={
                        "detection_id": "0" * 32,
                        "module_id": "jane-outbound-compare",
                        "role_assignments": [],
                        "parameters": {},
                    },
                )
            finally:
                excel_template_mapper_api.excel_smart_dispatch_service = original_service

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["archive_status"], "failed")
        self.assertTrue(response.json()["history_warnings"])

    def test_smart_dispatch_hides_business_exception_details(self) -> None:
        original_service = excel_template_mapper_api.excel_smart_dispatch_service
        excel_template_mapper_api.excel_smart_dispatch_service = ApiFailingDispatchService()
        try:
            response = TestClient(app).post(
                "/api/excel-template-mapper/dispatch",
                json={
                    "detection_id": "0" * 32,
                    "module_id": "jane-outbound-compare",
                    "role_assignments": [],
                    "parameters": {},
                },
            )
        finally:
            excel_template_mapper_api.excel_smart_dispatch_service = original_service

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json()["detail"], "处理失败，请查看诊断日志或稍后重试")
        self.assertNotIn("secret.xlsx", response.text)

    def test_smart_dispatch_returns_safe_public_business_diagnostic(self) -> None:
        message = (
            r"BULK Sales 文件 D:\private\customers\bad bulk.xlsx 的 BULK DATA Sheet "
            "缺少字段：SALES INVOICE NUMBER；token=top-secret"
        )
        original_service = excel_template_mapper_api.excel_smart_dispatch_service
        excel_template_mapper_api.excel_smart_dispatch_service = (
            ApiPublicFailingDispatchService(message)
        )
        try:
            response = TestClient(app).post(
                "/api/excel-template-mapper/dispatch",
                json={
                    "detection_id": "0" * 32,
                    "module_id": "tms-finance-work-sales",
                    "role_assignments": [],
                    "parameters": {},
                },
            )
        finally:
            excel_template_mapper_api.excel_smart_dispatch_service = original_service

        self.assertEqual(response.status_code, 422)
        detail = response.json()["detail"]
        self.assertIn("bad bulk.xlsx", detail)
        self.assertIn("BULK DATA", detail)
        self.assertIn("SALES INVOICE NUMBER", detail)
        self.assertNotIn("D:\\private", response.text)
        self.assertNotIn("customers", response.text)
        self.assertNotIn("top-secret", response.text)

    def test_smart_dispatch_hides_unsafe_public_business_diagnostic(self) -> None:
        unsafe_message = (
            "业务处理失败\n"
            "Traceback (most recent call last):\n"
            '  File "D:\\private\\customers\\secret.py", line 7\n'
            "RuntimeError: token=top-secret"
        )
        original_service = excel_template_mapper_api.excel_smart_dispatch_service
        excel_template_mapper_api.excel_smart_dispatch_service = (
            ApiPublicFailingDispatchService(unsafe_message)
        )
        try:
            response = TestClient(app).post(
                "/api/excel-template-mapper/dispatch",
                json={
                    "detection_id": "0" * 32,
                    "module_id": "jane-outbound-compare",
                    "role_assignments": [],
                    "parameters": {},
                },
            )
        finally:
            excel_template_mapper_api.excel_smart_dispatch_service = original_service

        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"], "处理失败，请查看诊断日志或稍后重试")
        self.assertNotIn("secret", response.text.lower())
        self.assertNotIn("token", response.text.lower())
        self.assertNotIn("traceback", response.text.lower())
        self.assertNotIn("D:\\private", response.text)

    def test_smart_upload_backup_is_disabled_without_explicit_flag(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            source_path.write_bytes(b"source")
            with patch.dict(os.environ, {}, clear=False):
                os.environ.pop("TOS_EXCEL_UPLOAD_BACKUP_ENABLED", None)
                with patch.object(
                    excel_template_mapper_api.excel_smart_archive_outbox,
                    "enqueue_source",
                ) as enqueue_source:
                    warning = excel_template_mapper_api._smart_upload_backup(
                        module_id="jane-outbound-compare",
                        request_id="req-default-off",
                        file_role="source",
                        file_path=source_path,
                        original_filename="source.xlsx",
                    )

        self.assertIsNone(warning)
        enqueue_source.assert_not_called()

    @patch.dict(os.environ, {"TOS_EXCEL_UPLOAD_BACKUP_ENABLED": "true"})
    def test_smart_api_detects_dispatches_and_archives_real_module_id(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            original_upload_dir = excel_template_mapper_api.UPLOAD_DIR
            original_service = excel_template_mapper_api.excel_smart_dispatch_service
            original_outbox = excel_template_mapper_api.excel_smart_archive_outbox
            excel_template_mapper_api.UPLOAD_DIR = temp_dir
            excel_template_mapper_api.excel_smart_archive_outbox = ExcelSmartArchiveOutbox(
                Path(temp_dir) / "outbox"
            )
            excel_template_mapper_api.excel_smart_dispatch_service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "smart-sessions",
                output_dir=Path(temp_dir),
                adapters={"jane-outbound-compare": ApiFakeJaneAdapter()},
                input_backup_handler=excel_template_mapper_api._smart_upload_backup,
                result_archive_handler=excel_template_mapper_api._smart_result_archive,
            )
            try:
                client = TestClient(app)
                detect_response = client.post(
                    "/api/excel-template-mapper/detect",
                    files=[
                        (
                            "files",
                            (
                                "T1 OUTBOUND.xlsx",
                                self._build_workbook(
                                    [
                                        "Style Number",
                                        "Invoice Date/Delivery Date",
                                        "Outbound Quantity (in Units)",
                                        "Units",
                                        "PO Number",
                                        "Line Number",
                                        "Recording Facility ID",
                                        "Other Reason",
                                    ],
                                    sheet_name="OUTBOUND",
                                ),
                                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                            ),
                        ),
                        (
                            "files",
                            (
                                "Copy of TMS.xlsx",
                                self._build_workbook(
                                    [
                                        "Factory",
                                        "PO Number",
                                        "PO Line Item #",
                                        "Working Number",
                                        "Article Number",
                                        "PODD",
                                        "Ordered Quantity",
                                    ],
                                ),
                                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                            ),
                        ),
                    ],
                )
                self.assertEqual(detect_response.status_code, 200)
                detection = detect_response.json()
                candidate = next(
                    item
                    for item in detection["candidates"]
                    if item["module_id"] == "jane-outbound-compare"
                )
                role_assignments = [
                    {
                        "role_id": role["role_id"],
                        "file_ids": role["assigned_file_ids"],
                    }
                    for role in candidate["roles"]
                    if role["assigned_file_ids"]
                ]

                dispatch_response = client.post(
                    "/api/excel-template-mapper/dispatch",
                    json={
                        "detection_id": detection["detection_id"],
                        "module_id": "jane-outbound-compare",
                        "role_assignments": role_assignments,
                        "parameters": {},
                    },
                )

                self.assertEqual(dispatch_response.status_code, 200)
                payload = dispatch_response.json()
                self.assertEqual(payload["module_id"], "jane-outbound-compare")
                self.assertRegex(
                    payload["output_file"],
                    r"^smart-jane-result_[0-9a-f]{32}\.xlsx$",
                )
                self.assertEqual(payload["archive_job_id"], payload["request_id"])
                archive_status = excel_template_mapper_api.excel_smart_archive_outbox.get_request_status(
                    payload["request_id"]
                )
                self.assertEqual(archive_status["source_files"]["total"], 2)
                self.assertEqual(archive_status["result_status"], "queued")

                download_response = client.get(
                    f"/api/excel-template-mapper/download/{payload['output_file']}"
                )
                self.assertEqual(download_response.status_code, 200)
                self.assertEqual(download_response.content, b"smart-result")
            finally:
                excel_template_mapper_api.UPLOAD_DIR = original_upload_dir
                excel_template_mapper_api.excel_smart_dispatch_service = original_service
                excel_template_mapper_api.excel_smart_archive_outbox = original_outbox

    def test_smart_detection_can_be_deleted(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            original_service = excel_template_mapper_api.excel_smart_dispatch_service
            excel_template_mapper_api.excel_smart_dispatch_service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "smart-sessions",
                output_dir=Path(temp_dir),
                adapters={"jane-outbound-compare": ApiFakeJaneAdapter()},
            )
            try:
                client = TestClient(app)
                response = client.post(
                    "/api/excel-template-mapper/detect",
                    files={
                        "files": (
                            "To ERIC Result Set.xlsx",
                            self._build_workbook(
                                [
                                    "Working Number",
                                    "Article Number",
                                    "PO Number",
                                    "Market PO Number",
                                    "Gps Customer Number",
                                    "Assigned Factory",
                                    "PODD",
                                    "Price Per Unit",
                                    "Total Adjustments",
                                    "Ordered Quantity",
                                    "Shipped Qty",
                                    "Shipped Status",
                                    "Order Type",
                                ],
                            ),
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                    },
                )
                self.assertEqual(response.status_code, 200)
                delete_response = client.delete(
                    f"/api/excel-template-mapper/detections/{response.json()['detection_id']}"
                )
                self.assertEqual(delete_response.status_code, 204)
            finally:
                excel_template_mapper_api.excel_smart_dispatch_service = original_service

    def test_smart_detection_accepts_preferred_module_context(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            original_service = excel_template_mapper_api.excel_smart_dispatch_service
            excel_template_mapper_api.excel_smart_dispatch_service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "smart-sessions",
                output_dir=Path(temp_dir),
            )
            try:
                client = TestClient(app)
                response = client.post(
                    "/api/excel-template-mapper/detect",
                    data={"preferred_module_id": "jane-outbound-compare"},
                    files={
                        "files": (
                            "Copy of TMS.xlsx",
                            self._build_workbook(
                                [
                                    "Factory",
                                    "Working Number",
                                    "Article Number",
                                    "Article Description",
                                    "Customer Request Date (CRD)",
                                    "PODD",
                                    "Gps Customer Number",
                                    "Country/Region",
                                    "Ordered Quantity",
                                    "PO Number",
                                    "PO Line Item #",
                                ],
                            ),
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                    },
                )
                self.assertEqual(response.status_code, 200)
                payload = response.json()
                delete_response = client.delete(
                    f"/api/excel-template-mapper/detections/{payload['detection_id']}"
                )
                self.assertEqual(delete_response.status_code, 204)
            finally:
                excel_template_mapper_api.excel_smart_dispatch_service = original_service

        self.assertEqual(payload["selected_module_id"], "jane-outbound-compare")
        self.assertEqual(
            [candidate["module_id"] for candidate in payload["candidates"]],
            ["jane-outbound-compare"],
        )

    def test_smart_archive_status_and_retry_endpoints_use_outbox(self) -> None:
        status_payload = {
            "request_id": "a" * 32,
            "status": "retry_wait",
            "message": "历史归档暂时不可用，后台将自动重试",
            "source_files": {"total": 2, "completed": 1, "failed": 0},
            "result_status": "completed",
            "attempts": 1,
            "next_retry_at": "2026-07-15T10:00:00+00:00",
            "result_file_id": 21,
            "result_download_path": "/api/process-history/files/21/download",
            "result_download_backend_target": "remote",
            "result_file": {
                "id": 21,
                "filename": "result.xlsx",
                "downloadPath": "/api/process-history/files/21/download",
            },
            "history_warnings": [],
        }
        retried_payload = {**status_payload, "status": "queued", "next_retry_at": ""}

        with patch.object(
            excel_template_mapper_api.excel_smart_archive_outbox,
            "get_request_status",
            return_value=status_payload,
        ) as get_status, patch.object(
            excel_template_mapper_api.excel_smart_archive_outbox,
            "retry_request",
            return_value=retried_payload,
        ) as retry:
            client = TestClient(app)
            response = client.get(
                f"/api/excel-template-mapper/archive-jobs/{'a' * 32}"
            )
            retry_response = client.post(
                f"/api/excel-template-mapper/archive-jobs/{'a' * 32}/retry"
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["result_file_id"], 21)
        self.assertEqual(retry_response.status_code, 200)
        self.assertEqual(retry_response.json()["status"], "queued")
        get_status.assert_called_once_with("a" * 32)
        retry.assert_called_once_with("a" * 32)

    def test_smart_archive_status_rejects_invalid_request_id(self) -> None:
        response = TestClient(app).get(
            "/api/excel-template-mapper/archive-jobs/..%2Finvalid"
        )

        self.assertIn(response.status_code, {400, 404})

    def test_inspect_accepts_xls_source_but_rejects_xls_template(self) -> None:
        client = TestClient(app)
        inspection = {
            "sheets": [],
            "selected_sheet": {
                "name": "Sheet1",
                "header_row": 1,
                "max_row": 1,
                "max_column": 1,
                "data_row_count": 0,
                "headers": [],
                "sample_rows": [],
            },
        }
        with patch.object(
            excel_template_mapper_api.excel_template_mapper_module,
            "inspect_workbook",
            return_value=inspection,
        ):
            source_response = client.post(
                "/api/excel-template-mapper/inspect",
                files={"excel_file": ("source.xls", b"legacy", "application/vnd.ms-excel")},
                data={"workbook_role": "source", "header_row": "1"},
            )
            template_response = client.post(
                "/api/excel-template-mapper/inspect",
                files={"excel_file": ("template.xls", b"legacy", "application/vnd.ms-excel")},
                data={"workbook_role": "template", "header_row": "1"},
            )

        self.assertEqual(source_response.status_code, 200)
        self.assertEqual(template_response.status_code, 400)
        self.assertIn("模板文件仅支持 .xlsx / .xlsm", template_response.json()["detail"])

    @patch("utils.file_utils.store_excel_upload_backup")
    def test_process_rejects_xls_template_upload_and_center_record(
        self,
        _store_excel_upload_backup: Mock,
    ) -> None:
        client = TestClient(app)
        upload_response = client.post(
            "/api/excel-template-mapper/process",
            files={
                "source_file": ("source.xlsx", self._build_source_workbook()),
                "template_file": ("template.xls", b"legacy", "application/vnd.ms-excel"),
            },
            data={"config_json": "{}"},
        )
        with patch.object(
            excel_template_mapper_api,
            "get_excel_template",
            return_value={
                "id": 7,
                "original_filename": "legacy-template.xls",
                "bucket": "unused",
                "object_key": "unused",
            },
        ):
            center_response = client.post(
                "/api/excel-template-mapper/process",
                files={"source_file": ("source.xlsx", self._build_source_workbook())},
                data={"template_id": "7", "config_json": "{}"},
            )

        self.assertEqual(upload_response.status_code, 400)
        self.assertEqual(center_response.status_code, 400)
        self.assertIn("模板文件仅支持 .xlsx / .xlsm", upload_response.json()["detail"])
        self.assertIn("模板文件仅支持 .xlsx / .xlsm", center_response.json()["detail"])

    def test_process_prevalidates_xls_template_before_copying_source(self) -> None:
        with patch.object(
            excel_template_mapper_api,
            "copy_upload_to_path",
        ) as copy_upload, patch(
            "utils.file_utils.store_excel_upload_backup",
        ) as store_backup:
            response = TestClient(app).post(
                "/api/excel-template-mapper/process",
                files={
                    "source_file": ("source.xlsx", self._build_source_workbook()),
                    "template_file": ("template.xls", b"legacy", "application/vnd.ms-excel"),
                },
                data={"config_json": "{}"},
            )

        self.assertEqual(response.status_code, 400)
        self.assertIn("模板文件仅支持 .xlsx / .xlsm", response.json()["detail"])
        copy_upload.assert_not_called()
        store_backup.assert_not_called()

    def test_process_prevalidates_center_template_before_object_storage(self) -> None:
        with patch.object(
            excel_template_mapper_api,
            "get_excel_template",
            return_value={
                "id": 7,
                "original_filename": "legacy-template.xls",
                "bucket": "unused",
                "object_key": "unused",
            },
        ) as get_excel_template, patch.object(
            excel_template_mapper_api,
            "copy_upload_to_path",
        ) as copy_upload, patch.object(
            excel_template_mapper_api,
            "get_object_response",
        ) as get_object_response, patch(
            "utils.file_utils.store_excel_upload_backup",
        ) as store_backup:
            response = TestClient(app).post(
                "/api/excel-template-mapper/process",
                files={"source_file": ("source.xlsx", self._build_source_workbook())},
                data={"template_id": "7", "config_json": "{}"},
            )

        self.assertEqual(response.status_code, 400)
        self.assertIn("模板文件仅支持 .xlsx / .xlsm", response.json()["detail"])
        get_excel_template.assert_called_once_with(7)
        copy_upload.assert_not_called()
        store_backup.assert_not_called()
        get_object_response.assert_not_called()

    def test_process_rejects_missing_center_template_before_copying_source(self) -> None:
        with patch.object(
            excel_template_mapper_api,
            "get_excel_template",
            return_value=None,
        ) as get_excel_template, patch.object(
            excel_template_mapper_api,
            "copy_upload_to_path",
        ) as copy_upload, patch.object(
            excel_template_mapper_api,
            "get_object_response",
        ) as get_object_response, patch(
            "utils.file_utils.store_excel_upload_backup",
        ) as store_backup:
            response = TestClient(app).post(
                "/api/excel-template-mapper/process",
                files={"source_file": ("source.xlsx", self._build_source_workbook())},
                data={"template_id": "404", "config_json": "{}"},
            )

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["detail"], "模板不存在或已停用")
        get_excel_template.assert_called_once_with(404)
        copy_upload.assert_not_called()
        store_backup.assert_not_called()
        get_object_response.assert_not_called()

    def test_invalid_xlsm_template_returns_400_for_inspect_and_process(self) -> None:
        client = TestClient(app)
        invalid_xlsm = b"not-an-ooxml-zip"
        with patch("utils.file_utils.store_excel_upload_backup"):
            inspect_response = client.post(
                "/api/excel-template-mapper/inspect",
                files={"excel_file": ("template.xlsm", invalid_xlsm)},
                data={"workbook_role": "template", "header_row": "1"},
            )
            process_response = client.post(
                "/api/excel-template-mapper/process",
                files={
                    "source_file": ("source.xlsx", self._build_source_workbook()),
                    "template_file": ("template.xlsm", invalid_xlsm),
                },
                data={
                    "config_json": (
                        '{"source_sheet_name":"Source","template_sheet_name":"Template",'
                        '"source_header_row":1,"source_data_start_row":2,'
                        '"template_header_row":1,"template_data_start_row":2,'
                        '"mappings":[{"target_column":1,"source_column":1}]}'
                    ),
                },
            )

        for response in (inspect_response, process_response):
            with self.subTest(path=response.request.url.path):
                self.assertEqual(response.status_code, 400)
                self.assertEqual(
                    response.json()["detail"],
                    "模板文件格式无效，无法读取 .xlsm 工作簿",
                )

    def test_process_rejects_two_template_sources(self) -> None:
        with patch.object(excel_template_mapper_api, "get_excel_template", return_value={"id": 7}):
            response = TestClient(app).post(
                "/api/excel-template-mapper/process",
                files={
                    "source_file": ("source.xlsx", self._build_source_workbook()),
                    "template_file": ("template.xlsx", self._build_template_workbook()),
                },
                data={"template_id": "7", "config_json": "{}"},
            )
        self.assertEqual(response.status_code, 400)
        self.assertIn("不能同时使用", response.json()["detail"])

    @patch("utils.file_utils.store_excel_upload_backup")
    def test_process_returns_template_warnings_without_changing_existing_fields(
        self,
        _store_excel_upload_backup: Mock,
    ) -> None:
        warnings = ["模板种子行包含数据验证，新增行后请复核验证范围。"]
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "result.xlsx"
            output_path.write_bytes(b"result")
            module_result = {
                "success": True,
                "message": "处理完成",
                "output_path": str(output_path),
                "source_row_count": 2,
                "written_row_count": 2,
                "mapped_field_count": 2,
                "unmapped_required_fields": [],
                "template_warnings": warnings,
            }
            with patch.object(
                excel_template_mapper_api.excel_template_mapper_module,
                "process_files",
                return_value=module_result,
            ), patch.object(
                excel_template_mapper_api,
                "_copy_output_to_upload_dir",
                return_value="result.xlsx",
            ), patch.object(
                excel_template_mapper_api,
                "archive_process_output_history",
                return_value={},
            ):
                response = TestClient(app).post(
                    "/api/excel-template-mapper/process",
                    files={
                        "source_file": ("source.xlsx", self._build_source_workbook()),
                        "template_file": ("template.xlsx", self._build_template_workbook()),
                    },
                    data={
                        "config_json": (
                            '{"source_sheet_name":"Source","template_sheet_name":"Template",'
                            '"source_header_row":1,"source_data_start_row":2,'
                            '"template_header_row":1,"template_data_start_row":2,'
                            '"mappings":[{"target_column":1,"source_column":1}]}'
                        ),
                    },
                )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["template_warnings"], warnings)
        self.assertEqual(response.json()["written_row_count"], 2)
        self.assertEqual(response.json()["output_file"], "result.xlsx")

    @patch("utils.file_utils.store_excel_upload_backup")
    @patch.object(excel_template_mapper_api, "archive_process_output_history", return_value={})
    def test_api_inspects_processes_and_downloads_result(
        self,
        _archive_process_output_history: Mock,
        _store_excel_upload_backup: Mock,
    ) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            original_upload_dir = excel_template_mapper_api.UPLOAD_DIR
            excel_template_mapper_api.UPLOAD_DIR = temp_dir
            try:
                client = TestClient(app)

                inspect_response = client.post(
                    "/api/excel-template-mapper/inspect",
                    files={
                        "excel_file": (
                            "source.xlsx",
                            self._build_source_workbook(),
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                    },
                    data={"sheet_name": "Source", "header_row": "1"},
                )
                self.assertEqual(inspect_response.status_code, 200)
                self.assertEqual(
                    inspect_response.json()["selected_sheet"]["headers"][0]["label"],
                    "PO Number",
                )

                process_response = client.post(
                    "/api/excel-template-mapper/process",
                    files={
                        "source_file": (
                            "source.xlsx",
                            self._build_source_workbook(),
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                        "template_file": (
                            "template.xlsx",
                            self._build_template_workbook(),
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                    },
                    data={
                        "config_json": (
                            '{"source_sheet_name":"Source","template_sheet_name":"Template",'
                            '"source_header_row":1,"source_data_start_row":2,'
                            '"template_header_row":1,"template_data_start_row":2,'
                            '"mappings":['
                            '{"target_column":1,"source_column":1,"target_header":"Order","required":true},'
                            '{"target_column":2,"source_column":2,"target_header":"Style","required":true}'
                            "]}"
                        ),
                    },
                )
                self.assertEqual(process_response.status_code, 200)
                payload = process_response.json()
                self.assertTrue(payload["success"])
                self.assertEqual(payload["source_row_count"], 2)
                self.assertEqual(payload["written_row_count"], 2)
                self.assertTrue(payload["output_file"].endswith(".xlsx"))
                self.assertNotIn("\\", payload["output_file"])
                self.assertNotIn("/", payload["output_file"])

                download_response = client.get(
                    f"/api/excel-template-mapper/download/{payload['output_file']}",
                )
                self.assertEqual(download_response.status_code, 200)
                workbook = openpyxl.load_workbook(io.BytesIO(download_response.content))
                self.assertEqual(workbook["Template"].cell(row=2, column=1).value, "PO-001")
            finally:
                excel_template_mapper_api.UPLOAD_DIR = original_upload_dir

    @patch("utils.file_utils.store_excel_upload_backup")
    def test_process_returns_400_for_invalid_mapping_columns(
        self,
        _store_excel_upload_backup: Mock,
    ) -> None:
        invalid_mappings = [
            (
                "source-out-of-range",
                [{"target_column": 1, "source_column": 999}],
                "源文件列超出可用范围：999；可用列范围 1-2",
            ),
            (
                "target-out-of-range",
                [{"target_column": 999, "source_column": 1}],
                "模板目标列超出可用范围：999；可用列范围 1-2",
            ),
            (
                "duplicate-target",
                [
                    {"target_column": 1, "source_column": 1},
                    {"target_column": 1, "source_column": 2},
                ],
                "模板目标列不可重复：1",
            ),
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            original_upload_dir = excel_template_mapper_api.UPLOAD_DIR
            excel_template_mapper_api.UPLOAD_DIR = temp_dir
            try:
                client = TestClient(app)
                for case_name, mappings, expected_detail in invalid_mappings:
                    with self.subTest(case=case_name):
                        response = client.post(
                            "/api/excel-template-mapper/process",
                            files={
                                "source_file": (
                                    "source.xlsx",
                                    self._build_source_workbook(),
                                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                ),
                                "template_file": (
                                    "template.xlsx",
                                    self._build_template_workbook(),
                                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                ),
                            },
                            data={
                                "config_json": json.dumps({
                                    "source_sheet_name": "Source",
                                    "template_sheet_name": "Template",
                                    "source_header_row": 1,
                                    "source_data_start_row": 2,
                                    "template_header_row": 1,
                                    "template_data_start_row": 2,
                                    "mappings": mappings,
                                }),
                            },
                        )

                        self.assertEqual(response.status_code, 400)
                        self.assertEqual(response.json(), {"detail": expected_detail})
                        self.assertEqual(
                            list(Path(temp_dir).glob("excel_template_mapper_*")),
                            [],
                        )
            finally:
                excel_template_mapper_api.UPLOAD_DIR = original_upload_dir

    def test_download_rejects_path_traversal(self) -> None:
        with self.assertRaises(HTTPException) as context:
            asyncio.run(excel_template_mapper_api.download_excel_template_mapper_result("../secret.xlsx"))

        self.assertEqual(context.exception.status_code, 400)

    def test_download_uses_workbook_media_type(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            original_upload_dir = excel_template_mapper_api.UPLOAD_DIR
            excel_template_mapper_api.UPLOAD_DIR = temp_dir
            try:
                client = TestClient(app)
                expected_media_types = {
                    "result.xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    "result.xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
                }
                for filename, expected_media_type in expected_media_types.items():
                    with self.subTest(filename=filename):
                        (Path(temp_dir) / filename).write_bytes(b"workbook")
                        response = client.get(
                            f"/api/excel-template-mapper/download/{filename}"
                        )
                        self.assertEqual(response.status_code, 200)
                        self.assertEqual(
                            response.headers["content-type"],
                            expected_media_type,
                        )
            finally:
                excel_template_mapper_api.UPLOAD_DIR = original_upload_dir

    def _build_source_workbook(self) -> bytes:
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.title = "Source"
        sheet.append(["PO Number", "Style Name"])
        sheet.append(["PO-001", "Jacket"])
        sheet.append(["PO-002", "Pants"])
        stream = io.BytesIO()
        workbook.save(stream)
        return stream.getvalue()

    def _build_template_workbook(self) -> bytes:
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.title = "Template"
        sheet.append(["Order", "Style"])
        sheet.append(["", ""])
        stream = io.BytesIO()
        workbook.save(stream)
        return stream.getvalue()

    @staticmethod
    def _build_workbook(headers: list[str], *, sheet_name: str = "Sheet1") -> bytes:
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.title = sheet_name
        sheet.append(headers)
        sheet.append(["value"] * len(headers))
        stream = io.BytesIO()
        workbook.save(stream)
        workbook.close()
        return stream.getvalue()


if __name__ == "__main__":
    unittest.main()
