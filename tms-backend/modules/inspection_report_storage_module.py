from __future__ import annotations

import base64
import binascii
import json
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote

from fastapi import HTTPException
from pydantic import BaseModel, Field

from utils.minio_storage import get_minio_bucket, put_object_bytes, sanitize_object_segment, sha256_bytes
from utils.mysql_store import (
    ensure_schema,
    get_automation_batch,
    get_automation_batch_attempt,
    insert_automation_run_file,
    mysql_connection,
)
from utils.request_identity import DataScope
from utils.time_serialization import (
    format_beijing_datetime,
    format_database_timestamp,
    format_utc_datetime,
)


AUTOMATION_ID = "inspection-report-auto-download"
BUCKET_KEY = "inspection_report_auto_download"
OBJECT_ROOT = "inspection-report-auto-download"
EXCEL_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
BEIJING_TZ = timezone(timedelta(hours=8))


class InspectionReportAttemptPayload(BaseModel):
    runId: str = ""
    mode: str = "new"


class InspectionReportCheckpointFilePayload(BaseModel):
    fileName: str
    fileRole: str = "result_file"
    contentType: str = "application/octet-stream"
    contentBase64: str
    idempotencyKey: str = ""


class InspectionReportCheckpointPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    mode: str = "continue"
    status: str = "running"
    message: str = ""
    checkpoint: dict[str, Any] = Field(default_factory=dict)
    groupResult: dict[str, Any] | None = None
    result: dict[str, Any] | None = None
    files: list[InspectionReportCheckpointFilePayload] = Field(default_factory=list)


class InspectionReportInterruptPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    message: str = "当前 Inspection Report 自动化批次已中断，可从断点继续。"


def safe_json(value: Any) -> Any:
    if value in (None, ""):
        return None
    if isinstance(value, (dict, list)):
        return value
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return None


def format_datetime(value: Any) -> str:
    return format_utc_datetime(value)


def date_folder(value: datetime | None = None) -> str:
    source = value or datetime.utcnow()
    if source.tzinfo is None:
        source = source.replace(tzinfo=timezone.utc)
    return source.astimezone(BEIJING_TZ).strftime("%Y-%m-%d")


def normalize_resume_mode(value: str) -> str:
    mode = str(value or "").strip().lower()
    return mode if mode in {"continue", "retry-failed", "restart", "new"} else "continue"


def build_restart_checkpoint(
    batch_row: dict[str, Any],
    *,
    attempt_id: str,
    run_id: str = "",
    restarted_at: datetime | None = None,
) -> dict[str, Any]:
    existing = safe_json(batch_row.get("checkpoint_json")) or {}
    now = restarted_at or datetime.utcnow()
    now_iso = now.isoformat()
    reset_items: list[dict[str, Any]] = []
    for source in existing.get("items") or []:
        if not isinstance(source, dict):
            continue
        number = str(source.get("no") or source.get("groupKey") or "").strip()
        if not number:
            continue
        item = {
            "no": number,
            "status": "pending",
            "message": "",
            "poNumbers": source.get("poNumbers") or [],
            "updatedAt": now_iso,
        }
        if source.get("groupKey"):
            item["groupKey"] = str(source.get("groupKey"))
        reset_items.append(item)

    total_count = max(
        len(reset_items),
        int(batch_row.get("total_count") or 0),
        int(existing.get("totalCount") or 0),
    )
    preserved = {
        key: value
        for key, value in existing.items()
        if key not in {
            "attemptId",
            "completedCount",
            "failedCount",
            "groupResults",
            "items",
            "message",
            "mode",
            "pendingCount",
            "result",
            "runId",
            "status",
            "totalCount",
            "updatedAt",
        }
    }
    return {
        **preserved,
        "batchId": str(batch_row.get("batch_id") or existing.get("batchId") or ""),
        "attemptId": attempt_id,
        "runId": run_id or str(batch_row.get("run_id") or existing.get("runId") or ""),
        "mode": "restart",
        "status": "running",
        "message": "Inspection Report restart attempt started",
        "totalCount": total_count,
        "completedCount": 0,
        "failedCount": 0,
        "pendingCount": total_count,
        "items": reset_items,
        "groupResults": [],
        "restartedAt": now_iso,
        "updatedAt": now_iso,
    }


