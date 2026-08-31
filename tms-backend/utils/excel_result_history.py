from __future__ import annotations

import logging
import os
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from typing import Any

import httpx

from utils.minio_storage import (
    get_minio_bucket,
    put_object_file,
    sanitize_object_segment,
    sha256_file,
)
from utils.mysql_store import (
    assert_process_history_write_scope,
    get_process_history_result_file_by_archive_key,
    upsert_process_history_record,
    upsert_process_history_with_result_file,
)
from utils.process_history_outbox import (
    enqueue_process_history_failure,
    enqueue_process_history_result,
    stable_process_history_archive_key,
)
from utils.public_error_utils import sanitize_public_text
from utils.request_identity import DataScope, current_request_data_scope


logger = logging.getLogger(__name__)

PROCESS_RESULT_PREFIX = "process-results"
RESULT_FILE_ROLE = "result_file"
DEFAULT_RESULT_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
RESULT_HISTORY_WARNING = "处理结果历史文件暂时无法保存，当前结果仍可下载。"
REMOTE_ARCHIVE_URL_ENV = "TOS_PROCESS_HISTORY_ARCHIVE_URL"
REMOTE_ARCHIVE_TOKEN_ENV = "TOS_PROCESS_HISTORY_ARCHIVE_TOKEN"
REMOTE_ARCHIVE_WRITER_ID_ENV = "TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID"
SERVER_WRITE_TOKEN_ENV = "TOS_PROCESS_HISTORY_WRITE_TOKEN"
DISABLE_LOCAL_ARCHIVE_ENV = "TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE"
REMOTE_HISTORY_BACKEND_TARGET = "remote"
LOCAL_HISTORY_BACKEND_TARGET = "local"
RESULT_UPLOAD_MAX_BYTES_ENV = "TOS_PROCESS_HISTORY_UPLOAD_MAX_BYTES"
DEFAULT_RESULT_UPLOAD_MAX_BYTES = 128 * 1024 * 1024
RESULT_UPLOAD_CHUNK_BYTES = 1024 * 1024


class ProcessHistoryUploadTooLargeError(ValueError):
    def __init__(self, max_bytes: int) -> None:
        self.max_bytes = max_bytes
        super().__init__("处理结果文件超过允许的大小上限。")


class EmptyProcessHistoryUploadError(ValueError):
    """接收端拒绝归档空结果文件。"""


class ProcessHistoryArchiveConflictError(ValueError):
    """同一 archiveKey 不得指向不同内容或存储位置。"""

PROCESS_HISTORY_MODULE_ID_ALIASES = {
    "jessca": "excel-jessca",
    "draft-packing-compare": "pdf-draft-packing-compare",
    "jane": "excel-jane",
    "jane-finished-goods-merge": "excel-jane-finished-goods-merge",
    "jane-bom-compare": "excel-jane-bom-compare",
    "jane-bom-summary": "excel-jane-bom-summary",
    "jane-outbound-compare": "excel-jane-outbound-compare",
    "sophia-tina": "excel-sophia-tina",
    "tms-finance-internal-reconciliation": "excel-tms-finance-internal-reconciliation",
    "tms-finance-work-sales": "excel-tms-finance-work-sales",
}


@dataclass(frozen=True)
class ExcelResultHistoryContext:
    module_id: str
    request_id: str
    original_filename: str
    content_type: str = DEFAULT_RESULT_CONTENT_TYPE
    archive_key: str = ""


def normalize_process_history_module_id(module_id: str) -> str:
    normalized = str(module_id or "").strip()
    return PROCESS_HISTORY_MODULE_ID_ALIASES.get(normalized, normalized)


def expand_process_history_module_ids(module_ids: list[str]) -> list[str]:
    expanded: list[str] = []
    seen: set[str] = set()

    def append_once(value: str) -> None:
        normalized_value = str(value or "").strip()
        if normalized_value and normalized_value not in seen:
            seen.add(normalized_value)
            expanded.append(normalized_value)

    for module_id in module_ids:
        normalized = str(module_id or "").strip()
        if not normalized:
            continue
        canonical = normalize_process_history_module_id(normalized)
        append_once(canonical)
        append_once(normalized)
        for alias, alias_canonical in PROCESS_HISTORY_MODULE_ID_ALIASES.items():
            if alias_canonical == canonical:
                append_once(alias)

    return expanded


