import ast
import asyncio
import hashlib
import importlib
import importlib.util
import io
import os
import tempfile
import unittest
from datetime import UTC, datetime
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
    def test_staging_defaults_to_ignored_backend_data_directory(self) -> None:
        history = self._load_history_module()
        with patch.dict(os.environ, {}, clear=True):
            staging_root = history._result_upload_staging_root()

        backend_root = Path(history.__file__).resolve().parents[1]
        self.assertEqual(
            staging_root,
            (backend_root / "backend-data" / "process-history-staging").resolve(),
        )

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
                        "_archive_output_history",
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

    def test_all_production_archive_calls_pass_durable_history_record(self) -> None:
        backend_root = Path(__file__).resolve().parents[1]
        missing_history_record: list[str] = []
        invalid_history_record: list[str] = []
        archive_call_count = 0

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
                        "_archive_output_history",
                        "archive_excel_result_history",
                        "archive_process_output_history",
                    }:
                        continue
                    archive_call_count += 1
                    relative_path = source_path.relative_to(backend_root).as_posix()
                    history_keyword = next(
                        (
                            keyword
                            for keyword in node.keywords
                            if keyword.arg == "history_record"
                        ),
                        None,
                    )
                    if history_keyword is None:
                        missing_history_record.append(f"{relative_path}:{node.lineno}")
                        continue
                    builder_call = history_keyword.value
                    if not (
                        isinstance(builder_call, ast.Call)
                        and isinstance(builder_call.func, ast.Name)
                        and builder_call.func.id == "build_process_history_success_record"
                    ):
                        invalid_history_record.append(f"{relative_path}:{node.lineno}")
                        continue
                    builder_keywords = {
                        keyword.arg: keyword.value
                        for keyword in builder_call.keywords
                        if keyword.arg is not None
                    }
                    required_fields = {
                        "module_name",
                        "duration_ms",
                        "message",
                        "input_files",
                        "output_file",
                        "summary",
                    }
                    duration_node = builder_keywords.get("duration_ms")
                    if not required_fields.issubset(builder_keywords) or (
                        isinstance(duration_node, ast.Constant)
                        and duration_node.value == 0
                    ):
                        invalid_history_record.append(f"{relative_path}:{node.lineno}")

        self.assertGreater(archive_call_count, 0)
        self.assertEqual(
            missing_history_record,
            [],
            "成功归档必须同时入队安全、耐久的 history_record。",
        )
        self.assertEqual(
            invalid_history_record,
            [],
            "成功归档 history_record 必须使用共享构造器并记录真实耗时与业务摘要。",
        )

    def test_build_success_history_record_sanitizes_paths_and_preserves_zero_values(self) -> None:
        history = self._load_history_module()
        created_at = datetime(2026, 8, 30, 12, 0, tzinfo=UTC)

        record = history.build_process_history_success_record(
            module_name="excel-test",
            duration_ms=137,
            message=r"完成 C:\private\result.xlsx Authorization: Bearer secret-token",
            input_files=[r"C:\private\source.xlsx", "../lookup.xls"],
            output_file=r"C:\private\result.xlsx",
            summary=[
                {"label": "写入行数", "value": 0},
                {"label": "", "value": "discarded"},
            ],
            created_at=created_at,
        )

        self.assertEqual(record["module_name"], "excel-test")
        self.assertEqual(record["status"], "success")
        self.assertEqual(record["duration_ms"], 137)
        self.assertNotIn("private", record["message"])
        self.assertNotIn("secret-token", record["message"])
        self.assertEqual(record["input_files"], ["source.xlsx", "lookup.xls"])
        self.assertEqual(record["output_file"], "result.xlsx")
        self.assertEqual(record["summary"], [{"label": "写入行数", "value": "0"}])
        self.assertEqual(record["created_at"], created_at)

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
            content_hash = hashlib.sha256(b"result workbook").hexdigest()
            storage_record = {
                "bucket": "tos-results",
                "object_key": history.build_excel_result_history_object_key(
                    source_path,
                    context,
                    content_sha256=content_hash,
                ),
                "file_size": len(b"result workbook"),
                "sha256": content_hash,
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
                 patch.object(history, "assert_process_history_write_scope"), \
                 patch.object(
                     history,
                     "get_process_history_result_file_by_archive_key",
                     return_value=None,
                 ), \
                 patch.object(history, "put_object_file", return_value=storage_record) as put_object_file, \
                 patch.object(
                     history,
                     "upsert_process_history_with_result_file",
                     return_value=db_record,
                 ) as upsert_history:
                record = history.store_excel_result_history(source_path, context)

        put_kwargs = put_object_file.call_args.kwargs
        self.assertEqual(put_kwargs["bucket"], "tos-results")
        self.assertRegex(
            put_kwargs["object_key"],
            r"^process-results/excel-jessca/req-1/result_file/[a-f0-9]{32}-[a-f0-9]{16}-result\.xlsx$",
        )
        history_record, metadata = upsert_history.call_args.args
        self.assertEqual(history_record["record_id"], "req-1")
        self.assertEqual(history_record["module_id"], "excel-jessca")
        self.assertEqual(history_record["output_file"], "result.xlsx")
        self.assertEqual(history_record["source_system"], "backend.result-history")
        self.assertEqual(metadata["request_id"], "req-1")
        self.assertEqual(metadata["module_id"], "excel-jessca")
        self.assertEqual(metadata["file_role"], "result_file")
        self.assertEqual(metadata["original_filename"], "result.xlsx")
        self.assertEqual(metadata["bucket"], "tos-results")
        self.assertRegex(metadata["archive_key"], r"^[a-f0-9]{32}$")
        self.assertEqual(metadata["availability_status"], "available")
        self.assertEqual(record["resultFileId"], 42)
        self.assertEqual(record["resultDownloadPath"], "/api/process-history/files/42/download")
        self.assertEqual(record["resultDownloadBackendTarget"], "local")
        self.assertEqual(record["fileSize"], storage_record["file_size"])
        self.assertEqual(record["sha256"], storage_record["sha256"])

    def test_uploaded_result_uses_stable_archive_key(self) -> None:
        history = self._load_history_module()
        content = b"result workbook"
        upload = FakeUpload("result.xlsx", content)
        context = history.ExcelResultHistoryContext(
            module_id="jane-outbound-compare",
            request_id="a" * 32,
            original_filename="result.xlsx",
            archive_key="b" * 32,
        )
        captured: dict[str, object] = {}

        def store_staged(path, staged_context, **kwargs):
            captured["content"] = Path(path).read_bytes()
            captured["context"] = staged_context
            captured["scope"] = kwargs.get("data_scope")
            return {
                "fileSize": len(content),
                "sha256": hashlib.sha256(content).hexdigest(),
            }

        with tempfile.TemporaryDirectory() as temp_dir, patch.dict(
            os.environ,
            {"TMS_BACKEND_DATA_DIR": temp_dir},
        ), patch.object(history, "assert_process_history_write_scope"), patch.object(
            history,
            "store_excel_result_history",
            side_effect=store_staged,
        ):
            history.store_uploaded_process_result_file(file=upload, context=context)

        self.assertEqual(captured["content"], content)
        self.assertEqual(captured["context"].archive_key, "b" * 32)
        self.assertFalse(any(Path(temp_dir).rglob("*.part")))

    def test_archive_key_replay_rejects_different_content_before_object_write(self) -> None:
        history = self._load_history_module()
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "result.xlsx"
            source_path.write_bytes(b"new workbook")
            context = history.ExcelResultHistoryContext(
                module_id="jane",
                request_id="a" * 32,
                original_filename="result.xlsx",
                archive_key="b" * 32,
            )
            existing_file = {
                "id": 42,
                "request_id": "a" * 32,
                "bucket": "tos-results",
                "object_key": history.build_excel_result_history_object_key(
                    source_path,
                    context,
                ),
                "file_size": len(b"old workbook"),
                "sha256": hashlib.sha256(b"old workbook").hexdigest(),
            }
            with (
                patch.object(history, "assert_process_history_write_scope"),
                patch.object(history, "get_minio_bucket", return_value="tos-results"),
                patch.object(
                    history,
                    "get_process_history_result_file_by_archive_key",
                    return_value=existing_file,
                ),
                patch.object(history, "put_object_file") as put_object,
                self.assertRaises(history.ProcessHistoryArchiveConflictError),
            ):
                history.store_excel_result_history(source_path, context)

        put_object.assert_not_called()

    def test_uploaded_result_rejects_scope_before_reading_file(self) -> None:
        history = self._load_history_module()
        upload = FakeUpload("result.xlsx", b"must-not-be-read")
        context = history.ExcelResultHistoryContext(
            module_id="jane-outbound-compare",
            request_id="a" * 32,
            original_filename="result.xlsx",
        )

        with tempfile.TemporaryDirectory() as temp_dir, patch.dict(
            os.environ,
            {"TMS_BACKEND_DATA_DIR": temp_dir},
        ), patch.object(
            history,
            "assert_process_history_write_scope",
            side_effect=PermissionError("scope mismatch"),
        ), patch.object(history, "store_excel_result_history") as store_result:
            with self.assertRaises(PermissionError):
                history.store_uploaded_process_result_file(file=upload, context=context)

        self.assertEqual(upload.file.tell(), 0)
        store_result.assert_not_called()
        self.assertFalse(any(Path(temp_dir).rglob("*.part")))

    def test_uploaded_result_enforces_streaming_limit_and_cleans_staging_file(self) -> None:
        history = self._load_history_module()
        upload = FakeUpload("result.xlsx", b"12345")
        context = history.ExcelResultHistoryContext(
            module_id="jane-outbound-compare",
            request_id="a" * 32,
            original_filename="result.xlsx",
        )

        with tempfile.TemporaryDirectory() as temp_dir, patch.dict(
            os.environ,
            {
                "TMS_BACKEND_DATA_DIR": temp_dir,
                "TOS_PROCESS_HISTORY_UPLOAD_MAX_BYTES": "4",
            },
        ), patch.object(
            history,
            "assert_process_history_write_scope",
        ), patch.object(history, "store_excel_result_history") as store_result:
            with self.assertRaises(history.ProcessHistoryUploadTooLargeError) as caught:
                history.store_uploaded_process_result_file(file=upload, context=context)

        self.assertEqual(caught.exception.max_bytes, 4)
        self.assertEqual(upload.file.tell(), 0)
        store_result.assert_not_called()
        self.assertFalse(any(Path(temp_dir).rglob("*.part")))
        self.assertEqual(history.DEFAULT_RESULT_UPLOAD_MAX_BYTES, 128 * 1024 * 1024)

    def test_archive_helper_defaults_to_disabled_when_not_configured(self) -> None:
        history = self._load_history_module()

        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "result.xlsx"
            source_path.write_bytes(b"result workbook")
            with patch.dict(os.environ, {}, clear=True):
                result = history.archive_excel_result_history(
                    file_path=source_path,
                    module_id="jane",
                    request_id="req-2",
                    original_filename="result.xlsx",
                )

        self.assertEqual(result["archiveStatus"], "disabled")
        self.assertIsNone(result["archiveJobId"])
        self.assertEqual(result["historyWarnings"], [history.RESULT_HISTORY_WARNING])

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
            with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_ARCHIVE_MODE": "local"}, clear=True), \
                 patch.object(history, "current_request_data_scope", return_value=scope), \
                 patch.object(
                     history,
                     "enqueue_process_history_result",
                     return_value={"archiveStatus": "queued"},
                 ) as enqueue_history:
                history.archive_excel_result_history(
                    file_path=source_path,
                    module_id="jane-bom-compare",
                    request_id="a" * 32,
                    original_filename="result.xlsx",
                )

        self.assertIs(enqueue_history.call_args.kwargs["data_scope"], scope)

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
            with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_ARCHIVE_MODE": "local"}, clear=True), patch.object(
                history,
                "enqueue_process_history_result",
                return_value={"archiveStatus": "queued"},
            ) as enqueue_history:
                history.archive_process_output_history(
                    upload_dir=temp_dir,
                    module_id="jane-bom-compare",
                    request_id="b" * 32,
                    output_filename="result.xlsx",
                    data_scope=scope,
                )

        self.assertIs(enqueue_history.call_args.kwargs["data_scope"], scope)

    def test_failure_record_is_normalized_and_bound_to_explicit_scope(self) -> None:
        history = self._load_history_module()
        scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="jessica",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )

        with patch.object(
            history,
            "enqueue_process_history_failure",
            return_value={"archiveStatus": "queued"},
        ) as enqueue_failure:
            result = history.record_process_history_failure(
                module_id="jane-finished-goods-merge",
                request_id="c" * 32,
                message="处理失败，请检查输入文件。",
                duration_ms=-1,
                data_scope=scope,
            )

        enqueue_kwargs = enqueue_failure.call_args.kwargs
        self.assertEqual(enqueue_kwargs["module_id"], "excel-jane-finished-goods-merge")
        self.assertEqual(enqueue_kwargs["request_id"], "c" * 32)
        self.assertEqual(enqueue_kwargs["duration_ms"], 0)
        self.assertEqual(enqueue_kwargs["message"], "处理失败，请检查输入文件。")
        self.assertIs(enqueue_kwargs["data_scope"], scope)
        self.assertEqual(result["archiveStatus"], "queued")

    def test_failure_record_queues_scope_for_local_outbox_only(self) -> None:
        history = self._load_history_module()
        scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="jessica",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )
        with patch.object(
            history,
            "enqueue_process_history_failure",
            return_value={"archiveStatus": "queued", "archiveJobId": "d" * 32},
        ) as enqueue_failure:
            result = history.record_process_history_failure(
                module_id="shipping-pdf-reconciliation",
                request_id="d" * 32,
                message="PDF 核对失败。",
                duration_ms=321,
                data_scope=scope,
            )

        enqueue_kwargs = enqueue_failure.call_args.kwargs
        self.assertIs(enqueue_kwargs["data_scope"], scope)
        self.assertEqual(enqueue_kwargs["duration_ms"], 321)
        self.assertEqual(result["archiveJobId"], "d" * 32)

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
        self.assertEqual(result["archiveStatus"], "disabled")
        store_history.assert_not_called()

    def test_archive_helper_stays_disabled_when_only_server_write_token_exists(self) -> None:
        history = self._load_history_module()

        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "server-result.xlsx"
            source_path.write_bytes(b"result workbook")
            with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"}, clear=True), \
                 patch.object(
                     history,
                     "enqueue_process_history_result",
                     return_value={
                         "archiveStatus": "disabled",
                         "historyWarnings": [history.RESULT_HISTORY_WARNING],
                     },
                 ) as enqueue_history:
                result = history.archive_excel_result_history(
                    file_path=source_path,
                    module_id="jessca",
                    request_id="e" * 32,
                    original_filename="../server-result.xlsx",
                )

        enqueue_history.assert_called_once()
        enqueue_kwargs = enqueue_history.call_args.kwargs
        self.assertEqual(enqueue_kwargs["module_id"], "excel-jessca")
        self.assertEqual(enqueue_kwargs["request_id"], "e" * 32)
        self.assertEqual(enqueue_kwargs["original_filename"], "server-result.xlsx")
        self.assertEqual(enqueue_kwargs["history_record"]["status"], "success")
        self.assertEqual(
            enqueue_kwargs["history_record"]["summary"],
            [{"label": "结果文件", "value": "server-result.xlsx"}],
        )
        self.assertEqual(result["archiveStatus"], "disabled")
        self.assertEqual(result["historyWarnings"], [history.RESULT_HISTORY_WARNING])

    def test_archive_helper_posts_result_file_to_remote_archive_api(self) -> None:
        history = self._load_history_module()

        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "remote-result.xlsx"
            source_path.write_bytes(b"result workbook")
            remote_response = FakeHttpResponse({
                "history_id": "req-remote-1",
                "result_file_id": 84,
                "result_download_path": "/api/process-history/files/84/download",
                "result_download_backend_target": "local",
                "result_file": {
                    "id": 84,
                    "filename": "remote-result.xlsx",
                    "downloadPath": "/api/process-history/files/84/download",
                    "downloadBackendTarget": "local",
                },
                "history_warnings": [],
            })

            with patch.dict(os.environ, {
                "TOS_PROCESS_HISTORY_ARCHIVE_URL": "https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/result-files",
                "TOS_PROCESS_HISTORY_ARCHIVE_TOKEN": "archive-token",
                "TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID": "local-development",
            }, clear=True), patch.object(history.httpx, "post", return_value=remote_response) as post:
                result = history.archive_excel_result_history_remotely(
                    file_path=source_path,
                    context=history.ExcelResultHistoryContext(
                        module_id="jane-bom-summary",
                        request_id="f" * 32,
                        original_filename="remote-result.xlsx",
                    ),
                    archive_url="https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/result-files",
                    archive_token="archive-token",
                    archive_writer_id="local-development",
                )

        post.assert_called_once()
        post_kwargs = post.call_args.kwargs
        self.assertEqual(post.call_args.args[0], "https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/result-files")
        self.assertEqual(post_kwargs["headers"]["X-TOS-History-Writer-Id"], "local-development")
        self.assertEqual(post_kwargs["headers"]["X-TOS-History-Write-Token"], "archive-token")
        self.assertEqual(post_kwargs["data"]["moduleId"], "excel-jane-bom-summary")
        self.assertEqual(post_kwargs["data"]["requestId"], "f" * 32)
        self.assertEqual(post_kwargs["data"]["originalFilename"], "remote-result.xlsx")
        self.assertRegex(post_kwargs["data"]["archiveKey"], r"^[a-f0-9]{32}$")
        self.assertNotIn("tenantId", post_kwargs["data"])
        self.assertNotIn("actorUserId", post_kwargs["data"])
        self.assertNotIn("actorUsername", post_kwargs["data"])
        self.assertEqual(result["resultFileId"], 84)
        self.assertEqual(result["resultDownloadBackendTarget"], "remote")
        self.assertEqual(result["resultFile"]["downloadBackendTarget"], "remote")

    def test_result_upload_limit_cannot_exceed_128_mib(self) -> None:
        history = self._load_history_module()

        with patch.dict(
            os.environ,
            {history.RESULT_UPLOAD_MAX_BYTES_ENV: str(256 * 1024 * 1024)},
            clear=True,
        ):
            self.assertEqual(
                history._result_upload_max_bytes(),
                history.DEFAULT_RESULT_UPLOAD_MAX_BYTES,
            )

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
                 patch.object(history.httpx, "post", return_value=remote_response) as post:
                history.archive_excel_result_history_remotely(
                    file_path=source_path,
                    context=history.ExcelResultHistoryContext(
                        module_id="jane-bom-compare",
                        request_id="1" * 32,
                        original_filename="result.xlsx",
                    ),
                    archive_url="https://site.example/api/process-history/result-files",
                    archive_token="archive-token",
                    archive_writer_id="beijing-site",
                    data_scope=scope,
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
        history_record = archive_history.call_args.kwargs["history_record"]
        self.assertEqual(history_record["status"], "success")
        self.assertEqual(history_record["input_files"], ["tms.xlsx", "country.xlsx"])
        self.assertEqual(history_record["output_file"], "jane-result.xlsx")
        self.assertGreaterEqual(history_record["duration_ms"], 0)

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
