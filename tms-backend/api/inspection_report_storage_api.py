from __future__ import annotations

import json
import re
from datetime import date, datetime, timezone
from urllib.parse import quote
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse

from modules.inspection_report_storage_module import (
    AUTOMATION_ID,
    BUCKET_KEY,
    EXCEL_CONTENT_TYPE,
    OBJECT_ROOT,
    InspectionReportAttemptPayload,
    InspectionReportCheckpointPayload,
    InspectionReportInterruptPayload,
    attachment_header,
    attempt_payload,
    batch_payload,
    create_restart_attempt_and_reset_batch,
    checkpoint_counts,
    date_folder,
    merge_checkpoint,
    normalize_batch_status,
    normalize_resume_mode,
    safe_json,
    store_checkpoint_file,
    stored_file_payload,
)
from utils.automation_checkpoint_capability import (
    AutomationCheckpointCapabilityError,
    issue_automation_checkpoint_capability,
    resolve_automation_checkpoint_signing_key,
    verify_automation_checkpoint_capability,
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
from utils.request_identity import DataScope, LEGACY_LOCAL_DATA_SCOPE, require_portal_data_scope


router = APIRouter(
    prefix="/automation/inspection-report-auto-download",
    tags=["Inspection Report Download Storage"],
)
executor_router = APIRouter(
    prefix="/automation-executor/inspection-report-auto-download",
    tags=["Inspection Report Download Executor Storage"],
)


def _scoped_call(function, *args, scope: DataScope, **kwargs):
    if scope.is_legacy_all:
        return function(*args, **kwargs)
    return function(*args, scope=scope, **kwargs)


def _coerce_scope(value: object) -> DataScope:
    return value if isinstance(value, DataScope) else LEGACY_LOCAL_DATA_SCOPE


def _require_batch(batch_id: str, scope: DataScope) -> dict:
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="Inspection Report 自动化批次不存在。")
    return row


def _attempt_payload_with_checkpoint_capability(
    attempt: dict,
    batch: dict,
    scope: DataScope,
) -> dict:
    payload = attempt_payload(attempt)
    if payload is None:
        raise HTTPException(status_code=500, detail="Inspection Report attempt 创建失败。")

    run_id = str(attempt.get("run_id") or batch.get("run_id") or "").strip()
    try:
        signing_key = resolve_automation_checkpoint_signing_key()
        token, claims = issue_automation_checkpoint_capability(
            signing_key,
            automation_id=AUTOMATION_ID,
            batch_id=str(attempt.get("batch_id") or batch.get("batch_id") or "").strip(),
            attempt_id=str(attempt.get("attempt_id") or "").strip(),
            run_id=run_id,
            tenant_id=scope.tenant_id,
            user_id=scope.user_id,
            username=scope.username,
            visibility=scope.visibility,
        )
    except AutomationCheckpointCapabilityError as exc:
        if not scope.is_legacy_all:
            raise HTTPException(
                status_code=503,
                detail="Inspection Report checkpoint 执行器认证暂不可用。",
            ) from exc
    else:
        payload.update({
            "checkpointToken": token,
            "checkpointPath": (
                f"/api/automation-executor/{quote(AUTOMATION_ID, safe='')}"
                f"/batches/{quote(str(attempt.get('batch_id') or ''), safe='')}/checkpoint"
            ),
            "checkpointTokenExpiresAt": datetime.fromtimestamp(
                claims.expires_at,
                tz=timezone.utc,
            ).isoformat().replace("+00:00", "Z"),
        })
    return payload