def _process_history_basename(value: object) -> str:
    return Path(str(value or "").strip().replace("\\", "/")).name


def build_process_history_success_record(
    *,
    module_name: str,
    duration_ms: int,
    message: object,
    input_files: list[object],
    output_file: str,
    summary: list[dict[str, object]] | None = None,
    created_at: datetime | None = None,
) -> dict[str, Any]:
    """构建可安全持久化的成功历史记录，不保留路径或文件正文。"""

    safe_summary: list[dict[str, str]] = []
    for item in (summary or [])[:100]:
        if not isinstance(item, dict):
            continue
        raw_label = item.get("label")
        raw_value = item.get("value")
        raw_note = item.get("note")
        label = sanitize_public_text(
            "" if raw_label is None else str(raw_label),
            fallback="",
        ).strip()[:200]
        value = sanitize_public_text(
            "" if raw_value is None else str(raw_value),
            fallback="",
        ).strip()[:1000]
        note = sanitize_public_text(
            "" if raw_note is None else str(raw_note),
            fallback="",
        ).strip()[:1000]
        if not label or not value:
            continue
        safe_item = {"label": label, "value": value}
        if note:
            safe_item["note"] = note
        safe_summary.append(safe_item)

    safe_output_file = _process_history_basename(output_file)
    return {
        "module_name": sanitize_public_text(module_name, fallback="").strip()[:255],
        "status": "success",
        "duration_ms": max(0, int(duration_ms)),
        "message": sanitize_public_text(message).strip()[:2000],
        "input_files": [
            _process_history_basename(filename)
            for filename in input_files[:100]
            if str(filename).strip()
        ],
        "output_file": safe_output_file,
        "summary": safe_summary,
        "created_at": created_at or datetime.now(UTC),
    }


def store_excel_result_history(
    file_path: str | Path,
    context: ExcelResultHistoryContext,
    history_record: dict[str, Any] | None = None,
    data_scope: DataScope | None = None,
    allow_existing_tenant_actor: bool = False,
) -> dict[str, Any]:
    effective_data_scope = data_scope or current_request_data_scope()
    path = Path(file_path).resolve()
    if not path.is_file() or path.stat().st_size <= 0:
        raise ValueError("待归档结果文件不存在或为空。")
    safe_filename = sanitize_object_segment(context.original_filename or path.name)
    content_type = context.content_type or DEFAULT_RESULT_CONTENT_TYPE
    clean_context = ExcelResultHistoryContext(
        module_id=normalize_process_history_module_id(context.module_id),
        request_id=context.request_id,
        original_filename=safe_filename,
        content_type=content_type,
        archive_key=context.archive_key or stable_process_history_archive_key(
            module_id=normalize_process_history_module_id(context.module_id),
            request_id=context.request_id,
            job_type="result",
            original_filename=safe_filename,
        ),
    )
    assert_process_history_write_scope(
        clean_context.request_id,
        effective_data_scope,
        allow_existing_tenant_actor=allow_existing_tenant_actor,
    )
    incoming_size = path.stat().st_size
    incoming_sha256 = sha256_file(path)
    bucket = get_minio_bucket("results")
    existing_file = get_process_history_result_file_by_archive_key(
        clean_context.request_id,
        clean_context.archive_key,
    )
    if existing_file and (
        int(existing_file.get("file_size") or 0) != incoming_size
        or str(existing_file.get("sha256") or "") != incoming_sha256
        or str(existing_file.get("bucket") or "") != bucket
    ):
        raise ProcessHistoryArchiveConflictError(
            "同一 archiveKey 已归档不同内容，请使用新的 request ID 重试。"
        )
    object_key = (
        str(existing_file.get("object_key") or "")
        if existing_file
        else build_excel_result_history_object_key(
            path,
            clean_context,
            content_sha256=incoming_sha256,
        )
    )
    if not object_key:
        raise ProcessHistoryArchiveConflictError("既有归档缺少有效对象位置。")
    activity_record = _build_process_history_record(
        clean_context,
        safe_filename,
        history_record,
    )
    storage_record = put_object_file(
        bucket=bucket,
        object_key=object_key,
        file_path=path,
        content_type=content_type,
    )
    if (
        int(storage_record.get("file_size") or 0) != incoming_size
        or str(storage_record.get("sha256") or "") != incoming_sha256
        or str(storage_record.get("bucket") or "") != bucket
        or str(storage_record.get("object_key") or "") != object_key
    ):
        raise RuntimeError("处理结果对象存储校验失败。")
    file_record = upsert_process_history_with_result_file(
        activity_record,
        {
            "request_id": clean_context.request_id,
            "module_id": clean_context.module_id,
            "file_role": RESULT_FILE_ROLE,
            "archive_key": clean_context.archive_key,
            "bucket": storage_record["bucket"],
            "object_key": storage_record["object_key"],
            "original_filename": safe_filename,
            "content_type": content_type,
            "file_size": storage_record["file_size"],
            "sha256": storage_record["sha256"],
            "availability_status": "available",
        },
        preserve_existing_details=bool(clean_context.archive_key),
        scope=effective_data_scope,
        allow_existing_tenant_actor=allow_existing_tenant_actor,
    )
    if (
        int(file_record.get("file_size") or 0) != incoming_size
        or str(file_record.get("sha256") or "") != incoming_sha256
        or str(file_record.get("bucket") or "") != bucket
        or str(file_record.get("object_key") or "") != object_key
    ):
        raise ProcessHistoryArchiveConflictError(
            "同一 archiveKey 的数据库索引与归档内容不一致。"
        )
    return _result_history_payload(file_record)


