from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from utils.minio_storage import get_minio_bucket, put_object_file, sanitize_object_segment
from utils.minio_storage import put_object_bytes
from utils.mysql_store import insert_excel_upload_backup, upsert_excel_upload_backup


EXCEL_UPLOAD_BACKUP_PREFIX = "upload-backups"
DEFAULT_EXCEL_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@dataclass(frozen=True)
class ExcelUploadBackupContext:
    module_id: str
    request_id: str
    file_role: str
    original_filename: str
    content_type: str = DEFAULT_EXCEL_CONTENT_TYPE
    archive_key: str = ""


def store_excel_upload_backup(
    file_path: str | Path,
    context: ExcelUploadBackupContext,
) -> dict[str, Any]:
    path = Path(file_path)
    bucket = get_minio_bucket("upload_backups")
    object_key = build_excel_upload_backup_object_key(path, context)
    storage_record = put_object_file(
        bucket=bucket,
        object_key=object_key,
        file_path=path,
        content_type=context.content_type or DEFAULT_EXCEL_CONTENT_TYPE,
    )
    metadata = {
        "request_id": context.request_id,
        "module_id": context.module_id,
        "file_role": context.file_role,
        "bucket": storage_record["bucket"],
        "object_key": storage_record["object_key"],
        "original_filename": sanitize_object_segment(context.original_filename or path.name),
        "content_type": context.content_type or DEFAULT_EXCEL_CONTENT_TYPE,
        "file_size": storage_record["file_size"],
        "sha256": storage_record["sha256"],
    }
    if context.archive_key:
        return upsert_excel_upload_backup(metadata)
    return insert_excel_upload_backup(metadata)


def store_uploaded_excel_upload_backup(
    *,
    file: Any,
    context: ExcelUploadBackupContext,
) -> dict[str, Any]:
    safe_filename = sanitize_object_segment(
        context.original_filename or getattr(file, "filename", "") or "source.xlsx"
    )
    content_type = (
        context.content_type
        or getattr(file, "content_type", "")
        or DEFAULT_EXCEL_CONTENT_TYPE
    )
    file_obj = getattr(file, "file", file)
    if hasattr(file_obj, "seek"):
        file_obj.seek(0)
    content = file_obj.read()
    if isinstance(content, str):
        content = content.encode("utf-8")

    bucket = get_minio_bucket("upload_backups")
    object_key = build_excel_upload_backup_object_key(safe_filename, context)
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=bytes(content),
        content_type=content_type,
    )
    return upsert_excel_upload_backup({
        "request_id": context.request_id,
        "module_id": context.module_id,
        "file_role": context.file_role,
        "bucket": storage_record["bucket"],
        "object_key": storage_record["object_key"],
        "original_filename": safe_filename,
        "content_type": content_type,
        "file_size": storage_record["file_size"],
        "sha256": storage_record["sha256"],
    })


def build_excel_upload_backup_object_key(
    file_path: str | Path,
    context: ExcelUploadBackupContext,
) -> str:
    filename = sanitize_object_segment(context.original_filename or Path(file_path).name)
    if context.archive_key:
        return "/".join([
            EXCEL_UPLOAD_BACKUP_PREFIX,
            sanitize_object_segment(context.module_id),
            sanitize_object_segment(context.request_id),
            sanitize_object_segment(context.file_role),
            f"{sanitize_object_segment(context.archive_key)}-{filename}",
        ])

    now = datetime.now(UTC)
    timestamp = now.strftime("%Y%m%d%H%M%S%f")
    parts = [
        EXCEL_UPLOAD_BACKUP_PREFIX,
        sanitize_object_segment(context.module_id),
        now.strftime("%Y"),
        now.strftime("%m"),
        now.strftime("%d"),
        sanitize_object_segment(context.request_id),
        sanitize_object_segment(context.file_role),
        f"{timestamp}-{filename}",
    ]
    return "/".join(parts)
