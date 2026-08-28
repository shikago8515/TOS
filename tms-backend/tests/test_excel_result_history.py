import ast
import asyncio
import importlib
import importlib.util
import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from utils.request_identity import DataScope


class FakeUpload:
    def __init__(
        self,
        filename: str,
        content: bytes = b"excel-bytes",
        content_type: str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ) -> None:
        self.filename = filename
        self.content_type = content_type
        self.file = io.BytesIO(content)


class ExcelResultHistoryTests(unittest.TestCase):
    def test_all_production_archive_calls_pass_explicit_data_scope(self) -> None:
        backend_root = Path(__file__).resolve().parents[1]
        missing_scope: list[str] = []

        for source_root in (backend_root / "api", backend_root / "modules"):
            for source_path in source_root.rglob("*.py"):
                tree = ast.parse(source_path.read_text(encoding="utf-8"))
                for node in ast.walk(tree):
                    if not isinstance(node, ast.Call):
                        continue
                    if isinstance(node.func, ast.Name):
                        call_name = node.func.id
                    elif isinstance(node.func, ast.Attribute):
                        call_name = node.func.attr
                    else:
                        continue
                    if call_name not in {
                        "archive_excel_result_history",
                        "archive_process_output_history",
                    }:
                        continue
                    if not any(keyword.arg == "data_scope" for keyword in node.keywords):
                        relative_path = source_path.relative_to(backend_root).as_posix()
                        missing_scope.append(f"{relative_path}:{node.lineno}")

        self.assertEqual(
            missing_scope,
            [],
            "结果历史归档必须显式携带当前请求的数据范围。",
        )

    def test_normalizes_legacy_catalog_module_ids_to_history_module_ids(self) -> None:
        history = self._load_history_module()
        cases = {
            "jessca": "excel-jessca",
            "draft-packing-compare": "pdf-draft-packing-compare",
            "jane": "excel-jane",
            "jane-bom-compare": "excel-jane-bom-compare",
            "jane-bom-summary": "excel-jane-bom-summary",
            "jane-outbound-compare": "excel-jane-outbound-compare",
            "sophia-tina": "excel-sophia-tina",
            "tms-finance-internal-reconciliation": "excel-tms-finance-internal-reconciliation",
            "tms-finance-work-sales": "excel-tms-finance-work-sales",
            "jason-result-set-excel": "jason-result-set-excel",
            "eric": "eric",
            "iplex-dual-table-compare": "iplex-dual-table-compare",
            "excel-template-mapper-test": "excel-template-mapper-test",
        }

        for module_id, expected_history_id in cases.items():
            with self.subTest(module_id=module_id):
                self.assertEqual(
                    history.normalize_process_history_module_id(module_id),
                    expected_history_id,
                )

    def test_result_history_service_stores_file_and_records_download_metadata(self) -> None:
        history = self._load_history_module()

        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "result.xlsx"
            source_path.write_bytes(b"result workbook")
            context = history.ExcelResultHistoryContext(
                module_id="jessca",
                request_id="req-1",
                original_filename="../result.xlsx",
                content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
            storage_record = {
                "bucket": "tos-results",
                "object_key": "process-results/excel-jessca/2026/06/30/req-1/result_file/20260630010101000000-result.xlsx",
                "file_size": len(b"result workbook"),
                "sha256": "b" * 64,
            }
            db_record = {
                "id": 42,
                "activity_id": "req-1",
                "file_role": "result_file",
                "bucket": "tos-results",
                "object_key": storage_record["object_key"],
                "original_filename": "result.xlsx",
                "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "file_size": storage_record["file_size"],
                "sha256": storage_record["sha256"],
            }

            with patch.object(history, "get_minio_bucket", return_value="tos-results"), \
                 patch.object(history, "put_object_file", return_value=storage_record) as put_object_file, \
                 patch.object(history, "upsert_process_history_record") as upsert_history, \
                 patch.object(history, "insert_process_result_file", return_value=db_record) as insert_file:
                record = history.store_excel_result_history(source_path, context)

        put_kwargs = put_object_file.call_args.kwargs
        self.assertEqual(put_kwargs["bucket"], "tos-results")
        self.assertRegex(
            put_kwargs["object_key"],
            r"^process-results/excel-jessca/\d{4}/\d{2}/\d{2}/req-1/result_file/\d{20}-result\.xlsx$",
        )
        history_record = upsert_history.call_args.args[0]
        self.assertEqual(history_record["record_id"], "req-1")
        self.assertEqual(history_record["module_id"], "excel-jessca")
        self.assertEqual(history_record["output_file"], "result.xlsx")
        self.assertEqual(history_record["source_system"], "backend.result-history")
        metadata = insert_file.call_args.args[0]
        self.assertEqual(metadata["request_id"], "req-1")
        self.assertEqual(metadata["module_id"], "excel-jessca")
        self.assertEqual(metadata["file_role"], "result_file")
        self.assertEqual(metadata["original_filename"], "result.xlsx")
        self.assertEqual(metadata["bucket"], "tos-results")
        self.assertEqual(record["resultFileId"], 42)
        self.assertEqual(record["resultDownloadPath"], "/api/process-history/files/42/download")
        self.assertEqual(record["resultDownloadBackendTarget"], "local")
        self.assertEqual(record["fileSize"], storage_record["file_size"])
        self.assertEqual(record["sha256"], storage_record["sha256"])

    def test_uploaded_result_uses_stable_archive_key(self) -> None:
        history = self._load_history_module()
        upload = FakeUpload("result.xlsx", b"result workbook")
        context = history.ExcelResultHistoryContext(
            module_id="jane-outbound-compare",
            request_id="a" * 32,
            original_filename="result.xlsx",
            archive_key="b" * 32,
        )
        object_key = (
            f"process-results/excel-jane-outbound-compare/{'a' * 32}/"
            f"result_file/{'b' * 32}-result.xlsx"
        )
        storage_record = {
            "bucket": "tos-results",
            "object_key": object_key,
            "file_size": len(b"result workbook"),
            "sha256": "c" * 64,
        }
        db_record = {
            "id": 42,
            "original_filename": "result.xlsx",
            "content_type": upload.content_type,
            "file_size": storage_record["file_size"],
            "sha256": storage_record["sha256"],
        }

        with patch.object(history, "get_minio_bucket", return_value="tos-results"), \
             patch.object(history, "put_object_bytes", return_value=storage_record) as put_object, \
             patch.object(history, "upsert_process_history_record") as upsert_history, \
             patch.object(history, "insert_process_result_file", return_value=db_record):
            history.store_uploaded_process_result_file(file=upload, context=context)

        self.assertEqual(put_object.call_args.kwargs["object_key"], object_key)
        self.assertTrue(upsert_history.call_args.kwargs.get("preserve_existing_details"))

    def test_archive_helper_stores_locally_when_remote_is_not_configured(self) -> None:
        history = self._load_history_module()

        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "result.xlsx"
            source_path.write_bytes(b"result workbook")
            with patch.dict(os.environ, {}, clear=True), \
                 patch.object(history, "store_excel_result_history", return_value={
                     "resultFileId": 41,
                     "resultDownloadPath": "/api/process-history/files/41/download",
                     "resultDownloadBackendTarget": "local",
                     "historyWarnings": [],
                 }) as store_history:
                result = history.archive_excel_result_history(
                    file_path=source_path,
                    module_id="jane",
                    request_id="req-2",
                    original_filename="result.xlsx",
                )

        self.assertEqual(result["resultFileId"], 41)
        self.assertEqual(result["resultDownloadBackendTarget"], "local")
        store_history.assert_called_once()

    def test_archive_helper_binds_local_result_to_current_request_scope(self) -> None:
        history = self._load_history_module()
        scope = DataScope(
            tenant_id="61e7980c-6616-47ec-a8fc-83d44d33ae67",
            user_id="9b37e26f-c98a-4f6e-850a-e2a21078306b",
            username="alice",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "result.xlsx"
            source_path.write_bytes(b"result workbook")
            with patch.dict(os.environ, {}, clear=True), \
                 patch.object(history, "current_request_data_scope", return_value=scope), \
                 patch.object(history, "store_excel_result_history", return_value={}) as store_history:
                history.archive_excel_result_history(
                    file_path=source_path,
                    module_id="jane-bom-compare",
                    request_id="req-scoped-local",
                    original_filename="result.xlsx",
                )

        self.assertIs(store_history.call_args.kwargs["data_scope"], scope)

    def test_process_output_archive_passes_data_scope_to_local_storage(self) -> None:
        history = self._load_history_module()
        scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="jane",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "result.xlsx"
            output_path.write_bytes(b"result workbook")
            with patch.dict(os.environ, {}, clear=True), patch.object(
                history,
                "store_excel_result_history",
                return_value={
                    "resultDownloadPath": "/api/process-history/files/42/download",
                },
            ) as store_history:
                history.archive_process_output_history(
                    upload_dir=temp_dir,
                    module_id="jane-bom-compare",
                    request_id="req-scope",
                    output_filename="result.xlsx",
                    data_scope=scope,
                )

        self.assertIs(store_history.call_args.kwargs["data_scope"], scope)

    def test_failure_record_is_normalized_and_bound_to_explicit_scope(self) -> None:
        history = self._load_history_module()
        scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="jessica",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )

        with (
            patch.dict(os.environ, {}, clear=True),
            patch.object(
                history,
                "upsert_process_history_record",
                return_value={"record_id": "req-failed"},
            ) as upsert_history,
        ):
            result = history.record_process_history_failure(
                module_id="jane-finished-goods-merge",
                request_id="req-failed",
                message="处理失败，请检查输入文件。",
                duration_ms=-1,
                data_scope=scope,
            )

        record = upsert_history.call_args.args[0]
        self.assertEqual(record["record_id"], "req-failed")
        self.assertEqual(record["module_id"], "excel-jane-finished-goods-merge")
        self.assertEqual(record["status"], "error")
        self.assertEqual(record["duration_ms"], 0)
        self.assertEqual(record["message"], "处理失败，请检查输入文件。")
        self.assertEqual(record["source_system"], "backend.process-history")
        self.assertIs(upsert_history.call_args.kwargs["scope"], scope)
        self.assertEqual(result, {"record_id": "req-failed"})

    def test_failure_record_uses_remote_writer_binding_without_forwarding_user_scope(self) -> None:
        history = self._load_history_module()
        scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="jessica",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )
        remote_response = FakeHttpResponse({"ok": True, "record": {"id": "req-failed"}})

        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_ARCHIVE_URL": (
                "https://site.example/desktop-api/api/process-history/result-files"
            ),
            "TOS_PROCESS_HISTORY_ARCHIVE_TOKEN": "archive-token",
            "TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID": "beijing-site",
        }, clear=True), patch.object(history.httpx, "post", return_value=remote_response) as post:
            result = history.record_process_history_failure(
                module_id="shipping-pdf-reconciliation",
                request_id="req-failed",
                message="PDF 核对失败。",
                duration_ms=321,
                data_scope=scope,
            )

        self.assertEqual(
            post.call_args.args[0],
            "https://site.example/desktop-api/api/process-history/failures",
        )
        post_kwargs = post.call_args.kwargs
        self.assertEqual(post_kwargs["headers"]["X-TOS-History-Writer-Id"], "beijing-site")
        self.assertEqual(post_kwargs["headers"]["X-TOS-History-Write-Token"], "archive-token")
        self.assertEqual(post_kwargs["data"]["moduleId"], "shipping-pdf-reconciliation")
        self.assertEqual(post_kwargs["data"]["requestId"], "req-failed")
        self.assertEqual(post_kwargs["data"]["durationMs"], 321)
        self.assertNotIn("tenantId", post_kwargs["data"])
        self.assertNotIn("actorUserId", post_kwargs["data"])
        self.assertNotIn("actorUsername", post_kwargs["data"])
        self.assertTrue(result["ok"])

    def test_archive_helper_can_disable_local_archive_attempt_for_tests(self) -> None:
        history = self._load_history_module()

        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "result.xlsx"
            source_path.write_bytes(b"result workbook")
            with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE": "true"}, clear=True), \
                 patch.object(history, "store_excel_result_history") as store_history:
                result = history.archive_excel_result_history(
                    file_path=source_path,
                    module_id="jane",
                    request_id="req-disabled",
                    original_filename="result.xlsx",
                )

        self.assertEqual(result["historyWarnings"], [history.RESULT_HISTORY_WARNING])
        store_history.assert_not_called()

    def test_archive_helper_stores_result_locally_when_server_write_token_is_configured(self) -> None:
        history = self._load_history_module()

        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "server-result.xlsx"
            source_path.write_bytes(b"result workbook")
            archive_payload = {
                "resultFileId": 96,
                "resultDownloadPath": "/api/process-history/files/96/download",
                "historyWarnings": [],
            }

            with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"}, clear=True), \
                 patch.object(history, "store_excel_result_history", return_value=archive_payload) as store_history:
                result = history.archive_excel_result_history(
                    file_path=source_path,
                    module_id="jessca",
                    request_id="req-server-1",
                    original_filename="../server-result.xlsx",
                )

        store_history.assert_called_once()
        context = store_history.call_args.args[1]
        self.assertEqual(context.module_id, "excel-jessca")
        self.assertEqual(context.request_id, "req-server-1")
        self.assertEqual(context.original_filename, "server-result.xlsx")
        self.assertEqual(result["resultFileId"], 96)
        self.assertEqual(result["resultDownloadPath"], "/api/process-history/files/96/download")

    def test_archive_helper_posts_result_file_to_remote_archive_api(self) -> None:
        history = self._load_history_module()

        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "remote-result.xlsx"
            source_path.write_bytes(b"result workbook")
            remote_response = FakeHttpResponse({
                "history_id": "req-remote-1",
                "result_file_id": 84,
                "result_download_path": "/api/process-history/files/84/download",
                "result_download_backend_target": "remote",
                "result_file": {
                    "id": 84,
                    "filename": "remote-result.xlsx",
                    "downloadPath": "/api/process-history/files/84/download",
                },
                "history_warnings": [],
            })

            with patch.dict(os.environ, {
                "TOS_PROCESS_HISTORY_ARCHIVE_URL": "https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/result-files",
                "TOS_PROCESS_HISTORY_ARCHIVE_TOKEN": "archive-token",
                "TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID": "local-development",
            }, clear=True), patch.object(history.httpx, "post", return_value=remote_response) as post:
                result = history.archive_excel_result_history(
                    file_path=source_path,
                    module_id="jane-bom-summary",
                    request_id="req-remote-1",
                    original_filename="../remote-result.xlsx",
                )

        post.assert_called_once()
        post_kwargs = post.call_args.kwargs
        self.assertEqual(post.call_args.args[0], "https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/result-files")
        self.assertEqual(post_kwargs["headers"]["X-TOS-History-Writer-Id"], "local-development")
        self.assertEqual(post_kwargs["headers"]["X-TOS-History-Write-Token"], "archive-token")
        self.assertEqual(post_kwargs["data"]["moduleId"], "excel-jane-bom-summary")
        self.assertEqual(post_kwargs["data"]["requestId"], "req-remote-1")
        self.assertEqual(post_kwargs["data"]["originalFilename"], "remote-result.xlsx")
        self.assertNotIn("tenantId", post_kwargs["data"])
        self.assertNotIn("actorUserId", post_kwargs["data"])
        self.assertNotIn("actorUsername", post_kwargs["data"])
        self.assertEqual(result["resultFileId"], 84)
        self.assertEqual(result["resultDownloadBackendTarget"], "remote")

    def test_remote_archive_does_not_forward_current_request_scope(self) -> None:
        history = self._load_history_module()
        scope = history.DataScope(
            tenant_id="61e7980c-6616-47ec-a8fc-83d44d33ae67",
            user_id="9b37e26f-c98a-4f6e-850a-e2a21078306b",
            username="alice",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "result.xlsx"
            source_path.write_bytes(b"result workbook")
            remote_response = FakeHttpResponse({})
            with patch.dict(os.environ, {
                "TOS_PROCESS_HISTORY_ARCHIVE_URL": "https://site.example/api/process-history/result-files",
                "TOS_PROCESS_HISTORY_ARCHIVE_TOKEN": "archive-token",
                "TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID": "beijing-site",
            }, clear=True), \
                 patch.object(history, "current_request_data_scope", return_value=scope), \
                 patch.object(history.httpx, "post", return_value=remote_response) as post:
                history.archive_excel_result_history(
                    file_path=source_path,
                    module_id="jane-bom-compare",
                    request_id="req-scoped-remote",
                    original_filename="result.xlsx",
                )

        form_data = post.call_args.kwargs["data"]
        self.assertNotIn("tenantId", form_data)
        self.assertNotIn("actorUserId", form_data)
        self.assertNotIn("actorUsername", form_data)

    def test_jane_process_response_includes_history_download_metadata(self) -> None:
        from api import jane_api

        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "jane-result.xlsx"
            output_path.write_bytes(b"result workbook")
            archive_payload = {
                "resultFileId": 42,
                "resultDownloadPath": "/api/process-history/files/42/download",
                "resultFile": {
                    "id": 42,
                    "filename": "jane-result.xlsx",
                    "downloadPath": "/api/process-history/files/42/download",
                },
                "historyWarnings": [],
            }

            with patch.object(jane_api, "copy_upload_to_path"), \
                 patch.object(jane_api.jane_module, "process_reports", return_value={
                     "success": True,
                     "message": "completed",
                     "logs": [],
                     "working_count": 1,
                     "output_path": str(output_path),
                 }), \
                 patch.object(jane_api, "archive_excel_result_history", return_value=archive_payload) as archive_history:
                response = asyncio.run(jane_api.process_jane(
                    FakeUpload("tms.xlsx"),
                    FakeUpload("country.xlsx"),
                    working_filters=None,
                    output_dir=None,
                ))

        self.assertTrue(response["success"])
        self.assertEqual(response["history_id"], response["request_id"])
        self.assertEqual(response["result_file_id"], 42)
        self.assertEqual(response["result_download_path"], "/api/process-history/files/42/download")
        self.assertEqual(response["result_download_backend_target"], "local")
        self.assertEqual(response["history_warnings"], [])
        self.assertEqual(archive_history.call_args.kwargs["module_id"], "jane")

    def test_jane_process_response_includes_archive_warning_without_remote_archive_config(self) -> None:
        from api import jane_api
        history = self._load_history_module()

        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "jane-result.xlsx"
            output_path.write_bytes(b"result workbook")

            with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE": "true"}, clear=True), \
                 patch.object(jane_api, "copy_upload_to_path"), \
                 patch.object(jane_api.jane_module, "process_reports", return_value={
                     "success": True,
                     "message": "completed",
                     "logs": [],
                     "working_count": 1,
                     "output_path": str(output_path),
                 }):
                response = asyncio.run(jane_api.process_jane(
                    FakeUpload("tms.xlsx"),
                    FakeUpload("country.xlsx"),
                    working_filters=None,
                    output_dir=None,
                ))

        self.assertTrue(response["success"])
        self.assertEqual(response["output_file"], "jane-result.xlsx")
        self.assertEqual(response["history_id"], response["request_id"])
        self.assertEqual(response["history_warnings"], [history.RESULT_HISTORY_WARNING])
        self.assertEqual(response["result_download_path"], "")
        self.assertEqual(response["result_download_backend_target"], "")
        self.assertIsNone(response["result_file_id"])

    def _load_history_module(self):
        spec = importlib.util.find_spec("utils.excel_result_history")
        if spec is None:
            self.fail("utils.excel_result_history module is required")
        return importlib.import_module("utils.excel_result_history")


class FakeHttpResponse:
    def __init__(self, payload: dict[str, object]) -> None:
        self._payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict[str, object]:
        return self._payload


if __name__ == "__main__":
    unittest.main()