def store_uploaded_process_result_file(
    *,
    file: Any,
    context: ExcelResultHistoryContext,
    history_record: dict[str, Any] | None = None,
    data_scope: DataScope | None = None,
    allow_existing_tenant_actor: bool = False,
) -> dict[str, Any]:
    effective_data_scope = data_scope or current_request_data_scope()
    # 在读取大文件前先拒绝跨 scope 重放和已删除 activity，避免无效暂存及对象写入。
    assert_process_history_write_scope(
        context.request_id,
        effective_data_scope,
        allow_existing_tenant_actor=allow_existing_tenant_actor,
    )
    safe_filename = sanitize_object_segment(context.original_filename or getattr(file, "filename", "") or "result.xlsx")
    content_type = context.content_type or getattr(file, "content_type", "") or DEFAULT_RESULT_CONTENT_TYPE
    file_obj = getattr(file, "file", file)
    if hasattr(file_obj, "seek"):
        file_obj.seek(0)
    max_bytes = _result_upload_max_bytes()
    staging_root = _result_upload_staging_root()
    staging_root.mkdir(parents=True, exist_ok=True)
    temporary_path: Path | None = None
    total_bytes = 0
    digest = sha256()
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb",
            prefix="process-history-",
            suffix=".part",
            dir=staging_root,
            delete=False,
        ) as temporary_file:
            temporary_path = Path(temporary_file.name)
            while True:
                chunk = file_obj.read(RESULT_UPLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                if isinstance(chunk, str):
                    chunk = chunk.encode("utf-8")
                total_bytes += len(chunk)
                if total_bytes > max_bytes:
                    raise ProcessHistoryUploadTooLargeError(max_bytes)
                digest.update(chunk)
                temporary_file.write(chunk)
        if total_bytes <= 0:
            raise EmptyProcessHistoryUploadError("处理结果文件不能为空。")
        payload = store_excel_result_history(
            temporary_path,
            ExcelResultHistoryContext(
                module_id=normalize_process_history_module_id(context.module_id),
                request_id=context.request_id,
                original_filename=safe_filename,
                content_type=content_type,
                archive_key=context.archive_key,
            ),
            history_record=history_record,
            data_scope=effective_data_scope,
            allow_existing_tenant_actor=allow_existing_tenant_actor,
        )
        if (
            int(payload.get("fileSize") or 0) != total_bytes
            or payload.get("sha256") != digest.hexdigest()
        ):
            raise RuntimeError("处理结果文件归档校验失败。")
        return payload
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)
        if hasattr(file_obj, "seek"):
            file_obj.seek(0)


