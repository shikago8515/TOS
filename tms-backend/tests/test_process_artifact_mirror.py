from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from modules.excel_smart_dispatch.archive_outbox import ExcelSmartArchiveOutbox
from utils import excel_result_history, process_artifact_mirror


class ProcessArtifactMirrorTests(unittest.TestCase):
    def test_disabled_mirror_does_not_enqueue(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            source = Path(temp_dir) / "source.pdf"
            source.write_bytes(b"pdf")
            outbox = ExcelSmartArchiveOutbox(
                Path(temp_dir) / "outbox",
                allowed_extensions={".pdf"},
            )
            with patch.dict(os.environ, {}, clear=False), patch.object(
                process_artifact_mirror,
                "process_artifact_mirror_outbox",
                outbox,
            ):
                os.environ.pop(process_artifact_mirror.MIRROR_ENABLED_ENV, None)
                queued = process_artifact_mirror.enqueue_process_source_mirror(
                    module_id="pdf-draft-packing-compare",
                    request_id="a" * 32,
                    file_role="draft_pdf",
                    file_path=source,
                    original_filename="source.pdf",
                    content_type="application/pdf",
                )

            self.assertFalse(queued)
            self.assertEqual(list(outbox.jobs_root.iterdir()), [])

    def test_enabled_mirror_spools_pdf_and_starts_worker(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            source = Path(temp_dir) / "source.pdf"
            source.write_bytes(b"pdf")
            outbox = ExcelSmartArchiveOutbox(
                Path(temp_dir) / "outbox",
                allowed_extensions={".pdf"},
            )
            worker = Mock()
            with patch.dict(
                os.environ,
                {process_artifact_mirror.MIRROR_ENABLED_ENV: "true"},
                clear=False,
            ), patch.object(
                process_artifact_mirror,
                "process_artifact_mirror_outbox",
                outbox,
            ), patch.object(
                process_artifact_mirror,
                "process_artifact_mirror_worker",
                worker,
            ):
                queued = process_artifact_mirror.enqueue_process_source_mirror(
                    module_id="pdf-draft-packing-compare",
                    request_id="b" * 32,
                    file_role="draft_pdf",
                    file_path=source,
                    original_filename="source.pdf",
                    content_type="application/pdf",
                )

            self.assertTrue(queued)
            worker.start.assert_called_once_with()
            manifest_path = next((outbox.jobs_root / ("b" * 32)).glob("*/manifest.json"))
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            self.assertEqual(manifest["artifact_type"], "source")
            self.assertEqual(manifest["payload_name"], "payload.pdf")
            self.assertNotIn("token", manifest_path.read_text(encoding="utf-8").lower())

    def test_result_history_enqueues_mirror_without_replacing_local_archive(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
            result_path = Path(temp_dir) / "result.xlsx"
            result_path.write_bytes(b"result")
            archive_payload = {
                "resultFileId": 7,
                "resultDownloadPath": "/api/process-history/files/7/download",
                "historyWarnings": [],
            }
            with patch.object(
                process_artifact_mirror,
                "enqueue_process_result_mirror",
                return_value=True,
            ) as enqueue_mirror, patch.object(
                excel_result_history,
                "store_excel_result_history",
                return_value=archive_payload,
            ) as store_local, patch.dict(os.environ, {}, clear=False):
                os.environ.pop(excel_result_history.REMOTE_ARCHIVE_URL_ENV, None)
                os.environ.pop(excel_result_history.REMOTE_ARCHIVE_TOKEN_ENV, None)
                os.environ.pop(excel_result_history.DISABLE_LOCAL_ARCHIVE_ENV, None)
                response = excel_result_history.archive_excel_result_history(
                    file_path=result_path,
                    module_id="jane",
                    request_id="c" * 32,
                    original_filename="result.xlsx",
                )

            enqueue_mirror.assert_called_once()
            store_local.assert_called_once()
            self.assertEqual(response, archive_payload)

    def test_start_reports_incomplete_enabled_configuration(self) -> None:
        destination = process_artifact_mirror.ArchiveDestination(
            mode="remote",
            base_url="https://mirror.example.test",
            token="private-token",
        )
        worker = Mock()
        with patch.dict(
            os.environ,
            {process_artifact_mirror.MIRROR_ENABLED_ENV: "true"},
            clear=False,
        ), patch.object(
            process_artifact_mirror,
            "process_artifact_mirror_destination",
            destination,
        ), patch.object(
            process_artifact_mirror,
            "process_artifact_mirror_worker",
            worker,
        ), patch.object(process_artifact_mirror.logger, "error") as log_error:
            process_artifact_mirror.start_process_artifact_mirror_worker()

        log_error.assert_called_once()
        worker.start.assert_called_once_with()

    def test_mirror_destination_requires_and_loads_writer_id(self) -> None:
        with patch.dict(os.environ, {
            process_artifact_mirror.MIRROR_BASE_URL_ENV: "https://mirror.example.test",
            process_artifact_mirror.MIRROR_TOKEN_ENV: "private-token",
            process_artifact_mirror.MIRROR_WRITER_ID_ENV: "beijing-site",
        }, clear=True):
            destination = process_artifact_mirror._mirror_destination_from_environment()

        self.assertTrue(destination.is_ready)
        self.assertEqual(destination.writer_id, "beijing-site")


if __name__ == "__main__":
    unittest.main()
