from __future__ import annotations

import base64
import json
import re
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from modules.sample_automation_pdf_module import (
    AUTOMATION_ID,
    BUCKET_KEY,
    EXCEL_CONTENT_TYPE,
    OBJECT_ROOT,
    PDF_CONTENT_TYPE,
    SampleAutomationPdfError,
    build_confirmed_workbook_bytes,
    extract_pdf_summary,
    safe_json,
    validate_confirmed_rows,
)
from utils.minio_storage import (
    get_minio_bucket,
    get_object_response,
    put_object_bytes,
    sanitize_object_segment,
    sha256_bytes,
)
from utils.mysql_store import (
    create_automation_batch,
    create_automation_batch_attempt,
    get_automation_batch,
    get_automation_batch_attempt,
    get_automation_run,
    insert_automation_run_file,
    list_automation_batches,
    update_automation_batch_attempt,
    update_automation_batch_checkpoint,
)
from utils.request_identity import DataScope, LEGACY_LOCAL_DATA_SCOPE, require_portal_data_scope


router = APIRouter(
    prefix="/automation/dispatch-automation/pdf-summary",
    tags=["Sample Automation PDF Summary"],
    dependencies=[Depends(require_portal_data_scope)],
)

BEIJING_TZ = timezone(timedelta(hours=8))
MAX_PDF_FILES = 100
MAX_PDF_FILE_BYTES = 20 * 1024 * 1024
MAX_TOTAL_PDF_BYTES = 100 * 1024 * 1024


def _coerce_scope(value: object) -> DataScope:
    return value if isinstance(value, DataScope) else LEGACY_LOCAL_DATA_SCOPE


def _scoped_call(function, *args, scope: DataScope, **kwargs):
    if scope.is_legacy_all:
        return function(*args, **kwargs)
    return function(*args, scope=scope, **kwargs)


class SampleCheckpointPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    mode: str = "new"
    status: str = "running"
    message: str = ""
    checkpoint: dict[str, Any] = Field(default_factory=dict)
    itemResult: dict[str, Any] | None = None
    result: dict[str, Any] | None = None


class SampleInterruptPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    message: str = "样品自动化执行连接已中断。"


@router.post("/extract")
async def extract_pdf_files(
    pdf_files: list[UploadFile] = File(...),
) -> dict[str, Any]:
    uploads = await _read_pdf_uploads(pdf_files)
    try:
        extraction = extract_pdf_summary([(item["fileName"], item["content"]) for item in uploads])
    except SampleAutomationPdfError as exc:
        raise _pdf_http_error(exc) from exc
    return {
        "ok": True,
        **extraction,
    }