def archive_excel_result_history(
    *,
    file_path: str | Path,
    module_id: str,
    request_id: str,
    original_filename: str,
    content_type: str = DEFAULT_RESULT_CONTENT_TYPE,
    data_scope: DataScope | None = None,
    history_record: dict[str, Any] | None = None,
) -> dict[str, Any]:
    effective_data_scope = data_scope or current_request_data_scope()
    history_module_id = normalize_process_history_module_id(module_id)
    safe_original_filename = sanitize_object_segment(
        original_filename or Path(file_path).name
    )
    durable_history_record = {
        "status": "success",
        "duration_ms": 0,
        "message": "处理完成，结果文件已生成。",
        "input_files": [],
        "output_file": safe_original_filename,
        "summary": [{"label": "结果文件", "value": safe_original_filename}],
    }
    if history_record:
        durable_history_record.update(history_record)
    durable_history_record["status"] = "success"
    durable_history_record["output_file"] = (
        durable_history_record.get("output_file") or safe_original_filename
    )
    # 镜像队列独立于当前站点的主归档；失败只记录日志，不改变本次处理结果。
    from utils.process_artifact_mirror import enqueue_process_result_mirror

    enqueue_process_result_mirror(
        module_id=history_module_id,
        request_id=request_id,
        file_path=file_path,
        original_filename=safe_original_filename,
        content_type=content_type,
        data_scope=effective_data_scope,
    )
    return enqueue_process_history_result(
        module_id=history_module_id,
        request_id=request_id,
        file_path=file_path,
        original_filename=safe_original_filename,
        content_type=content_type,
        data_scope=effective_data_scope,
        history_record=durable_history_record,
    )


def _local_archive_disabled() -> bool:
    return os.environ.get(DISABLE_LOCAL_ARCHIVE_ENV, "").strip().lower() in {"1", "true", "yes", "on"}


def archive_excel_result_history_remotely(
    *,
    file_path: str | Path,
    context: ExcelResultHistoryContext,
    archive_url: str,
    archive_token: str,
    archive_writer_id: str,
    data_scope: DataScope | None = None,
) -> dict[str, Any]:
    path = Path(file_path)
    safe_filename = sanitize_object_segment(context.original_filename or path.name)
    content_type = context.content_type or DEFAULT_RESULT_CONTENT_TYPE
    clean_context = ExcelResultHistoryContext(
        module_id=normalize_process_history_module_id(context.module_id),
        request_id=context.request_id,
        original_filename=safe_filename,
        content_type=content_type,
        archive_key=context.archive_key or stable_process_history_archive_key(
            module_id=normalize_process_history_module_id(context.module_id),
            request_id=context.request_id,
            job_type="result",
            original_filename=safe_filename,
        ),
    )
    form_data = {
        "moduleId": clean_context.module_id,
        "requestId": clean_context.request_id,
        "archiveKey": clean_context.archive_key,
        "originalFilename": safe_filename,
        "contentType": content_type,
    }
    # 远程 writer 代表部署级服务身份，写入范围只能由接收端 binding 决定。
    # data_scope 仍供本地归档使用，但不得作为跨站请求中的终端用户身份声明。
    _ = data_scope

    with path.open("rb") as file_obj:
        response = httpx.post(
            archive_url,
            headers={
                "X-TOS-History-Writer-Id": archive_writer_id,
                "X-TOS-History-Write-Token": archive_token,
            },
            data=form_data,
            files={
                "file": (safe_filename, file_obj, content_type),
            },
            timeout=httpx.Timeout(connect=60.0, read=1800.0, write=60.0, pool=60.0),
        )
    response.raise_for_status()
    payload = response.json()
    return _normalize_remote_archive_payload(payload if isinstance(payload, dict) else {})


