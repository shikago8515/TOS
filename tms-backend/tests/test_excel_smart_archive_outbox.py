from __future__ import annotations

import json
import os
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import Mock, patch

from modules.excel_smart_dispatch.archive_outbox import (
    ArchiveDestination,
    ArchivePermanentError,
    ArchiveTransientError,
    ExcelSmartArchiveOutbox,
    ExcelSmartArchiveWorker,
)
from modules.excel_smart_dispatch.archive_uploader import ExcelSmartArchiveUploader
from utils.request_identity import DataScope


TENANT_ID = "61e7980c-6616-47ec-a8fc-83d44d33ae67"
USER_ID = "9b37e26f-c98a-4f6e-850a-e2a21078306b"


def _data_scope() -> DataScope:
    return DataScope(
        tenant_id=TENANT_ID,
        user_id=USER_ID,
        username="alice",
        permissions=("tos.portal.use",),
        visibility="tenant",
    )


class RecordingUploader:
    def __init__(self) -> None:
        self.artifact_types: list[str] = []

    def upload(self, task: dict[str, object], payload_path: Path) -> dict[str, object]:
        self.artifact_types.append(str(task["artifact_type"]))
        return {
            "result_file_id": 21,
            "result_download_path": "/api/process-history/files/21/download",
            "result_download_backend_target": "remote",
            "result_file": {
                "id": 21,
                "filename": str(task["original_filename"]),
                "downloadPath": "/api/process-history/files/21/download",
            },
        }


class FailingUploader:
    def __init__(self, error: Exception) -> None:
        self.error = error
        self.calls = 0

    def upload(self, task: dict[str, object], payload_path: Path) -> dict[str, object]:
        self.calls += 1
        raise self.error