@router.post("/confirm")
async def confirm_pdf_summary(
    run_id: str = Form(""),
    batch_name: str = Form(""),
    rows_json: str = Form(...),
    pdf_files: list[UploadFile] = File(...),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_scope(scope).for_owner_data()
    if run_id and not _scoped_call(get_automation_run, run_id, scope=scope):
        raise HTTPException(status_code=404, detail="自动化执行记录不存在，无法存档确认结果。")

    uploads = await _read_pdf_uploads(pdf_files)
    try:
        raw_rows = json.loads(rows_json)
    except (TypeError, ValueError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail="确认结果不是有效 JSON。") from exc

    try:
        source_summary = extract_pdf_summary([(item["fileName"], item["content"]) for item in uploads])
        rows = validate_confirmed_rows(raw_rows)
    except SampleAutomationPdfError as exc:
        raise _pdf_http_error(exc) from exc

    # 前端只可确认可编辑字段，行顺序和来源身份必须由本次上传的 PDF 重新计算，
    # 以避免陈旧页面或篡改后的 rows_json 指向另一份源文件。
    source_rows = source_summary["rows"]
    source_shape_changed = len(rows) != len(source_rows) or any(
        row.get("rowId") != source_row.get("rowId")
        or row.get("sourceId") != source_row.get("sourceId")
        for row, source_row in zip(rows, source_rows)
    )
    if source_shape_changed:
        raise HTTPException(
            status_code=400,
            detail="确认结果的行数、顺序或源 PDF 标识已变化，请重新识别。",
        )
    # 将服务端解析的来源坐标回填到确认结果，后续归档与断点续跑均以这些坐标追溯 PDF。
    for row, source_row in zip(rows, source_rows):
        row["sourceId"] = source_row["sourceId"]
        row["sourceFile"] = source_row["sourceFile"]
        row["sourcePage"] = source_row["sourcePage"]
        row["sourceRow"] = source_row["sourceRow"]
    try:
        _validate_confirmed_carton_totals(rows, source_summary["sources"])
    except SampleAutomationPdfError as exc:
        raise _pdf_http_error(exc) from exc

    workbook_bytes = build_confirmed_workbook_bytes(rows)
    now_utc = _utc_now()
    now_beijing = datetime.now(BEIJING_TZ)
    batch_id = f"sample-pdf-{now_utc.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
    attempt_id = f"sample-attempt-{now_utc.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
    workbook_name = _next_daily_workbook_name(
        now_beijing,
        [
            row.get("source_file_name", "")
            for row in _scoped_call(
                list_automation_batches,
                AUTOMATION_ID,
                limit=100,
                include_payloads=False,
                scope=scope,
            )
        ],
    )
    bucket = get_minio_bucket(BUCKET_KEY)
    object_prefix = f"{OBJECT_ROOT}/{now_beijing.strftime('%Y-%m-%d')}/{batch_id}"

    # 先固化不可变的 PDF 输入与其哈希，再建立可执行批次，确保任何 checkpoint 都能
    # 回溯到同一组确认来源，而不是依赖用户本地尚未保存的上传文件。
    stored_pdf_sources: list[dict[str, Any]] = []
    stored_run_files: list[dict[str, Any]] = []
    for index, upload in enumerate(uploads, start=1):
        object_key = f"{object_prefix}/source-pdf/{index:03d}-{upload['fileName']}"
        stored = put_object_bytes(
            bucket=bucket,
            object_key=object_key,
            content=upload["content"],
            content_type=PDF_CONTENT_TYPE,
        )
        source_record = {
            "sourceId": source_summary["sources"][index - 1]["sourceId"],
            "fileName": upload["fileName"],
            "bucket": bucket,
            "objectKey": object_key,
            "contentType": PDF_CONTENT_TYPE,
            "fileSize": stored["file_size"],
            "sha256": stored["sha256"],
        }
        stored_pdf_sources.append(source_record)
        if run_id:
            stored_run_files.append(_scoped_call(insert_automation_run_file, {
                "run_id": run_id,
                "file_role": "source_pdf",
                "bucket": bucket,
                "object_key": object_key,
                "original_filename": upload["fileName"],
                "content_type": PDF_CONTENT_TYPE,
                "file_size": stored["file_size"],
                "sha256": stored["sha256"],
            }, scope=scope))

    workbook_object_key = f"{object_prefix}/source/{workbook_name}"
    stored_workbook = put_object_bytes(
        bucket=bucket,
        object_key=workbook_object_key,
        content=workbook_bytes,
        content_type=EXCEL_CONTENT_TYPE,
    )
    source_excel = {
        "bucket": bucket,
        "objectKey": workbook_object_key,
        "originalFilename": workbook_name,
        "contentType": EXCEL_CONTENT_TYPE,
        "fileSize": stored_workbook["file_size"],
        "sha256": stored_workbook["sha256"],
        "downloadPath": f"/api/automation/dispatch-automation/pdf-summary/batches/{batch_id}/source/download",
    }

    # checkpoint 同时保存业务键和 PDF 定位信息，恢复时可按设备分批执行且能定位原始页行。
    checkpoint_items = [
        {
            "workbookRow": index + 1,
            "purchaseOrder": row["purchaseOrder"],
            "changeEquipmentId": row["changeEquipmentId"],
            "noOfCarton": row["noOfCarton"],
            "poddDate": row["poddDate"],
            "invoiceNumber": row["invoiceNumber"],
            "sourceId": row["sourceId"],
            "sourceFile": row["sourceFile"],
            "sourcePage": row["sourcePage"],
            "status": "pending",
            "message": "等待执行",
        }
        for index, row in enumerate(rows, start=1)
    ]
    equipment_ids = list(dict.fromkeys(row["changeEquipmentId"] for row in rows))
    checkpoint = {
        "batchId": batch_id,
        "attemptId": attempt_id,
        "automationId": AUTOMATION_ID,
        "status": "running",
        "items": checkpoint_items,
        "sourcePdfs": stored_pdf_sources,
        "totalCount": len(rows),
        "completedCount": 0,
        "failedCount": 0,
        "pendingCount": len(rows),
        "batchCount": len(equipment_ids),
        "changeEquipmentIds": equipment_ids,
        "createdAt": now_utc.isoformat(),
        "updatedAt": now_utc.isoformat(),
    }
    batch_row = _scoped_call(create_automation_batch, {
        "batch_id": batch_id,
        "automation_id": AUTOMATION_ID,
        "module_id": AUTOMATION_ID,
        "run_id": run_id,
        "batch_name": batch_name or workbook_name,
        "source_file_name": workbook_name,
        "source_file_sha256": stored_workbook["sha256"],
        "source_file": source_excel,
        "status": "running",
        "message": f"已确认 {len(rows)} 行、{len(equipment_ids)} 个设备批次，等待执行。",
        "total_count": len(rows),
        "completed_count": 0,
        "failed_count": 0,
        "pending_count": len(rows),
        "checkpoint": checkpoint,
        "bucket": bucket,
        "object_prefix": object_prefix,
    }, scope=scope)
    attempt_row = _scoped_call(create_automation_batch_attempt, {
        "attempt_id": attempt_id,
        "batch_id": batch_id,
        "run_id": run_id,
        "mode": "new",
        "status": "running",
        "message": "样品自动化 PDF 汇总已确认，开始执行。",
        "started_at": now_utc,
    }, scope=scope)
    workbook_run_file = None
    if run_id:
        workbook_run_file = _scoped_call(insert_automation_run_file, {
            "run_id": run_id,
            "file_role": "source_excel",
            "bucket": bucket,
            "object_key": workbook_object_key,
            "original_filename": workbook_name,
            "content_type": EXCEL_CONTENT_TYPE,
            "file_size": stored_workbook["file_size"],
            "sha256": stored_workbook["sha256"],
        }, scope=scope)
        stored_run_files.append(workbook_run_file)

    return {
        "ok": True,
        "fileName": workbook_name,
        "fileBase64": base64.b64encode(workbook_bytes).decode("ascii"),
        "downloadPath": source_excel["downloadPath"],
        "rowCount": len(rows),
        "batchCount": len(equipment_ids),
        "changeEquipmentIds": equipment_ids,
        "rows": rows,
        "batch": _batch_payload(batch_row),
        "attempt": _attempt_payload(attempt_row),
        "storedFileCount": len(stored_run_files),
    }


@router.get("/batches")
def list_batches(
    limit: int = Query(10, ge=1, le=50),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_scope(scope).for_owner_data()
    return {
        "ok": True,
        "batches": [
            _batch_payload(row)
            for row in _scoped_call(
                list_automation_batches,
                AUTOMATION_ID,
                limit=limit,
                scope=scope,
            )
        ],
    }


@router.get("/batches/latest")
def read_latest_batch(
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_scope(scope).for_owner_data()
    rows = _scoped_call(list_automation_batches, AUTOMATION_ID, limit=1, scope=scope)
    return {"ok": True, "batch": _batch_payload(rows[0]) if rows else None}


@router.get("/batches/{batch_id}")
def read_batch(
    batch_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    return {
        "ok": True,
        "batch": _batch_payload(_require_batch(batch_id, _coerce_scope(scope).for_owner_data())),
    }


@router.get("/batches/{batch_id}/source/download")
def download_source_excel(
    batch_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
):
    row = _require_batch(batch_id, _coerce_scope(scope).for_owner_data())
    source = safe_json(row.get("source_file_json")) or {}
    bucket = source.get("bucket") or row.get("bucket")
    object_key = source.get("objectKey") or source.get("object_key")
    if not bucket or not object_key:
        raise HTTPException(status_code=404, detail="该批次没有可下载的确认 Excel。")
    try:
        response = get_object_response(bucket, object_key)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="确认 Excel 暂时无法从存储读取。") from exc
    filename = source.get("originalFilename") or row.get("source_file_name") or "sample-automation.xlsx"
    return StreamingResponse(
        response.stream(32 * 1024),
        media_type=source.get("contentType") or EXCEL_CONTENT_TYPE,
        headers={
            "Content-Disposition": _attachment_header(filename),
            "Cache-Control": "no-store",
        },
        background=None,
    )


@router.post("/batches/{batch_id}/checkpoint")
def write_checkpoint(
    batch_id: str,
    payload: SampleCheckpointPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_scope(scope).for_owner_data()
    row = _require_batch(batch_id, scope)
    current = safe_json(row.get("checkpoint_json")) or {}
    checkpoint = _merge_checkpoint(current, payload)
    counts = _checkpoint_counts(checkpoint)
    status = _normalize_status(payload.status, counts)
    checkpoint.update({
        "status": status,
        "totalCount": counts["total"],
        "completedCount": counts["completed"],
        "failedCount": counts["failed"],
        "pendingCount": counts["pending"],
        "message": payload.message or checkpoint.get("message", ""),
        "updatedAt": _utc_now().isoformat(),
    })
    updated = _scoped_call(update_automation_batch_checkpoint, batch_id, {
        "run_id": payload.runId or row.get("run_id", ""),
        "status": status,
        "message": checkpoint["message"],
        "total_count": counts["total"],
        "completed_count": counts["completed"],
        "failed_count": counts["failed"],
        "pending_count": counts["pending"],
        "checkpoint": checkpoint,
    }, scope=scope)
    attempt_id = payload.attemptId.strip() or str(checkpoint.get("attemptId") or "")
    if attempt_id:
        if not _scoped_call(get_automation_batch_attempt, attempt_id, scope=scope):
            _scoped_call(create_automation_batch_attempt, {
                "attempt_id": attempt_id,
                "batch_id": batch_id,
                "run_id": payload.runId,
                "mode": payload.mode,
                "status": "running",
                "message": "样品自动化从检查点开始执行。",
                "started_at": _utc_now(),
            }, scope=scope)
        _scoped_call(update_automation_batch_attempt, attempt_id, {
            "status": status if status in {"success", "failed", "partial", "interrupted"} else "running",
            "message": checkpoint["message"],
            "result": payload.result or {"checkpoint": checkpoint},
            "finished_at": _utc_now() if status in {"success", "failed", "partial", "interrupted"} else None,
        }, scope=scope)
    return {"ok": True, "batch": _batch_payload(updated or row)}


@router.post("/batches/{batch_id}/interrupt")
def interrupt_batch(
    batch_id: str,
    payload: SampleInterruptPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_scope(scope).for_owner_data()
    row = _require_batch(batch_id, scope)
    current = safe_json(row.get("checkpoint_json")) or {}
    checkpoint = {
        **current,
        "status": "interrupted",
        "message": payload.message,
        "interruptedAt": _utc_now().isoformat(),
        "updatedAt": _utc_now().isoformat(),
    }
    counts = _checkpoint_counts(checkpoint)
    updated = _scoped_call(update_automation_batch_checkpoint, batch_id, {
        "run_id": payload.runId or row.get("run_id", ""),
        "status": "interrupted",
        "message": payload.message,
        "total_count": counts["total"],
        "completed_count": counts["completed"],
        "failed_count": counts["failed"],
        "pending_count": counts["pending"],
        "checkpoint": checkpoint,
    }, scope=scope)
    attempt_id = payload.attemptId.strip() or str(current.get("attemptId") or "")
    if attempt_id and _scoped_call(get_automation_batch_attempt, attempt_id, scope=scope):
        _scoped_call(update_automation_batch_attempt, attempt_id, {
            "status": "interrupted",
            "message": payload.message,
            "result": {"checkpoint": checkpoint},
            "finished_at": _utc_now(),
        }, scope=scope)
    return {"ok": True, "batch": _batch_payload(updated or row)}


async def _read_pdf_uploads(pdf_files: list[UploadFile]) -> list[dict[str, Any]]:
    if not pdf_files:
        raise HTTPException(status_code=400, detail="请至少上传一个 PDF。")
    if len(pdf_files) > MAX_PDF_FILES:
        raise HTTPException(status_code=400, detail=f"单次最多上传 {MAX_PDF_FILES} 个 PDF。")

    uploads: list[dict[str, Any]] = []
    total_size = 0
    for index, upload in enumerate(pdf_files, start=1):
        filename = sanitize_object_segment(upload.filename or f"shipping-order-{index}.pdf")
        if not filename.lower().endswith(".pdf"):
            raise HTTPException(status_code=400, detail=f"{filename} 不是 PDF 文件。")
        content = await upload.read()
        if not content:
            raise HTTPException(status_code=400, detail=f"{filename} 为空。")
        if len(content) > MAX_PDF_FILE_BYTES:
            raise HTTPException(status_code=413, detail=f"{filename} 超过 20 MB 限制。")
        total_size += len(content)
        if total_size > MAX_TOTAL_PDF_BYTES:
            raise HTTPException(status_code=413, detail="本次上传的 PDF 总大小超过 100 MB。")
        if not content.startswith(b"%PDF"):
            raise HTTPException(status_code=400, detail=f"{filename} 不是有效 PDF。")
        uploads.append({
            "fileName": filename,
            "content": content,
            "sha256": sha256_bytes(content),
        })
    return uploads


def _require_batch(batch_id: str, scope: DataScope) -> dict[str, Any]:
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="样品自动化 PDF 批次不存在。")
    return row


def _batch_payload(row: dict[str, Any] | None) -> dict[str, Any] | None:
    if not row:
        return None
    checkpoint = safe_json(row.get("checkpoint_json")) or {}
    source = safe_json(row.get("source_file_json")) or {}
    return {
        "batchId": row.get("batch_id", ""),
        "automationId": row.get("automation_id", AUTOMATION_ID),
        "moduleId": row.get("module_id", AUTOMATION_ID),
        "runId": row.get("run_id", ""),
        "batchName": row.get("batch_name", ""),
        "status": row.get("status", ""),
        "message": row.get("message", ""),
        "totalCount": int(row.get("total_count") or checkpoint.get("totalCount") or 0),
        "completedCount": int(row.get("completed_count") or checkpoint.get("completedCount") or 0),
        "failedCount": int(row.get("failed_count") or checkpoint.get("failedCount") or 0),
        "pendingCount": int(row.get("pending_count") or checkpoint.get("pendingCount") or 0),
        "batchCount": int(checkpoint.get("batchCount") or 0),
        "changeEquipmentIds": checkpoint.get("changeEquipmentIds") or [],
        "sourceFileName": row.get("source_file_name", ""),
        "sourceFile": source,
        "checkpoint": checkpoint,
    }


def _attempt_payload(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "attemptId": row.get("attempt_id", ""),
        "batchId": row.get("batch_id", ""),
        "runId": row.get("run_id", ""),
        "mode": row.get("mode", ""),
        "status": row.get("status", ""),
        "message": row.get("message", ""),
    }


def _merge_checkpoint(current: dict[str, Any], payload: SampleCheckpointPayload) -> dict[str, Any]:
    checkpoint = {
        **current,
        **payload.checkpoint,
        "attemptId": payload.attemptId or current.get("attemptId", ""),
    }
    items = [dict(item) for item in checkpoint.get("items") or []]
    if payload.itemResult:
        item_result = dict(payload.itemResult)
        workbook_row = int(item_result.get("rowIndex") or item_result.get("workbookRow") or 0)
        target_index = next(
            (index for index, item in enumerate(items) if int(item.get("workbookRow") or 0) == workbook_row),
            -1,
        )
        status = "success" if item_result.get("ok") else (
            "skipped" if item_result.get("skipped") else "failed"
        )
        merged_item = {
            **(items[target_index] if target_index >= 0 else {}),
            **item_result,
            "status": status,
            "message": item_result.get("error") or ("已完成" if status == "success" else "已跳过"),
            "updatedAt": _utc_now().isoformat(),
        }
        if target_index >= 0:
            items[target_index] = merged_item
        else:
            items.append(merged_item)
    checkpoint["items"] = items
    if payload.result is not None:
        checkpoint["result"] = payload.result
    return checkpoint


def _checkpoint_counts(checkpoint: dict[str, Any]) -> dict[str, int]:
    items = checkpoint.get("items") or []
    if items:
        completed = sum(1 for item in items if item.get("status") in {"success", "skipped"})
        failed = sum(1 for item in items if item.get("status") == "failed")
        total = len(items)
        return {
            "total": total,
            "completed": completed,
            "failed": failed,
            "pending": max(0, total - completed - failed),
        }
    result = checkpoint.get("result") or {}
    total = int(result.get("totalPoCount") or checkpoint.get("totalCount") or 0)
    completed = int(result.get("completedPoCount") or checkpoint.get("completedCount") or 0)
    failed = int(result.get("failedPoCount") or checkpoint.get("failedCount") or 0)
    return {
        "total": total,
        "completed": completed,
        "failed": failed,
        "pending": max(0, total - completed - failed),
    }


def _normalize_status(raw_status: str, counts: dict[str, int]) -> str:
    status = str(raw_status or "").strip().lower()
    if status == "interrupted":
        return "interrupted"
    if status in {"success", "failed", "partial"}:
        if counts["pending"] > 0 and counts["completed"] > 0:
            return "partial"
        return status
    if counts["pending"] == 0 and counts["failed"] == 0 and counts["total"] > 0:
        return "success"
    if counts["pending"] == 0 and counts["completed"] > 0 and counts["failed"] > 0:
        return "partial"
    return "running"


def _pdf_http_error(exc: SampleAutomationPdfError) -> HTTPException:
    return HTTPException(
        status_code=422,
        detail={
            "message": str(exc),
            "details": exc.details,
        },
    )


def _validate_confirmed_carton_totals(
    rows: list[dict[str, Any]],
    sources: list[dict[str, Any]],
) -> None:
    mismatches: list[dict[str, Any]] = []
    for source in sources:
        checks = source.get("cartonTotalChecks") or []
        expected = next(
            (check.get("expected") for check in checks if check.get("expected") is not None),
            None,
        )
        if expected is None:
            continue
        extracted = sum(
            int(row["noOfCarton"])
            for row in rows
            if row.get("sourceId") == source.get("sourceId")
            and str(row.get("noOfCarton") or "").isdigit()
        )
        if extracted != int(expected):
            mismatches.append({
                "sourceFile": source.get("fileName", ""),
                "expected": int(expected),
                "confirmed": extracted,
                "message": f"确认箱数合计 {extracted} 与 PDF Shipping Totals {expected} 不一致。",
            })
    if mismatches:
        raise SampleAutomationPdfError(
            "确认结果的箱数合计与源 PDF 不一致，请修正 No. of Carton 后再执行。",
            details=mismatches,
        )


def _attachment_header(filename: str) -> str:
    safe_name = sanitize_object_segment(filename or "sample-automation.xlsx")
    encoded_name = quote(safe_name)
    return f'attachment; filename="sample-automation.xlsx"; filename*=UTF-8\'\'{encoded_name}'


def _next_daily_workbook_name(
    now_beijing: datetime,
    existing_names: list[str],
) -> str:
    stem = f"{now_beijing.strftime('%Y-%m-%d')}-样品自动化"
    pattern = re.compile(rf"^{re.escape(stem)}(?:-(\d+))?\.xlsx$", re.IGNORECASE)
    suffixes: list[int] = []
    for raw_name in existing_names:
        match = pattern.fullmatch(str(raw_name or "").strip())
        if not match:
            continue
        suffixes.append(int(match.group(1) or 0))
    if not suffixes:
        return f"{stem}.xlsx"
    return f"{stem}-{max(suffixes) + 1}.xlsx"


def _utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)