@router.post("/batches")
async def create_batch(
    run_id: str = Form(""),
    batch_name: str = Form(""),
    po_numbers: str = Form(""),
    source_mode: str = Form(""),
    date_filter_mode: str = Form("after"),
    report_date_from: str = Form(""),
    report_date_to: str = Form(""),
    inspectors: str = Form("[]"),
    factories: str = Form("[]"),
    filter_fields: str = Form("{}"),
    source_file: UploadFile | None = File(None),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict:
    scope = _coerce_scope(scope).for_owner_data()
    manual_po_numbers = _normalize_manual_po_numbers(po_numbers)
    normalized_source_mode = _normalize_source_mode(source_mode)
    normalized_date_filter_mode = _normalize_date_filter_mode(date_filter_mode)
    normalized_report_date_from = _normalize_report_date(report_date_from, "开始日期")
    normalized_report_date_to = _normalize_report_date(report_date_to, "结束日期")
    normalized_inspectors = _normalize_filter_values(inspectors, "验货人")
    normalized_factories = _normalize_factory_values(factories)
    normalized_filter_fields = _normalize_filter_fields(filter_fields)

    if normalized_source_mode == "report-date":
        if source_file is not None or manual_po_numbers:
            raise HTTPException(status_code=400, detail="按 Report Date 下载不能同时上传 Excel 或输入 PO。")
        if not normalized_factories:
            raise HTTPException(status_code=400, detail="请至少选择一个 TradeBeyond 工厂。")
        if normalized_date_filter_mode == "range" and (
            not normalized_report_date_from or not normalized_report_date_to
        ):
            raise HTTPException(status_code=400, detail="按日期区间筛选时，请同时选择开始日期和结束日期。")
        if (
            normalized_report_date_from
            and normalized_report_date_to
            and normalized_report_date_from >= normalized_report_date_to
        ):
            raise HTTPException(status_code=400, detail="Report Date 结束日期必须晚于开始日期。")
        filename = "report-date-query.json"
        source_filters = {
            "dateFilterMode": normalized_date_filter_mode,
            "reportDateFrom": normalized_report_date_from,
            "reportDateTo": normalized_report_date_to,
            "inspectors": normalized_inspectors,
            "factories": normalized_factories,
            "filterFields": normalized_filter_fields,
        }
        content = json.dumps(
            {
                "sourceMode": "report-date",
                **source_filters,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        content_type = "application/json"
        source_type = "report-date"
    elif source_file is not None:
        if normalized_source_mode == "manual-po":
            raise HTTPException(status_code=400, detail="手动 PO 模式不能同时上传 Excel 文件。")
        if normalized_source_mode == "excel" and manual_po_numbers:
            raise HTTPException(status_code=400, detail="Excel 模式不能同时提交手动 PO。")
        filename = sanitize_object_segment(source_file.filename or "inspection-report.xlsx")
        if not filename.lower().endswith((".xlsx", ".xls")):
            raise HTTPException(
                status_code=400,
                detail="Inspection Report 自动化批次仅支持 .xls 或 .xlsx 文件，不支持 .xlsm。",
            )
        content = await source_file.read()
        if not content:
            raise HTTPException(status_code=400, detail="Inspection Report 自动化源 Excel 为空。")
        content_type = source_file.content_type or EXCEL_CONTENT_TYPE
        source_type = "manual-and-excel" if manual_po_numbers else "excel"
    else:
        if normalized_source_mode == "excel":
            raise HTTPException(status_code=400, detail="Excel 模式必须上传包含 PO 列的 Excel 文件。")
        if not manual_po_numbers:
            raise HTTPException(status_code=400, detail="请手动输入至少一个 PO，或上传包含 PO 的 Excel 文件。")
        filename = "manual-po-list.json"
        content = json.dumps(
            {"poNumbers": manual_po_numbers},
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        content_type = "application/json"
        source_type = "manual-po"

    if normalized_source_mode != "report-date":
        source_filters = {
            "dateFilterMode": "after",
            "reportDateFrom": "",
            "reportDateTo": "",
            "inspectors": [],
            "factories": [],
            "filterFields": {},
        }

    now = datetime.utcnow()
    batch_id = f"irad-{now.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
    bucket = get_minio_bucket(BUCKET_KEY)
    object_prefix = f"{OBJECT_ROOT}/{date_folder(now)}/{batch_id}"
    object_key = f"{object_prefix}/source/{filename}"
    stored = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type=content_type,
    )
    source = {
        "bucket": bucket,
        "objectKey": object_key,
        "originalFilename": filename,
        "contentType": content_type,
        "fileSize": stored["file_size"],
        "sha256": stored["sha256"],
        "sourceType": source_type,
        "sourceMode": source_type,
        "manualPoNumbers": manual_po_numbers,
        "reportDateFrom": source_filters["reportDateFrom"],
        "reportDateTo": source_filters["reportDateTo"],
        "dateFilterMode": source_filters["dateFilterMode"],
        "inspectors": source_filters["inspectors"],
        "factories": source_filters["factories"],
        "filterFields": source_filters["filterFields"],
        "downloadPath": f"/api/automation/inspection-report-auto-download/batches/{batch_id}/source/download",
    }
    row = _scoped_call(create_automation_batch, {
        "batch_id": batch_id,
        "automation_id": AUTOMATION_ID,
        "module_id": AUTOMATION_ID,
        "run_id": run_id,
        "batch_name": batch_name or filename,
        "source_file_name": filename,
        "source_file_sha256": stored["sha256"],
        "source_file": source,
        "status": "pending",
        "message": "Inspection Report 自动化批次已创建，等待执行。",
        "checkpoint": {
            "batchId": batch_id,
            "automationId": AUTOMATION_ID,
            "status": "pending",
            "items": [],
            "groupResults": [],
            "sourceFilters": source_filters,
            "createdAt": now.isoformat(),
            "updatedAt": now.isoformat(),
        },
        "bucket": bucket,
        "object_prefix": object_prefix,
    }, scope=scope)
    file_row = None
    if run_id:
        file_role = {
            "excel": "source_excel",
            "manual-and-excel": "source_excel",
            "manual-po": "source_po_list",
            "report-date": "source_report_date_query",
        }.get(source_type, "source_input")
        file_row = _scoped_call(insert_automation_run_file, {
            "run_id": run_id,
            "file_role": file_role,
            "bucket": bucket,
            "object_key": object_key,
            "original_filename": filename,
            "content_type": content_type,
            "file_size": stored["file_size"],
            "sha256": stored["sha256"],
        }, scope=scope)
    return {
        "ok": True,
        "batch": batch_payload(row),
        "sourceFile": source,
        "file": stored_file_payload(file_row) if file_row else None,
    }


def _normalize_manual_po_numbers(value: str) -> list[str]:
    raw = str(value or "").strip()
    if not raw:
        return []
    try:
        decoded = json.loads(raw)
    except (TypeError, ValueError):
        decoded = raw
    sources = decoded if isinstance(decoded, list) else [decoded]
    result: list[str] = []
    seen: set[str] = set()
    for source in sources:
        for item in re.split(r"[\s,，;；|]+", str(source or "")):
            po_number = item.strip()
            if not po_number or po_number in seen:
                continue
            if len(po_number) > 100:
                raise HTTPException(status_code=400, detail="手动输入的 PO 长度不能超过 100 个字符。")
            seen.add(po_number)
            result.append(po_number)
            if len(result) > 5000:
                raise HTTPException(status_code=400, detail="单个批次最多允许 5000 个 PO。")
    return result


def _normalize_source_mode(value: str) -> str:
    normalized = str(value or "").strip().lower().replace("_", "-")
    aliases = {
        "manual": "manual-po",
        "manual-po-list": "manual-po",
        "po": "manual-po",
        "date": "report-date",
        "reportdate": "report-date",
        "excel-and-manual": "manual-and-excel",
    }
    normalized = aliases.get(normalized, normalized)
    return normalized if normalized in {"manual-po", "excel", "manual-and-excel", "report-date"} else ""


def _normalize_report_date(value: str, label: str) -> str:
    normalized = str(value or "").strip()
    if not normalized:
        return ""
    try:
        parsed = date.fromisoformat(normalized)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Report Date {label}格式必须为 YYYY-MM-DD。") from exc
    return parsed.isoformat()


def _normalize_date_filter_mode(value: str) -> str:
    return "range" if str(value or "").strip().lower() == "range" else "after"


def _decode_json_form_value(value: str, fallback):
    if not isinstance(value, str):
        return fallback
    raw = str(value or "").strip()
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="验货报告筛选条件格式无效。") from exc


def _normalize_filter_values(value: str, label: str) -> list[str]:
    decoded = _decode_json_form_value(value, [])
    sources = decoded if isinstance(decoded, list) else [decoded]
    result: list[str] = []
    seen: set[str] = set()
    for source in sources:
        candidate = str(
            source.get("name") if isinstance(source, dict) else source or ""
        ).replace("\r", " ").replace("\n", " ").strip()
        candidate = re.sub(r"\s+", " ", candidate)
        if not candidate or candidate in seen:
            continue
        if len(candidate) > 200:
            raise HTTPException(status_code=400, detail=f"{label}筛选值不能超过 200 个字符。")
        seen.add(candidate)
        result.append(candidate)
    return result


def _normalize_factory_values(value: str) -> list[dict]:
    decoded = _decode_json_form_value(value, [])
    sources = decoded if isinstance(decoded, list) else [decoded]
    result: list[dict] = []
    seen: set[str] = set()
    for source in sources:
        record = source if isinstance(source, dict) else {"name": source}
        name = re.sub(r"\s+", " ", str(record.get("name") or "").strip())
        if not name:
            continue
        if len(name) > 200:
            raise HTTPException(status_code=400, detail="工厂名称不能超过 200 个字符。")
        domain_id = str(record.get("domainId") or record.get("domain_id") or "").strip()
        key = str(domain_id or record.get("id") or record.get("code") or name).strip().lower()
        if key in seen:
            continue
        seen.add(key)
        result.append({
            "id": str(record.get("id") or "").strip(),
            "code": str(record.get("code") or "").strip(),
            "domainId": domain_id,
            "refNo": str(record.get("refNo") or record.get("code") or "").strip(),
            "name": name,
        })
    return result


def _normalize_filter_fields(value: str) -> dict:
    decoded = _decode_json_form_value(value, {})
    if not isinstance(decoded, dict):
        return {}
    result: dict[str, dict] = {}
    for key in ("reportDate", "inspectors", "factory"):
        source = decoded.get(key)
        record = source if isinstance(source, dict) else {"fieldId": source}
        field_id = str(record.get("fieldId") or "").strip()
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", field_id):
            continue
        result[key] = {
            "fieldId": field_id,
            "label": str(record.get("label") or "").strip(),
            "type": str(record.get("type") or "").strip(),
        }
    return result


@router.get("/batches")
def list_batches(
    limit: int = Query(10, ge=1, le=100),
    offset: int = Query(0, ge=0, le=100000),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict:
    scope = _coerce_scope(scope).for_owner_data()
    return {
        "ok": True,
        "batches": [
            batch_payload(row)
            for row in _scoped_call(
                list_automation_batches,
                AUTOMATION_ID,
                limit=limit,
                offset=offset,
                scope=scope,
            )
        ],
    }


@router.get("/batches/latest")
def read_latest_batch(
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict:
    scope = _coerce_scope(scope).for_owner_data()
    rows = _scoped_call(list_automation_batches, AUTOMATION_ID, limit=20, scope=scope)
    selected = next((row for row in rows if batch_payload(row).get("resumable")), None)
    if selected:
        selected = _scoped_call(get_automation_batch, selected["batch_id"], scope=scope) or selected
    return {"ok": True, "batch": batch_payload(selected)}


@router.get("/batches/{batch_id}")
def read_batch(
    batch_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict:
    return {
        "ok": True,
        "batch": batch_payload(_require_batch(batch_id, _coerce_scope(scope).for_owner_data())),
    }


@router.get("/batches/{batch_id}/source/download")
def download_source(
    batch_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
):
    row = _require_batch(batch_id, _coerce_scope(scope).for_owner_data())
    source = safe_json(row.get("source_file_json")) or {}
    bucket = source.get("bucket") or row.get("bucket")
    object_key = source.get("objectKey") or source.get("object_key")
    if not bucket or not object_key:
        raise HTTPException(status_code=404, detail="Inspection Report 自动化批次没有可下载的源 Excel。")
    try:
        response = get_object_response(bucket, object_key)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Inspection Report 自动化源 Excel 暂时无法从存储读取。") from exc
    filename = source.get("originalFilename") or row.get("source_file_name") or "inspection-report.xlsx"
    return StreamingResponse(
        response.stream(32 * 1024),
        media_type=source.get("contentType") or EXCEL_CONTENT_TYPE,
        headers={"Content-Disposition": attachment_header(filename), "Cache-Control": "no-store"},
        background=None,
    )


@router.post("/batches/{batch_id}/attempts")
def create_attempt(
    batch_id: str,
    payload: InspectionReportAttemptPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict:
    scope = _coerce_scope(scope).for_owner_data()
    row = _require_batch(batch_id, scope)
    mode = normalize_resume_mode(payload.mode)
    attempt_id = f"irad-attempt-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
    if mode == "restart":
        restarted_batch, attempt = create_restart_attempt_and_reset_batch(
            batch_id,
            attempt_id=attempt_id,
            run_id=payload.runId,
            started_at=datetime.utcnow(),
            scope=scope,
        )
        return {
            "ok": True,
            "attempt": _attempt_payload_with_checkpoint_capability(attempt, restarted_batch, scope),
            "batch": batch_payload(restarted_batch),
        }

    attempt = _scoped_call(create_automation_batch_attempt, {
        "attempt_id": attempt_id,
        "batch_id": batch_id,
        "run_id": payload.runId,
        "mode": mode,
        "status": "running",
        "message": "Inspection Report download attempt started",
        "started_at": datetime.utcnow(),
    }, scope=scope)
    return {
        "ok": True,
        "attempt": _attempt_payload_with_checkpoint_capability(attempt, row, scope),
        "batch": batch_payload(row),
    }


@router.post("/batches/{batch_id}/checkpoint")
def write_checkpoint(
    batch_id: str,
    payload: InspectionReportCheckpointPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict:
    scope = _coerce_scope(scope).for_owner_data()
    row = _require_batch(batch_id, scope)
    bound_run_id = str(row.get("run_id") or "").strip()
    requested_run_id = payload.runId.strip()
    if bound_run_id and requested_run_id and bound_run_id != requested_run_id:
        raise HTTPException(status_code=409, detail="Checkpoint runId does not belong to this batch.")

    attempt_id = payload.attemptId.strip()
    attempt_row = (
        _scoped_call(get_automation_batch_attempt, attempt_id, scope=scope)
        if attempt_id
        else None
    )
    if attempt_row and str(attempt_row.get("batch_id") or "").strip() != batch_id:
        raise HTTPException(status_code=409, detail="Checkpoint attemptId does not belong to this batch.")
    if attempt_id and not attempt_row:
        _scoped_call(create_automation_batch_attempt, {
            "attempt_id": attempt_id,
            "batch_id": batch_id,
            "run_id": payload.runId,
            "mode": normalize_resume_mode(payload.mode),
            "status": "running",
            "message": "Inspection Report download attempt started from checkpoint",
            "started_at": datetime.utcnow(),
        }, scope=scope)
    stored_files = [
        store_checkpoint_file(row, payload, file_payload, scope=scope)
        for file_payload in payload.files
    ]
    checkpoint = merge_checkpoint(safe_json(row.get("checkpoint_json")) or {}, payload, stored_files)
    counts = checkpoint_counts(checkpoint)
    status = normalize_batch_status(payload.status, counts)
    updated = _scoped_call(update_automation_batch_checkpoint, batch_id, {
        "run_id": payload.runId,
        "status": status,
        "message": payload.message or checkpoint.get("message", ""),
        "total_count": counts["total"],
        "completed_count": counts["completed"],
        "failed_count": counts["failed"],
        "pending_count": counts["pending"],
        "checkpoint": checkpoint,
    }, scope=scope)
    if attempt_id:
        _scoped_call(update_automation_batch_attempt, attempt_id, {
            "status": status if status in {"success", "failed", "partial", "interrupted"} else "running",
            "message": payload.message or checkpoint.get("message", ""),
            "result": payload.result or {"checkpoint": checkpoint},
            "finished_at": datetime.utcnow() if status in {"success", "failed", "partial", "interrupted"} else None,
        }, scope=scope)
    return {
        "ok": True,
        "batch": batch_payload(updated or row),
        "storedFiles": [stored_file_payload(file_row) for file_row in stored_files],
    }


@executor_router.post("/batches/{batch_id}/checkpoint")
def write_executor_checkpoint(
    batch_id: str,
    payload: InspectionReportCheckpointPayload,
    checkpoint_token: str | None = Header(
        default=None,
        alias="X-TOS-Automation-Checkpoint-Token",
    ),
) -> dict:
    try:
        signing_key = resolve_automation_checkpoint_signing_key()
        claims = verify_automation_checkpoint_capability(
            signing_key,
            str(checkpoint_token or ""),
        )
    except AutomationCheckpointCapabilityError as exc:
        status_code = 503 if "signing key" in str(exc) else 401
        detail = (
            "Inspection Report checkpoint 执行器认证暂不可用。"
            if status_code == 503
            else "Inspection Report checkpoint 执行器令牌无效或已过期。"
        )
        raise HTTPException(status_code=status_code, detail=detail) from exc

    expected_bindings = (
        (claims.automation_id, AUTOMATION_ID),
        (claims.batch_id, batch_id),
        (claims.attempt_id, payload.attemptId.strip()),
        (claims.run_id, payload.runId.strip()),
    )
    if any(expected != actual for expected, actual in expected_bindings):
        raise HTTPException(
            status_code=403,
            detail="Inspection Report checkpoint 执行器令牌与当前批次不匹配。",
        )

    scope = (
        LEGACY_LOCAL_DATA_SCOPE
        if claims.visibility == "legacy_all"
        else DataScope(
            tenant_id=claims.tenant_id,
            user_id=claims.user_id,
            username=claims.username,
            permissions=("tos.portal.use",),
            visibility="owner",
        )
    )
    return write_checkpoint(batch_id, payload, scope=scope)


@router.post("/batches/{batch_id}/interrupt")
def interrupt_batch(
    batch_id: str,
    payload: InspectionReportInterruptPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict:
    scope = _coerce_scope(scope).for_owner_data()
    row = _require_batch(batch_id, scope)
    if str(row.get("status") or "").lower() in {"success", "failed", "partial", "interrupted"}:
        return {"ok": True, "batch": batch_payload(row), "changed": False}
    message = payload.message or "当前验货报告下载批次已中断，可从断点继续。"
    checkpoint = {
        **(safe_json(row.get("checkpoint_json")) or {}),
        "status": "interrupted",
        "message": message,
        "interruptedAt": datetime.utcnow().isoformat(),
        "updatedAt": datetime.utcnow().isoformat(),
    }
    counts = checkpoint_counts(checkpoint)
    updated = _scoped_call(update_automation_batch_checkpoint, batch_id, {
        "run_id": payload.runId or row.get("run_id", ""),
        "status": "interrupted",
        "message": message,
        "total_count": counts["total"] or int(row.get("total_count") or 0),
        "completed_count": counts["completed"] or int(row.get("completed_count") or 0),
        "failed_count": counts["failed"] or int(row.get("failed_count") or 0),
        "pending_count": counts["pending"] or int(row.get("pending_count") or 0),
        "checkpoint": checkpoint,
    }, scope=scope)
    attempt_id = payload.attemptId.strip() or str(checkpoint.get("attemptId") or "").strip()
    if attempt_id:
        _scoped_call(update_automation_batch_attempt, attempt_id, {
            "status": "interrupted",
            "message": message,
            "result": {"checkpoint": checkpoint},
            "finished_at": datetime.utcnow(),
        }, scope=scope)
    return {"ok": True, "batch": batch_payload(updated or row), "changed": True}
