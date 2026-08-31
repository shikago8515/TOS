from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
from io import BytesIO
import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote
from uuid import uuid4

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from utils.credential_crypto import decrypt_secret, encrypt_secret
from utils.minio_storage import (
    ArtifactDownloadTooLargeError,
    ArtifactUrlRejectedError,
    build_object_key,
    download_url_bytes,
    get_minio_bucket,
    get_object_response,
    put_object_bytes,
    sanitize_object_segment,
    sha256_bytes,
)
from utils.mysql_store import (
    create_automation_batch,
    create_automation_batch_attempt,
    create_automation_run,
    delete_automation_batch,
    delete_automation_credentials,
    delete_excel_template,
    get_automation_batch,
    get_automation_batch_attempt,
    get_automation_run_file,
    get_automation_credentials,
    get_automation_run,
    get_excel_template,
    insert_automation_run_file,
    list_automation_batches,
    list_automation_credentials,
    list_automation_run_files,
    list_excel_templates,
    update_automation_batch_attempt,
    update_automation_batch_checkpoint,
    update_automation_run,
    update_excel_template,
    upsert_automation_credentials,
    upsert_excel_template,
)
from utils.time_serialization import (
    format_beijing_datetime,
    format_database_timestamp,
    format_utc_datetime,
)
from utils.request_identity import (
    DataScope,
    LEGACY_LOCAL_DATA_SCOPE,
    require_portal_data_scope,
    require_workspace_data_scope,
)
from utils.automation_checkpoint_capability import (
    AutomationCheckpointCapabilityError,
    issue_automation_checkpoint_capability,
    issue_automation_schedule_capability,
    resolve_automation_checkpoint_signing_key,
    verify_automation_checkpoint_capability,
    verify_automation_schedule_capability,
)


router = APIRouter(
    prefix="/automation",
    tags=["Automation Storage"],
    dependencies=[Depends(require_portal_data_scope)],
)
executor_router = APIRouter(
    prefix="/automation-executor",
    tags=["Automation Executor Storage"],
)
logger = logging.getLogger(__name__)
BEIJING_TZ = timezone(timedelta(hours=8))

INFOR_NEXUS_SHARED_CREDENTIAL_IDS = (
    "shipping-automation",
    "shipping-automation-demo",
    "shipping-automation-2",
    "xinlongtai-shipping-automation",
    "tc-inv-automation",
    "xo-tc-inv-automation",
    "po-auto-download",
    "packing-list-auto-download",
    "inspection-report-auto-download",
    "packing-list-dispatch-automation",
    "dispatch-automation",
    "released-bulk-automation",
)

MICROSOFT_SHARED_CREDENTIAL_IDS = (
    "microsoft-login-n8n",
    "ticket-owner-statistics",
)

TICKET_OWNER_AUTOMATION_ID = "ticket-owner-statistics"
TICKET_OWNER_WORKSPACE_CODE = "jane"
TICKET_OWNER_BUCKET_KEY = "ticket_owner_statistics"
TICKET_OWNER_OBJECT_ROOT = "ticket-owner-statistics"
PO_AUTO_DOWNLOAD_AUTOMATION_ID = "po-auto-download"
PO_AUTO_DOWNLOAD_BUCKET_KEY = "po_auto_download"
PO_AUTO_DOWNLOAD_OBJECT_ROOT = "po-auto-download"
PO_AUTO_DOWNLOAD_PDF_ROLE = "invoice_pdf"
TICKET_OWNER_COLUMNS = (
    "Case Number",
    "Task Type",
    "Request",
    "PO Number",
    "Working Number",
    "Factory",
    "Merch",
    "Original MOT",
    "CRD",
    "PODD",
    "Request Reason",
    "Requested MOT",
    "Requested PODD",
    "Customer Comments",
)
TICKET_OWNER_EXCEL_NAME = "Ticket ownership.xlsx"
TICKET_OWNER_TASK_TYPE_IMPLEMENTATION_STATUS = (
    ("Provide Feedback", "已做"),
    ("Review Main Ticket Resolution", "已做"),
    ("Review Sub-Ticket Resolution", "已做"),
    ("Handle Request", "已做"),
    ("Provide Final Cost", "未做"),
    ("Proceed with Request", "已做"),
    ("Update System and Proceed with Request", "已做"),
    ("Provide Information", "已做"),
)
EXCEL_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
PACKING_LIST_AUTOMATION_ID = "packing-list-auto-download"
PACKING_LIST_BUCKET_KEY = "packing_list_auto_download"
PACKING_LIST_OBJECT_ROOT = "packing-list-auto-download"
SHIPPING_AUTOMATION_STORAGE_CONFIG: dict[str, dict[str, str]] = {
    "shipping-automation": {
        "bucket_key": "shipping_automation",
        "object_root": "shipping-automation",
        "batch_prefix": "ship",
        "display_name": "VENT Shipping",
    },
    "xinlongtai-shipping-automation": {
        "bucket_key": "xinlongtai_shipping_automation",
        "object_root": "xinlongtai-shipping-automation",
        "batch_prefix": "xlts",
        "display_name": "YUEN TAI+XO Shipping",
    },
}
MAX_SCHEDULE_SOURCE_FILE_BYTES = 64 * 1024 * 1024
MAX_SHIPPING_CHECKPOINT_FILE_BYTES = 64 * 1024 * 1024
SHIPPING_CHECKPOINT_FILE_ROLES = {
    "result_excel",
    "failure_excel",
    "screenshot",
    "execution_log",
    "preview_pdf",
}


class CredentialPayload(BaseModel):
    username: str = Field(min_length=1)
    password: str = ""
    accountKey: str = "default"


class RunFilePayload(BaseModel):
    url: str
    fileName: str = ""
    fileRole: str = "result_file"
    contentType: str = ""
    contentBase64: str = ""


class RunUpdatePayload(BaseModel):
    status: str
    message: str = ""
    result: Any = None
    resultFiles: list[RunFilePayload] = Field(default_factory=list)


class PackingListAttemptPayload(BaseModel):
    runId: str = ""
    mode: str = "new"


class PackingListCheckpointFilePayload(BaseModel):
    fileName: str
    fileRole: str = "packing_list_pdf"
    contentType: str = "application/pdf"
    contentBase64: str
    idempotencyKey: str = ""


class PackingListCheckpointPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    mode: str = "continue"
    status: str = "running"
    message: str = ""
    checkpoint: dict[str, Any] = Field(default_factory=dict)
    groupResult: dict[str, Any] | None = None
    result: dict[str, Any] | None = None
    files: list[PackingListCheckpointFilePayload] = Field(default_factory=list)


class PackingListInterruptPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    message: str = "用户已停止本机执行器，当前批次已中断，可从断点继续。"


class ShippingAttemptPayload(BaseModel):
    runId: str = ""
    mode: str = "new"


class ShippingCheckpointPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    mode: str = "continue"
    status: str = "running"
    message: str = ""
    checkpoint: dict[str, Any] = Field(default_factory=dict)
    itemResult: dict[str, Any] | None = None
    result: dict[str, Any] | None = None
    files: list[PackingListCheckpointFilePayload] = Field(default_factory=list)


class ShippingInterruptPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    message: str = "用户已停止本机执行器，当前 Shipping 批次已中断，可从断点继续。"


class ShippingScheduleCapabilityPayload(BaseModel):
    scheduleId: str = Field(min_length=1, max_length=160)
    sourceFileName: str = Field(min_length=1, max_length=255)
    sourceFileBase64: str = Field(min_length=1)


class ShippingScheduledRunPayload(BaseModel):
    scheduleId: str = Field(min_length=1, max_length=160)
    executionId: str = Field(min_length=1, max_length=160)
    scheduleName: str = Field(default="", max_length=255)
    sourceFileName: str = Field(min_length=1, max_length=255)
    sourceFileType: str = Field(default=EXCEL_CONTENT_TYPE, max_length=255)
    sourceFileBase64: str = Field(min_length=1)


class TicketOwnerAttemptPayload(BaseModel):
    runId: str = ""
    mode: str = "new"


class TicketOwnerCheckpointPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    mode: str = "continue"
    status: str = "running"
    message: str = ""
    checkpoint: dict[str, Any] = Field(default_factory=dict)
    itemResult: dict[str, Any] | None = None
    result: dict[str, Any] | None = None


class TicketOwnerInterruptPayload(BaseModel):
    runId: str = ""
    attemptId: str = ""
    message: str = "用户已停止本机执行器，当前 Ticket ownership 批次已中断，可从断点继续。"


class TemplateUpdatePayload(BaseModel):
    moduleId: str | None = None
    templateKey: str | None = None
    displayName: str | None = None
    isActive: bool | None = None


@router.get("/credentials/{automation_id}/accounts")
def list_credentials(
    automation_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope)
    accounts: list[dict[str, Any]] = []
    seen_account_keys: set[str] = set()
    for source_automation_id in _credential_lookup_ids(automation_id):
        rows = (
            list_automation_credentials(source_automation_id)
            if scope.is_legacy_all
            else list_automation_credentials(source_automation_id, scope=scope)
        )
        for row in rows:
            account_key = _normalize_account_key(row.get("account_key"))
            if account_key in seen_account_keys:
                continue
            seen_account_keys.add(account_key)
            accounts.append(_credential_account_payload(automation_id, row, source_automation_id))

    return {
        "ok": True,
        "automationId": automation_id,
        "accounts": accounts,
    }


@router.get("/credentials/{automation_id}")
def read_credentials(
    automation_id: str,
    accountKey: str = Query("default"),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope)
    account_key = _normalize_account_key(accountKey)
    row, source_automation_id = _get_credentials_with_alias(automation_id, account_key, scope)
    return _credential_public_payload(automation_id, account_key, row, source_automation_id)


@router.put("/credentials/{automation_id}")
def save_credentials(
    automation_id: str,
    payload: CredentialPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope)
    username = payload.username.strip()
    password = payload.password
    account_key = _normalize_account_key(payload.accountKey)
    if not username:
        raise HTTPException(status_code=400, detail="请填写当前网站登录账号。")

    password_ciphertext = ""
    if password:
        password_ciphertext = encrypt_secret(password)
    else:
        existing = (
            get_automation_credentials(automation_id, account_key)
            if scope.is_legacy_all
            else get_automation_credentials(automation_id, account_key, scope=scope)
        )
        if not existing:
            raise HTTPException(status_code=400, detail="新增账号时必须填写密码。")
        password_ciphertext = str(existing.get("password_ciphertext") or "")
        try:
            decrypt_secret(password_ciphertext)
        except ValueError as exc:
            raise HTTPException(
                status_code=409,
                detail="已保存的密码无法解密，请重新输入密码后保存。",
            ) from exc

    arguments = (automation_id, account_key, username, password_ciphertext)
    row = (
        upsert_automation_credentials(*arguments)
        if scope.is_legacy_all
        else upsert_automation_credentials(*arguments, scope)
    )
    return _credential_public_payload(automation_id, account_key, row, automation_id)


@router.delete("/credentials/{automation_id}")
def clear_credentials(
    automation_id: str,
    accountKey: str = Query("default"),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope)
    account_key = _normalize_account_key(accountKey)
    row, source_automation_id = _get_credentials_with_alias(automation_id, account_key, scope)
    target_automation_id = source_automation_id if row else automation_id
    if scope.is_legacy_all:
        delete_automation_credentials(target_automation_id, account_key)
    else:
        delete_automation_credentials(target_automation_id, account_key, scope=scope)
    return _credential_public_payload(automation_id, account_key, None, source_automation_id)


@router.post("/credentials/{automation_id}/resolve")
def resolve_credentials(
    automation_id: str,
    accountKey: str = Query("default"),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope)
    account_key = _normalize_account_key(accountKey)
    resolved_row, source_automation_id, password, saw_stored_credentials = _resolve_credentials_with_aliases(
        automation_id,
        account_key,
        scope,
    )
    if resolved_row:
        return {
            "ok": True,
            "automationId": automation_id,
            "sourceAutomationId": source_automation_id,
            "accountKey": account_key,
            "username": resolved_row["username"],
            "password": password,
        }
    if not saw_stored_credentials:
        raise HTTPException(status_code=404, detail="未保存当前网站登录账号密码。请先填写并保存。")
    raise HTTPException(
        status_code=409,
        detail=(
            "已找到该 Infor Nexus 账号记录，但本机后端无法解密密码。"
            "请确认当前后端使用的持久化凭据密钥文件与保存该密码时一致，"
            "或在账号档案中重新输入密码后保存。"
        ),
    )


@router.get("/templates")
def read_templates(
    moduleId: str | None = Query(None),
    includeInactive: bool = Query(False),
    limit: int = Query(500, ge=1, le=1000),
) -> dict[str, Any]:
    templates = [
        _template_payload(row)
        for row in list_excel_templates(moduleId, include_inactive=includeInactive, limit=limit)
    ]
    return {
        "ok": True,
        "moduleId": moduleId or "",
        "templates": templates,
    }


@router.post("/templates")
async def upload_template(
    module_id: str = Form(...),
    template_key: str = Form("default"),
    display_name: str = Form("Excel 模板"),
    file: UploadFile = File(...),
) -> dict[str, Any]:
    safe_filename = sanitize_object_segment(file.filename or "template.xlsx")
    if not safe_filename.lower().endswith((".xlsx", ".xls", ".xlsm")):
        raise HTTPException(status_code=400, detail="Template file must be an Excel workbook.")

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Template file is empty.")

    bucket = get_minio_bucket("templates")
    object_key = build_object_key("templates", module_id, template_key, safe_filename)
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type=file.content_type or "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    row = upsert_excel_template({
        "module_id": module_id,
        "template_key": template_key or "default",
        "display_name": display_name or safe_filename,
        "bucket": storage_record["bucket"],
        "object_key": storage_record["object_key"],
        "original_filename": safe_filename,
        "content_type": file.content_type or "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "file_size": storage_record["file_size"],
        "sha256": storage_record["sha256"],
    })
    return {
        "ok": True,
        "template": _template_payload(row),
    }


@router.patch("/templates/{template_id}")
def update_template(template_id: int, payload: TemplateUpdatePayload) -> dict[str, Any]:
    if not get_excel_template(template_id, include_inactive=True):
        raise HTTPException(status_code=404, detail="模板记录不存在。")

    updates: dict[str, Any] = {}
    if payload.moduleId is not None:
        updates["module_id"] = payload.moduleId.strip()
    if payload.templateKey is not None:
        updates["template_key"] = payload.templateKey.strip() or "default"
    if payload.displayName is not None:
        updates["display_name"] = payload.displayName.strip() or "Excel 模板"
    if payload.isActive is not None:
        updates["is_active"] = 1 if payload.isActive else 0

    row = update_excel_template(template_id, updates)
    if not row:
        raise HTTPException(status_code=404, detail="模板记录不存在。")
    return {
        "ok": True,
        "template": _template_payload(row),
    }