def create_restart_attempt_and_reset_batch(
    batch_id: str,
    *,
    attempt_id: str,
    run_id: str = "",
    started_at: datetime | None = None,
    scope: DataScope | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    ensure_schema()
    started = started_at or datetime.utcnow()
    message = "Inspection Report restart attempt started"
    scope_sql = ""
    scope_params: tuple[Any, ...] = ()
    if scope is not None and not scope.is_legacy_all:
        if not scope.tenant_id or not scope.user_id:
            raise ValueError("生产本人数据范围缺少 tenant_id 或 user_id。")
        scope_sql = "AND tenant_id = %s AND owner_user_id = %s"
        scope_params = (scope.tenant_id, scope.user_id)
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    SELECT batch_id, automation_id, run_id, total_count,
                           checkpoint_json
                    FROM tos_automation_batches
                    WHERE batch_id = %s AND automation_id = %s
                      {scope_sql}
                    LIMIT 1
                    FOR UPDATE
                    """,
                    (batch_id, AUTOMATION_ID, *scope_params),
                )
                locked_batch = cursor.fetchone()
                if not locked_batch:
                    raise HTTPException(
                        status_code=404,
                        detail="Inspection Report automation batch does not exist.",
                    )
                bound_run_id = str(locked_batch.get("run_id") or "").strip()
                requested_run_id = str(run_id or "").strip()
                if bound_run_id and requested_run_id and bound_run_id != requested_run_id:
                    raise HTTPException(
                        status_code=409,
                        detail="Restart runId does not belong to this batch.",
                    )
                effective_run_id = bound_run_id or requested_run_id
                checkpoint = build_restart_checkpoint(
                    locked_batch,
                    attempt_id=attempt_id,
                    run_id=effective_run_id,
                    restarted_at=started,
                )
                cursor.execute(
                    """
                    UPDATE tos_automation_batch_attempts
                    SET status = 'interrupted',
                        message = 'Superseded by a restart attempt',
                        finished_at = COALESCE(finished_at, %s),
                        updated_at = CURRENT_TIMESTAMP
                    WHERE batch_id = %s
                      AND status = 'running'
                      AND attempt_id <> %s
                    """,
                    (started, batch_id, attempt_id),
                )
                cursor.execute(
                    """
                    INSERT INTO tos_automation_batch_attempts
                      (attempt_id, batch_id, run_id, mode, status, message,
                       result_json, started_at, finished_at, created_at, updated_at)
                    VALUES (%s, %s, %s, 'restart', 'running', %s, %s, %s, NULL,
                            CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                    ON DUPLICATE KEY UPDATE
                      run_id = VALUES(run_id),
                      mode = VALUES(mode),
                      status = VALUES(status),
                      message = VALUES(message),
                      result_json = VALUES(result_json),
                      started_at = VALUES(started_at),
                      finished_at = NULL,
                      updated_at = CURRENT_TIMESTAMP
                    """,
                    (
                        attempt_id,
                        batch_id,
                        effective_run_id,
                        message,
                        json.dumps({}, ensure_ascii=False),
                        started,
                    ),
                )
                cursor.execute(
                    """
                    UPDATE tos_automation_batches
                    SET run_id = COALESCE(NULLIF(%s, ''), run_id),
                        status = 'running',
                        message = %s,
                        total_count = %s,
                        completed_count = 0,
                        failed_count = 0,
                        pending_count = %s,
                        checkpoint_json = %s,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE batch_id = %s AND automation_id = %s
                    """,
                    (
                        effective_run_id,
                        message,
                        int(checkpoint.get("totalCount") or 0),
                        int(checkpoint.get("pendingCount") or 0),
                        json.dumps(checkpoint, ensure_ascii=False),
                        batch_id,
                        AUTOMATION_ID,
                    ),
                )
            connection.commit()
        except Exception:
            connection.rollback()
            raise

    if scope is None or scope.is_legacy_all:
        batch = get_automation_batch(batch_id) or {}
        attempt = get_automation_batch_attempt(attempt_id) or {}
    else:
        batch = get_automation_batch(batch_id, scope=scope) or {}
        attempt = get_automation_batch_attempt(attempt_id, scope=scope) or {}
    return batch, attempt


def batch_payload(row: dict[str, Any] | None) -> dict[str, Any] | None:
    if not row:
        return None
    checkpoint = safe_json(row.get("checkpoint_json")) or {}
    source_file = safe_json(row.get("source_file_json")) or {}
    total = int(row.get("total_count") or 0)
    completed = int(row.get("completed_count") or 0)
    source_mode = str(
        source_file.get("sourceMode")
        or source_file.get("sourceType")
        or ""
    ).strip()
    created_at, created_at_beijing = format_database_timestamp(
        row.get("created_at_epoch"),
        row.get("created_at"),
    )
    updated_at, updated_at_beijing = format_database_timestamp(
        row.get("updated_at_epoch"),
        row.get("updated_at"),
    )
    return {
        "batchId": row["batch_id"],
        "automationId": row.get("automation_id", AUTOMATION_ID),
        "moduleId": row.get("module_id", AUTOMATION_ID),
        "runId": row.get("run_id", ""),
        "batchName": row.get("batch_name", ""),
        "status": row.get("status", ""),
        "message": row.get("message", ""),
        "sourceFileName": row.get("source_file_name", ""),
        "sourceFileSha256": row.get("source_file_sha256", ""),
        "sourceFile": source_file,
        "sourceMode": source_mode,
        "reportDateFrom": str(source_file.get("reportDateFrom") or ""),
        "reportDateTo": str(source_file.get("reportDateTo") or ""),
        "dateFilterMode": str(source_file.get("dateFilterMode") or "after"),
        "inspectors": source_file.get("inspectors") if isinstance(source_file.get("inspectors"), list) else [],
        "factories": source_file.get("factories") if isinstance(source_file.get("factories"), list) else [],
        "filterFields": source_file.get("filterFields") if isinstance(source_file.get("filterFields"), dict) else {},
        "totalCount": total,
        "completedCount": completed,
        "failedCount": int(row.get("failed_count") or 0),
        "pendingCount": int(row.get("pending_count") or 0),
        "checkpoint": checkpoint,
        "bucket": row.get("bucket", ""),
        "objectPrefix": row.get("object_prefix", ""),
        "resumable": str(row.get("status") or "").lower() not in {"success", "completed"}
        and (
            (total > 0 and completed < total)
            or source_mode == "report-date"
        ),
        "createdAt": created_at,
        "updatedAt": updated_at,
        "createdAtBeijing": created_at_beijing,
        "updatedAtBeijing": updated_at_beijing,
    }


def attempt_payload(row: dict[str, Any] | None) -> dict[str, Any] | None:
    if not row:
        return None
    started_at = row.get("started_at")
    finished_at = row.get("finished_at")
    created_at, created_at_beijing = format_database_timestamp(
        row.get("created_at_epoch"),
        row.get("created_at"),
    )
    updated_at, updated_at_beijing = format_database_timestamp(
        row.get("updated_at_epoch"),
        row.get("updated_at"),
    )
    return {
        "attemptId": row["attempt_id"],
        "batchId": row["batch_id"],
        "runId": row.get("run_id", ""),
        "mode": row.get("mode", ""),
        "status": row.get("status", ""),
        "message": row.get("message", ""),
        "result": safe_json(row.get("result_json")) or {},
        "startedAt": format_datetime(started_at),
        "finishedAt": format_datetime(finished_at),
        "createdAt": created_at,
        "updatedAt": updated_at,
        "startedAtBeijing": format_beijing_datetime(started_at),
        "finishedAtBeijing": format_beijing_datetime(finished_at),
        "createdAtBeijing": created_at_beijing,
        "updatedAtBeijing": updated_at_beijing,
    }


def _nonnegative_int(value: Any) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def checkpoint_identity_total(checkpoint: dict[str, Any]) -> int:
    items = [item for item in checkpoint.get("items") or [] if isinstance(item, dict)]
    groups = [group for group in checkpoint.get("groupResults") or [] if isinstance(group, dict)]
    result = checkpoint.get("result") if isinstance(checkpoint.get("result"), dict) else {}
    return max(
        _nonnegative_int(result.get("totalInspectionReportCount")),
        _nonnegative_int(result.get("totalGroupCount")),
        _nonnegative_int(checkpoint.get("totalCount")),
        len(items),
        len(groups),
    )


def checkpoint_counts(checkpoint: dict[str, Any]) -> dict[str, int]:
    items = [item for item in checkpoint.get("items") or [] if isinstance(item, dict)]
    result = checkpoint.get("result") if isinstance(checkpoint.get("result"), dict) else {}
    total = checkpoint_identity_total(checkpoint)
    completed = max(
        sum(1 for item in items if str(item.get("status") or "").lower() == "success"),
        _nonnegative_int(checkpoint.get("completedCount")),
        _nonnegative_int(result.get("completedInspectionReportCount")),
        _nonnegative_int(result.get("downloadedInspectionReportCount")),
    )
    failed = max(
        sum(1 for item in items if str(item.get("status") or "").lower() in {"failed", "error"}),
        _nonnegative_int(checkpoint.get("failedCount")),
        _nonnegative_int(result.get("failedInspectionReportCount")),
    )
    total = max(total, completed + failed)
    return {"total": total, "completed": completed, "failed": failed, "pending": max(0, total - completed - failed)}


def normalize_batch_status(status: str, counts: dict[str, int]) -> str:
    raw = str(status or "").strip().lower()
    if raw == "interrupted":
        return raw
    if raw == "failed":
        return "partial" if counts["completed"] > 0 else "failed"
    if counts["total"] > 0 and counts["completed"] >= counts["total"]:
        return "success"
    if raw in {"success", "partial"} or (counts["failed"] and counts["pending"] == 0):
        return "partial" if counts["failed"] or counts["pending"] else "success"
    return "running"


def merge_checkpoint(existing: dict[str, Any], payload: InspectionReportCheckpointPayload, stored_files: list[dict[str, Any]]) -> dict[str, Any]:
    incoming = payload.checkpoint if isinstance(payload.checkpoint, dict) else {}
    mode = normalize_resume_mode(payload.mode or incoming.get("mode", ""))
    # 只用身份集合/显式总数延续批次规模，不能用 completed + failed 反推。
    # 后者可能混入上一轮 result 的失败数，使每张重试成功单都把总数再加一。
    existing_total = checkpoint_identity_total(existing) if mode != "restart" else 0
    payload_status = str(payload.status or "").strip().lower()
    current_result = (
        payload.result
        if isinstance(payload.result, dict)
        else incoming.get("result")
        if isinstance(incoming.get("result"), dict)
        else None
    )
    terminal_recount = payload_status in {"success", "partial"} and isinstance(current_result, dict)
    now = datetime.utcnow().isoformat()
    checkpoint = {
        **existing,
        **incoming,
        "attemptId": payload.attemptId or incoming.get("attemptId") or existing.get("attemptId", ""),
        "runId": payload.runId or incoming.get("runId") or existing.get("runId", ""),
        "mode": mode,
        "message": payload.message or incoming.get("message") or existing.get("message", ""),
        "updatedAt": now,
    }
    items = _merge_checkpoint_items(
        existing.get("items"),
        incoming.get("items"),
        allow_success_reset=mode == "restart",
    )
    groups = _merge_by_key(existing.get("groupResults"), incoming.get("groupResults"), "no")
    if isinstance(payload.groupResult, dict):
        number = str(payload.groupResult.get("no") or "").strip()
        if number:
            file_payloads = [stored_file_payload(row) for row in stored_files]
            groups[number] = {**groups.get(number, {}), **payload.groupResult}
            if file_payloads:
                groups[number]["storedFiles"] = file_payloads
            items[number] = {
                **items.get(number, {}),
                "no": number,
                "status": "success" if payload.groupResult.get("ok") else "failed",
                "message": payload.groupResult.get("error") or payload.message or "",
                "poNumbers": payload.groupResult.get("poNumbers") or [],
                "updatedAt": now,
            }
            if file_payloads:
                items[number]["storedFiles"] = file_payloads
    if isinstance(payload.result, dict):
        checkpoint["result"] = payload.result
    file_payloads = [stored_file_payload(row) for row in stored_files]
    if file_payloads:
        checkpoint["storedFiles"] = _merge_stored_files(checkpoint.get("storedFiles"), file_payloads)
    checkpoint["items"] = list(items.values())
    checkpoint["groupResults"] = list(groups.values())
    if terminal_recount:
        checkpoint["totalCount"] = max(
            _nonnegative_int(incoming.get("totalCount")),
            _nonnegative_int(current_result.get("totalInspectionReportCount")),
            _nonnegative_int(current_result.get("totalGroupCount")),
            len(checkpoint["items"]),
            len(checkpoint["groupResults"]),
        )
    elif mode != "restart":
        checkpoint["totalCount"] = max(
            existing_total,
            _nonnegative_int(checkpoint.get("totalCount")),
            len(checkpoint["items"]),
        )
    count_source = checkpoint
    if current_result is None:
        # 增量重试期间 checkpoint 会保留上一轮 result 供历史查看，但旧 result
        # 中的失败数不能参与当前计数，否则“失败转成功”会把 totalCount 越加越大。
        count_source = {**checkpoint, "result": {}}
    counts = checkpoint_counts(count_source)
    checkpoint.update({
        "totalCount": counts["total"],
        "completedCount": counts["completed"],
        "failedCount": counts["failed"],
        "pendingCount": counts["pending"],
        "status": normalize_batch_status(payload.status, counts),
    })
    return checkpoint


def store_checkpoint_file(
    batch_row: dict[str, Any],
    payload: InspectionReportCheckpointPayload,
    file_payload: InspectionReportCheckpointFilePayload,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any]:
    try:
        content = base64.b64decode(file_payload.contentBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 checkpoint file content.") from exc
    filename = sanitize_object_segment(file_payload.fileName or "inspection-report-result.bin")
    file_role = sanitize_object_segment(file_payload.fileRole or "result_file").replace("-", "_")
    if not content:
        raise HTTPException(status_code=400, detail="Checkpoint file content is empty.")
    if "pdf" in file_role.lower() and not content.startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail="Inspection Report checkpoint file is not a PDF.")
    bucket = batch_row.get("bucket") or get_minio_bucket(BUCKET_KEY)
    object_prefix = str(batch_row.get("object_prefix") or f"{OBJECT_ROOT}/{date_folder()}/{batch_row['batch_id']}")
    attempt_id = sanitize_object_segment(payload.attemptId or "attempt")
    content_sha256 = sha256_bytes(content)
    idempotency_key = sanitize_object_segment(file_payload.idempotencyKey or content_sha256[:24])
    object_key = f"{object_prefix}/{attempt_id}/{file_role}/{idempotency_key}-{filename}"
    stored = put_object_bytes(bucket=bucket, object_key=object_key, content=content, content_type=file_payload.contentType or "application/octet-stream")
    storage_run_id = payload.runId.strip() or str(batch_row.get("run_id") or "").strip() or str(batch_row["batch_id"])
    row = {
        "id": None,
        "run_id": storage_run_id,
        "file_role": file_role,
        "bucket": bucket,
        "object_key": object_key,
        "original_filename": filename,
        "content_type": file_payload.contentType or "application/octet-stream",
        "file_size": stored["file_size"],
        "sha256": stored["sha256"],
        "created_at": datetime.utcnow(),
    }
    if scope is None or scope.is_legacy_all:
        return insert_automation_run_file(row)
    return insert_automation_run_file(row, scope=scope)


def stored_file_payload(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row.get("id"),
        "fileRole": row.get("file_role", ""),
        "bucket": row.get("bucket", ""),
        "objectKey": row.get("object_key", ""),
        "originalFilename": row.get("original_filename", ""),
        "contentType": row.get("content_type", ""),
        "fileSize": max(0, int(row.get("file_size") or 0)),
        "sha256": row.get("sha256", ""),
        "downloadPath": f"/api/automation/run-files/{row['id']}/download" if row.get("id") else "",
    }


def attachment_header(filename: str) -> str:
    fallback = filename.encode("ascii", errors="ignore").decode("ascii").strip() or "inspection-report-result.xlsx"
    return f'attachment; filename="{fallback}"; filename*=UTF-8\'\'{quote(filename, safe="")}'


def _merge_by_key(existing: Any, incoming: Any, *keys: str) -> dict[str, dict[str, Any]]:
    merged: dict[str, dict[str, Any]] = {}
    for collection in (existing or [], incoming or []):
        for source in collection if isinstance(collection, list) else []:
            if not isinstance(source, dict):
                continue
            key = next((str(source.get(name) or "").strip() for name in keys if source.get(name)), "")
            if key:
                merged[key] = {**merged.get(key, {}), **source}
    return merged


def _merge_checkpoint_items(
    existing: Any,
    incoming: Any,
    *,
    allow_success_reset: bool,
) -> dict[str, dict[str, Any]]:
    merged = _merge_by_key(existing, None, "no", "groupKey")
    for source in incoming if isinstance(incoming, list) else []:
        if not isinstance(source, dict):
            continue
        key = str(source.get("no") or source.get("groupKey") or "").strip()
        if not key:
            continue
        current = merged.get(key, {})
        current_status = str(current.get("status") or "").strip().lower()
        incoming_status = str(source.get("status") or "").strip().lower()
        if (
            current_status == "success"
            and incoming_status in {"", "pending", "running"}
            and not allow_success_reset
        ):
            merged[key] = {
                **current,
                **source,
                "status": current.get("status", "success"),
                "message": source.get("message") or current.get("message", ""),
            }
            continue
        merged[key] = {**current, **source}
    return merged


def _merge_stored_files(existing: Any, incoming: Any) -> list[dict[str, Any]]:
    merged: dict[str, dict[str, Any]] = {}
    for collection in (existing or [], incoming or []):
        for source in collection if isinstance(collection, list) else []:
            if not isinstance(source, dict):
                continue
            key = str(
                source.get("id")
                or source.get("downloadPath")
                or source.get("objectKey")
                or source.get("originalFilename")
                or ""
            ).strip()
            if key:
                merged[key] = {**merged.get(key, {}), **source}
    return list(merged.values())
