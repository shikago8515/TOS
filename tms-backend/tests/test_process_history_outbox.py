from __future__ import annotations

import json
import os
import shutil
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from modules.excel_smart_dispatch.archive_outbox import (
    ArchivePermanentError,
    ArchiveTransientError,
)
from utils.process_history_outbox import (
    ProcessHistoryArchiveConfiguration,
    ProcessHistoryArchiveUploader,
    ProcessHistoryArchiveWorker,
    ProcessHistoryOutbox,
    _outbox_root,
    _remove_directory_tree,
    get_process_history_archive_job,
    process_history_archive_readiness,
    resolve_process_history_archive_configuration,
    start_process_history_archive_worker,
    stable_process_history_archive_key,
    stop_process_history_archive_worker,
)
import utils.process_history_outbox as process_history_outbox_module
from utils.request_identity import DataScope, LEGACY_LOCAL_DATA_SCOPE


REQUEST_ID = "a" * 32
SCOPE = DataScope(
    tenant_id="11111111-1111-1111-1111-111111111111",
    user_id="22222222-2222-2222-2222-222222222222",
    username="alice",
    permissions=("tos.portal.use",),
    visibility="owner",
)


class FakeResponse:
    def __init__(self, payload: object, status_code: int = 200) -> None:
        self.payload = payload
        self.status_code = status_code

    def json(self) -> object:
        return self.payload


class SequenceUploader:
    def __init__(self, responses: list[object]) -> None:
        self.responses = list(responses)
        self.calls = 0

    def upload(self, configuration, task, payload_path):
        self.calls += 1
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