def process_history_response_fields(
    request_id: str,
    archive_payload: dict[str, Any],
) -> dict[str, Any]:
    archive_status = (
        archive_payload.get("archiveStatus")
        or archive_payload.get("archive_status")
        or (
            "completed"
            if archive_payload.get("resultDownloadPath")
            or archive_payload.get("result_download_path")
            else ""
        )
    )
    result_download_path = (
        archive_payload.get("resultDownloadPath")
        or archive_payload.get("result_download_path")
        or ""
    )
    if archive_status and archive_status != "completed":
        result_download_path = ""
    result_download_backend_target = (
        archive_payload.get("resultDownloadBackendTarget")
        or archive_payload.get("result_download_backend_target")
        or (LOCAL_HISTORY_BACKEND_TARGET if result_download_path else "")
    )
    if not result_download_path:
        result_download_backend_target = ""
    return {
        "request_id": request_id,
        "history_id": request_id,
        "result_file_id": archive_payload.get("resultFileId") or archive_payload.get("result_file_id"),
        "result_download_path": result_download_path,
        "result_download_backend_target": result_download_backend_target,
        "result_file": archive_payload.get("resultFile") or archive_payload.get("result_file"),
        "archive_job_id": archive_payload.get("archiveJobId") or archive_payload.get("archive_job_id"),
        "archive_status": archive_status,
        "archive_message": (
            archive_payload.get("archiveMessage")
            or archive_payload.get("archive_message")
            or ""
        ),
        "history_warnings": (
            archive_payload.get("historyWarnings")
            or archive_payload.get("history_warnings")
            or []
        ),
    }


