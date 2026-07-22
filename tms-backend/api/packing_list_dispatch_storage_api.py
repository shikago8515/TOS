from __future__ import annotations

from datetime import datetime
from uuid import uuid4

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse

from modules.packing_list_dispatch_storage_module import (
    AUTOMATION_ID,
    BUCKET_KEY,
    EXCEL_CONTENT_TYPE,
    OBJECT_ROOT,
    DispatchPackingListAttemptPayload,
    DispatchPackingListCheckpointPayload,
    DispatchPackingListInterruptPayload,
    attachment_header,
    attempt_payload,
    batch_payload,
    checkpoint_counts,
    date_folder,
    merge_checkpoint,
    normalize_batch_status,
    normalize_resume_mode,
    safe_json,
    store_checkpoint_file,
    stored_file_payload,
)
from utils.minio_storage import get_minio_bucket, get_object_response, put_object_bytes, sanitize_object_segment
from utils.mysql_store import (
    create_automation_batch,
    create_automation_batch_attempt,
    get_automation_batch,
    get_automation_batch_attempt,
    insert_automation_run_file,
    list_automation_batches,
    update_automation_batch_attempt,
    update_automation_batch_checkpoint,
)


router = APIRouter(
    prefix="/automation/packing-list-dispatch-automation",
    tags=["Goods Dispatch Approval Storage"],
)


def _require_batch(batch_id: str) -> dict:
    row = get_automation_batch(batch_id)
    if not row or row.get("automation_id") != AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="Dispatch 自动化批次不存在。")
    return row