class ProcessHistoryOutboxTests(unittest.TestCase):
    def setUp(self) -> None:
        self.assertTrue(stop_process_history_archive_worker(timeout_seconds=None))
        self.addCleanup(self._stop_global_runtime)

    def _stop_global_runtime(self) -> None:
        self.assertTrue(stop_process_history_archive_worker(timeout_seconds=None))

    def test_missing_job_lookup_does_not_create_outbox_directories(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox_root = Path(temp_dir) / "not-created"
            with patch(
                "utils.process_history_outbox._outbox_root",
                return_value=outbox_root,
            ), patch("utils.process_history_outbox._runtime") as runtime:
                with self.assertRaises(FileNotFoundError):
                    get_process_history_archive_job(REQUEST_ID, SCOPE)

            self.assertFalse(outbox_root.exists())
            runtime.assert_not_called()

    def test_failure_manifests_count_toward_queue_capacity(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox = ProcessHistoryOutbox(
                Path(temp_dir) / "outbox",
                max_bytes=4096,
            )
            rejected = False
            for index in range(32):
                request_id = f"{index:032x}"
                try:
                    outbox.enqueue_failure(
                        module_id="excel-jane",
                        request_id=request_id,
                        message="failed",
                        duration_ms=1,
                        data_scope=SCOPE,
                    )
                except ValueError as exc:
                    self.assertIn("缓存空间不足", str(exc))
                    rejected = True
                    break

            self.assertTrue(rejected)
            stats = outbox.stats()
            self.assertEqual(stats["payload_bytes"], stats["queue_bytes"])
            self.assertLessEqual(stats["queue_bytes"], stats["max_bytes"])

    def test_directory_tree_cleanup_retries_transient_windows_not_empty(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            target = Path(temp_dir) / "outbox"
            target.mkdir()
            (target / "manifest.json").write_text("{}", encoding="utf-8")
            original_rmtree = shutil.rmtree
            call_count = 0

            def transient_rmtree(path: Path) -> None:
                nonlocal call_count
                call_count += 1
                if call_count == 1:
                    error = OSError(145, "directory not empty")
                    error.winerror = 145  # type: ignore[attr-defined]
                    raise error
                original_rmtree(path)

            with patch(
                "utils.process_history_outbox.shutil.rmtree",
                side_effect=transient_rmtree,
            ):
                _remove_directory_tree(target)

            self.assertEqual(call_count, 2)
            self.assertFalse(target.exists())

    def test_stats_include_interrupted_staging_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            staging_dir = outbox.jobs_root / f".{REQUEST_ID}.staging"
            staging_dir.mkdir(parents=True)
            (staging_dir / "payload.xlsx").write_bytes(b"staging payload")

            stats = outbox.stats()

            self.assertGreaterEqual(stats["queue_bytes"], len(b"staging payload"))
            self.assertEqual(stats["payload_bytes"], stats["queue_bytes"])

    def test_startup_recovery_promotes_complete_staging_result_task(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source = Path(temp_dir) / "result.xlsx"
            source.write_bytes(b"workbook")
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            spool = outbox.enqueue_result(
                module_id="excel-jane",
                request_id=REQUEST_ID,
                file_path=source,
                original_filename="result.xlsx",
                content_type="application/octet-stream",
                data_scope=SCOPE,
            )
            request_dir = outbox.jobs_root / REQUEST_ID
            task_dir = request_dir / spool.archive_key
            staging_dir = request_dir / f".staging-{spool.archive_key}"
            os.replace(task_dir, staging_dir)

            self.assertEqual(outbox.recover_interrupted_tasks(), 1)

            self.assertTrue(task_dir.is_dir())
            self.assertFalse(staging_dir.exists())
            self.assertEqual(outbox.get_request_status(REQUEST_ID)["status"], "queued")
            stats = outbox.stats()
            self.assertEqual(stats["staging_task_count"], 0)
            self.assertEqual(stats["corrupt_manifest_count"], 0)

    def test_startup_recovery_replaces_corrupt_formal_task_with_valid_staging(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            spool = outbox.enqueue_failure(
                module_id="excel-jane",
                request_id=REQUEST_ID,
                message="failed",
                duration_ms=1,
                data_scope=SCOPE,
            )
            request_dir = outbox.jobs_root / REQUEST_ID
            task_dir = request_dir / spool.archive_key
            staging_dir = request_dir / f".staging-{spool.archive_key}"
            os.replace(task_dir, staging_dir)
            task_dir.mkdir()
            (task_dir / "manifest.json").write_text("{broken", encoding="utf-8")

            self.assertEqual(outbox.recover_interrupted_tasks(), 1)

            self.assertFalse(staging_dir.exists())
            self.assertEqual(outbox.get_request_status(REQUEST_ID)["status"], "queued")
            self.assertEqual(outbox.stats()["corrupt_manifest_count"], 0)

    def test_startup_recovery_cleans_old_incomplete_and_corrupt_staging(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            request_dir = outbox.jobs_root / REQUEST_ID
            incomplete_dir = request_dir / f".staging-{'b' * 32}"
            corrupt_dir = request_dir / f".staging-{'c' * 32}"
            invalid_name_dir = request_dir / ".staging-invalid"
            incomplete_dir.mkdir(parents=True)
            (incomplete_dir / "payload.xlsx").write_bytes(b"orphan")
            old_timestamp = (datetime.now(UTC) - timedelta(days=30)).timestamp()
            os.utime(incomplete_dir, (old_timestamp, old_timestamp))
            corrupt_dir.mkdir()
            (corrupt_dir / "manifest.json").write_text(
                '{"private": "C:\\\\private\\\\secret.xlsx"',
                encoding="utf-8",
            )
            invalid_name_dir.mkdir()
            (invalid_name_dir / "payload.xlsx").write_bytes(b"invalid name")

            self.assertEqual(outbox.recover_interrupted_tasks(), 0)

            self.assertFalse(incomplete_dir.exists())
            self.assertFalse(corrupt_dir.exists())
            self.assertFalse(invalid_name_dir.exists())
            stats = outbox.stats()
            self.assertEqual(stats["staging_task_count"], 0)
            self.assertEqual(stats["queue_bytes"], 0)

    def test_staging_promotion_failure_is_visible_and_retried(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            spool = outbox.enqueue_failure(
                module_id="excel-jane",
                request_id=REQUEST_ID,
                message="failed",
                duration_ms=1,
                data_scope=SCOPE,
            )
            request_dir = outbox.jobs_root / REQUEST_ID
            task_dir = request_dir / spool.archive_key
            staging_dir = request_dir / f".staging-{spool.archive_key}"
            os.replace(task_dir, staging_dir)
            worker = ProcessHistoryArchiveWorker(outbox=outbox)

            with patch(
                "utils.process_history_outbox.os.replace",
                side_effect=PermissionError("locked"),
            ):
                self.assertEqual(outbox.recover_interrupted_tasks(), 0)

            with patch(
                "utils.process_history_outbox.resolve_process_history_archive_configuration",
                return_value=ProcessHistoryArchiveConfiguration(mode="local"),
            ), patch(
                "utils.process_history_outbox._outbox_root",
                return_value=outbox.root,
            ), patch(
                "utils.process_history_outbox._runtime_outbox",
                outbox,
            ), patch(
                "utils.process_history_outbox._runtime_worker",
                worker,
            ):
                readiness = process_history_archive_readiness()

            self.assertFalse(readiness["ready"])
            self.assertEqual(readiness["issue_code"], "outbox_staging_recovery_pending")
            self.assertEqual(readiness["staging_task_count"], 1)
            self.assertEqual(outbox.recover_interrupted_tasks(), 1)
            self.assertTrue(task_dir.is_dir())
            self.assertFalse(staging_dir.exists())

    def test_corrupt_formal_manifest_is_explicit_in_status_and_readiness(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            request_dir = outbox.jobs_root / REQUEST_ID
            task_dir = request_dir / ("d" * 32)
            task_dir.mkdir(parents=True)
            (task_dir / "manifest.json").write_text(
                '{"private": "C:\\\\private\\\\secret.xlsx"',
                encoding="utf-8",
            )
            worker = ProcessHistoryArchiveWorker(outbox=outbox)
            configuration = ProcessHistoryArchiveConfiguration(mode="local")

            stats = outbox.stats()
            status = outbox.get_request_status(REQUEST_ID)
            with patch(
                "utils.process_history_outbox.resolve_process_history_archive_configuration",
                return_value=configuration,
            ), patch(
                "utils.process_history_outbox._outbox_root",
                return_value=outbox.root,
            ), patch(
                "utils.process_history_outbox._runtime_outbox",
                outbox,
            ), patch(
                "utils.process_history_outbox._runtime_worker",
                worker,
            ):
                readiness = process_history_archive_readiness()

            self.assertEqual(stats["corrupt_manifest_count"], 1)
            self.assertEqual(stats["outstanding_count"], 1)
            self.assertEqual(status["status"], "failed")
            self.assertEqual(status["issue_code"], "outbox_manifest_corrupt")
            self.assertEqual(status["corrupt_manifest_count"], 1)
            self.assertFalse(readiness["ready"])
            self.assertEqual(readiness["issue_code"], "outbox_manifest_corrupt")
            self.assertEqual(readiness["corrupt_manifest_count"], 1)
            self.assertNotIn("secret.xlsx", str(readiness))
            self.assertNotIn("private", str(readiness))

    def test_outbox_defaults_to_ignored_backend_data_directory(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            root = _outbox_root()

        backend_root = Path(__file__).resolve().parents[1]
        self.assertEqual(
            root,
            (backend_root / "backend-data" / "process-history-outbox").resolve(),
        )

    def test_disabled_lifecycle_does_not_create_outbox_runtime(self) -> None:
        disabled = ProcessHistoryArchiveConfiguration(
            mode="disabled",
            issue_code="archive_disabled",
        )
        with patch(
            "utils.process_history_outbox.resolve_process_history_archive_configuration",
            return_value=disabled,
        ), patch("utils.process_history_outbox._runtime") as runtime:
            start_process_history_archive_worker()

        runtime.assert_not_called()

    def test_global_lifecycle_stop_waits_for_worker_and_releases_runtime(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox_root = Path(temp_dir) / "outbox"
            configuration = ProcessHistoryArchiveConfiguration(mode="local")
            with patch(
                "utils.process_history_outbox.resolve_process_history_archive_configuration",
                return_value=configuration,
            ), patch(
                "utils.process_history_outbox._outbox_root",
                return_value=outbox_root,
            ):
                start_process_history_archive_worker()
                worker = process_history_outbox_module._runtime_worker
                self.assertIsNotNone(worker)
                self.assertTrue(worker.is_running)
                self.assertTrue(
                    stop_process_history_archive_worker(timeout_seconds=None)
                )

            self.assertFalse(worker.is_running)
            self.assertIsNone(process_history_outbox_module._runtime_worker)
            self.assertIsNone(process_history_outbox_module._runtime_outbox)

    def test_disabled_readiness_does_not_create_missing_outbox_directory(self) -> None:
        disabled = ProcessHistoryArchiveConfiguration(
            mode="disabled",
            issue_code="archive_disabled",
        )
        with tempfile.TemporaryDirectory() as temp_dir, patch(
            "utils.process_history_outbox.resolve_process_history_archive_configuration",
            return_value=disabled,
        ), patch(
            "utils.process_history_outbox._outbox_root",
            return_value=Path(temp_dir) / "not-created",
        ), patch(
            "utils.process_history_outbox._runtime_outbox",
            None,
        ), patch(
            "utils.process_history_outbox._runtime_worker",
            None,
        ), patch("utils.process_history_outbox._runtime") as runtime:
            readiness = process_history_archive_readiness()

        self.assertEqual(readiness["mode"], "disabled")
        self.assertEqual(readiness["worker"], "stopped")
        self.assertEqual(readiness["queued_count"], 0)
        runtime.assert_not_called()

    def test_disabled_readiness_does_not_create_jobs_under_existing_empty_root(self) -> None:
        disabled = ProcessHistoryArchiveConfiguration(
            mode="disabled",
            issue_code="archive_disabled",
        )
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox_root = Path(temp_dir) / "existing-root"
            outbox_root.mkdir()
            with patch(
                "utils.process_history_outbox.resolve_process_history_archive_configuration",
                return_value=disabled,
            ), patch(
                "utils.process_history_outbox._outbox_root",
                return_value=outbox_root,
            ), patch(
                "utils.process_history_outbox._runtime_outbox",
                None,
            ), patch(
                "utils.process_history_outbox._runtime_worker",
                None,
            ), patch("utils.process_history_outbox._runtime") as runtime:
                readiness = process_history_archive_readiness()

            self.assertEqual(readiness["mode"], "disabled")
            self.assertFalse((outbox_root / "jobs").exists())
            runtime.assert_not_called()

    def test_archive_mode_defaults_disabled_and_requires_https_remote(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            default = resolve_process_history_archive_configuration()
        self.assertEqual(default.mode, "disabled")
        self.assertFalse(default.is_ready)
        self.assertEqual(default.issue_code, "archive_disabled")

        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_ARCHIVE_MODE": "remote",
            "TOS_PROCESS_HISTORY_ARCHIVE_URL": (
                "http://site.example/api/process-history/result-files"
            ),
            "TOS_PROCESS_HISTORY_ARCHIVE_TOKEN": "secret",
            "TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID": "site-a",
        }, clear=True):
            insecure = resolve_process_history_archive_configuration()
        self.assertEqual(insecure.mode, "remote")
        self.assertFalse(insecure.is_ready)
        self.assertEqual(insecure.issue_code, "archive_url_invalid")

        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_ARCHIVE_MODE": "remote",
            "TOS_PROCESS_HISTORY_ARCHIVE_URL": (
                "https://site.example/api/process-history/result-files?target=other"
            ),
            "TOS_PROCESS_HISTORY_ARCHIVE_TOKEN": "secret",
            "TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID": "site-a",
        }, clear=True):
            ambiguous = resolve_process_history_archive_configuration()
        self.assertEqual(ambiguous.issue_code, "archive_url_invalid")

        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_ARCHIVE_MODE": "remote",
        }, clear=True):
            incomplete = resolve_process_history_archive_configuration()
        self.assertEqual(incomplete.mode, "remote")
        self.assertFalse(incomplete.is_ready)
        self.assertEqual(incomplete.issue_code, "archive_config_incomplete")

    def test_archive_mode_accepts_complete_https_remote_and_legacy_local(self) -> None:
        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_ARCHIVE_MODE": "remote",
            "TOS_PROCESS_HISTORY_ARCHIVE_URL": (
                "https://site.example/api/process-history/result-files"
            ),
            "TOS_PROCESS_HISTORY_ARCHIVE_TOKEN": "secret",
            "TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID": "site-a",
        }, clear=True):
            remote = resolve_process_history_archive_configuration()
        self.assertTrue(remote.is_ready)
        self.assertEqual(remote.issue_code, "")

        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE": "false",
        }, clear=True):
            legacy_local = resolve_process_history_archive_configuration()
        self.assertEqual(legacy_local.mode, "local")
        self.assertTrue(legacy_local.is_ready)
        self.assertTrue(legacy_local.legacy_configuration)

    def test_server_write_token_alone_does_not_enable_local_archive(self) -> None:
        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_WRITE_TOKEN": "receiver-only-token",
        }, clear=True):
            configuration = resolve_process_history_archive_configuration()

        self.assertEqual(configuration.mode, "disabled")
        self.assertFalse(configuration.is_ready)
        self.assertFalse(configuration.legacy_configuration)
        self.assertEqual(configuration.issue_code, "archive_disabled")

    def test_result_enqueue_is_idempotent_and_uses_stable_archive_key(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source = Path(temp_dir) / "result.xlsx"
            source.write_bytes(b"workbook")
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            first = outbox.enqueue_result(
                module_id="excel-jane",
                request_id=REQUEST_ID,
                file_path=source,
                original_filename="result.xlsx",
                content_type="application/octet-stream",
                data_scope=SCOPE,
                history_record={
                    "output_file": "C:\\private\\generated-result.xlsx",
                    "input_files": [
                        "/srv/private/source-a.xlsx",
                        "C:\\private\\source-b.xlsx",
                    ],
                },
            )
            second = outbox.enqueue_result(
                module_id="excel-jane",
                request_id=REQUEST_ID,
                file_path=source,
                original_filename="result.xlsx",
                content_type="application/octet-stream",
                data_scope=SCOPE,
            )

            self.assertEqual(first.archive_key, second.archive_key)
            self.assertEqual(second.spool_method, "existing")
            self.assertEqual(
                first.archive_key,
                stable_process_history_archive_key(
                    module_id="excel-jane",
                    request_id=REQUEST_ID,
                    job_type="result",
                    original_filename="result.xlsx",
                ),
            )
            task_dirs = list((outbox.jobs_root / REQUEST_ID).iterdir())
            self.assertEqual(len(task_dirs), 1)
            self.assertTrue((task_dirs[0] / "payload.xlsx").is_file())
            manifest = json.loads(
                (task_dirs[0] / "manifest.json").read_text(encoding="utf-8")
            )
            self.assertEqual(
                manifest["history_record"]["output_file"],
                "generated-result.xlsx",
            )
            self.assertNotIn("C:\\private", json.dumps(manifest))
            self.assertNotIn("/srv/private", json.dumps(manifest))
            self.assertEqual(
                manifest["history_record"]["input_files"],
                ["source-a.xlsx", "source-b.xlsx"],
            )

    def test_failure_task_has_no_payload_and_sanitizes_public_message(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            result = outbox.enqueue_failure(
                module_id="excel-jane",
                request_id=REQUEST_ID,
                message="token=secret C:\\private\\result.xlsx",
                duration_ms=-10,
                data_scope=SCOPE,
            )
            task_dir = outbox.jobs_root / REQUEST_ID / result.archive_key
            manifest = json.loads((task_dir / "manifest.json").read_text(encoding="utf-8"))

            self.assertEqual(manifest["job_type"], "failure")
            self.assertEqual(manifest["payload_name"], "")
            self.assertEqual(manifest["history_record"]["duration_ms"], 0)
            self.assertNotIn("secret", manifest["history_record"]["message"])
            self.assertNotIn("C:\\private", manifest["history_record"]["message"])

    def test_worker_recovers_and_retries_transient_failure(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source = Path(temp_dir) / "result.xlsx"
            source.write_bytes(b"workbook")
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            spool = outbox.enqueue_result(
                module_id="excel-jane",
                request_id=REQUEST_ID,
                file_path=source,
                original_filename="result.xlsx",
                content_type="application/octet-stream",
                data_scope=SCOPE,
            )
            task_dir = outbox.jobs_root / REQUEST_ID / spool.archive_key
            task = outbox._read_manifest(task_dir)
            task["status"] = "processing"
            outbox.update_task(task_dir, task)
            self.assertEqual(outbox.recover_interrupted_tasks(), 1)

            uploader = SequenceUploader([
                ArchiveTransientError("temporary"),
                {
                    "result_file_id": 42,
                    "result_download_path": "/api/process-history/files/42/download",
                    "result_download_backend_target": "local",
                },
            ])
            worker = ProcessHistoryArchiveWorker(outbox=outbox)
            worker.uploader = uploader  # type: ignore[assignment]
            configuration = ProcessHistoryArchiveConfiguration(mode="local")
            with patch(
                "utils.process_history_outbox.resolve_process_history_archive_configuration",
                return_value=configuration,
            ):
                self.assertTrue(worker.process_once())
                waiting = outbox._read_manifest(task_dir)
                self.assertEqual(waiting["status"], "retry_wait")
                waiting["next_retry_at"] = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
                outbox.update_task(task_dir, waiting)
                self.assertTrue(worker.process_once())

            completed = outbox.get_request_status(REQUEST_ID)
            self.assertEqual(completed["status"], "completed")
            self.assertEqual(completed["result_file_id"], 42)
            self.assertFalse((task_dir / "payload.xlsx").exists())

    def test_result_task_retries_when_archive_response_is_incomplete(self) -> None:
        incomplete_responses = (
            {
                "result_download_path": "/api/process-history/files/42/download",
            },
            {
                "result_file_id": 42,
            },
            {
                "result_file_id": 42,
                "result_download_path": "https://site.example/api/process-history/files/42/download",
            },
            {
                "result_file_id": 42,
                "result_download_path": "/api/process-history/files/43/download",
            },
            {
                "result_file_id": 42.5,
                "result_download_path": "/api/process-history/files/42/download",
            },
            {
                "result_file_id": 42,
                "result_download_path": "%2Fapi%2Fprocess-history%2Ffiles%2F42%2Fdownload",
            },
        )
        for index, response in enumerate(incomplete_responses):
            with self.subTest(response=response), tempfile.TemporaryDirectory() as temp_dir:
                request_id = f"{index + 1:x}" * 32
                source = Path(temp_dir) / "result.xlsx"
                source.write_bytes(b"workbook")
                outbox_root = Path(temp_dir) / "outbox"
                try:
                    outbox = ProcessHistoryOutbox(outbox_root)
                    spool = outbox.enqueue_result(
                        module_id="excel-jane",
                        request_id=request_id,
                        file_path=source,
                        original_filename="result.xlsx",
                        content_type="application/octet-stream",
                        data_scope=SCOPE,
                    )
                    task_dir = outbox.jobs_root / request_id / spool.archive_key
                    worker = ProcessHistoryArchiveWorker(outbox=outbox)
                    worker.uploader = SequenceUploader([response])  # type: ignore[assignment]
                    with patch(
                        "utils.process_history_outbox.resolve_process_history_archive_configuration",
                        return_value=ProcessHistoryArchiveConfiguration(mode="local"),
                    ):
                        self.assertTrue(worker.process_once())

                    manifest = outbox._read_manifest(task_dir)
                    self.assertEqual(manifest["status"], "retry_wait")
                    self.assertTrue((task_dir / "payload.xlsx").is_file())
                finally:
                    _remove_directory_tree(outbox_root)

    def test_result_task_retries_when_completion_cannot_persist_or_unlink(self) -> None:
        for failure_point in ("complete", "unlink"):
            with self.subTest(failure_point=failure_point), tempfile.TemporaryDirectory() as temp_dir:
                source = Path(temp_dir) / "result.xlsx"
                source.write_bytes(b"workbook")
                outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
                spool = outbox.enqueue_result(
                    module_id="excel-jane",
                    request_id=REQUEST_ID,
                    file_path=source,
                    original_filename="result.xlsx",
                    content_type="application/octet-stream",
                    data_scope=SCOPE,
                )
                task_dir = outbox.jobs_root / REQUEST_ID / spool.archive_key
                worker = ProcessHistoryArchiveWorker(outbox=outbox)
                worker.uploader = SequenceUploader([{
                    "result_file_id": 42,
                    "result_download_path": "/api/process-history/files/42/download",
                    "result_download_backend_target": "local",
                }])  # type: ignore[assignment]
                failure_patch = (
                    patch.object(outbox, "complete_task", side_effect=PermissionError("denied"))
                    if failure_point == "complete"
                    else patch.object(Path, "unlink", side_effect=PermissionError("denied"))
                )
                with patch(
                    "utils.process_history_outbox.resolve_process_history_archive_configuration",
                    return_value=ProcessHistoryArchiveConfiguration(mode="local"),
                ), failure_patch:
                    self.assertTrue(worker.process_once())

                manifest = outbox._read_manifest(task_dir)
                self.assertEqual(manifest["status"], "retry_wait")
                self.assertTrue((task_dir / "payload.xlsx").is_file())

    def test_worker_loop_survives_unhandled_iteration_and_cleanup_errors(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source = Path(temp_dir) / "result.xlsx"
            source.write_bytes(b"workbook")
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            spool = outbox.enqueue_result(
                module_id="excel-jane",
                request_id=REQUEST_ID,
                file_path=source,
                original_filename="result.xlsx",
                content_type="application/octet-stream",
                data_scope=SCOPE,
            )
            task_dir = outbox.jobs_root / REQUEST_ID / spool.archive_key
            task = outbox._read_manifest(task_dir)
            task["status"] = "processing"
            task["attempts"] = 1
            outbox.update_task(task_dir, task)
            worker = ProcessHistoryArchiveWorker(
                outbox=outbox,
                poll_interval_seconds=0.1,
            )
            call_count = 0

            def process_once() -> bool:
                nonlocal call_count
                call_count += 1
                if call_count == 1:
                    raise PermissionError("manifest denied")
                worker._stop_event.set()
                return False

            with patch.object(worker, "process_once", side_effect=process_once), patch.object(
                worker,
                "_cleanup_completed",
                side_effect=PermissionError("cleanup denied"),
            ):
                worker._run()

            self.assertEqual(call_count, 2)
            recovered = outbox._read_manifest(task_dir)
            self.assertEqual(recovered["status"], "retry_wait")
            self.assertTrue(recovered["next_retry_at"])
            self.assertTrue((task_dir / "payload.xlsx").is_file())

    def test_worker_start_and_global_lifecycle_are_non_blocking_on_filesystem_errors(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            worker = ProcessHistoryArchiveWorker(outbox=outbox)
            with patch.object(
                outbox,
                "recover_interrupted_tasks",
                side_effect=PermissionError("recover denied"),
            ), patch.object(
                worker,
                "_cleanup_completed",
                side_effect=PermissionError("cleanup denied"),
            ), patch("utils.process_history_outbox.threading.Thread.start") as thread_start:
                worker.start()

            thread_start.assert_called_once()

        with patch(
            "utils.process_history_outbox.resolve_process_history_archive_configuration",
            return_value=ProcessHistoryArchiveConfiguration(mode="local"),
        ), patch(
            "utils.process_history_outbox._runtime",
            side_effect=PermissionError("runtime denied"),
        ):
            start_process_history_archive_worker()

    def test_worker_keeps_permanent_failure_for_manual_retry(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            spool = outbox.enqueue_failure(
                module_id="excel-jane",
                request_id=REQUEST_ID,
                message="输入格式无效",
                duration_ms=1,
                data_scope=SCOPE,
            )
            worker = ProcessHistoryArchiveWorker(outbox=outbox)
            worker.uploader = SequenceUploader([ArchivePermanentError("rejected")])  # type: ignore[assignment]
            with patch(
                "utils.process_history_outbox.resolve_process_history_archive_configuration",
                return_value=ProcessHistoryArchiveConfiguration(mode="local"),
            ):
                self.assertTrue(worker.process_once())
            self.assertEqual(outbox.get_request_status(REQUEST_ID)["status"], "failed")
            self.assertEqual(outbox.retry_request(REQUEST_ID)["status"], "queued")
            self.assertTrue((outbox.jobs_root / REQUEST_ID / spool.archive_key).is_dir())

    def test_outbox_scope_check_hides_other_owner(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            outbox = ProcessHistoryOutbox(Path(temp_dir) / "outbox")
            outbox.enqueue_failure(
                module_id="excel-jane",
                request_id=REQUEST_ID,
                message="failed",
                duration_ms=1,
                data_scope=SCOPE,
            )
            other_owner = DataScope(
                tenant_id=SCOPE.tenant_id,
                user_id="33333333-3333-3333-3333-333333333333",
                username="bob",
                permissions=("tos.portal.use",),
                visibility="owner",
            )
            self.assertTrue(outbox.request_belongs_to_scope(REQUEST_ID, SCOPE))
            self.assertFalse(outbox.request_belongs_to_scope(REQUEST_ID, other_owner))
            self.assertTrue(outbox.request_belongs_to_scope(REQUEST_ID, LEGACY_LOCAL_DATA_SCOPE))

    def test_remote_uploader_never_forwards_terminal_user_scope(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            payload_path = Path(temp_dir) / "payload.xlsx"
            payload_path.write_bytes(b"workbook")
            task = {
                "archive_key": "b" * 32,
                "module_id": "excel-jane",
                "request_id": REQUEST_ID,
                "job_type": "result",
                "original_filename": "result.xlsx",
                "content_type": "application/octet-stream",
                "data_scope": {
                    "tenant_id": SCOPE.tenant_id,
                    "user_id": SCOPE.user_id,
                    "username": SCOPE.username,
                },
                "history_record": {},
            }
            response = FakeResponse({
                "result_file_id": 42,
                "result_download_path": "/api/process-history/files/42/download",
                "result_download_backend_target": "local",
                "result_file": {
                    "id": 42,
                    "downloadPath": "/api/process-history/files/42/download",
                    "target": "local",
                    "backendTarget": "local",
                    "downloadBackendTarget": "local",
                },
            })
            configuration = ProcessHistoryArchiveConfiguration(
                mode="remote",
                archive_url="https://site.example/api/process-history/result-files",
                token="secret",
                writer_id="site-a",
            )
            with patch(
                "utils.process_history_outbox.httpx.post",
                return_value=response,
            ) as post:
                result = ProcessHistoryArchiveUploader().upload(
                    configuration,
                    task,
                    payload_path,
                )

        form_data = post.call_args.kwargs["data"]
        self.assertNotIn("tenantId", form_data)
        self.assertNotIn("actorUserId", form_data)
        self.assertNotIn("actorUsername", form_data)
        self.assertEqual(form_data["archiveKey"], "b" * 32)
        self.assertEqual(result["result_file_id"], 42)
        self.assertEqual(result["result_download_backend_target"], "remote")
        result_file = result["result_file"]
        self.assertIsInstance(result_file, dict)
        assert isinstance(result_file, dict)
        self.assertEqual(result_file["target"], "remote")
        self.assertEqual(result_file["backendTarget"], "remote")
        self.assertEqual(result_file["downloadBackendTarget"], "remote")

    def test_result_uploader_rejects_missing_or_empty_payload_before_archive(self) -> None:
        task = {
            "archive_key": "b" * 32,
            "module_id": "excel-jane",
            "request_id": REQUEST_ID,
            "job_type": "result",
            "original_filename": "result.xlsx",
            "content_type": "application/octet-stream",
            "history_record": {},
        }
        with tempfile.TemporaryDirectory() as temp_dir:
            missing_path = Path(temp_dir) / "missing.xlsx"
            empty_path = Path(temp_dir) / "empty.xlsx"
            empty_path.write_bytes(b"")
            with patch("utils.process_history_outbox.httpx.post") as post:
                for mode, payload_path in (
                    ("local", missing_path),
                    ("local", empty_path),
                    ("remote", missing_path),
                    ("remote", empty_path),
                ):
                    configuration = ProcessHistoryArchiveConfiguration(
                        mode=mode,
                        archive_url="https://site.example/api/process-history/result-files",
                        token="secret",
                        writer_id="site-a",
                    )
                    with self.subTest(mode=mode, payload_path=payload_path.name):
                        with self.assertRaises(ArchivePermanentError):
                            ProcessHistoryArchiveUploader().upload(configuration, task, payload_path)
                post.assert_not_called()

    def test_remote_failure_uploader_validates_acknowledgement(self) -> None:
        configuration = ProcessHistoryArchiveConfiguration(
            mode="remote",
            archive_url="https://site.example/api/process-history/result-files",
            token="secret",
            writer_id="site-a",
        )
        task = {
            "archive_key": "c" * 32,
            "module_id": "excel-jane",
            "request_id": REQUEST_ID,
            "job_type": "failure",
            "history_record": {"message": "failed", "duration_ms": 12},
        }
        invalid_payloads = (
            {"ok": False, "record": {"id": REQUEST_ID}},
            {"ok": True, "record": {"id": "wrong"}},
            ["unexpected"],
        )
        for payload in invalid_payloads:
            with self.subTest(payload=payload), patch(
                "utils.process_history_outbox.httpx.post",
                return_value=FakeResponse(payload),
            ):
                with self.assertRaises(ArchiveTransientError):
                    ProcessHistoryArchiveUploader().upload(
                        configuration,
                        task,
                        None,
                    )

        with patch(
            "utils.process_history_outbox.httpx.post",
            return_value=FakeResponse({"ok": True, "record": {"id": REQUEST_ID}}),
        ):
            self.assertEqual(
                ProcessHistoryArchiveUploader().upload(configuration, task, None),
                {},
            )


if __name__ == "__main__":
    unittest.main()