def archive_process_output_history(
    *,
    upload_dir: str | Path,
    module_id: str,
    request_id: str,
    output_filename: str,
    content_type: str = DEFAULT_RESULT_CONTENT_TYPE,
    data_scope: DataScope | None = None,
    history_record: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload = archive_excel_result_history(
        file_path=Path(upload_dir) / output_filename,
        module_id=module_id,
        request_id=request_id,
        original_filename=output_filename,
        content_type=content_type,
        data_scope=data_scope,
        history_record=history_record,
    )
    return process_history_response_fields(request_id, payload)


def record_process_history_failure(
    *,
    module_id: str,
    request_id: str,
    message: str,
    duration_ms: int = 0,
    data_scope: DataScope | None = None,
) -> dict[str, Any]:
    """把脱敏失败信息写入非阻断主归档 outbox。"""

    return enqueue_process_history_failure(
        module_id=normalize_process_history_module_id(module_id),
        request_id=request_id,
        message=sanitize_public_text(message)[:2000],
        duration_ms=max(0, int(duration_ms)),
        data_scope=data_scope or current_request_data_scope(),
    )


def store_process_history_failure(
    *,
    module_id: str,
    request_id: str,
    message: str,
    duration_ms: int = 0,
    data_scope: DataScope | None = None,
    allow_existing_tenant_actor: bool = False,
) -> dict[str, Any]:
    """在当前站点直接写入没有结果文件的失败执行。"""

    return upsert_process_history_record(
        {
            "record_id": request_id,
            "module_id": normalize_process_history_module_id(module_id),
            "status": "error",
            "duration_ms": max(0, int(duration_ms)),
            "message": sanitize_public_text(message)[:2000],
            "input_files": [],
            "output_file": "",
            "summary": [],
            "created_at": datetime.now(UTC).replace(tzinfo=None),
            "source_system": "backend.process-history",
        },
        scope=data_scope,
        allow_existing_tenant_actor=allow_existing_tenant_actor,
    )


def archive_process_history_failure_remotely(
    *,
    module_id: str,
    request_id: str,
    message: str,
    duration_ms: int,
    archive_url: str,
    archive_token: str,
    archive_writer_id: str,
) -> dict[str, Any]:
    """通过接收端 writer binding 写入失败记录，不转发终端用户身份。"""

    response = httpx.post(
        _remote_failure_archive_url(archive_url),
        headers={
            "X-TOS-History-Writer-Id": archive_writer_id,
            "X-TOS-History-Write-Token": archive_token,
        },
        data={
            "moduleId": normalize_process_history_module_id(module_id),
            "requestId": str(request_id or "").strip(),
            "message": str(message or "").strip(),
            "durationMs": max(0, int(duration_ms)),
        },
        timeout=30,
    )
    response.raise_for_status()
    payload = response.json()
    return payload if isinstance(payload, dict) else {}


def _remote_failure_archive_url(result_archive_url: str) -> str:
    normalized_url = str(result_archive_url or "").strip().rstrip("/")
    suffix = "/result-files"
    if not normalized_url.endswith(suffix):
        raise ValueError("处理历史远程归档地址必须指向 result-files 接口。")
    return f"{normalized_url[:-len(suffix)]}/failures"


def build_excel_result_history_object_key(
    file_path: str | Path,
    context: ExcelResultHistoryContext,
    *,
    content_sha256: str = "",
) -> str:
    filename = sanitize_object_segment(context.original_filename or Path(file_path).name)
    archive_key = context.archive_key or stable_process_history_archive_key(
        module_id=normalize_process_history_module_id(context.module_id),
        request_id=context.request_id,
        job_type="result",
        original_filename=filename,
    )
    content_suffix = (
        f"-{sanitize_object_segment(content_sha256[:16])}"
        if content_sha256
        else ""
    )
    return "/".join([
        PROCESS_RESULT_PREFIX,
        sanitize_object_segment(normalize_process_history_module_id(context.module_id)),
        sanitize_object_segment(context.request_id),
        RESULT_FILE_ROLE,
        f"{sanitize_object_segment(archive_key)}{content_suffix}-{filename}",
    ])


def _result_history_payload(row: dict[str, Any]) -> dict[str, Any]:
    file_id = int(row.get("id") or row.get("file_id") or 0)
    return {
        "resultFileId": file_id,
        "resultDownloadPath": f"/api/process-history/files/{file_id}/download",
        "resultDownloadBackendTarget": LOCAL_HISTORY_BACKEND_TARGET,
        "resultFile": {
            "id": file_id,
            "filename": row.get("original_filename", ""),
            "contentType": row.get("content_type", ""),
            "fileSize": int(row.get("file_size") or 0),
            "sha256": row.get("sha256", ""),
            "downloadPath": f"/api/process-history/files/{file_id}/download",
        },
        "fileSize": int(row.get("file_size") or 0),
        "sha256": row.get("sha256", ""),
        "historyWarnings": [],
    }


def _build_process_history_record(
    context: ExcelResultHistoryContext,
    safe_filename: str,
    history_record: dict[str, Any] | None,
) -> dict[str, Any]:
    record = {
        "record_id": context.request_id,
        "module_id": context.module_id,
        "status": "success",
        "message": "",
        "input_files": [],
        "output_file": safe_filename,
        "summary": [],
        "created_at": datetime.now(UTC).replace(tzinfo=None),
        "source_system": "backend.result-history",
    }
    if history_record:
        for key, value in history_record.items():
            if value not in (None, ""):
                record[key] = value
    record["record_id"] = context.request_id
    record["module_id"] = normalize_process_history_module_id(context.module_id)
    record["output_file"] = record.get("output_file") or safe_filename
    record["source_system"] = "backend.result-history"
    return record


def _normalize_remote_archive_payload(payload: dict[str, Any]) -> dict[str, Any]:
    result_download_path = str(payload.get("result_download_path") or payload.get("resultDownloadPath") or "")
    result_file = payload.get("result_file") or payload.get("resultFile")
    normalized_result_file = dict(result_file) if isinstance(result_file, dict) else None
    if normalized_result_file is not None and result_download_path:
        normalized_result_file["downloadBackendTarget"] = REMOTE_HISTORY_BACKEND_TARGET
    return {
        "resultFileId": payload.get("result_file_id") or payload.get("resultFileId"),
        "resultDownloadPath": result_download_path,
        "resultDownloadBackendTarget": (
            REMOTE_HISTORY_BACKEND_TARGET if result_download_path else ""
        ),
        "resultFile": normalized_result_file,
        "fileSize": payload.get("file_size") or payload.get("fileSize") or 0,
        "sha256": payload.get("sha256", ""),
        "historyWarnings": payload.get("history_warnings") or payload.get("historyWarnings") or [],
    }


def _result_upload_max_bytes() -> int:
    try:
        return min(
            DEFAULT_RESULT_UPLOAD_MAX_BYTES,
            max(
                1,
                int(os.environ.get(RESULT_UPLOAD_MAX_BYTES_ENV, str(DEFAULT_RESULT_UPLOAD_MAX_BYTES))),
            ),
        )
    except ValueError:
        logger.warning("Invalid %s; using default", RESULT_UPLOAD_MAX_BYTES_ENV)
        return DEFAULT_RESULT_UPLOAD_MAX_BYTES


def _result_upload_staging_root() -> Path:
    configured_data_dir = os.environ.get("TMS_BACKEND_DATA_DIR", "").strip()
    backend_data_dir = (
        Path(configured_data_dir)
        if configured_data_dir
        else Path(__file__).resolve().parents[1] / "backend-data"
    ).resolve()
    return (backend_data_dir / "process-history-staging").resolve()
