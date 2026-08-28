from __future__ import annotations

import logging
import os
from pathlib import Path

from modules.excel_smart_dispatch.archive_outbox import (
    DEFAULT_MAX_BYTES,
    ArchiveDestination,
    ExcelSmartArchiveOutbox,
    ExcelSmartArchiveWorker,
)
from modules.excel_smart_dispatch.archive_uploader import ExcelSmartArchiveUploader
from utils.request_identity import DataScope, current_request_data_scope


logger = logging.getLogger(__name__)

MIRROR_ENABLED_ENV = "TOS_PROCESS_ARTIFACT_MIRROR_ENABLED"
MIRROR_BASE_URL_ENV = "TOS_PROCESS_ARTIFACT_MIRROR_BASE_URL"
MIRROR_TOKEN_ENV = "TOS_PROCESS_ARTIFACT_MIRROR_TOKEN"
MIRROR_WRITER_ID_ENV = "TOS_PROCESS_ARTIFACT_MIRROR_WRITER_ID"
MIRROR_OUTBOX_MAX_BYTES_ENV = "TOS_PROCESS_ARTIFACT_MIRROR_OUTBOX_MAX_BYTES"
MIRROR_ENABLED_VALUES = frozenset({"1", "true", "yes", "on", "enabled"})
MIRROR_ALLOWED_EXTENSIONS = frozenset({".xls", ".xlsx", ".xlsm", ".pdf"})


def process_artifact_mirror_enabled() -> bool:
    raw_value = os.environ.get(MIRROR_ENABLED_ENV, "")
    return str(raw_value or "").strip().lower() in MIRROR_ENABLED_VALUES


def _positive_int_environment(name: str, default: int) -> int:
    try:
        return max(0, int(os.environ.get(name, str(default))))
    except ValueError:
        logger.warning("Invalid integer environment value: %s", name)
        return default


def _mirror_destination_from_environment() -> ArchiveDestination:
    return ArchiveDestination(
        mode="remote",
        base_url=os.environ.get(MIRROR_BASE_URL_ENV, "").strip(),
        token=os.environ.get(MIRROR_TOKEN_ENV, "").strip(),
        writer_id=os.environ.get(MIRROR_WRITER_ID_ENV, "").strip(),
    )


BACKEND_DATA_DIR = Path(
    os.environ.get("TMS_BACKEND_DATA_DIR", Path(__file__).resolve().parents[1])
).resolve()

process_artifact_mirror_outbox = ExcelSmartArchiveOutbox(
    BACKEND_DATA_DIR / "process-artifact-mirror-outbox",
    max_bytes=_positive_int_environment(MIRROR_OUTBOX_MAX_BYTES_ENV, DEFAULT_MAX_BYTES),
    allowed_extensions=MIRROR_ALLOWED_EXTENSIONS,
)
process_artifact_mirror_destination = _mirror_destination_from_environment()
process_artifact_mirror_worker = ExcelSmartArchiveWorker(
    outbox=process_artifact_mirror_outbox,
    destination=process_artifact_mirror_destination,
    uploader=ExcelSmartArchiveUploader(process_artifact_mirror_destination),
    thread_name="process-artifact-mirror-worker",
)


def enqueue_process_source_mirror(
    *,
    module_id: str,
    request_id: str,
    file_role: str,
    file_path: str | Path,
    original_filename: str,
    content_type: str,
    data_scope: DataScope | None = None,
) -> bool:
    if not process_artifact_mirror_enabled():
        return False
    try:
        process_artifact_mirror_outbox.enqueue_source(
            module_id=module_id,
            request_id=request_id,
            file_role=file_role,
            file_path=file_path,
            original_filename=original_filename,
            content_type=content_type,
            data_scope=data_scope or current_request_data_scope(),
        )
        process_artifact_mirror_worker.start()
        return True
    except Exception:
        logger.warning(
            "Process source mirror spool failed: module_id=%s request_id=%s file_role=%s",
            module_id,
            request_id,
            file_role,
            exc_info=True,
        )
        return False


def enqueue_process_result_mirror(
    *,
    module_id: str,
    request_id: str,
    file_path: str | Path,
    original_filename: str,
    content_type: str,
    data_scope: DataScope | None = None,
) -> bool:
    if not process_artifact_mirror_enabled():
        return False
    try:
        process_artifact_mirror_outbox.enqueue_result(
            module_id=module_id,
            request_id=request_id,
            file_path=file_path,
            original_filename=original_filename,
            content_type=content_type,
            data_scope=data_scope or current_request_data_scope(),
        )
        process_artifact_mirror_worker.start()
        return True
    except Exception:
        logger.warning(
            "Process result mirror spool failed: module_id=%s request_id=%s",
            module_id,
            request_id,
            exc_info=True,
        )
        return False


def start_process_artifact_mirror_worker() -> None:
    if not process_artifact_mirror_enabled():
        return
    if not process_artifact_mirror_destination.is_ready:
        logger.error(
            "Process artifact mirror is enabled but destination configuration is incomplete."
        )
    process_artifact_mirror_worker.start()


def stop_process_artifact_mirror_worker() -> None:
    process_artifact_mirror_worker.stop()