class ExcelSmartArchiveOutboxTests(unittest.TestCase):
    def test_enqueue_uses_relative_manifest_and_copy_fallback(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            root = Path(temp_dir) / "outbox"
            source = Path(temp_dir) / "source.xlsx"
            source.write_bytes(b"excel-content")
            outbox = ExcelSmartArchiveOutbox(root)

            with patch("modules.excel_smart_dispatch.archive_outbox.os.link", side_effect=OSError("no hardlink")):
                result = outbox.enqueue_source(
                    module_id="jane-outbound-compare",
                    request_id="a" * 32,
                    file_role="outbound_file",
                    file_path=source,
                    original_filename="source.xlsx",
                )

            task_dir = root / "jobs" / ("a" * 32) / result.archive_key
            manifest_path = task_dir / "manifest.json"
            manifest_text = manifest_path.read_text(encoding="utf-8")
            manifest = json.loads(manifest_text)

            self.assertEqual(result.spool_method, "copy")
            self.assertEqual(manifest["payload_name"], "payload.xlsx")
            self.assertEqual(manifest["status"], "queued")
            self.assertNotIn(str(source), manifest_text)
            self.assertNotIn("token", manifest_text.lower())
            self.assertEqual((task_dir / "payload.xlsx").read_bytes(), b"excel-content")

    def test_enqueue_persists_minimal_user_scope_for_background_retry(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            root = Path(temp_dir) / "outbox"
            source = Path(temp_dir) / "source.xlsx"
            source.write_bytes(b"excel-content")
            outbox = ExcelSmartArchiveOutbox(root)
            result = outbox.enqueue_result(
                module_id="jane-outbound-compare",
                request_id="1" * 32,
                file_path=source,
                original_filename="source.xlsx",
                data_scope=_data_scope(),
            )

            manifest = json.loads(
                (root / "jobs" / ("1" * 32) / result.archive_key / "manifest.json").read_text(
                    encoding="utf-8"
                )
            )

        self.assertEqual(manifest["schema_version"], 2)
        self.assertEqual(manifest["data_scope"], {
            "tenant_id": TENANT_ID,
            "user_id": USER_ID,
            "username": "alice",
        })
        self.assertNotIn("permissions", manifest["data_scope"])

    def test_worker_processes_result_before_source_and_removes_completed_payloads(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            root = Path(temp_dir) / "outbox"
            source = Path(temp_dir) / "source.xlsx"
            result_file = Path(temp_dir) / "result.xlsx"
            source.write_bytes(b"source")
            result_file.write_bytes(b"result")
            outbox = ExcelSmartArchiveOutbox(root)
            outbox.enqueue_source(
                module_id="jane-outbound-compare",
                request_id="b" * 32,
                file_role="outbound_file",
                file_path=source,
                original_filename="source.xlsx",
            )
            outbox.enqueue_result(
                module_id="jane-outbound-compare",
                request_id="b" * 32,
                file_path=result_file,
                original_filename="result.xlsx",
            )
            uploader = RecordingUploader()
            worker = ExcelSmartArchiveWorker(
                outbox=outbox,
                destination=ArchiveDestination(
                    mode="remote",
                    base_url="https://example.test",
                    token="secret",
                    writer_id="beijing-site",
                ),
                uploader=uploader,
            )

            self.assertTrue(worker.process_once())
            self.assertTrue(worker.process_once())

            status = outbox.get_request_status("b" * 32)
            self.assertEqual(uploader.artifact_types, ["result", "source"])
            self.assertEqual(status["status"], "completed")
            self.assertEqual(status["source_files"], {"total": 1, "completed": 1, "failed": 0})
            self.assertEqual(status["result_status"], "completed")
            self.assertEqual(status["result_file_id"], 21)
            payloads = list((root / "jobs" / ("b" * 32)).glob("*/payload.*"))
            self.assertEqual(payloads, [])

    def test_restart_recovers_interrupted_processing_task(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            root = Path(temp_dir) / "outbox"
            source = Path(temp_dir) / "source.xlsx"
            source.write_bytes(b"source")
            outbox = ExcelSmartArchiveOutbox(root)
            spool = outbox.enqueue_source(
                module_id="jane-outbound-compare",
                request_id="9" * 32,
                file_role="outbound_file",
                file_path=source,
                original_filename="source.xlsx",
            )
            task_dir = root / "jobs" / ("9" * 32) / spool.archive_key
            manifest = json.loads((task_dir / "manifest.json").read_text(encoding="utf-8"))
            manifest["status"] = "processing"
            (task_dir / "manifest.json").write_text(
                json.dumps(manifest, ensure_ascii=False),
                encoding="utf-8",
            )

            restarted = ExcelSmartArchiveOutbox(root)
            recovered_count = restarted.recover_interrupted_tasks()

            self.assertEqual(recovered_count, 1)
            self.assertEqual(restarted.get_request_status("9" * 32)["status"], "queued")

    def test_cleanup_removes_only_expired_completed_manifests(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            root = Path(temp_dir) / "outbox"
            source = Path(temp_dir) / "source.xlsx"
            source.write_bytes(b"source")
            outbox = ExcelSmartArchiveOutbox(root)
            completed = outbox.enqueue_source(
                module_id="jane-outbound-compare",
                request_id="7" * 32,
                file_role="outbound_file",
                file_path=source,
                original_filename="source.xlsx",
            )
            pending = outbox.enqueue_source(
                module_id="jane-outbound-compare",
                request_id="8" * 32,
                file_role="outbound_file",
                file_path=source,
                original_filename="source.xlsx",
            )
            now = datetime(2026, 7, 15, tzinfo=UTC)
            completed_dir = root / "jobs" / ("7" * 32) / completed.archive_key
            completed_manifest = json.loads(
                (completed_dir / "manifest.json").read_text(encoding="utf-8")
            )
            completed_manifest["status"] = "completed"
            completed_manifest["updated_at"] = (now - timedelta(days=8)).isoformat()
            (completed_dir / "manifest.json").write_text(
                json.dumps(completed_manifest),
                encoding="utf-8",
            )
            pending_dir = root / "jobs" / ("8" * 32) / pending.archive_key
            pending_manifest = json.loads(
                (pending_dir / "manifest.json").read_text(encoding="utf-8")
            )
            pending_manifest["updated_at"] = (now - timedelta(days=30)).isoformat()
            (pending_dir / "manifest.json").write_text(
                json.dumps(pending_manifest),
                encoding="utf-8",
            )

            removed = outbox.cleanup_completed(now=now, retention_days=7)

            self.assertEqual(removed, 1)
            self.assertFalse(completed_dir.exists())
            self.assertTrue(pending_dir.exists())

    def test_remote_mode_without_config_waits_without_calling_uploader(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            source = Path(temp_dir) / "source.xlsx"
            source.write_bytes(b"source")
            outbox = ExcelSmartArchiveOutbox(Path(temp_dir) / "outbox")
            outbox.enqueue_source(
                module_id="jane-outbound-compare",
                request_id="c" * 32,
                file_role="outbound_file",
                file_path=source,
                original_filename="source.xlsx",
            )
            uploader = RecordingUploader()
            worker = ExcelSmartArchiveWorker(
                outbox=outbox,
                destination=ArchiveDestination(mode="remote", base_url="", token=""),
                uploader=uploader,
            )

            self.assertTrue(worker.process_once())

            status = outbox.get_request_status("c" * 32)
            self.assertEqual(status["status"], "waiting_config")
            self.assertEqual(uploader.artifact_types, [])

    def test_transient_error_waits_and_manual_retry_only_resets_incomplete_tasks(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            source = Path(temp_dir) / "source.xlsx"
            source.write_bytes(b"source")
            outbox = ExcelSmartArchiveOutbox(Path(temp_dir) / "outbox")
            outbox.enqueue_source(
                module_id="jane-outbound-compare",
                request_id="d" * 32,
                file_role="outbound_file",
                file_path=source,
                original_filename="source.xlsx",
            )
            worker = ExcelSmartArchiveWorker(
                outbox=outbox,
                destination=ArchiveDestination(mode="local"),
                uploader=FailingUploader(ArchiveTransientError("network unavailable")),
            )

            self.assertTrue(worker.process_once())
            status = outbox.get_request_status("d" * 32)
            self.assertEqual(status["status"], "retry_wait")
            self.assertEqual(status["attempts"], 1)
            self.assertTrue(status["next_retry_at"])

            retried = outbox.retry_request("d" * 32)
            self.assertEqual(retried["status"], "queued")
            self.assertEqual(retried["attempts"], 1)

    def test_permanent_error_is_exposed_as_failed_without_internal_details(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            source = Path(temp_dir) / "source.xlsx"
            source.write_bytes(b"source")
            outbox = ExcelSmartArchiveOutbox(Path(temp_dir) / "outbox")
            outbox.enqueue_source(
                module_id="jane-outbound-compare",
                request_id="e" * 32,
                file_role="outbound_file",
                file_path=source,
                original_filename="source.xlsx",
            )
            worker = ExcelSmartArchiveWorker(
                outbox=outbox,
                destination=ArchiveDestination(mode="local"),
                uploader=FailingUploader(ArchivePermanentError("token=secret internal/path")),
            )

            self.assertTrue(worker.process_once())

            status = outbox.get_request_status("e" * 32)
            self.assertEqual(status["status"], "failed")
            self.assertEqual(status["message"], "历史归档失败，请检查归档服务配置后重试")
            self.assertNotIn("secret", json.dumps(status, ensure_ascii=False))

    def test_outbox_rejects_invalid_identifiers_and_capacity_overflow(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            source = Path(temp_dir) / "source.xlsx"
            source.write_bytes(b"12345")
            outbox = ExcelSmartArchiveOutbox(Path(temp_dir) / "outbox", max_bytes=4)

            with self.assertRaisesRegex(ValueError, "request_id"):
                outbox.enqueue_source(
                    module_id="jane-outbound-compare",
                    request_id="../invalid",
                    file_role="outbound_file",
                    file_path=source,
                    original_filename="source.xlsx",
                )
            with self.assertRaisesRegex(ValueError, "缓存空间不足"):
                outbox.enqueue_source(
                    module_id="jane-outbound-compare",
                    request_id="f" * 32,
                    file_role="outbound_file",
                    file_path=source,
                    original_filename="source.xlsx",
                )

    def test_remote_uploader_posts_source_to_site_server_with_archive_key(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            payload_path = Path(temp_dir) / "payload.xlsx"
            payload_path.write_bytes(b"source")
            task = {
                "artifact_type": "source",
                "archive_key": "b" * 32,
                "module_id": "jane-outbound-compare",
                "request_id": "a" * 32,
                "file_role": "outbound_file",
                "original_filename": "source.xlsx",
                "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "data_scope": {
                    "tenant_id": TENANT_ID,
                    "user_id": USER_ID,
                    "username": "alice",
                },
            }
            response = Mock()
            response.status_code = 200
            response.json.return_value = {"ok": True, "file_id": 91}
            uploader = ExcelSmartArchiveUploader(
                ArchiveDestination(
                    mode="remote",
                    base_url="https://site.example/tos/desktop-api/",
                    token="secret-token",
                    writer_id="beijing-site",
                )
            )

            with patch(
                "modules.excel_smart_dispatch.archive_uploader.httpx.post",
                return_value=response,
            ) as post:
                result = uploader.upload(task, payload_path)

        self.assertEqual(
            post.call_args.args[0],
            "https://site.example/tos/desktop-api/api/process-history/source-files",
        )
        self.assertEqual(post.call_args.kwargs["data"]["archiveKey"], "b" * 32)
        self.assertEqual(post.call_args.kwargs["data"]["tenantId"], TENANT_ID)
        self.assertEqual(post.call_args.kwargs["data"]["actorUserId"], USER_ID)
        self.assertEqual(post.call_args.kwargs["data"]["actorUsername"], "alice")
        self.assertEqual(
            post.call_args.kwargs["headers"]["X-TOS-History-Writer-Id"],
            "beijing-site",
        )
        self.assertEqual(
            post.call_args.kwargs["headers"]["X-TOS-History-Write-Token"],
            "secret-token",
        )
        self.assertEqual(result, {})

    def test_remote_uploader_classifies_auth_failure_as_permanent(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            payload_path = Path(temp_dir) / "payload.xlsx"
            payload_path.write_bytes(b"result")
            task = {
                "artifact_type": "result",
                "archive_key": "b" * 32,
                "module_id": "jane-outbound-compare",
                "request_id": "a" * 32,
                "file_role": "result_file",
                "original_filename": "result.xlsx",
                "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            }
            response = Mock()
            response.status_code = 401
            uploader = ExcelSmartArchiveUploader(
                ArchiveDestination(
                    mode="remote",
                    base_url="https://site.example",
                    token="secret-token",
                    writer_id="beijing-site",
                )
            )

            with patch(
                "modules.excel_smart_dispatch.archive_uploader.httpx.post",
                return_value=response,
            ):
                with self.assertRaises(ArchivePermanentError):
                    uploader.upload(task, payload_path)

    def test_local_uploader_uses_idempotent_context_and_returns_download_metadata(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            payload_path = Path(temp_dir) / "payload.xlsx"
            payload_path.write_bytes(b"result")
            task = {
                "artifact_type": "result",
                "archive_key": "b" * 32,
                "module_id": "jane-outbound-compare",
                "request_id": "a" * 32,
                "file_role": "result_file",
                "original_filename": "result.xlsx",
                "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "data_scope": {
                    "tenant_id": TENANT_ID,
                    "user_id": USER_ID,
                    "username": "alice",
                },
            }
            uploader = ExcelSmartArchiveUploader(ArchiveDestination(mode="local"))
            archive_payload = {
                "resultFileId": 21,
                "resultDownloadPath": "/api/process-history/files/21/download",
                "resultDownloadBackendTarget": "local",
                "resultFile": {
                    "id": 21,
                    "filename": "result.xlsx",
                    "downloadPath": "/api/process-history/files/21/download",
                },
            }

            with patch(
                "modules.excel_smart_dispatch.archive_uploader.store_excel_result_history",
                return_value=archive_payload,
            ) as store_result:
                result = uploader.upload(task, payload_path)

        context = store_result.call_args.args[1]
        self.assertEqual(context.archive_key, "b" * 32)
        scope = store_result.call_args.kwargs["data_scope"]
        self.assertEqual(scope.tenant_id, TENANT_ID)
        self.assertEqual(scope.user_id, USER_ID)
        self.assertEqual(scope.username, "alice")
        self.assertEqual(result["result_file_id"], 21)
        self.assertEqual(result["result_download_backend_target"], "local")


if __name__ == "__main__":
    unittest.main()