@router.delete("/templates/{template_id}")
def delete_template(template_id: int) -> dict[str, Any]:
    if not delete_excel_template(template_id):
        raise HTTPException(status_code=404, detail="模板记录不存在或已经删除。")
    return {
        "ok": True,
        "templateId": template_id,
    }


@router.get("/templates/{template_id}/download")
def download_template(template_id: int):
    row = get_excel_template(template_id)
    if not row:
        raise HTTPException(status_code=404, detail="当前模块的 Excel 模板未配置，请联系管理员上传模板。")

    try:
        response = get_object_response(row["bucket"], row["object_key"])
    except Exception as exc:
        _raise_template_storage_error(template_id, row, exc)
    filename = row.get("original_filename") or f"template-{template_id}.xlsx"
    headers = {
        "Content-Disposition": _attachment_content_disposition(filename),
        "Cache-Control": "no-store",
    }
    return StreamingResponse(
        response.stream(32 * 1024),
        media_type=row.get("content_type") or "application/octet-stream",
        headers=headers,
        background=None,
    )


@router.post("/runs")
async def create_run(
    automation_id: str = Form(...),
    module_id: str = Form(""),
    run_name: str = Form(""),
    message: str = Form(""),
    source_file: UploadFile | None = File(None),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    run_id = f"{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:10]}"
    row = _scoped_call(create_automation_run, {
        "run_id": run_id,
        "automation_id": automation_id,
        "module_id": module_id or automation_id,
        "run_name": run_name or automation_id,
        "status": "running",
        "message": message,
        "started_at": datetime.utcnow(),
    }, scope=scope)

    files: list[dict[str, Any]] = []
    warnings: list[str] = []
    if source_file is not None and source_file.filename:
        stored_file = await _try_store_upload_file(
            run_id=run_id,
            automation_id=automation_id,
            upload=source_file,
            file_role="source_excel",
            bucket_key="run_files",
            warnings=warnings,
            scope=scope,
        )
        if stored_file:
            files.append(stored_file)

    return {
        "ok": True,
        "run": _run_payload(row),
        "files": [_run_file_payload(file_row) for file_row in files],
        # Analysis receives the original upload plus every generated result.
        # The normal business response above remains results-only.
        "analysisFiles": [_run_file_payload(file_row) for file_row in files],
        "warnings": warnings,
    }


@router.post("/packing-list-auto-download/batches")
async def create_packing_list_batch(
    run_id: str = Form(""),
    batch_name: str = Form(""),
    source_file: UploadFile = File(...),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    safe_filename = sanitize_object_segment(source_file.filename or "packing-list.xlsx")
    if not safe_filename.lower().endswith((".xlsx", ".xls", ".xlsm")):
        raise HTTPException(status_code=400, detail="自动下载箱单批次仅支持 .xls、.xlsx 或 .xlsm 文件。")

    content = await source_file.read()
    if not content:
        raise HTTPException(status_code=400, detail="自动下载箱单批次源 Excel 为空。")

    now = datetime.utcnow()
    batch_id = f"plad-{now.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
    date_folder = _packing_list_date_folder(now)
    bucket = get_minio_bucket(PACKING_LIST_BUCKET_KEY)
    object_prefix = f"{PACKING_LIST_OBJECT_ROOT}/{date_folder}/{batch_id}"
    object_key = f"{object_prefix}/source/{safe_filename}"
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type=source_file.content_type or EXCEL_CONTENT_TYPE,
    )
    source_file_payload = {
        "bucket": bucket,
        "objectKey": object_key,
        "originalFilename": safe_filename,
        "contentType": source_file.content_type or EXCEL_CONTENT_TYPE,
        "fileSize": storage_record["file_size"],
        "sha256": storage_record["sha256"],
        "downloadPath": f"/api/automation/packing-list-auto-download/batches/{batch_id}/source/download",
    }
    row = _scoped_call(create_automation_batch, {
        "batch_id": batch_id,
        "automation_id": PACKING_LIST_AUTOMATION_ID,
        "module_id": PACKING_LIST_AUTOMATION_ID,
        "run_id": run_id,
        "batch_name": batch_name or safe_filename,
        "source_file_name": safe_filename,
        "source_file_sha256": storage_record["sha256"],
        "source_file": source_file_payload,
        "status": "pending",
        "message": "批次已创建，等待执行。",
        "total_count": 0,
        "completed_count": 0,
        "failed_count": 0,
        "pending_count": 0,
        "checkpoint": {
            "batchId": batch_id,
            "automationId": PACKING_LIST_AUTOMATION_ID,
            "status": "pending",
            "items": [],
            "groupResults": [],
            "createdAt": now.isoformat(),
            "updatedAt": now.isoformat(),
        },
        "bucket": bucket,
        "object_prefix": object_prefix,
    }, scope=scope)
    file_row = None
    if run_id:
        file_row = _scoped_call(insert_automation_run_file, {
            "run_id": run_id,
            "file_role": "source_excel",
            "bucket": bucket,
            "object_key": object_key,
            "original_filename": safe_filename,
            "content_type": source_file.content_type or EXCEL_CONTENT_TYPE,
            "file_size": storage_record["file_size"],
            "sha256": storage_record["sha256"],
        }, scope=scope)
    return {
        "ok": True,
        "batch": _packing_list_batch_payload(row),
        "sourceFile": source_file_payload,
        "file": _run_file_payload(file_row) if file_row else None,
    }


@router.get("/packing-list-auto-download/batches")
def list_packing_list_batches(
    limit: int = Query(10, ge=1, le=50),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    rows = _scoped_call(
        list_automation_batches,
        PACKING_LIST_AUTOMATION_ID,
        limit=limit,
        scope=scope,
    )
    return {
        "ok": True,
        "batches": [_packing_list_batch_payload(row) for row in rows],
    }


@router.get("/packing-list-auto-download/batches/latest")
def read_latest_packing_list_batch(
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    rows = _scoped_call(
        list_automation_batches,
        PACKING_LIST_AUTOMATION_ID,
        limit=20,
        include_payloads=False,
        scope=scope,
    )
    resumable_row = next((row for row in rows if _is_resumable_batch(row)), None)
    if resumable_row:
        resumable_row = _scoped_call(
            get_automation_batch,
            resumable_row["batch_id"],
            scope=scope,
        ) or resumable_row
    return {
        "ok": True,
        "batch": _packing_list_batch_payload(resumable_row) if resumable_row else None,
    }


@router.get("/packing-list-auto-download/batches/{batch_id}")
def read_packing_list_batch(
    batch_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != PACKING_LIST_AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="自动下载箱单批次不存在。")
    return {
        "ok": True,
        "batch": _packing_list_batch_payload(row),
    }


@router.get("/packing-list-auto-download/batches/{batch_id}/source/download")
def download_packing_list_batch_source(
    batch_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
):
    scope = _coerce_injected_scope(scope).for_owner_data()
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != PACKING_LIST_AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="自动下载箱单批次不存在。")
    source_file = _safe_json_loads(row.get("source_file_json")) or {}
    bucket = source_file.get("bucket") or row.get("bucket")
    object_key = source_file.get("objectKey") or source_file.get("object_key")
    if not bucket or not object_key:
        raise HTTPException(status_code=404, detail="该批次没有可下载的源 Excel。")
    try:
        response = get_object_response(bucket, object_key)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="批次源 Excel 暂时无法从 MinIO 下载。") from exc
    filename = source_file.get("originalFilename") or row.get("source_file_name") or "packing-list.xlsx"
    headers = {
        "Content-Disposition": _attachment_content_disposition(filename),
        "Cache-Control": "no-store",
    }
    return StreamingResponse(
        response.stream(32 * 1024),
        media_type=source_file.get("contentType") or EXCEL_CONTENT_TYPE,
        headers=headers,
        background=None,
    )


@router.post("/packing-list-auto-download/batches/{batch_id}/attempts")
def create_packing_list_batch_attempt(
    batch_id: str,
    payload: PackingListAttemptPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != PACKING_LIST_AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="自动下载箱单批次不存在。")
    attempt_id = f"pla-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
    attempt = _scoped_call(create_automation_batch_attempt, {
        "attempt_id": attempt_id,
        "batch_id": batch_id,
        "run_id": payload.runId,
        "mode": _normalize_packing_list_resume_mode(payload.mode),
        "status": "running",
        "message": "attempt started",
        "started_at": datetime.utcnow(),
    }, scope=scope)
    return {
        "ok": True,
        "attempt": _packing_list_attempt_payload(attempt),
        "batch": _packing_list_batch_payload(row),
    }


@router.post("/packing-list-auto-download/batches/{batch_id}/checkpoint")
def write_packing_list_checkpoint(
    batch_id: str,
    payload: PackingListCheckpointPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != PACKING_LIST_AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="自动下载箱单批次不存在。")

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
            "mode": _normalize_packing_list_resume_mode(payload.mode),
            "status": "running",
            "message": "attempt started from checkpoint write",
            "started_at": datetime.utcnow(),
        }, scope=scope)

    group_result = payload.groupResult if isinstance(payload.groupResult, dict) else None
    if group_result and group_result.get("ok") and group_result.get("filePath"):
        has_pdf = any(
            "pdf" in str(file_payload.fileRole or "").lower()
            for file_payload in payload.files
        )
        if not has_pdf:
            raise HTTPException(
                status_code=422,
                detail="A successful packing-list checkpoint must include its PDF artifact.",
            )

    stored_files = [
        _store_packing_list_checkpoint_file(row, payload, file_payload, scope=scope)
        for file_payload in payload.files
    ]
    checkpoint = _merge_packing_list_checkpoint(
        existing=_safe_json_loads(row.get("checkpoint_json")) or {},
        payload=payload,
        stored_files=stored_files,
    )
    counts = _packing_list_checkpoint_counts(checkpoint)
    status = _normalize_packing_list_batch_status(payload.status, counts)
    updated_row = _scoped_call(update_automation_batch_checkpoint, batch_id, {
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
            "result": {**(payload.result or {}), "checkpoint": checkpoint},
            "finished_at": datetime.utcnow() if status in {"success", "failed", "partial", "interrupted"} else None,
        }, scope=scope)
    return {
        "ok": True,
        "batch": _packing_list_batch_payload(updated_row or row),
        "storedFiles": [_run_file_payload(file_row) for file_row in stored_files],
    }


