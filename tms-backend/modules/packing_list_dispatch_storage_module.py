from __future__ import annotations

import base64
import binascii
import json
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote

from fastapi import HTTPException
from pydantic import BaseModel, Field

from utils.minio_storage import get_minio_bucket, put_object_bytes, sanitize_object_segment
from utils.mysql_store import insert_automation_run_file
from utils.request_identity import DataScope
from utils.time_serialization import (
    format_beijing_datetime,
    format_database_timestamp,
    format_utc_datetime,
)


AUTOMATION_ID = "packing-list-dispatch-automation"
BUCKET_KEY = "packing_list_dispatch_automation"
OBJECT_ROOT = "packing-list-dispatch-automation"
EXCEL_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
BEIJING_TZ = timezone(timedelta(hours=8))


class DispatchPackingListAttemptPayload(BaseModel):
    runId: str = ""
    mode: str = "new"


class DispatchPackingListCheckpointFilePayload(BaseModel):
    fileName: str
    fileRole: str = "result_file"
    contentType: str = "application/octet-stream"
    contentBase64: str


class DispatchPackingListCheckpointPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    mode: str = "continue"
    status: str = "running"
    message: str = ""
    checkpoint: dict[str, Any] = Field(default_factory=dict)
    groupResult: dict[str, Any] | None = None
    result: dict[str, Any] | None = None
    files: list[DispatchPackingListCheckpointFilePayload] = Field(default_factory=list)


class DispatchPackingListInterruptPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    message: str = "当前 Dispatch 自动化批次已中断，可从断点继续。"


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


def batch_payload(row: dict[str, Any] | None) -> dict[str, Any] | None:
    if not row:
        return None
    checkpoint = safe_json(row.get("checkpoint_json")) or {}
    source_file = safe_json(row.get("source_file_json")) or {}
    created_at, created_at_beijing = format_database_timestamp(
        row.get("created_at_epoch"),
        row.get("created_at"),
    )
    updated_at, updated_at_beijing = format_database_timestamp(
        row.get("updated_at_epoch"),
        row.get("updated_at"),
    )
    total = int(row.get("total_count") or 0)
    completed = int(row.get("completed_count") or 0)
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
        "totalCount": total,
        "completedCount": completed,
        "failedCount": int(row.get("failed_count") or 0),
        "pendingCount": int(row.get("pending_count") or 0),
        "checkpoint": checkpoint,
        "bucket": row.get("bucket", ""),
        "objectPrefix": row.get("object_prefix", ""),
        "resumable": str(row.get("status") or "").lower() not in {"success", "completed"}
        and (total == 0 or completed < total),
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


def checkpoint_counts(checkpoint: dict[str, Any]) -> dict[str, int]:
    items = [item for item in checkpoint.get("items") or [] if isinstance(item, dict)]
    result = checkpoint.get("result") if isinstance(checkpoint.get("result"), dict) else {}
    total = int(
        result.get("totalDispatchCount")
        or result.get("totalPackingListCount")
        or result.get("totalGroupCount")
        or checkpoint.get("totalCount")
        or len(items)
        or 0
    )
    completed = sum(1 for item in items if str(item.get("status") or "").lower() == "success")
    failed = sum(1 for item in items if str(item.get("status") or "").lower() in {"failed", "error"})
    completed = completed or int(result.get("completedDispatchCount") or result.get("downloadedPackingListCount") or 0)
    failed = failed or int(result.get("failedDispatchCount") or result.get("failedPackingListCount") or 0)
    return {"total": total, "completed": completed, "failed": failed, "pending": max(0, total - completed - failed)}


def normalize_batch_status(status: str, counts: dict[str, int]) -> str:
    raw = str(status or "").strip().lower()
    if raw in {"interrupted", "failed"}:
        return raw
    if counts["total"] > 0 and counts["completed"] >= counts["total"]:
        return "success"
    if raw in {"success", "partial"} or (counts["failed"] and counts["pending"] == 0):
        return "partial" if counts["failed"] or counts["pending"] else "success"
    return "running"


def merge_checkpoint(existing: dict[str, Any], payload: DispatchPackingListCheckpointPayload, stored_files: list[dict[str, Any]]) -> dict[str, Any]:
    incoming = payload.checkpoint if isinstance(payload.checkpoint, dict) else {}
    now = datetime.utcnow().isoformat()
    checkpoint = {
        **existing,
        **incoming,
        "attemptId": payload.attemptId or incoming.get("attemptId") or existing.get("attemptId", ""),
        "runId": payload.runId or incoming.get("runId") or existing.get("runId", ""),
        "mode": normalize_resume_mode(payload.mode or incoming.get("mode", "")),
        "message": payload.message or incoming.get("message") or existing.get("message", ""),
        "updatedAt": now,
    }
    items = _merge_by_key(existing.get("items"), incoming.get("items"), "no", "groupKey")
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
    counts = checkpoint_counts(checkpoint)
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
    payload: DispatchPackingListCheckpointPayload,
    file_payload: DispatchPackingListCheckpointFilePayload,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any]:
    try:
        content = base64.b64decode(file_payload.contentBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 checkpoint file content.") from exc
    filename = sanitize_object_segment(file_payload.fileName or "dispatch-result.bin")
    file_role = sanitize_object_segment(file_payload.fileRole or "result_file").replace("-", "_")
    bucket = batch_row.get("bucket") or get_minio_bucket(BUCKET_KEY)
    object_prefix = str(batch_row.get("object_prefix") or f"{OBJECT_ROOT}/{date_folder()}/{batch_row['batch_id']}")
    attempt_id = sanitize_object_segment(payload.attemptId or "attempt")
    object_key = f"{object_prefix}/{attempt_id}/{file_role}/{datetime.utcnow().strftime('%Y%m%d%H%M%S%f')}-{filename}"
    stored = put_object_bytes(bucket=bucket, object_key=object_key, content=content, content_type=file_payload.contentType or "application/octet-stream")
    row = {
        "id": None,
        "run_id": payload.runId,
        "file_role": file_role,
        "bucket": bucket,
        "object_key": object_key,
        "original_filename": filename,
        "content_type": file_payload.contentType or "application/octet-stream",
        "file_size": stored["file_size"],
        "sha256": stored["sha256"],
        "created_at": datetime.utcnow(),
    }
    if not payload.runId:
        return row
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
        "downloadPath": f"/api/automation/run-files/{row['id']}/download" if row.get("id") else "",
    }


def attachment_header(filename: str) -> str:
    fallback = filename.encode("ascii", errors="ignore").decode("ascii").strip() or "dispatch-result.xlsx"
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