@router.post("/batches")
async def create_batch(
    run_id: str = Form(""),
    batch_name: str = Form(""),
    source_file: UploadFile = File(...),
) -> dict:
    filename = sanitize_object_segment(source_file.filename or "dispatch-automation.xlsx")
    if not filename.lower().endswith((".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="Dispatch 自动化批次只支持 Excel 文件。")
    content = await source_file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Dispatch 自动化源 Excel 为空。")

    now = datetime.utcnow()
    batch_id = f"plda-{now.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
    bucket = get_minio_bucket(BUCKET_KEY)
    object_prefix = f"{OBJECT_ROOT}/{date_folder(now)}/{batch_id}"
    object_key = f"{object_prefix}/source/{filename}"
    stored = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type=source_file.content_type or EXCEL_CONTENT_TYPE,
    )
    source = {
        "bucket": bucket,
        "objectKey": object_key,
        "originalFilename": filename,
        "contentType": source_file.content_type or EXCEL_CONTENT_TYPE,
        "fileSize": stored["file_size"],
        "sha256": stored["sha256"],
        "downloadPath": f"/api/automation/packing-list-dispatch-automation/batches/{batch_id}/source/download",
    }
    row = create_automation_batch({
        "batch_id": batch_id,
        "automation_id": AUTOMATION_ID,
        "module_id": AUTOMATION_ID,
        "run_id": run_id,
        "batch_name": batch_name or filename,
        "source_file_name": filename,
        "source_file_sha256": stored["sha256"],
        "source_file": source,
        "status": "pending",
        "message": "Dispatch 自动化批次已创建，等待执行。",
        "checkpoint": {
            "batchId": batch_id,
            "automationId": AUTOMATION_ID,
            "status": "pending",
            "items": [],
            "groupResults": [],
            "createdAt": now.isoformat(),
            "updatedAt": now.isoformat(),
        },
        "bucket": bucket,
        "object_prefix": object_prefix,
    })
    file_row = None
    if run_id:
        file_row = insert_automation_run_file({
            "run_id": run_id,
            "file_role": "source_excel",
            "bucket": bucket,
            "object_key": object_key,
            "original_filename": filename,
            "content_type": source_file.content_type or EXCEL_CONTENT_TYPE,
            "file_size": stored["file_size"],
            "sha256": stored["sha256"],
        })
    return {
        "ok": True,
        "batch": batch_payload(row),
        "sourceFile": source,
        "file": stored_file_payload(file_row) if file_row else None,
    }


@router.get("/batches")
def list_batches(limit: int = Query(10, ge=1, le=50)) -> dict:
    return {
        "ok": True,
        "batches": [batch_payload(row) for row in list_automation_batches(AUTOMATION_ID, limit=limit)],
    }


@router.get("/batches/latest")
def read_latest_batch() -> dict:
    rows = list_automation_batches(AUTOMATION_ID, limit=20, include_payloads=False)
    selected = next((row for row in rows if batch_payload(row).get("resumable")), None)
    if selected:
        selected = get_automation_batch(selected["batch_id"]) or selected
    return {"ok": True, "batch": batch_payload(selected)}


@router.get("/batches/{batch_id}")
def read_batch(batch_id: str) -> dict:
    return {"ok": True, "batch": batch_payload(_require_batch(batch_id))}


@router.get("/batches/{batch_id}/source/download")
def download_source(batch_id: str):
    row = _require_batch(batch_id)
    source = safe_json(row.get("source_file_json")) or {}
    bucket = source.get("bucket") or row.get("bucket")
    object_key = source.get("objectKey") or source.get("object_key")
    if not bucket or not object_key:
        raise HTTPException(status_code=404, detail="Dispatch 自动化批次没有可下载的源 Excel。")
    try:
        response = get_object_response(bucket, object_key)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Dispatch 自动化源 Excel 暂时无法从存储读取。") from exc
    filename = source.get("originalFilename") or row.get("source_file_name") or "dispatch-automation.xlsx"
    return StreamingResponse(
        response.stream(32 * 1024),
        media_type=source.get("contentType") or EXCEL_CONTENT_TYPE,
        headers={"Content-Disposition": attachment_header(filename), "Cache-Control": "no-store"},
        background=None,
    )


@router.post("/batches/{batch_id}/attempts")
def create_attempt(batch_id: str, payload: DispatchPackingListAttemptPayload) -> dict:
    row = _require_batch(batch_id)
    attempt = create_automation_batch_attempt({
        "attempt_id": f"plda-attempt-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}",
        "batch_id": batch_id,
        "run_id": payload.runId,
        "mode": normalize_resume_mode(payload.mode),
        "status": "running",
        "message": "Goods Dispatch approval attempt started",
        "started_at": datetime.utcnow(),
    })
    return {"ok": True, "attempt": attempt_payload(attempt), "batch": batch_payload(row)}


@router.post("/batches/{batch_id}/checkpoint")
def write_checkpoint(batch_id: str, payload: DispatchPackingListCheckpointPayload) -> dict:
    row = _require_batch(batch_id)
    attempt_id = payload.attemptId.strip()
    if attempt_id and not get_automation_batch_attempt(attempt_id):
        create_automation_batch_attempt({
            "attempt_id": attempt_id,
            "batch_id": batch_id,
            "run_id": payload.runId,
            "mode": normalize_resume_mode(payload.mode),
            "status": "running",
            "message": "Goods Dispatch approval attempt started from checkpoint",
            "started_at": datetime.utcnow(),
        })
    stored_files = [store_checkpoint_file(row, payload, file_payload) for file_payload in payload.files]
    checkpoint = merge_checkpoint(safe_json(row.get("checkpoint_json")) or {}, payload, stored_files)
    counts = checkpoint_counts(checkpoint)
    status = normalize_batch_status(payload.status, counts)
    updated = update_automation_batch_checkpoint(batch_id, {
        "run_id": payload.runId,
        "status": status,
        "message": payload.message or checkpoint.get("message", ""),
        "total_count": counts["total"],
        "completed_count": counts["completed"],
        "failed_count": counts["failed"],
        "pending_count": counts["pending"],
        "checkpoint": checkpoint,
    })
    if attempt_id:
        update_automation_batch_attempt(attempt_id, {
            "status": status if status in {"success", "failed", "partial", "interrupted"} else "running",
            "message": payload.message or checkpoint.get("message", ""),
            "result": payload.result or {"checkpoint": checkpoint},
            "finished_at": datetime.utcnow() if status in {"success", "failed", "partial", "interrupted"} else None,
        })
    return {
        "ok": True,
        "batch": batch_payload(updated or row),
        "storedFiles": [stored_file_payload(file_row) for file_row in stored_files],
    }


@router.post("/batches/{batch_id}/interrupt")
def interrupt_batch(batch_id: str, payload: DispatchPackingListInterruptPayload) -> dict:
    row = _require_batch(batch_id)
    if str(row.get("status") or "").lower() in {"success", "failed", "partial", "interrupted"}:
        return {"ok": True, "batch": batch_payload(row), "changed": False}
    checkpoint = {
        **(safe_json(row.get("checkpoint_json")) or {}),
        "status": "interrupted",
        "message": payload.message,
        "interruptedAt": datetime.utcnow().isoformat(),
        "updatedAt": datetime.utcnow().isoformat(),
    }
    counts = checkpoint_counts(checkpoint)
    updated = update_automation_batch_checkpoint(batch_id, {
        "run_id": payload.runId or row.get("run_id", ""),
        "status": "interrupted",
        "message": payload.message,
        "total_count": counts["total"] or int(row.get("total_count") or 0),
        "completed_count": counts["completed"] or int(row.get("completed_count") or 0),
        "failed_count": counts["failed"] or int(row.get("failed_count") or 0),
        "pending_count": counts["pending"] or int(row.get("pending_count") or 0),
        "checkpoint": checkpoint,
    })
    attempt_id = payload.attemptId.strip() or str(checkpoint.get("attemptId") or "").strip()
    if attempt_id:
        update_automation_batch_attempt(attempt_id, {
            "status": "interrupted",
            "message": payload.message,
            "result": {"checkpoint": checkpoint},
            "finished_at": datetime.utcnow(),
        })
    return {"ok": True, "batch": batch_payload(updated or row), "changed": True}