@router.post("/packing-list-auto-download/batches/{batch_id}/interrupt")
def interrupt_packing_list_batch(
    batch_id: str,
    payload: PackingListInterruptPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != PACKING_LIST_AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="自动下载箱单批次不存在。")

    current_status = str(row.get("status") or "").lower()
    if current_status in {"success", "failed", "partial", "interrupted"}:
        return {
            "ok": True,
            "batch": _packing_list_batch_payload(row),
            "changed": False,
        }

    existing_checkpoint = _safe_json_loads(row.get("checkpoint_json")) or {}
    now = datetime.utcnow().isoformat()
    message = payload.message or "用户已停止本机执行器，当前批次已中断，可从断点继续。"
    checkpoint = {
        **existing_checkpoint,
        "status": "interrupted",
        "message": message,
        "interruptedAt": now,
        "updatedAt": now,
    }
    counts = _packing_list_checkpoint_counts(checkpoint)
    updated_row = _scoped_call(update_automation_batch_checkpoint, batch_id, {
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
    return {
        "ok": True,
        "batch": _packing_list_batch_payload(updated_row or row),
        "changed": True,
    }


@router.post("/ticket-owner-statistics/batches/{batch_id}/attempts")
def create_ticket_owner_batch_attempt(
    batch_id: str,
    payload: TicketOwnerAttemptPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != TICKET_OWNER_AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="Ticket ownership 批次不存在。")
    attempt_id = f"tos-attempt-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
    attempt = _scoped_call(create_automation_batch_attempt, {
        "attempt_id": attempt_id,
        "batch_id": batch_id,
        "run_id": payload.runId,
        "mode": _normalize_packing_list_resume_mode(payload.mode),
        "status": "running",
        "message": "attempt started",
        "started_at": datetime.utcnow(),
    }, scope=scope)
    return {
        "ok": True,
        "attempt": _packing_list_attempt_payload(attempt),
        "batch": _packing_list_batch_payload(row),
    }


@router.post("/ticket-owner-statistics/batches/{batch_id}/checkpoint")
def write_ticket_owner_checkpoint(
    batch_id: str,
    payload: TicketOwnerCheckpointPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != TICKET_OWNER_AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="Ticket ownership 批次不存在。")

    attempt_id = payload.attemptId.strip()
    if attempt_id and not _scoped_call(
        get_automation_batch_attempt,
        attempt_id,
        scope=scope,
    ):
        _scoped_call(create_automation_batch_attempt, {
            "attempt_id": attempt_id,
            "batch_id": batch_id,
            "run_id": payload.runId,
            "mode": _normalize_packing_list_resume_mode(payload.mode),
            "status": "running",
            "message": "attempt started from checkpoint write",
            "started_at": datetime.utcnow(),
        }, scope=scope)

    checkpoint = _merge_ticket_owner_checkpoint(
        batch_id=batch_id,
        existing=_safe_json_loads(row.get("checkpoint_json")) or {},
        payload=payload,
        stored_files=[],
    )
    stored_files = _store_ticket_owner_checkpoint_result_files(
        payload.runId,
        checkpoint,
        payload.result,
        scope=scope,
    )
    if stored_files:
        checkpoint = _merge_ticket_owner_checkpoint(
            batch_id=batch_id,
            existing=checkpoint,
            payload=payload,
            stored_files=stored_files,
        )
    counts = _ticket_owner_checkpoint_counts(checkpoint)
    status = _normalize_ticket_owner_batch_status(payload.status, counts)
    checkpoint["status"] = status
    updated_row = _scoped_call(update_automation_batch_checkpoint, batch_id, {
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
        "batch": _packing_list_batch_payload(updated_row or row),
        "storedFiles": [_run_file_payload(file_row) for file_row in stored_files],
    }


@router.post("/ticket-owner-statistics/batches/{batch_id}/interrupt")
def interrupt_ticket_owner_batch(
    batch_id: str,
    payload: TicketOwnerInterruptPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != TICKET_OWNER_AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="Ticket ownership 批次不存在。")

    current_status = str(row.get("status") or "").lower()
    if current_status in {"success", "failed", "partial", "interrupted"}:
        return {
            "ok": True,
            "batch": _packing_list_batch_payload(row),
            "changed": False,
        }

    existing_checkpoint = _safe_json_loads(row.get("checkpoint_json")) or {}
    now = datetime.utcnow().isoformat()
    message = payload.message or "用户已停止本机执行器，当前 Ticket ownership 批次已中断，可从断点继续。"
    checkpoint = {
        **existing_checkpoint,
        "status": "interrupted",
        "message": message,
        "interruptedAt": now,
        "updatedAt": now,
    }
    counts = _ticket_owner_checkpoint_counts(checkpoint)
    updated_row = _scoped_call(update_automation_batch_checkpoint, batch_id, {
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
    return {
        "ok": True,
        "batch": _packing_list_batch_payload(updated_row or row),
        "changed": True,
    }


@router.delete("/ticket-owner-statistics/batches/{batch_id}")
def delete_ticket_owner_batch(
    batch_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != TICKET_OWNER_AUTOMATION_ID:
        raise HTTPException(status_code=404, detail="Ticket ownership 批次不存在。")
    deleted = _scoped_call(delete_automation_batch, batch_id, scope=scope)
    return {
        "ok": True,
        "batchId": batch_id,
        "deleted": deleted,
    }


@router.post("/{shipping_automation_id}/batches")
async def create_shipping_batch(
    shipping_automation_id: str,
    run_id: str = Form(""),
    batch_name: str = Form(""),
    source_file: UploadFile = File(...),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    storage_config = _shipping_storage_config(shipping_automation_id)
    safe_filename = sanitize_object_segment(source_file.filename or "shipping.xlsx")
    if not safe_filename.lower().endswith((".xlsx", ".xls", ".xlsm")):
        raise HTTPException(status_code=400, detail="Shipping 断点批次只支持 Excel 文件。")

    content = await source_file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Shipping 断点批次源 Excel 为空。")
    created = _create_shipping_batch_from_bytes(
        shipping_automation_id,
        run_id=run_id,
        batch_name=batch_name,
        source_file_name=safe_filename,
        source_file_type=source_file.content_type or EXCEL_CONTENT_TYPE,
        content=content,
        storage_config=storage_config,
        scope=scope,
    )
    return {
        "ok": True,
        "batch": _packing_list_batch_payload(created["row"]),
        "sourceFile": created["source_file"],
        "file": _run_file_payload(created["file_row"]) if created["file_row"] else None,
    }


def _create_shipping_batch_from_bytes(
    shipping_automation_id: str,
    *,
    run_id: str,
    batch_name: str,
    source_file_name: str,
    source_file_type: str,
    content: bytes,
    storage_config: dict[str, str],
    scope: DataScope,
    batch_id: str = "",
) -> dict[str, Any]:
    now = datetime.utcnow()
    resolved_batch_id = batch_id or (
        f"{storage_config['batch_prefix']}-{now.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
    )
    date_folder = _packing_list_date_folder(now)
    bucket = get_minio_bucket(storage_config["bucket_key"])
    object_prefix = f"{storage_config['object_root']}/{date_folder}/{resolved_batch_id}"
    object_key = f"{object_prefix}/source/{source_file_name}"
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type=source_file_type or EXCEL_CONTENT_TYPE,
    )
    source_file_payload = {
        "bucket": bucket,
        "objectKey": object_key,
        "originalFilename": source_file_name,
        "contentType": source_file_type or EXCEL_CONTENT_TYPE,
        "fileSize": storage_record["file_size"],
        "sha256": storage_record["sha256"],
        "downloadPath": (
            f"/api/automation/{shipping_automation_id}/batches/"
            f"{resolved_batch_id}/source/download"
        ),
    }
    checkpoint = {
        "batchId": resolved_batch_id,
        "automationId": shipping_automation_id,
        "status": "pending",
        "items": [],
        "createdAt": now.isoformat(),
        "updatedAt": now.isoformat(),
    }
    row = _scoped_call(create_automation_batch, {
        "batch_id": resolved_batch_id,
        "automation_id": shipping_automation_id,
        "module_id": shipping_automation_id,
        "run_id": run_id,
        "batch_name": batch_name or source_file_name,
        "source_file_name": source_file_name,
        "source_file_sha256": storage_record["sha256"],
        "source_file": source_file_payload,
        "status": "pending",
        "message": "批次已创建，等待执行。",
        "total_count": 0,
        "completed_count": 0,
        "failed_count": 0,
        "pending_count": 0,
        "checkpoint": checkpoint,
        "bucket": bucket,
        "object_prefix": object_prefix,
    }, scope=scope)
    file_row = None
    if run_id:
        file_row = _scoped_call(insert_automation_run_file, {
            "run_id": run_id,
            "file_role": "source_excel",
            "bucket": bucket,
            "object_key": object_key,
            "original_filename": source_file_name,
            "content_type": source_file_type or EXCEL_CONTENT_TYPE,
            "file_size": storage_record["file_size"],
            "sha256": storage_record["sha256"],
        }, scope=scope)
    return {
        "row": row,
        "source_file": source_file_payload,
        "file_row": file_row,
    }


@router.post("/{shipping_automation_id}/scheduled-run-capabilities")
def create_shipping_scheduled_run_capability(
    shipping_automation_id: str,
    payload: ShippingScheduleCapabilityPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    _shipping_storage_config(shipping_automation_id)
    safe_filename = sanitize_object_segment(payload.sourceFileName or "shipping.xlsx")
    if not safe_filename.lower().endswith((".xlsx", ".xls", ".xlsm")):
        raise HTTPException(status_code=400, detail="Shipping 定时任务只支持 Excel 文件。")
    try:
        source_content = base64.b64decode(payload.sourceFileBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="定时任务 Excel 内容无效。") from exc
    if not source_content:
        raise HTTPException(status_code=400, detail="定时任务 Excel 为空。")
    if len(source_content) > MAX_SCHEDULE_SOURCE_FILE_BYTES:
        raise HTTPException(status_code=413, detail="定时任务 Excel 超过 64 MB。")
    source_sha256 = hashlib.sha256(source_content).hexdigest()
    try:
        signing_key = resolve_automation_checkpoint_signing_key()
        token, claims = issue_automation_schedule_capability(
            signing_key,
            automation_id=shipping_automation_id,
            schedule_id=payload.scheduleId,
            source_file_sha256=source_sha256,
            tenant_id=scope.tenant_id,
            user_id=scope.user_id,
            username=scope.username,
            visibility=scope.visibility,
        )
    except AutomationCheckpointCapabilityError as exc:
        raise HTTPException(
            status_code=503,
            detail="Shipping 定时任务执行器认证暂不可用。",
        ) from exc
    return {
        "ok": True,
        "scheduledRun": {
            "scheduleId": claims.schedule_id,
            "startPath": (
                f"/api/automation-executor/{quote(shipping_automation_id, safe='')}"
                "/scheduled-runs"
            ),
            "capabilityToken": token,
            "capabilityExpiresAt": datetime.fromtimestamp(
                claims.expires_at,
                tz=timezone.utc,
            ).isoformat().replace("+00:00", "Z"),
        },
    }


@executor_router.post("/{shipping_automation_id}/scheduled-runs")
def create_shipping_scheduled_run(
    shipping_automation_id: str,
    payload: ShippingScheduledRunPayload,
    schedule_token: str | None = Header(
        default=None,
        alias="X-TOS-Automation-Schedule-Token",
    ),
) -> dict[str, Any]:
    storage_config = _shipping_storage_config(shipping_automation_id)
    try:
        signing_key = resolve_automation_checkpoint_signing_key()
        claims = verify_automation_schedule_capability(
            signing_key,
            str(schedule_token or ""),
        )
    except AutomationCheckpointCapabilityError as exc:
        status_code = 503 if "signing key" in str(exc) else 401
        raise HTTPException(
            status_code=status_code,
            detail=(
                "Shipping 定时任务执行器认证暂不可用。"
                if status_code == 503
                else "Shipping 定时任务执行器令牌无效或已过期。"
            ),
        ) from exc
    if claims.automation_id != shipping_automation_id or claims.schedule_id != payload.scheduleId:
        raise HTTPException(
            status_code=403,
            detail="Shipping 定时任务执行器令牌与当前计划不匹配。",
        )
    try:
        source_content = base64.b64decode(payload.sourceFileBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="定时任务 Excel 内容无效。") from exc
    if not source_content:
        raise HTTPException(status_code=400, detail="定时任务 Excel 为空。")
    if len(source_content) > MAX_SCHEDULE_SOURCE_FILE_BYTES:
        raise HTTPException(status_code=413, detail="定时任务 Excel 超过 64 MB。")
    source_sha256 = hashlib.sha256(source_content).hexdigest()
    if not hmac.compare_digest(source_sha256, claims.source_file_sha256):
        raise HTTPException(
            status_code=403,
            detail="定时任务 Excel 与创建计划时绑定的文件不一致。",
        )
    safe_filename = sanitize_object_segment(payload.sourceFileName or "shipping.xlsx")
    if not safe_filename.lower().endswith((".xlsx", ".xls", ".xlsm")):
        raise HTTPException(status_code=400, detail="Shipping 定时任务只支持 Excel 文件。")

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
    execution_digest = hashlib.sha256(
        f"{shipping_automation_id}\n{claims.schedule_id}\n{payload.executionId}".encode("utf-8")
    ).hexdigest()
    run_id = f"scheduled-{execution_digest[:40]}"
    batch_id = f"{storage_config['batch_prefix']}-scheduled-{execution_digest[:24]}"
    attempt_id = f"{storage_config['batch_prefix']}-attempt-{execution_digest[:24]}"
    run = _scoped_call(create_automation_run, {
        "run_id": run_id,
        "automation_id": shipping_automation_id,
        "module_id": shipping_automation_id,
        "run_name": payload.scheduleName or safe_filename,
        "status": "running",
        "message": "本机定时任务已启动，正在等待可视 Chrome 执行。",
        "started_at": datetime.utcnow(),
    }, scope=scope)
    created = _create_shipping_batch_from_bytes(
        shipping_automation_id,
        run_id=run_id,
        batch_name=payload.scheduleName or safe_filename,
        source_file_name=safe_filename,
        source_file_type=payload.sourceFileType or EXCEL_CONTENT_TYPE,
        content=source_content,
        storage_config=storage_config,
        scope=scope,
        batch_id=batch_id,
    )
    attempt = _scoped_call(create_automation_batch_attempt, {
        "attempt_id": attempt_id,
        "batch_id": batch_id,
        "run_id": run_id,
        "mode": "new",
        "status": "running",
        "message": "scheduled attempt started",
        "started_at": datetime.utcnow(),
    }, scope=scope)
    checkpoint_token, checkpoint_claims = issue_automation_checkpoint_capability(
        signing_key,
        automation_id=shipping_automation_id,
        batch_id=batch_id,
        attempt_id=attempt_id,
        run_id=run_id,
        tenant_id=scope.tenant_id,
        user_id=scope.user_id,
        username=scope.username,
        visibility=scope.visibility,
    )
    attempt_payload = _packing_list_attempt_payload(attempt) or {}
    attempt_payload.update({
        "checkpointToken": checkpoint_token,
        "checkpointPath": (
            f"/api/automation-executor/{quote(shipping_automation_id, safe='')}"
            f"/batches/{quote(batch_id, safe='')}/checkpoint"
        ),
        "checkpointTokenExpiresAt": datetime.fromtimestamp(
            checkpoint_claims.expires_at,
            tz=timezone.utc,
        ).isoformat().replace("+00:00", "Z"),
    })
    return {
        "ok": True,
        "run": _run_payload(run),
        "batch": _packing_list_batch_payload(created["row"]),
        "attempt": attempt_payload,
    }


@router.get("/{shipping_automation_id}/batches")
def list_shipping_batches(
    shipping_automation_id: str,
    limit: int = Query(10, ge=1, le=50),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    _shipping_storage_config(shipping_automation_id)
    rows = _scoped_call(
        list_automation_batches,
        shipping_automation_id,
        limit=limit,
        scope=scope,
    )
    return {"ok": True, "batches": [_packing_list_batch_payload(row) for row in rows]}


@router.get("/{shipping_automation_id}/batches/latest")
def read_latest_shipping_batch(
    shipping_automation_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    _shipping_storage_config(shipping_automation_id)
    rows = _scoped_call(
        list_automation_batches,
        shipping_automation_id,
        limit=20,
        include_payloads=False,
        scope=scope,
    )
    resumable_row = next((row for row in rows if _is_resumable_batch(row)), None)
    if resumable_row:
        resumable_row = _scoped_call(
            get_automation_batch,
            resumable_row["batch_id"],
            scope=scope,
        ) or resumable_row
    return {
        "ok": True,
        "batch": _packing_list_batch_payload(resumable_row) if resumable_row else None,
    }


@router.get("/{shipping_automation_id}/batches/{batch_id}")
def read_shipping_batch(
    shipping_automation_id: str,
    batch_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    _shipping_storage_config(shipping_automation_id)
    row = _require_shipping_batch(shipping_automation_id, batch_id, scope)
    return {"ok": True, "batch": _packing_list_batch_payload(row)}


@router.get("/{shipping_automation_id}/batches/{batch_id}/source/download")
def download_shipping_batch_source(
    shipping_automation_id: str,
    batch_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
):
    scope = _coerce_injected_scope(scope).for_owner_data()
    _shipping_storage_config(shipping_automation_id)
    row = _require_shipping_batch(shipping_automation_id, batch_id, scope)
    source_file = _safe_json_loads(row.get("source_file_json")) or {}
    bucket = source_file.get("bucket") or row.get("bucket")
    object_key = source_file.get("objectKey") or source_file.get("object_key")
    if not bucket or not object_key:
        raise HTTPException(status_code=404, detail="该 Shipping 批次没有可下载的源 Excel。")
    try:
        response = get_object_response(bucket, object_key)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Shipping 批次源 Excel 暂时无法从 MinIO 下载。") from exc
    filename = source_file.get("originalFilename") or row.get("source_file_name") or "shipping.xlsx"
    return StreamingResponse(
        response.stream(32 * 1024),
        media_type=source_file.get("contentType") or EXCEL_CONTENT_TYPE,
        headers={
            "Content-Disposition": _attachment_content_disposition(filename),
            "Cache-Control": "no-store",
        },
        background=None,
    )


@router.post("/{shipping_automation_id}/batches/{batch_id}/attempts")
def create_shipping_batch_attempt(
    shipping_automation_id: str,
    batch_id: str,
    payload: ShippingAttemptPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    storage_config = _shipping_storage_config(shipping_automation_id)
    row = _require_shipping_batch(shipping_automation_id, batch_id, scope)
    attempt_id = f"{storage_config['batch_prefix']}-attempt-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
    attempt = _scoped_call(create_automation_batch_attempt, {
        "attempt_id": attempt_id,
        "batch_id": batch_id,
        "run_id": payload.runId,
        "mode": _normalize_packing_list_resume_mode(payload.mode),
        "status": "running",
        "message": "attempt started",
        "started_at": datetime.utcnow(),
    }, scope=scope)
    attempt_payload = _packing_list_attempt_payload(attempt)
    if attempt_payload is None:
        raise HTTPException(status_code=500, detail="Shipping attempt 创建失败。")
    capability_run_id = str(attempt.get("run_id") or row.get("run_id") or "").strip()
    try:
        signing_key = resolve_automation_checkpoint_signing_key()
        capability_token, capability_claims = issue_automation_checkpoint_capability(
            signing_key,
            automation_id=shipping_automation_id,
            batch_id=batch_id,
            attempt_id=attempt_id,
            run_id=capability_run_id,
            tenant_id=scope.tenant_id,
            user_id=scope.user_id,
            username=scope.username,
            visibility=scope.visibility,
        )
    except AutomationCheckpointCapabilityError as exc:
        # 本机 legacy 模式仍可使用原有受信任的直连路由；生产 owner
        # 模式必须签发能力令牌，避免把鉴权故障推迟到浏览器启动阶段。
        if not scope.is_legacy_all:
            raise HTTPException(
                status_code=503,
                detail="Shipping checkpoint 执行器认证暂不可用。",
            ) from exc
    else:
        attempt_payload.update({
            "checkpointToken": capability_token,
            "checkpointPath": (
                f"/api/automation-executor/{quote(shipping_automation_id, safe='')}"
                f"/batches/{quote(batch_id, safe='')}/checkpoint"
            ),
            "checkpointTokenExpiresAt": datetime.fromtimestamp(
                capability_claims.expires_at,
                tz=timezone.utc,
            ).isoformat().replace("+00:00", "Z"),
        })
    return {
        "ok": True,
        "attempt": attempt_payload,
        "batch": _packing_list_batch_payload(row),
    }


@router.post("/{shipping_automation_id}/batches/{batch_id}/checkpoint")
def write_shipping_checkpoint(
    shipping_automation_id: str,
    batch_id: str,
    payload: ShippingCheckpointPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    return _write_shipping_checkpoint(
        shipping_automation_id,
        batch_id,
        payload,
        scope=scope,
    )


@executor_router.post("/{shipping_automation_id}/batches/{batch_id}/checkpoint")
def write_shipping_executor_checkpoint(
    shipping_automation_id: str,
    batch_id: str,
    payload: ShippingCheckpointPayload,
    checkpoint_token: str | None = Header(
        default=None,
        alias="X-TOS-Automation-Checkpoint-Token",
    ),
) -> dict[str, Any]:
    try:
        signing_key = resolve_automation_checkpoint_signing_key()
        claims = verify_automation_checkpoint_capability(
            signing_key,
            str(checkpoint_token or ""),
        )
    except AutomationCheckpointCapabilityError as exc:
        status_code = 503 if "signing key" in str(exc) else 401
        detail = (
            "Shipping checkpoint 执行器认证暂不可用。"
            if status_code == 503
            else "Shipping checkpoint 执行器令牌无效或已过期。"
        )
        raise HTTPException(status_code=status_code, detail=detail) from exc

    expected_bindings = (
        (claims.automation_id, shipping_automation_id),
        (claims.batch_id, batch_id),
        (claims.attempt_id, payload.attemptId.strip()),
        (claims.run_id, payload.runId.strip()),
    )
    if any(expected != actual for expected, actual in expected_bindings):
        raise HTTPException(
            status_code=403,
            detail="Shipping checkpoint 执行器令牌与当前批次不匹配。",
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
    return _write_shipping_checkpoint(
        shipping_automation_id,
        batch_id,
        payload,
        scope=scope,
    )


def _write_shipping_checkpoint(
    shipping_automation_id: str,
    batch_id: str,
    payload: ShippingCheckpointPayload,
    *,
    scope: DataScope,
) -> dict[str, Any]:
    _shipping_storage_config(shipping_automation_id)
    row = _require_shipping_batch(shipping_automation_id, batch_id, scope)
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
            "mode": _normalize_packing_list_resume_mode(payload.mode),
            "status": "running",
            "message": "attempt started from checkpoint write",
            "started_at": datetime.utcnow(),
        }, scope=scope)

    stored_files: list[dict[str, Any]] = [
        _store_shipping_checkpoint_file(row, payload, file_payload, scope=scope)
        for file_payload in payload.files
    ]
    if isinstance(payload.result, dict) and str(payload.status or "").lower() in {
        "success", "partial", "failed", "interrupted"
    }:
        stored_files.append(_store_shipping_checkpoint_result_json(row, payload, scope=scope))

    checkpoint = _merge_shipping_checkpoint(
        existing=_safe_json_loads(row.get("checkpoint_json")) or {},
        payload=payload,
        stored_files=stored_files,
    )
    counts = _shipping_checkpoint_counts(checkpoint)
    status = _normalize_shipping_batch_status(payload.status, counts)
    updated_row = _scoped_call(update_automation_batch_checkpoint, batch_id, {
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
        terminal = status in {"success", "failed", "partial", "interrupted"}
        _scoped_call(update_automation_batch_attempt, attempt_id, {
            "status": status if terminal else "running",
            "message": payload.message or checkpoint.get("message", ""),
            "result": {**(payload.result or {}), "checkpoint": checkpoint},
            "finished_at": datetime.utcnow() if terminal else None,
        }, scope=scope)
    if status in {"success", "failed", "partial", "interrupted"}:
        storage_run_id = requested_run_id or bound_run_id
        if storage_run_id:
            _scoped_call(
                update_automation_run,
                storage_run_id,
                status,
                payload.message or checkpoint.get("message", ""),
                {**(payload.result or {}), "checkpoint": checkpoint},
                datetime.utcnow(),
                scope=scope,
            )
    return {
        "ok": True,
        "batch": _packing_list_batch_payload(updated_row or row),
        "storedFiles": [_run_file_payload(file_row) for file_row in stored_files],
    }


@router.post("/{shipping_automation_id}/batches/{batch_id}/interrupt")
def interrupt_shipping_batch(
    shipping_automation_id: str,
    batch_id: str,
    payload: ShippingInterruptPayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    _shipping_storage_config(shipping_automation_id)
    row = _require_shipping_batch(shipping_automation_id, batch_id, scope)
    current_status = str(row.get("status") or "").lower()
    if current_status in {"success", "failed", "partial", "interrupted"}:
        return {"ok": True, "batch": _packing_list_batch_payload(row), "changed": False}

    existing_checkpoint = _safe_json_loads(row.get("checkpoint_json")) or {}
    now = datetime.utcnow().isoformat()
    message = payload.message or "用户已停止本机执行器，当前 Shipping 批次已中断，可从断点继续。"
    checkpoint = {
        **existing_checkpoint,
        "status": "interrupted",
        "message": message,
        "interruptedAt": now,
        "updatedAt": now,
    }
    counts = _shipping_checkpoint_counts(checkpoint)
    updated_row = _scoped_call(update_automation_batch_checkpoint, batch_id, {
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
    return {"ok": True, "batch": _packing_list_batch_payload(updated_row or row), "changed": True}


@router.patch("/runs/{run_id}")
async def finish_run(
    run_id: str,
    payload: RunUpdatePayload,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope).for_owner_data()
    existing_run = _scoped_call(get_automation_run, run_id, scope=scope)
    if not existing_run:
        raise HTTPException(status_code=404, detail="Automation run was not found.")

    database_result = compact_ticket_owner_database_result(
        payload.result,
        automation_id=str(existing_run.get("automation_id") or ""),
    )
    row = _scoped_call(
        update_automation_run,
        run_id,
        payload.status,
        payload.message,
        database_result,
        datetime.utcnow(),
        scope=scope,
    )
    files: list[dict[str, Any]] = []
    warnings: list[str] = []
    server_generated_roles: set[str] = set()
    if payload.result is not None:
        result_file = _try_store_result_json(
            run_id,
            row["automation_id"],
            payload.result,
            warnings,
            scope=scope,
        )
        if result_file:
            files.append(result_file)
        ticket_owner_file = _try_store_ticket_owner_excel(
            run_id,
            row["automation_id"],
            payload.result,
            warnings,
            scope=scope,
        )
        if ticket_owner_file:
            files.append(ticket_owner_file)
            server_generated_roles.add("result_excel")

    for file_payload in payload.resultFiles:
        if file_payload.fileRole in server_generated_roles:
            continue
        result_file = _try_store_remote_result_file(
            run_id,
            row["automation_id"],
            file_payload,
            warnings,
            scope=scope,
        )
        if result_file:
            files.append(result_file)

    return {
        "ok": True,
        "run": _run_payload(row),
        "files": [_run_file_payload(file_row) for file_row in files],
        # Keep the normal business response limited to files created by this
        # finish call, while the analysis probe receives the complete run file
        # set (original upload and generated results).
        "analysisFiles": [
            _run_file_payload(file_row)
            for file_row in _list_analysis_files_fail_open(
                run_id, current_files=files, scope=scope
            )
        ],
        "warnings": warnings,
    }


def compact_ticket_owner_database_result(
    result: Any,
    *,
    automation_id: str = TICKET_OWNER_AUTOMATION_ID,
) -> Any:
    """Keep large Ticket payloads in MinIO, not duplicated in MySQL JSON columns."""
    if automation_id != TICKET_OWNER_AUTOMATION_ID or not isinstance(result, dict):
        return result

    workflow = result.get("workflowResult")
    workflow = workflow if isinstance(workflow, dict) else {}
    legacy_statistics = result.get("ticketOwnerStatistics")
    legacy_statistics = legacy_statistics if isinstance(legacy_statistics, dict) else {}
    coverage = workflow.get("candidateCoverage")
    coverage = coverage if isinstance(coverage, dict) else {}
    summary = {
        "rowCount": int(
            workflow.get("rowCount")
            or legacy_statistics.get("rowCount")
            or result.get("generatedRowCount")
            or 0
        ),
        "attemptedTicketCount": int(
            workflow.get("attemptedTicketCount")
            or legacy_statistics.get("attemptedTicketCount")
            or 0
        ),
        "failedTicketCount": int(
            workflow.get("failedTicketCount")
            or legacy_statistics.get("failedTicketCount")
            or 0
        ),
        "selectedTaskTypes": list(
            workflow.get("selectedTaskTypes")
            or legacy_statistics.get("selectedTaskTypes")
            or []
        ),
        "candidateCoverage": {
            key: coverage.get(key)
            for key in (
                "complete",
                "filteredCount",
                "discoveredCount",
                "candidateCount",
                "ignoredTaskCount",
                "ignoredTaskTypes",
                "warning",
            )
            if key in coverage
        },
    }
    return {
        "ok": bool(result.get("ok")),
        "loginSuccess": bool(result.get("loginSuccess")),
        "message": str(result.get("message") or workflow.get("message") or ""),
        "moduleId": str(result.get("moduleId") or TICKET_OWNER_AUTOMATION_ID),
        "workflowMode": str(result.get("workflowMode") or "ticket-owner-statistics"),
        "runId": str(result.get("runId") or ""),
        "generatedAt": str(result.get("generatedAt") or ""),
        "resultArchived": bool(workflow or legacy_statistics),
        "resultSummary": summary,
    }


@router.get("/run-files/{file_id}/download")
def download_run_file(
    file_id: int,
    request: Request,
    scope: DataScope = Depends(require_portal_data_scope),
):
    scope = _coerce_injected_scope(scope)
    candidate = get_automation_run_file(file_id)
    if candidate and candidate.get("automation_id") == TICKET_OWNER_AUTOMATION_ID:
        require_workspace_data_scope(request, TICKET_OWNER_WORKSPACE_CODE)
        row = candidate
    else:
        row = _scoped_call(
            get_automation_run_file,
            file_id,
            scope=scope.for_owner_data(),
        )
    if not row:
        raise HTTPException(status_code=404, detail="执行文件不存在。")

    return automation_run_file_download_response(row)


def automation_run_file_download_response(row: dict[str, Any]) -> StreamingResponse:
    """Stream one already-authorized automation artifact from private storage.

    Callers must complete their own user or service authorization before using
    this helper. Keeping object retrieval in one place prevents the internal
    Ticket scheduler download route from weakening the public portal boundary.
    """

    file_id = int(row.get("id") or 0)
    try:
        response = get_object_response(row["bucket"], row["object_key"])
    except Exception as exc:
        logger.exception(
            "Failed to download automation run file: file_id=%s bucket=%s object_key=%s",
            file_id,
            row.get("bucket"),
            row.get("object_key"),
        )
        raise HTTPException(
            status_code=503,
            detail="执行文件暂时无法下载，请联系管理员检查 MinIO 存储连接。",
        ) from exc

    filename = row.get("original_filename") or f"automation-file-{file_id}"
    headers = {
        "Content-Disposition": _attachment_content_disposition(filename),
        "Cache-Control": "no-store",
    }
    return StreamingResponse(
        response.stream(32 * 1024),
        media_type=row.get("content_type") or "application/octet-stream",
        headers=headers,
        background=None,
    )


def _credential_public_payload(
    automation_id: str,
    account_key: str,
    row: dict[str, Any] | None,
    source_automation_id: str | None = None,
) -> dict[str, Any]:
    credential_status = _credential_status(row)
    return {
        "ok": True,
        "automationId": automation_id,
        "sourceAutomationId": source_automation_id or automation_id,
        "accountKey": account_key,
        "hasStoredCredentials": bool(row),
        "credentialStatus": credential_status,
        "passwordAvailable": credential_status == "ready",
        "username": row["username"] if row else "",
    }


def _credential_account_payload(
    automation_id: str,
    row: dict[str, Any],
    source_automation_id: str,
) -> dict[str, Any]:
    credential_status = _credential_status(row)
    created_at, created_at_beijing = format_database_timestamp(
        row.get("created_at_epoch"),
        row.get("created_at"),
    )
    updated_at, updated_at_beijing = format_database_timestamp(
        row.get("updated_at_epoch"),
        row.get("updated_at"),
    )
    return {
        "automationId": automation_id,
        "sourceAutomationId": source_automation_id,
        "accountKey": _normalize_account_key(row.get("account_key")),
        "hasStoredCredentials": True,
        "credentialStatus": credential_status,
        "passwordAvailable": credential_status == "ready",
        "username": row.get("username", ""),
        "createdAt": created_at,
        "updatedAt": updated_at,
        "createdAtBeijing": created_at_beijing,
        "updatedAtBeijing": updated_at_beijing,
    }


def _credential_status(row: dict[str, Any] | None) -> str:
    if not row:
        return "missing"
    try:
        decrypt_secret(str(row.get("password_ciphertext") or ""))
    except ValueError:
        return "unreadable"
    return "ready"


def _get_credentials_with_alias(
    automation_id: str,
    account_key: str,
    scope: DataScope,
) -> tuple[dict[str, Any] | None, str]:
    account_key = _normalize_account_key(account_key)
    for candidate_id in _credential_lookup_ids(automation_id):
        row = (
            get_automation_credentials(candidate_id, account_key)
            if scope.is_legacy_all
            else get_automation_credentials(candidate_id, account_key, scope=scope)
        )
        if row:
            return row, candidate_id
    return None, automation_id


def _resolve_credentials_with_aliases(
    automation_id: str,
    account_key: str,
    scope: DataScope,
) -> tuple[dict[str, Any] | None, str, str, bool]:
    account_key = _normalize_account_key(account_key)
    saw_stored_credentials = False
    for candidate_id in _credential_lookup_ids(automation_id):
        row = (
            get_automation_credentials(candidate_id, account_key)
            if scope.is_legacy_all
            else get_automation_credentials(candidate_id, account_key, scope=scope)
        )
        if not row:
            continue
        saw_stored_credentials = True
        try:
            password = decrypt_secret(row["password_ciphertext"])
        except ValueError:
            logger.warning(
                "Automation credential decrypt failed: automation_id=%s source_automation_id=%s account_key=%s",
                automation_id,
                candidate_id,
                account_key,
            )
            continue
        return row, candidate_id, password, saw_stored_credentials
    return None, automation_id, "", saw_stored_credentials


def _coerce_injected_scope(scope: object) -> DataScope:
    """兼容直接单元调用；HTTP 请求始终由 FastAPI 注入真实范围。"""

    return scope if isinstance(scope, DataScope) else LEGACY_LOCAL_DATA_SCOPE


def _scoped_call(function, *args, scope: DataScope, **kwargs):
    """本地保持旧函数调用，生产显式把范围传入数据层。"""

    if scope.is_legacy_all:
        return function(*args, **kwargs)
    return function(*args, scope=scope, **kwargs)


def _insert_scoped_run_file(
    file_record: dict[str, Any],
    scope: DataScope | None,
) -> dict[str, Any]:
    if scope is None or scope.is_legacy_all:
        return insert_automation_run_file(file_record)
    return insert_automation_run_file(file_record, scope=scope)


def _normalize_account_key(value: Any) -> str:
    key = str(value or "default").strip()
    return (key or "default")[:120]


def _credential_lookup_ids(automation_id: str) -> list[str]:
    return [automation_id]


def _template_payload(row: dict[str, Any]) -> dict[str, Any]:
    created_at, created_at_beijing = format_database_timestamp(
        row.get("created_at_epoch"),
        row.get("created_at"),
    )
    updated_at, updated_at_beijing = format_database_timestamp(
        row.get("updated_at_epoch"),
        row.get("updated_at"),
    )
    return {
        "id": row["id"],
        "moduleId": row["module_id"],
        "templateKey": row["template_key"],
        "displayName": row["display_name"],
        "originalFilename": row.get("original_filename", ""),
        "contentType": row.get("content_type", ""),
        "fileSize": row.get("file_size", 0),
        "sha256": row.get("sha256", ""),
        "isActive": bool(row.get("is_active", 1)),
        "downloadPath": f"/api/automation/templates/{row['id']}/download",
        "createdAt": created_at,
        "updatedAt": updated_at,
        "createdAtBeijing": created_at_beijing,
        "updatedAtBeijing": updated_at_beijing,
    }


def _attachment_content_disposition(filename: str) -> str:
    ascii_filename = filename.encode("ascii", errors="ignore").decode("ascii").strip()
    fallback_filename = ascii_filename or "template.xlsx"
    quoted_filename = quote(filename, safe="")
    return f'attachment; filename="{fallback_filename}"; filename*=UTF-8\'\'{quoted_filename}'


def _run_payload(row: dict[str, Any]) -> dict[str, Any]:
    started_at = row.get("started_at")
    finished_at = row.get("finished_at")
    created_at = row.get("created_at")
    updated_at = row.get("updated_at")
    updated_at_utc, updated_at_beijing = format_database_timestamp(
        row.get("updated_at_epoch"),
        updated_at,
    )
    return {
        "runId": row["run_id"],
        "automationId": row["automation_id"],
        "moduleId": row["module_id"],
        "runName": row.get("run_name", ""),
        "status": row.get("status", ""),
        "message": row.get("message", ""),
        "result": _safe_json_loads(row.get("result_json")),
        "startedAt": _format_datetime(started_at),
        "finishedAt": _format_datetime(finished_at),
        "createdAt": _format_datetime(created_at),
        "updatedAt": updated_at_utc,
        "startedAtBeijing": _format_beijing_datetime(started_at),
        "finishedAtBeijing": _format_beijing_datetime(finished_at),
        "createdAtBeijing": _format_beijing_datetime(created_at),
        "updatedAtBeijing": updated_at_beijing,
        "durationSeconds": _duration_seconds(started_at, finished_at),
    }


def _run_file_payload(row: dict[str, Any]) -> dict[str, Any]:
    created_at, created_at_beijing = format_database_timestamp(
        row.get("created_at_epoch"),
        row.get("created_at"),
    )
    return {
        "id": row["id"],
        "runId": row["run_id"],
        "fileRole": row["file_role"],
        "bucket": row["bucket"],
        "objectKey": row["object_key"],
        "originalFilename": row.get("original_filename", ""),
        "contentType": row.get("content_type", ""),
        "fileSize": row.get("file_size", 0),
        "sha256": row.get("sha256", ""),
        "createdAt": created_at,
        "createdAtBeijing": created_at_beijing,
        "downloadPath": f"/api/automation/run-files/{row['id']}/download",
    }


def _packing_list_batch_payload(row: dict[str, Any] | None) -> dict[str, Any] | None:
    if not row:
        return None
    checkpoint = _safe_json_loads(row.get("checkpoint_json")) or {}
    source_file = _safe_json_loads(row.get("source_file_json")) or {}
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
        "automationId": row.get("automation_id", PACKING_LIST_AUTOMATION_ID),
        "moduleId": row.get("module_id", PACKING_LIST_AUTOMATION_ID),
        "runId": row.get("run_id", ""),
        "batchName": row.get("batch_name", ""),
        "status": row.get("status", ""),
        "message": row.get("message", ""),
        "sourceFileName": row.get("source_file_name", ""),
        "sourceFileSha256": row.get("source_file_sha256", ""),
        "sourceFile": source_file,
        "totalCount": int(row.get("total_count") or 0),
        "completedCount": int(row.get("completed_count") or 0),
        "failedCount": int(row.get("failed_count") or 0),
        "pendingCount": int(row.get("pending_count") or 0),
        "checkpoint": checkpoint,
        "bucket": row.get("bucket", ""),
        "objectPrefix": row.get("object_prefix", ""),
        "resumable": _is_resumable_batch(row),
        "createdAt": created_at,
        "updatedAt": updated_at,
        "createdAtBeijing": created_at_beijing,
        "updatedAtBeijing": updated_at_beijing,
    }


def _packing_list_attempt_payload(row: dict[str, Any] | None) -> dict[str, Any] | None:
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
        "result": _safe_json_loads(row.get("result_json")) or {},
        "startedAt": _format_datetime(started_at),
        "finishedAt": _format_datetime(finished_at),
        "createdAt": created_at,
        "updatedAt": updated_at,
        "startedAtBeijing": _format_beijing_datetime(started_at),
        "finishedAtBeijing": _format_beijing_datetime(finished_at),
        "createdAtBeijing": created_at_beijing,
        "updatedAtBeijing": updated_at_beijing,
    }


def _is_resumable_batch(row: dict[str, Any]) -> bool:
    status = str(row.get("status") or "").lower()
    if status in {"success", "completed"}:
        return False
    total_count = int(row.get("total_count") or 0)
    completed_count = int(row.get("completed_count") or 0)
    return total_count == 0 or completed_count < total_count


def _packing_list_date_folder(value: datetime | None = None) -> str:
    source = value or datetime.utcnow()
    if source.tzinfo is None:
        source = source.replace(tzinfo=timezone.utc)
    return source.astimezone(BEIJING_TZ).strftime("%Y-%m-%d")


def _normalize_packing_list_resume_mode(value: str) -> str:
    mode = str(value or "").strip().lower()
    if mode in {"continue", "retry-failed", "restart", "new"}:
        return mode
    return "continue"


def _normalize_packing_list_batch_status(status: str, counts: dict[str, int]) -> str:
    raw = str(status or "").strip().lower()
    if raw in {"interrupted", "failed"}:
        return raw
    if counts["total"] > 0 and counts["completed"] >= counts["total"]:
        return "success"
    if raw in {"success", "partial"}:
        return "partial" if counts["failed"] or counts["pending"] else "success"
    if counts["failed"] and counts["pending"] == 0:
        return "partial"
    return "running"


def _shipping_storage_config(automation_id: str) -> dict[str, str]:
    normalized_id = str(automation_id or "").strip()
    storage_config = SHIPPING_AUTOMATION_STORAGE_CONFIG.get(normalized_id)
    if storage_config is None:
        raise HTTPException(status_code=404, detail="Shipping 断点批次模块不存在。")
    return storage_config


def _require_shipping_batch(
    automation_id: str,
    batch_id: str,
    scope: DataScope = LEGACY_LOCAL_DATA_SCOPE,
) -> dict[str, Any]:
    row = _scoped_call(get_automation_batch, batch_id, scope=scope)
    if not row or row.get("automation_id") != automation_id:
        raise HTTPException(status_code=404, detail="Shipping 断点批次不存在。")
    return row


def _normalize_shipping_batch_status(status: str, counts: dict[str, int]) -> str:
    raw = str(status or "").strip().lower()
    if raw == "interrupted":
        return "interrupted"
    if counts["total"] > 0 and counts["completed"] >= counts["total"] and counts["failed"] <= 0:
        return "success"
    if raw == "failed":
        return "partial" if counts["completed"] > 0 else "failed"
    if raw in {"success", "partial"}:
        return "partial" if counts["failed"] or counts["pending"] else "success"
    if counts["failed"] and counts["pending"] == 0:
        return "partial" if counts["completed"] > 0 else "failed"
    return "running"


def _shipping_checkpoint_counts(checkpoint: dict[str, Any]) -> dict[str, int]:
    items = [item for item in (checkpoint.get("items") or []) if isinstance(item, dict)]
    result = checkpoint.get("result") if isinstance(checkpoint.get("result"), dict) else {}
    total = int(
        checkpoint.get("totalCount")
        or result.get("totalCheckpointItemCount")
        or len(items)
        or 0
    )
    completed = sum(
        1 for item in items
        if str(item.get("status") or "").lower() in {"success", "completed", "skipped"}
    )
    failed = sum(
        1 for item in items
        if str(item.get("status") or "").lower() in {"failed", "error", "interrupted"}
    )
    pending = max(0, total - completed - failed)
    return {
        "total": total,
        "completed": completed,
        "failed": failed,
        "pending": pending,
    }


def _merge_shipping_checkpoint(
    *,
    existing: dict[str, Any],
    payload: ShippingCheckpointPayload,
    stored_files: list[dict[str, Any]],
) -> dict[str, Any]:
    now = datetime.utcnow().isoformat()
    incoming = payload.checkpoint if isinstance(payload.checkpoint, dict) else {}
    checkpoint = {
        **existing,
        **incoming,
        "updatedAt": now,
        "attemptId": payload.attemptId or incoming.get("attemptId") or existing.get("attemptId", ""),
        "runId": payload.runId or incoming.get("runId") or existing.get("runId", ""),
        "mode": _normalize_packing_list_resume_mode(payload.mode or incoming.get("mode", "")),
        "message": payload.message or incoming.get("message") or existing.get("message", ""),
    }

    items_by_key: dict[str, dict[str, Any]] = {}
    for item in [*(existing.get("items") or []), *(incoming.get("items") or [])]:
        if not isinstance(item, dict):
            continue
        item_key = _shipping_checkpoint_item_key(item)
        if item_key:
            items_by_key[item_key] = {**items_by_key.get(item_key, {}), **item, "itemKey": item_key}

    item_result = payload.itemResult if isinstance(payload.itemResult, dict) else None
    if item_result:
        item_key = _shipping_checkpoint_item_key(item_result)
        if item_key:
            items_by_key[item_key] = {
                **items_by_key.get(item_key, {}),
                **item_result,
                "itemKey": item_key,
                "updatedAt": now,
            }

    checkpoint["items"] = list(items_by_key.values())
    if isinstance(payload.result, dict):
        checkpoint["result"] = payload.result

    all_stored_files = [
        *[item for item in (existing.get("storedFiles") or []) if isinstance(item, dict)],
        *[item for item in (incoming.get("storedFiles") or []) if isinstance(item, dict)],
        *[_stored_file_checkpoint_payload(row) for row in stored_files],
    ]
    if all_stored_files:
        stored_files_by_key: dict[str, dict[str, Any]] = {}
        for file_item in all_stored_files:
            file_key = str(
                file_item.get("objectKey")
                or file_item.get("downloadPath")
                or file_item.get("id")
                or ""
            ).strip()
            if file_key:
                stored_files_by_key[file_key] = file_item
        checkpoint["storedFiles"] = list(stored_files_by_key.values())

    counts = _shipping_checkpoint_counts(checkpoint)
    checkpoint.update({
        "totalCount": counts["total"],
        "completedCount": counts["completed"],
        "failedCount": counts["failed"],
        "pendingCount": counts["pending"],
        "status": _normalize_shipping_batch_status(payload.status, counts),
    })
    return checkpoint


def _shipping_checkpoint_item_key(item: dict[str, Any]) -> str:
    direct_key = str(item.get("itemKey") or item.get("key") or "").strip()
    if direct_key:
        return direct_key
    kind = str(item.get("kind") or "item").strip().lower()
    if kind == "po":
        row_index = str(item.get("rowIndex") or "").strip()
        po_no = str(item.get("poNo") or item.get("no") or "").strip()
        return f"po:{row_index}:{po_no}" if po_no else ""
    equipment_id = str(item.get("changeEquipmentId") or item.get("equipmentId") or "").strip()
    return f"equipment:{equipment_id}" if equipment_id else ""


def _merge_packing_list_checkpoint(
    *,
    existing: dict[str, Any],
    payload: PackingListCheckpointPayload,
    stored_files: list[dict[str, Any]],
) -> dict[str, Any]:
    now = datetime.utcnow().isoformat()
    incoming = payload.checkpoint if isinstance(payload.checkpoint, dict) else {}
    checkpoint = {
        **existing,
        **incoming,
        "updatedAt": now,
        "attemptId": payload.attemptId or incoming.get("attemptId") or existing.get("attemptId", ""),
        "runId": payload.runId or incoming.get("runId") or existing.get("runId", ""),
        "mode": _normalize_packing_list_resume_mode(payload.mode or incoming.get("mode", "")),
        "message": payload.message or incoming.get("message") or existing.get("message", ""),
    }

    existing_stored_files = [
        item for item in (existing.get("storedFiles") or [])
        if isinstance(item, dict)
    ]
    incoming_stored_files = [
        item for item in (incoming.get("storedFiles") or [])
        if isinstance(item, dict)
    ]
    stored_file_payloads = [_stored_file_checkpoint_payload(row) for row in stored_files]

    items_by_no: dict[str, dict[str, Any]] = {}
    for item in existing.get("items") or []:
        if isinstance(item, dict):
            key = str(item.get("no") or item.get("groupKey") or "").strip()
            if key:
                items_by_no[key] = dict(item)
    for item in incoming.get("items") or []:
        if isinstance(item, dict):
            key = str(item.get("no") or item.get("groupKey") or "").strip()
            if key:
                items_by_no[key] = {**items_by_no.get(key, {}), **item}

    group_results_by_no: dict[str, dict[str, Any]] = {}
    for group in existing.get("groupResults") or []:
        if isinstance(group, dict):
            key = str(group.get("no") or "").strip()
            if key:
                group_results_by_no[key] = dict(group)
    for group in incoming.get("groupResults") or []:
        if isinstance(group, dict):
            key = str(group.get("no") or "").strip()
            if key:
                group_results_by_no[key] = {**group_results_by_no.get(key, {}), **group}

    group_result = payload.groupResult or None
    if isinstance(group_result, dict):
        no = str(group_result.get("no") or "").strip()
        if no:
            group_files = [_stored_file_checkpoint_payload(row) for row in stored_files]
            merged_group = {**group_results_by_no.get(no, {}), **group_result}
            if group_files:
                merged_group["storedFiles"] = group_files
            group_results_by_no[no] = merged_group
            item = {
                **items_by_no.get(no, {}),
                "no": no,
                "status": "success" if group_result.get("ok") else "failed",
                "message": group_result.get("error") or payload.message or "",
                "poNumbers": group_result.get("poNumbers") or [],
                "successfulPoNumber": group_result.get("successfulPoNumber") or "",
                "downloadedFilePath": group_result.get("filePath") or "",
                "updatedAt": now,
            }
            if group_files:
                item["storedFiles"] = group_files
            items_by_no[no] = item

    all_stored_files = [*existing_stored_files, *incoming_stored_files, *stored_file_payloads]
    if all_stored_files:
        stored_files_by_key: dict[str, dict[str, Any]] = {}
        for file_item in all_stored_files:
            key = str(
                file_item.get("objectKey")
                or file_item.get("downloadPath")
                or file_item.get("id")
                or ""
            ).strip()
            if key:
                stored_files_by_key[key] = file_item
        checkpoint["storedFiles"] = list(stored_files_by_key.values())

    result = payload.result if isinstance(payload.result, dict) else None
    if result:
        checkpoint["result"] = result
        for group in result.get("groupResults") or []:
            if isinstance(group, dict):
                no = str(group.get("no") or "").strip()
                if no:
                    group_results_by_no[no] = {**group_results_by_no.get(no, {}), **group}
                    items_by_no.setdefault(no, {
                        "no": no,
                        "status": "success" if group.get("ok") else "failed",
                        "message": group.get("error") or "",
                        "poNumbers": group.get("poNumbers") or [],
                        "updatedAt": now,
                    })

    checkpoint["items"] = list(items_by_no.values())
    checkpoint["groupResults"] = list(group_results_by_no.values())
    counts = _packing_list_checkpoint_counts(checkpoint)
    checkpoint.update({
        "totalCount": counts["total"],
        "completedCount": counts["completed"],
        "failedCount": counts["failed"],
        "pendingCount": counts["pending"],
        "status": _normalize_packing_list_batch_status(payload.status, counts),
    })
    return checkpoint


def _merge_ticket_owner_checkpoint(
    *,
    batch_id: str,
    existing: dict[str, Any],
    payload: TicketOwnerCheckpointPayload,
    stored_files: list[dict[str, Any]],
) -> dict[str, Any]:
    now = datetime.utcnow().isoformat()
    incoming = payload.checkpoint if isinstance(payload.checkpoint, dict) else {}
    checkpoint = {
        **existing,
        **incoming,
        "batchId": batch_id,
        "attemptId": payload.attemptId or incoming.get("attemptId") or existing.get("attemptId", ""),
        "runId": payload.runId or incoming.get("runId") or existing.get("runId", ""),
        "mode": _normalize_packing_list_resume_mode(payload.mode or incoming.get("mode", "")),
        "message": payload.message or incoming.get("message") or existing.get("message", ""),
        "updatedAt": now,
    }

    items_by_key: dict[str, dict[str, Any]] = {}
    for item in existing.get("items") or []:
        if isinstance(item, dict):
            key = _ticket_owner_item_key(item)
            if key:
                items_by_key[key] = dict(item)
    for item in incoming.get("items") or []:
        if isinstance(item, dict):
            key = _ticket_owner_item_key(item)
            if key:
                items_by_key[key] = {**items_by_key.get(key, {}), **item}

    if isinstance(payload.itemResult, dict):
        key = _ticket_owner_item_key(payload.itemResult)
        if key:
            item_status = str(payload.itemResult.get("status") or "").strip().lower()
            if not item_status:
                item_status = "success" if payload.itemResult.get("ok") is not False else "failed"
            items_by_key[key] = {
                **items_by_key.get(key, {}),
                **payload.itemResult,
                "itemKey": key,
                "status": item_status,
                "updatedAt": now,
            }

    if isinstance(payload.result, dict):
        checkpoint["result"] = payload.result

    if stored_files:
        checkpoint["storedFiles"] = [_stored_file_checkpoint_payload(row) for row in stored_files]

    checkpoint["items"] = list(items_by_key.values())
    counts = _ticket_owner_checkpoint_counts(checkpoint)
    checkpoint.update({
        "totalCount": counts["total"],
        "completedCount": counts["completed"],
        "failedCount": counts["failed"],
        "pendingCount": counts["pending"],
        "status": _normalize_ticket_owner_batch_status(payload.status, counts),
    })
    return checkpoint


def _ticket_owner_item_key(item: dict[str, Any]) -> str:
    return str(
        item.get("itemKey")
        or item.get("caseNumber")
        or item.get("Case Number")
        or item.get("case_number")
        or "",
    ).strip()


def _packing_list_checkpoint_counts(checkpoint: dict[str, Any]) -> dict[str, int]:
    items = [item for item in (checkpoint.get("items") or []) if isinstance(item, dict)]
    result = checkpoint.get("result") if isinstance(checkpoint.get("result"), dict) else {}
    total = int(result.get("totalPackingListCount") or result.get("totalGroupCount") or checkpoint.get("totalCount") or len(items) or 0)
    completed = sum(1 for item in items if str(item.get("status") or "").lower() == "success")
    failed = sum(1 for item in items if str(item.get("status") or "").lower() in {"failed", "error"})
    if not completed and result:
        completed = int(result.get("downloadedPackingListCount") or 0)
    if not failed and result:
        failed = int(result.get("failedPackingListCount") or 0)
    pending = max(0, total - completed - failed)
    return {
        "total": total,
        "completed": completed,
        "failed": failed,
        "pending": pending,
    }


def _ticket_owner_checkpoint_counts(checkpoint: dict[str, Any]) -> dict[str, int]:
    items = [item for item in (checkpoint.get("items") or []) if isinstance(item, dict)]
    result = checkpoint.get("result") if isinstance(checkpoint.get("result"), dict) else {}
    total = int(
        checkpoint.get("totalCount")
        or result.get("totalTicketCount")
        or result.get("attemptedTicketCount")
        or result.get("rowCount")
        or len(items)
        or 0,
    )
    if items:
        completed = sum(1 for item in items if _ticket_owner_item_status(item) == "success")
        failed = sum(1 for item in items if _ticket_owner_item_status(item) in {"failed", "error"})
    else:
        completed = int(
            checkpoint.get("completedCount")
            or checkpoint.get("successCount")
            or result.get("successTicketCount")
            or 0,
        )
        failed = int(
            checkpoint.get("failedCount")
            or result.get("failedTicketCount")
            or 0,
        )
    pending = int(checkpoint.get("pendingCount") or max(0, total - completed - failed))
    return {
        "total": total,
        "completed": completed,
        "failed": failed,
        "pending": pending,
    }


def _ticket_owner_item_status(item: dict[str, Any]) -> str:
    status = str(item.get("status") or "").strip().lower()
    if status:
        return status
    return "success" if item.get("ok") is not False else "failed"


def _normalize_ticket_owner_batch_status(status: str, counts: dict[str, int]) -> str:
    raw = str(status or "").strip().lower()
    if raw in {"interrupted", "failed"}:
        return raw
    if counts["total"] > 0 and counts["completed"] >= counts["total"]:
        return "success"
    if raw in {"success", "partial"}:
        return "partial" if counts["failed"] or counts["pending"] else "success"
    if counts["failed"] and counts["pending"] == 0:
        return "partial"
    return "running"


def _stored_file_checkpoint_payload(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row.get("id"),
        "fileRole": row.get("file_role", ""),
        "bucket": row.get("bucket", ""),
        "objectKey": row.get("object_key", ""),
        "originalFilename": row.get("original_filename", ""),
        "downloadPath": f"/api/automation/run-files/{row['id']}/download" if row.get("id") else "",
    }


def _store_packing_list_checkpoint_file(
    batch_row: dict[str, Any],
    payload: PackingListCheckpointPayload,
    file_payload: PackingListCheckpointFilePayload,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any]:
    try:
        content = base64.b64decode(file_payload.contentBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 checkpoint file content.") from exc

    filename = sanitize_object_segment(file_payload.fileName or "packing-list.pdf")
    file_role = sanitize_object_segment(file_payload.fileRole or "packing_list_pdf").replace("-", "_")
    if not content:
        raise HTTPException(status_code=400, detail="Checkpoint file content is empty.")
    if "pdf" in file_role.lower() and not content.startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail="Packing-list checkpoint file is not a PDF.")
    bucket = batch_row.get("bucket") or get_minio_bucket(PACKING_LIST_BUCKET_KEY)
    object_prefix = str(batch_row.get("object_prefix") or "").strip()
    if not object_prefix:
        object_prefix = f"{PACKING_LIST_OBJECT_ROOT}/{_packing_list_date_folder()}/{batch_row['batch_id']}"
    attempt_id = sanitize_object_segment(payload.attemptId or "attempt")
    content_sha256 = sha256_bytes(content)
    idempotency_key = sanitize_object_segment(
        file_payload.idempotencyKey or content_sha256[:24]
    )
    object_key = f"{object_prefix}/{attempt_id}/{file_role}/{idempotency_key}-{filename}"
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type=file_payload.contentType or "application/octet-stream",
    )
    storage_run_id = payload.runId.strip() or str(batch_row.get("run_id") or "").strip() or str(batch_row["batch_id"])
    return _insert_scoped_run_file({
        "run_id": storage_run_id,
        "file_role": file_role,
        "bucket": bucket,
        "object_key": object_key,
        "original_filename": filename,
        "content_type": file_payload.contentType or "application/octet-stream",
        "file_size": storage_record["file_size"],
        "sha256": storage_record["sha256"],
    }, scope)


def _store_shipping_checkpoint_result_json(
    batch_row: dict[str, Any],
    payload: ShippingCheckpointPayload,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any]:
    result = payload.result if isinstance(payload.result, dict) else {}
    content = json.dumps(result, ensure_ascii=False, indent=2).encode("utf-8")
    object_prefix = str(batch_row.get("object_prefix") or "").strip()
    if not object_prefix:
        automation_id = str(batch_row.get("automation_id") or "").strip()
        storage_config = _shipping_storage_config(automation_id)
        object_prefix = (
            f"{storage_config['object_root']}/{_packing_list_date_folder()}/"
            f"{sanitize_object_segment(batch_row['batch_id'])}"
        )
    attempt_id = sanitize_object_segment(payload.attemptId or "attempt")
    object_key = f"{object_prefix}/{attempt_id}/result_json/result.json"
    bucket = str(batch_row.get("bucket") or "").strip()
    if not bucket:
        automation_id = str(batch_row.get("automation_id") or "").strip()
        bucket = get_minio_bucket(_shipping_storage_config(automation_id)["bucket_key"])
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type="application/json; charset=utf-8",
    )
    storage_run_id = (
        payload.runId.strip()
        or str(batch_row.get("run_id") or "").strip()
        or str(batch_row["batch_id"])
    )
    return _insert_scoped_run_file({
        "run_id": storage_run_id,
        "file_role": "result_json",
        "bucket": bucket,
        "object_key": object_key,
        "original_filename": "result.json",
        "content_type": "application/json; charset=utf-8",
        "file_size": storage_record["file_size"],
        "sha256": storage_record["sha256"],
    }, scope)


def _store_shipping_checkpoint_file(
    batch_row: dict[str, Any],
    payload: ShippingCheckpointPayload,
    file_payload: PackingListCheckpointFilePayload,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any]:
    try:
        content = base64.b64decode(file_payload.contentBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Shipping checkpoint 文件 Base64 无效。") from exc
    if not content:
        raise HTTPException(status_code=400, detail="Shipping checkpoint 文件为空。")
    if len(content) > MAX_SHIPPING_CHECKPOINT_FILE_BYTES:
        raise HTTPException(status_code=413, detail="Shipping checkpoint 单文件超过 64 MB。")
    file_role = sanitize_object_segment(file_payload.fileRole or "execution_log").replace("-", "_")
    if file_role not in SHIPPING_CHECKPOINT_FILE_ROLES:
        raise HTTPException(status_code=400, detail="Shipping checkpoint 文件类型不受支持。")
    filename = sanitize_object_segment(file_payload.fileName or f"{file_role}.bin")
    if file_role in {"result_excel", "failure_excel"} and not (
        content.startswith(b"PK") or content.startswith(bytes.fromhex("D0CF11E0A1B11AE1"))
    ):
        raise HTTPException(status_code=400, detail="Shipping checkpoint Excel 文件无效。")
    if file_role == "screenshot" and not (
        content.startswith(b"\x89PNG\r\n\x1a\n") or content.startswith(b"\xff\xd8\xff")
    ):
        raise HTTPException(status_code=400, detail="Shipping checkpoint 截图文件无效。")
    if file_role == "preview_pdf" and not content.startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail="Shipping checkpoint PDF 文件无效。")
    object_prefix = str(batch_row.get("object_prefix") or "").strip()
    if not object_prefix:
        automation_id = str(batch_row.get("automation_id") or "").strip()
        storage_config = _shipping_storage_config(automation_id)
        object_prefix = (
            f"{storage_config['object_root']}/{_packing_list_date_folder()}/"
            f"{sanitize_object_segment(batch_row['batch_id'])}"
        )
    attempt_id = sanitize_object_segment(payload.attemptId or "attempt")
    content_sha256 = sha256_bytes(content)
    idempotency_key = sanitize_object_segment(
        file_payload.idempotencyKey or content_sha256[:24]
    )
    object_key = f"{object_prefix}/{attempt_id}/{file_role}/{idempotency_key}-{filename}"
    bucket = str(batch_row.get("bucket") or "").strip()
    if not bucket:
        automation_id = str(batch_row.get("automation_id") or "").strip()
        bucket = get_minio_bucket(_shipping_storage_config(automation_id)["bucket_key"])
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type=file_payload.contentType or "application/octet-stream",
    )
    storage_run_id = (
        payload.runId.strip()
        or str(batch_row.get("run_id") or "").strip()
        or str(batch_row["batch_id"])
    )
    return _insert_scoped_run_file({
        "run_id": storage_run_id,
        "file_role": file_role,
        "bucket": bucket,
        "object_key": object_key,
        "original_filename": filename,
        "content_type": file_payload.contentType or "application/octet-stream",
        "file_size": storage_record["file_size"],
        "sha256": storage_record["sha256"],
    }, scope)


async def _try_store_upload_file(
    *,
    run_id: str,
    automation_id: str,
    upload: UploadFile,
    file_role: str,
    bucket_key: str,
    warnings: list[str],
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    try:
        return await _store_upload_file(
            run_id=run_id,
            automation_id=automation_id,
            upload=upload,
            file_role=file_role,
            bucket_key=bucket_key,
            scope=scope,
        )
    except Exception:
        logger.exception("Failed to store automation run upload file.")
        warnings.append("File storage is unavailable; run record was kept without attached source file.")
        return None


def _list_analysis_files_fail_open(
    run_id: str,
    *,
    current_files: list[dict[str, Any]],
    scope: DataScope | None = None,
) -> list[dict[str, Any]]:
    """Return the full evidence set without making run completion depend on it."""
    try:
        return _scoped_call(list_automation_run_files, run_id, scope=scope)
    except Exception:
        logger.exception("Failed to list the complete automation analysis file set.")
        return current_files


def _try_store_result_json(
    run_id: str,
    automation_id: str,
    result: Any,
    warnings: list[str],
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    try:
        return _store_result_json(run_id, automation_id, result, scope=scope)
    except Exception:
        logger.exception("Failed to store automation run result JSON.")
        warnings.append("File storage is unavailable; run result was kept without attached result JSON.")
        return None


def _try_store_ticket_owner_excel(
    run_id: str,
    automation_id: str,
    result: Any,
    warnings: list[str],
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    if automation_id != TICKET_OWNER_AUTOMATION_ID or not isinstance(result, dict):
        return None
    rows = _extract_ticket_owner_rows(result)
    if rows is None:
        return None

    try:
        content = _build_ticket_owner_workbook_bytes(rows, result)
        return _store_result_file_bytes(
            run_id=run_id,
            automation_id=automation_id,
            file_role="result_excel",
            filename=TICKET_OWNER_EXCEL_NAME,
            content=content,
            content_type=EXCEL_CONTENT_TYPE,
            result=result,
            scope=scope,
        )
    except Exception:
        logger.exception("Failed to build server-side ticket ownership workbook.")
        warnings.append("File storage is unavailable; ticket ownership Excel was not generated on the server.")
        return None


def _store_ticket_owner_checkpoint_result_files(
    run_id: str,
    checkpoint: dict[str, Any],
    result: dict[str, Any] | None,
    *,
    scope: DataScope | None = None,
) -> list[dict[str, Any]]:
    if not run_id or not isinstance(result, dict):
        return []

    storage_result = {
        **result,
        "batchId": checkpoint.get("batchId", ""),
        "attemptId": checkpoint.get("attemptId", ""),
        "checkpoint": {
            "batchId": checkpoint.get("batchId", ""),
            "attemptId": checkpoint.get("attemptId", ""),
        },
    }
    stored_files: list[dict[str, Any]] = []
    result_json = _store_result_json(
        run_id,
        TICKET_OWNER_AUTOMATION_ID,
        storage_result,
        scope=scope,
    )
    if result_json:
        stored_files.append(result_json)
    ticket_owner_excel = _try_store_ticket_owner_excel(
        run_id,
        TICKET_OWNER_AUTOMATION_ID,
        storage_result,
        [],
        scope=scope,
    )
    if ticket_owner_excel:
        stored_files.append(ticket_owner_excel)
    return stored_files


def _try_store_remote_result_file(
    run_id: str,
    automation_id: str,
    file_payload: RunFilePayload,
    warnings: list[str],
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    try:
        return _store_remote_result_file(
            run_id,
            automation_id,
            file_payload,
            scope=scope,
        )
    except HTTPException:
        raise
    except Exception:
        logger.exception("Failed to store automation run remote result file.")
        warnings.append("File storage is unavailable; run result was kept without one attached file.")
        return None


def _raise_template_storage_error(template_id: int, row: dict[str, Any], exc: Exception) -> None:
    error_code = str(getattr(exc, "code", "") or getattr(exc, "response", "") or "")
    if error_code in {"NoSuchKey", "NoSuchBucket", "NoSuchObject"}:
        logger.warning(
            "Automation template object missing: template_id=%s bucket=%s object_key=%s code=%s",
            template_id,
            row.get("bucket"),
            row.get("object_key"),
            error_code,
        )
        raise HTTPException(
            status_code=404,
            detail="模板文件不存在或已从 MinIO 删除，请联系管理员重新上传模板。",
        ) from exc

    logger.exception(
        "Failed to download automation template: template_id=%s bucket=%s object_key=%s",
        template_id,
        row.get("bucket"),
        row.get("object_key"),
    )
    raise HTTPException(
        status_code=503,
        detail="模板文件暂时无法下载，请联系管理员检查 MinIO 存储连接和模板对象。",
    ) from exc


async def _store_upload_file(
    *,
    run_id: str,
    automation_id: str,
    upload: UploadFile,
    file_role: str,
    bucket_key: str,
    scope: DataScope | None = None,
) -> dict[str, Any]:
    content = await upload.read()
    filename = sanitize_object_segment(upload.filename or "upload.xlsx")
    bucket = get_minio_bucket(bucket_key)
    object_key = build_object_key("runs", automation_id, run_id, file_role, filename)
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type=upload.content_type or "application/octet-stream",
    )
    return _insert_scoped_run_file({
        "run_id": run_id,
        "file_role": file_role,
        "bucket": bucket,
        "object_key": object_key,
        "original_filename": filename,
        "content_type": upload.content_type or "application/octet-stream",
        "file_size": storage_record["file_size"],
        "sha256": storage_record["sha256"],
    }, scope)


def _store_result_json(
    run_id: str,
    automation_id: str,
    result: Any,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any]:
    content = json.dumps(result, ensure_ascii=False, indent=2).encode("utf-8")
    if automation_id in SHIPPING_AUTOMATION_STORAGE_CONFIG:
        storage_config = SHIPPING_AUTOMATION_STORAGE_CONFIG[automation_id]
        bucket = get_minio_bucket(storage_config["bucket_key"])
        object_prefix = _shipping_result_object_prefix(
            run_id,
            automation_id,
            result,
            scope=scope,
        )
        object_key = f"{object_prefix}/result.json"
    elif automation_id == PACKING_LIST_AUTOMATION_ID:
        bucket = get_minio_bucket(PACKING_LIST_BUCKET_KEY)
        object_prefix = _packing_list_result_object_prefix(run_id, result, scope=scope)
        object_key = f"{object_prefix}/{datetime.utcnow().strftime('%Y%m%d%H%M%S%f')}-result.json"
    elif automation_id == TICKET_OWNER_AUTOMATION_ID:
        bucket = get_minio_bucket(TICKET_OWNER_BUCKET_KEY)
        object_prefix = _ticket_owner_result_object_prefix(run_id, result)
        object_key = f"{object_prefix}/{datetime.utcnow().strftime('%Y%m%d%H%M%S%f')}-result.json"
    else:
        bucket = get_minio_bucket("results")
        object_key = build_object_key("results", automation_id, run_id, "result.json")
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type="application/json; charset=utf-8",
    )
    return _insert_scoped_run_file({
        "run_id": run_id,
        "file_role": "result_json",
        "bucket": bucket,
        "object_key": object_key,
        "original_filename": "result.json",
        "content_type": "application/json; charset=utf-8",
        "file_size": storage_record["file_size"],
        "sha256": storage_record["sha256"],
    }, scope)


def _shipping_result_object_prefix(
    run_id: str,
    automation_id: str,
    result: Any,
    *,
    scope: DataScope | None = None,
) -> str:
    batch_id = ""
    attempt_id = ""
    if isinstance(result, dict):
        checkpoint = result.get("checkpoint")
        if isinstance(checkpoint, dict):
            batch_id = str(checkpoint.get("batchId") or "").strip()
            attempt_id = str(checkpoint.get("attemptId") or "").strip()
        batch_id = batch_id or str(result.get("batchId") or "").strip()
        attempt_id = attempt_id or str(result.get("attemptId") or "").strip()
    if batch_id:
        row = (
            get_automation_batch(batch_id)
            if scope is None or scope.is_legacy_all
            else get_automation_batch(batch_id, scope=scope)
        )
        if row and row.get("automation_id") == automation_id and row.get("object_prefix"):
            return f"{row['object_prefix']}/{sanitize_object_segment(attempt_id or 'final')}/result_json"
    storage_config = SHIPPING_AUTOMATION_STORAGE_CONFIG[automation_id]
    folder_id = sanitize_object_segment(batch_id or run_id or "run")
    attempt_folder = sanitize_object_segment(attempt_id or "final")
    return f"{storage_config['object_root']}/{_packing_list_date_folder()}/{folder_id}/{attempt_folder}/result_json"


def _packing_list_result_object_prefix(
    run_id: str,
    result: Any,
    *,
    scope: DataScope | None = None,
) -> str:
    batch_id = ""
    if isinstance(result, dict):
        checkpoint = result.get("checkpoint")
        if isinstance(checkpoint, dict):
            batch_id = str(checkpoint.get("batchId") or "").strip()
        batch_id = batch_id or str(result.get("batchId") or "").strip()
    if batch_id:
        row = (
            get_automation_batch(batch_id)
            if scope is None or scope.is_legacy_all
            else get_automation_batch(batch_id, scope=scope)
        )
        if row and row.get("object_prefix"):
            return f"{row['object_prefix']}/final"
        return f"{PACKING_LIST_OBJECT_ROOT}/{_packing_list_date_folder()}/{sanitize_object_segment(batch_id)}/final"
    return f"{PACKING_LIST_OBJECT_ROOT}/{_packing_list_date_folder()}/{sanitize_object_segment(run_id or 'run')}/final"


def _ticket_owner_result_object_prefix(run_id: str, result: Any) -> str:
    batch_id = ""
    attempt_id = ""
    if isinstance(result, dict):
        checkpoint = result.get("checkpoint")
        if isinstance(checkpoint, dict):
            batch_id = str(checkpoint.get("batchId") or "").strip()
            attempt_id = str(checkpoint.get("attemptId") or "").strip()
        batch_id = batch_id or str(result.get("batchId") or "").strip()
        attempt_id = attempt_id or str(result.get("attemptId") or "").strip()
    folder_id = sanitize_object_segment(batch_id or run_id or "run")
    attempt_folder = sanitize_object_segment(attempt_id or "final")
    return f"{TICKET_OWNER_OBJECT_ROOT}/{_packing_list_date_folder()}/{folder_id}/{attempt_folder}"


def _store_result_file_bytes(
    *,
    run_id: str,
    automation_id: str,
    file_role: str,
    filename: str,
    content: bytes,
    content_type: str,
    result: Any | None = None,
    scope: DataScope | None = None,
) -> dict[str, Any]:
    safe_filename = sanitize_object_segment(filename)
    if automation_id == TICKET_OWNER_AUTOMATION_ID:
        bucket = get_minio_bucket(TICKET_OWNER_BUCKET_KEY)
        object_prefix = _ticket_owner_result_object_prefix(run_id, result)
        object_key = f"{object_prefix}/{datetime.utcnow().strftime('%Y%m%d%H%M%S%f')}-{sanitize_object_segment(file_role)}-{safe_filename}"
    else:
        bucket = get_minio_bucket("results")
        object_key = build_object_key("results", automation_id, run_id, file_role, safe_filename)
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type=content_type,
    )
    return _insert_scoped_run_file({
        "run_id": run_id,
        "file_role": file_role,
        "bucket": bucket,
        "object_key": object_key,
        "original_filename": safe_filename,
        "content_type": content_type,
        "file_size": storage_record["file_size"],
        "sha256": storage_record["sha256"] or sha256_bytes(content),
    }, scope)


def _store_remote_result_file(
    run_id: str,
    automation_id: str,
    file_payload: RunFilePayload,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any]:
    if file_payload.contentBase64:
        return _store_result_file_content(
            run_id,
            automation_id,
            file_payload,
            scope=scope,
        )

    try:
        content, detected_content_type = download_url_bytes(file_payload.url)
    except ArtifactDownloadTooLargeError as exc:
        raise HTTPException(
            status_code=413,
            detail="Automation result file exceeds the configured size limit.",
        ) from exc
    except ArtifactUrlRejectedError as exc:
        raise HTTPException(
            status_code=400,
            detail="Only direct local executor artifact URLs are allowed.",
        ) from exc
    filename = sanitize_object_segment(file_payload.fileName or file_payload.url.split("/")[-1] or "result-file")
    content_type = file_payload.contentType or detected_content_type or "application/octet-stream"
    if automation_id == TICKET_OWNER_AUTOMATION_ID:
        bucket = get_minio_bucket(TICKET_OWNER_BUCKET_KEY)
        object_prefix = _ticket_owner_result_object_prefix(run_id, None)
        object_key = f"{object_prefix}/{datetime.utcnow().strftime('%Y%m%d%H%M%S%f')}-{sanitize_object_segment(file_payload.fileRole)}-{filename}"
    elif automation_id == PO_AUTO_DOWNLOAD_AUTOMATION_ID and file_payload.fileRole == PO_AUTO_DOWNLOAD_PDF_ROLE:
        bucket = get_minio_bucket(PO_AUTO_DOWNLOAD_BUCKET_KEY)
        object_key = _po_auto_download_pdf_object_key(run_id, filename)
    else:
        bucket = get_minio_bucket("results")
        object_key = build_object_key("results", automation_id, run_id, file_payload.fileRole, filename)
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type=content_type,
    )
    return _insert_scoped_run_file({
        "run_id": run_id,
        "file_role": file_payload.fileRole,
        "bucket": bucket,
        "object_key": object_key,
        "original_filename": filename,
        "content_type": content_type,
        "file_size": storage_record["file_size"],
        "sha256": storage_record["sha256"] or sha256_bytes(content),
    }, scope)


def _po_auto_download_pdf_object_key(run_id: str, filename: str) -> str:
    now = datetime.now(BEIJING_TZ)
    safe_run_id = sanitize_object_segment(run_id or "run")
    safe_filename = sanitize_object_segment(filename or "invoice.pdf")
    timestamp = now.strftime("%Y%m%d%H%M%S%f")
    return (
        f"{PO_AUTO_DOWNLOAD_OBJECT_ROOT}/{now.strftime('%Y-%m-%d')}/{safe_run_id}/"
        f"attempt-{safe_run_id}/{timestamp}-{PO_AUTO_DOWNLOAD_PDF_ROLE}-{safe_filename}"
    )


def _store_result_file_content(
    run_id: str,
    automation_id: str,
    file_payload: RunFilePayload,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any]:
    try:
        content = base64.b64decode(file_payload.contentBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 result file content.") from exc

    filename = sanitize_object_segment(file_payload.fileName or file_payload.url.split("/")[-1] or "result-file")
    content_type = file_payload.contentType or "application/octet-stream"
    if automation_id == TICKET_OWNER_AUTOMATION_ID:
        bucket = get_minio_bucket(TICKET_OWNER_BUCKET_KEY)
        object_prefix = _ticket_owner_result_object_prefix(run_id, None)
        object_key = f"{object_prefix}/{datetime.utcnow().strftime('%Y%m%d%H%M%S%f')}-{sanitize_object_segment(file_payload.fileRole)}-{filename}"
    elif automation_id == PO_AUTO_DOWNLOAD_AUTOMATION_ID and file_payload.fileRole == PO_AUTO_DOWNLOAD_PDF_ROLE:
        bucket = get_minio_bucket(PO_AUTO_DOWNLOAD_BUCKET_KEY)
        object_key = _po_auto_download_pdf_object_key(run_id, filename)
    else:
        bucket = get_minio_bucket("results")
        object_key = build_object_key("results", automation_id, run_id, file_payload.fileRole, filename)
    storage_record = put_object_bytes(
        bucket=bucket,
        object_key=object_key,
        content=content,
        content_type=content_type,
    )
    return _insert_scoped_run_file({
        "run_id": run_id,
        "file_role": file_payload.fileRole,
        "bucket": bucket,
        "object_key": object_key,
        "original_filename": filename,
        "content_type": content_type,
        "file_size": storage_record["file_size"],
        "sha256": storage_record["sha256"] or sha256_bytes(content),
    }, scope)


def _build_ticket_owner_workbook_bytes(rows: list[Any], result: Any = None) -> bytes:
    sorted_rows = _sort_ticket_owner_rows(rows)
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "Ticket ownership"

    header_fill = PatternFill("solid", fgColor="FF5B9BD5")
    stripe_fill = PatternFill("solid", fgColor="FFDDEBF7")
    white_fill = PatternFill("solid", fgColor="FFFFFFFF")
    thin_side = Side(style="thin", color="FF000000")
    border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)
    header_font = Font(bold=True, color="FFFFFF")
    alignment = Alignment(horizontal="center", vertical="center")

    worksheet.append(list(TICKET_OWNER_COLUMNS))
    for cell in worksheet[1]:
        cell.fill = header_fill
        cell.font = header_font
        cell.border = border
        cell.alignment = alignment
        cell.number_format = "@"

    for row_index, source_row in enumerate(sorted_rows, start=2):
        normalized_row = _normalize_ticket_owner_row(source_row)
        worksheet.append([normalized_row[column] for column in TICKET_OWNER_COLUMNS])
        fill = stripe_fill if row_index % 2 == 0 else white_fill
        for cell in worksheet[row_index]:
            cell.fill = fill
            cell.border = border
            cell.alignment = alignment
            cell.number_format = "@"

    column_widths = (16, 30, 34, 18, 22, 16, 16, 18, 16, 16, 22, 20, 20, 42)
    for column_index, width in enumerate(column_widths, start=1):
        worksheet.column_dimensions[get_column_letter(column_index)].width = width

    worksheet.freeze_panes = "A2"
    last_column = get_column_letter(len(TICKET_OWNER_COLUMNS))
    table_ref = f"A1:{last_column}{max(worksheet.max_row, 1)}"
    worksheet.auto_filter.ref = table_ref
    if worksheet.max_row >= 2:
        table = Table(displayName="TicketOwnership", ref=table_ref)
        table.tableStyleInfo = TableStyleInfo(
            name="TableStyleMedium2",
            showFirstColumn=False,
            showLastColumn=False,
            showRowStripes=True,
            showColumnStripes=False,
        )
        worksheet.add_table(table)

    _append_ticket_owner_summary_worksheet(
        workbook,
        _build_ticket_owner_execution_summary(result, sorted_rows),
    )

    stream = BytesIO()
    workbook.save(stream)
    workbook.close()
    return stream.getvalue()


def _build_ticket_owner_execution_summary(result: Any, rows: list[Any]) -> dict[str, Any]:
    summary_result = result if isinstance(result, dict) else {}
    workflow_result = summary_result.get("workflowResult")
    if isinstance(workflow_result, dict):
        summary_result = workflow_result

    exported_ticket_keys: set[str] = set()
    for row_index, source_row in enumerate(rows):
        normalized_row = _normalize_ticket_owner_row(source_row)
        case_number = normalized_row["Case Number"].lower()
        task_type = normalized_row["Task Type"].lower()
        exported_ticket_keys.add(
            f"{case_number}|{task_type}"
            if case_number and task_type
            else f"row-{row_index + 1}"
        )

    candidate_coverage = summary_result.get("candidateCoverage")
    if not isinstance(candidate_coverage, dict):
        candidate_coverage = {}
    odata_lookup = summary_result.get("odataLookup")
    if not isinstance(odata_lookup, dict):
        odata_lookup = {}

    exported_ticket_count = len(exported_ticket_keys)
    filtered_ticket_count = _first_non_negative_integer(
        candidate_coverage.get("filteredCount"),
        odata_lookup.get("filteredTotalCount"),
        summary_result.get("filteredTotalCount"),
    )
    discovered_ticket_count = _first_non_negative_integer(
        candidate_coverage.get("discoveredCount"),
        odata_lookup.get("discoveredTaskCount"),
        summary_result.get("discoveredTaskCount"),
    )
    failed_ticket_count = _first_non_negative_integer(
        summary_result.get("failedTicketCount"),
    ) or 0
    ignored_task_count = _first_non_negative_integer(
        candidate_coverage.get("ignoredTaskCount"),
        odata_lookup.get("unsupportedTaskCount"),
    ) or 0
    system_ticket_count = (
        filtered_ticket_count
        if filtered_ticket_count is not None
        else max(
            discovered_ticket_count or 0,
            exported_ticket_count + failed_ticket_count + ignored_task_count,
        )
    )

    selected_task_types: list[str] = []
    seen_task_types: set[str] = set()
    raw_selected_task_types = summary_result.get("selectedTaskTypes")
    if isinstance(raw_selected_task_types, list):
        for value in raw_selected_task_types:
            task_type = _normalize_ticket_owner_cell(value)
            if task_type and task_type not in seen_task_types:
                seen_task_types.add(task_type)
                selected_task_types.append(task_type)

    return {
        "systemTicketCount": system_ticket_count,
        "exportedTicketCount": exported_ticket_count,
        "exportedRowCount": len(rows),
        "notExportedTicketCount": max(0, system_ticket_count - exported_ticket_count),
        "selectedTaskTypes": selected_task_types,
        "implementationStatus": TICKET_OWNER_TASK_TYPE_IMPLEMENTATION_STATUS,
    }


def _append_ticket_owner_summary_worksheet(workbook: Workbook, summary: dict[str, Any]) -> None:
    worksheet = workbook.create_sheet("执行汇总")
    worksheet.sheet_view.showGridLines = False
    worksheet.freeze_panes = "A2"

    title_fill = PatternFill("solid", fgColor="FF1F4E78")
    blue_fill = PatternFill("solid", fgColor="FFD9EAF7")
    green_fill = PatternFill("solid", fgColor="FFE2F0D9")
    amber_fill = PatternFill("solid", fgColor="FFFCE4D6")
    section_fill = PatternFill("solid", fgColor="FFDDEBF7")
    done_fill = PatternFill("solid", fgColor="FFE2F0D9")
    pending_fill = PatternFill("solid", fgColor="FFFFE699")
    white_font = Font(bold=True, color="FFFFFFFF", size=16)
    section_font = Font(bold=True, color="FF1F1F1F")
    count_font = Font(bold=True, color="FF1F1F1F", size=18)
    center = Alignment(horizontal="center", vertical="center")
    left = Alignment(horizontal="left", vertical="center")

    worksheet.merge_cells("A1:F1")
    worksheet["A1"] = "Ticket 导出执行汇总"
    worksheet["A1"].fill = title_fill
    worksheet["A1"].font = white_font
    worksheet["A1"].alignment = left
    worksheet.row_dimensions[1].height = 30

    metric_cards = (
        ("A2:B2", "A3:B3", "系统筛选 Ticket", summary["systemTicketCount"], blue_fill),
        ("C2:D2", "C3:D3", "成功导出", summary["exportedTicketCount"], green_fill),
        ("E2:F2", "E3:F3", "未导出", summary["notExportedTicketCount"], amber_fill),
    )
    for label_range, value_range, label, value, fill in metric_cards:
        worksheet.merge_cells(label_range)
        worksheet.merge_cells(value_range)
        label_cell = worksheet[label_range.split(":")[0]]
        value_cell = worksheet[value_range.split(":")[0]]
        label_cell.value = label
        value_cell.value = value
        for merged_range in (label_range, value_range):
            for row in worksheet[merged_range]:
                for cell in row:
                    cell.fill = fill
                    cell.alignment = center
        label_cell.font = section_font
        value_cell.font = count_font
    worksheet.row_dimensions[2].height = 22
    worksheet.row_dimensions[3].height = 34

    selected_task_types = summary["selectedTaskTypes"] or ["未记录"]
    selected_section_row = 5
    selected_header_row = 6
    selected_start_row = 7
    worksheet.merge_cells(start_row=selected_section_row, start_column=1, end_row=selected_section_row, end_column=6)
    worksheet.cell(selected_section_row, 1, "本次筛选下拉框")
    worksheet.merge_cells(start_row=selected_header_row, start_column=1, end_row=selected_header_row, end_column=5)
    worksheet.cell(selected_header_row, 1, "Task Type")
    worksheet.cell(selected_header_row, 6, "本次状态")
    _style_ticket_owner_summary_row(worksheet, selected_section_row, section_fill, section_font, left)
    _style_ticket_owner_summary_row(worksheet, selected_header_row, section_fill, section_font, center)

    for offset, task_type in enumerate(selected_task_types):
        row_number = selected_start_row + offset
        worksheet.merge_cells(start_row=row_number, start_column=1, end_row=row_number, end_column=5)
        worksheet.cell(row_number, 1, task_type)
        worksheet.cell(row_number, 6, "已勾选" if task_type != "未记录" else "未记录")
        _style_ticket_owner_summary_row(
            worksheet,
            row_number,
            green_fill if task_type != "未记录" else amber_fill,
            None,
            left,
        )

    design_section_row = selected_start_row + len(selected_task_types) + 1
    design_header_row = design_section_row + 1
    design_start_row = design_header_row + 1
    worksheet.merge_cells(start_row=design_section_row, start_column=1, end_row=design_section_row, end_column=6)
    worksheet.cell(design_section_row, 1, "代码设计类型")
    worksheet.merge_cells(start_row=design_header_row, start_column=1, end_row=design_header_row, end_column=5)
    worksheet.cell(design_header_row, 1, "Task Type")
    worksheet.cell(design_header_row, 6, "完成状态")
    _style_ticket_owner_summary_row(worksheet, design_section_row, section_fill, section_font, left)
    _style_ticket_owner_summary_row(worksheet, design_header_row, section_fill, section_font, center)

    for offset, (task_type, status) in enumerate(summary["implementationStatus"]):
        row_number = design_start_row + offset
        worksheet.merge_cells(start_row=row_number, start_column=1, end_row=row_number, end_column=5)
        worksheet.cell(row_number, 1, task_type)
        worksheet.cell(row_number, 6, status)
        _style_ticket_owner_summary_row(
            worksheet,
            row_number,
            done_fill if status == "已做" else pending_fill,
            None,
            left,
        )

    for column_index in range(1, 6):
        worksheet.column_dimensions[get_column_letter(column_index)].width = 14
    worksheet.column_dimensions["F"].width = 16


def _style_ticket_owner_summary_row(
    worksheet: Any,
    row_number: int,
    fill: PatternFill,
    font: Font | None,
    alignment: Alignment,
) -> None:
    worksheet.row_dimensions[row_number].height = 21
    for cell in worksheet[row_number][:6]:
        cell.fill = fill
        cell.alignment = alignment
        if font is not None:
            cell.font = font


def _first_non_negative_integer(*values: Any) -> int | None:
    for value in values:
        if isinstance(value, bool):
            continue
        try:
            number = int(value)
        except (TypeError, ValueError):
            continue
        if number >= 0:
            return number
    return None


def _extract_ticket_owner_rows(result: Any) -> list[Any] | None:
    if not isinstance(result, dict):
        return None
    direct_rows = result.get("rows")
    if isinstance(direct_rows, list):
        return direct_rows
    workflow_result = result.get("workflowResult")
    if isinstance(workflow_result, dict) and isinstance(workflow_result.get("rows"), list):
        return workflow_result["rows"]
    return None


def _normalize_ticket_owner_row(row: Any) -> dict[str, str]:
    if not isinstance(row, dict):
        return {column: "" for column in TICKET_OWNER_COLUMNS}
    return {
        column: _normalize_ticket_owner_cell(row.get(column))
        for column in TICKET_OWNER_COLUMNS
    }


def _sort_ticket_owner_rows(rows: list[Any]) -> list[dict[str, str]]:
    task_type_order = [item[0] for item in TICKET_OWNER_TASK_TYPE_IMPLEMENTATION_STATUS]
    rank_by_type = {
        " ".join(task_type.split()).casefold(): index
        for index, task_type in enumerate(task_type_order)
    }
    ranked_rows: list[tuple[int, int, dict[str, str]]] = []
    for original_index, source_row in enumerate(rows):
        normalized_row = _normalize_ticket_owner_row(source_row)
        task_type_key = " ".join(normalized_row["Task Type"].split()).casefold()
        rank = rank_by_type.get(task_type_key, len(task_type_order))
        if rank < len(task_type_order):
            normalized_row["Task Type"] = task_type_order[rank]
        ranked_rows.append((rank, original_index, normalized_row))
    ranked_rows.sort(key=lambda item: (item[0], item[1]))
    return [item[2] for item in ranked_rows]


def _normalize_ticket_owner_cell(value: Any) -> str:
    if value is None:
        return ""
    return " ".join(str(value).replace("\xa0", " ").split())


def _safe_json_loads(value: Any) -> Any:
    if not value:
        return None
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except json.JSONDecodeError:
        return None


def _format_datetime(value: Any) -> str:
    return format_utc_datetime(value)


def _format_beijing_datetime(value: Any) -> str:
    return format_beijing_datetime(value)


def _duration_seconds(started_at: Any, finished_at: Any) -> int | None:
    if not isinstance(started_at, datetime) or not isinstance(finished_at, datetime):
        return None
    started = started_at.replace(tzinfo=timezone.utc) if started_at.tzinfo is None else started_at.astimezone(timezone.utc)
    finished = finished_at.replace(tzinfo=timezone.utc) if finished_at.tzinfo is None else finished_at.astimezone(timezone.utc)
    seconds = int((finished - started).total_seconds())
    return seconds if seconds >= 0 else None
