from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import secrets
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote
from uuid import UUID

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    Request,
    UploadFile,
)
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from utils.excel_result_history import (
    DEFAULT_RESULT_CONTENT_TYPE,
    EmptyProcessHistoryUploadError,
    ExcelResultHistoryContext,
    ProcessHistoryArchiveConflictError,
    ProcessHistoryUploadTooLargeError,
    expand_process_history_module_ids,
    normalize_process_history_module_id,
    process_history_response_fields,
    store_process_history_failure,
    store_uploaded_process_result_file,
)
from utils.excel_upload_backup import (
    DEFAULT_EXCEL_CONTENT_TYPE,
    ExcelUploadBackupContext,
    store_uploaded_excel_upload_backup,
)
from utils.minio_storage import (
    ObjectStorageNotFoundError,
    ObjectStorageUnavailableError,
    get_object_response,
    sanitize_object_segment,
)
from utils.mysql_store import (
    ProcessHistoryRecordDeletedError,
    count_process_history_records,
    get_process_history_record,
    get_process_history_result_file,
    list_process_history_records,
    mark_process_history_file_availability_if_unchanged,
    upsert_process_history_record,
)
from utils.process_history_outbox import (
    get_process_history_archive_job,
    process_history_archive_readiness,
    retry_process_history_archive_job,
)
from utils.request_identity import (
    DataScope,
    LEGACY_LOCAL_DATA_SCOPE,
    RequestIdentity,
    require_portal_data_scope,
)
from modules.run_observer_bridge.process_history_instrumentation import (
    publish_process_history_completion,
)


router = APIRouter(prefix="/process-history", tags=["Process History"])
logger = logging.getLogger(__name__)
HISTORY_WRITE_TOKEN_ENV = "TOS_PROCESS_HISTORY_WRITE_TOKEN"
HISTORY_WRITER_BINDINGS_ENV = "TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON"
HISTORY_SERVICE_TENANT_ID_ENV = "TOS_PROCESS_HISTORY_SERVICE_TENANT_ID"
HISTORY_SERVICE_USER_ID_ENV = "TOS_PROCESS_HISTORY_SERVICE_USER_ID"
HISTORY_SERVICE_USERNAME_ENV = "TOS_PROCESS_HISTORY_SERVICE_USERNAME"
ARCHIVE_KEY_PATTERN = re.compile(r"^[a-f0-9]{32}$")
REQUEST_ID_PATTERN = re.compile(r"^[a-f0-9]{32}$")
MODULE_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,127}$")
FILE_ROLE_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
WRITER_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
TOKEN_SHA256_PATTERN = re.compile(r"^[a-f0-9]{64}$")
SOURCE_FILE_EXTENSIONS = frozenset({".xls", ".xlsx", ".xlsm", ".pdf"})
RESULT_FILE_EXTENSIONS = SOURCE_FILE_EXTENSIONS


class ProcessSummaryItem(BaseModel):
    label: str = ""
    value: str = ""
    note: str | None = None


class ProcessHistoryPayload(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    moduleId: str = Field(min_length=1, max_length=128)
    moduleName: str = Field(default="", max_length=255)
    status: str = Field(default="success", max_length=32)
    durationMs: int = Field(default=0, ge=0)
    message: str = ""
    inputFiles: list[str] = Field(default_factory=list)
    outputFile: str = ""
    summary: list[ProcessSummaryItem] = Field(default_factory=list)
    createdAt: str | None = None


def _schedule_process_history_observation(
    background_tasks: BackgroundTasks | None,
    row: dict[str, Any],
    scope: DataScope,
) -> None:
    # 直接调用这些函数的离线工具和单元测试没有 FastAPI BackgroundTasks；
    # 监控是 fail-open 能力，此时不另起非托管线程。
    if background_tasks is not None:
        background_tasks.add_task(publish_process_history_completion, row, scope)


@router.get("/archive-auth", status_code=204, response_class=Response)
def authorize_process_history_archive(
    request: Request,
    history_writer_id: str | None = Header(None, alias="X-TOS-History-Writer-Id"),
    history_write_token: str | None = Header(None, alias="X-TOS-History-Write-Token"),
) -> Response:
    """供 Nginx auth_request 在读取大文件请求体前校验归档凭据。"""

    writer_scope = _authorize_history_writer(history_writer_id, history_write_token)
    _resolve_history_write_scope(request, writer_scope=writer_scope)
    return Response(status_code=204)


@router.get("/records")
def read_process_history_records(
    scope: DataScope = Depends(require_portal_data_scope),
    moduleIds: str | None = Query(None),
    status: str | None = Query(None),
    personId: str | None = Query(None),
    createdFrom: str | None = Query(None),
    createdTo: str | None = Query(None),
    downloadableOnly: bool = Query(False),
    limit: int = Query(80, ge=1, le=300),
    page: int = Query(1, ge=1),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope)
    module_id_list = expand_process_history_module_ids(_split_module_ids(moduleIds))
    normalized_status = _normalize_status(status)
    normalized_person_id = _normalize_person_id(personId)
    created_from = _parse_optional_datetime(createdFrom, "createdFrom")
    created_to = _parse_optional_datetime(createdTo, "createdTo")
    if created_from and created_to and created_from > created_to:
        raise HTTPException(status_code=400, detail="createdFrom must not be later than createdTo.")
    query_filters: dict[str, Any] = {"status": normalized_status}
    if normalized_person_id:
        query_filters["person_id"] = normalized_person_id
    if created_from:
        query_filters["created_from"] = created_from
    if created_to:
        query_filters["created_to"] = created_to
    if downloadableOnly is True:
        query_filters["downloadable_only"] = True
    if not scope.is_legacy_all:
        query_filters["scope"] = scope
    offset = (page - 1) * limit
    try:
        total = count_process_history_records(
            module_id_list,
            **query_filters,
        )
        rows = list_process_history_records(
            module_id_list,
            **query_filters,
            limit=limit,
            offset=offset,
        )
    except Exception as exc:
        logger.exception("Failed to read process history records.")
        raise HTTPException(
            status_code=503,
            detail="无法读取处理历史记录：MySQL 数据库暂时不可用，请检查后端数据库连接。",
        ) from exc

    if downloadableOnly is True:
        original_row_count = len(rows)
        rows = [row for row in rows if _row_has_result_file(row)]
        hidden_row_count = original_row_count - len(rows)
        total = max(len(rows), total - hidden_row_count)

    return {
        "ok": True,
        "records": [_record_payload(row) for row in rows],
        "pagination": {
            "page": page,
            "pageSize": limit,
            "total": total,
        },
    }


@router.get("/records/{record_id}")
def read_process_history_record(
    record_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    """按 request ID 精确确认归档结果，不受当前分页位置影响。"""

    normalized_record_id = str(record_id or "").strip()
    if not normalized_record_id or len(normalized_record_id) > 128:
        raise HTTPException(status_code=400, detail="处理记录编号格式无效。")
    scope = _coerce_injected_scope(scope)
    try:
        row = (
            get_process_history_record(normalized_record_id)
            if scope.is_legacy_all
            else get_process_history_record(normalized_record_id, scope)
        )
    except Exception as exc:
        logger.exception("Failed to read one process history record.")
        raise HTTPException(
            status_code=503,
            detail="无法读取处理历史记录：MySQL 数据库暂时不可用，请稍后重试。",
        ) from exc
    if not row:
        raise HTTPException(status_code=404, detail="处理历史记录不存在。")
    return {"ok": True, "record": _record_payload(row)}


@router.post("/records")
def save_process_history_record(
    payload: ProcessHistoryPayload,
    background_tasks: BackgroundTasks = None,  # type: ignore[assignment]
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope)
    try:
        upsert_kwargs = {} if scope.is_legacy_all else {"scope": scope}
        row = upsert_process_history_record({
            "record_id": payload.id,
            "module_id": normalize_process_history_module_id(payload.moduleId),
            "module_name": payload.moduleName,
            "status": _normalize_status(payload.status) or "success",
            "duration_ms": payload.durationMs,
            "message": payload.message,
            "input_files": [str(item) for item in payload.inputFiles],
            "output_file": payload.outputFile,
            "summary": [_summary_item_payload(item) for item in payload.summary],
            "created_at": _parse_created_at(payload.createdAt),
        }, **upsert_kwargs)
    except PermissionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Failed to save process history record.")
        raise HTTPException(
            status_code=503,
            detail="无法保存处理历史记录：MySQL 数据库暂时不可用，请稍后重试。",
        ) from exc

    _schedule_process_history_observation(background_tasks, row, scope)
    return {
        "ok": True,
        "record": _record_payload(row),
    }


@router.post("/result-files")
def save_process_history_result_file(
    background_tasks: BackgroundTasks = None,  # type: ignore[assignment]
    request: Request = None,  # type: ignore[assignment]
    moduleId: str = Form(...),
    requestId: str = Form(...),
    archiveKey: str = Form(""),
    originalFilename: str = Form(""),
    moduleName: str = Form(""),
    status: str = Form("success"),
    durationMs: int = Form(0),
    message: str = Form(""),
    inputFiles: str = Form("[]"),
    outputFile: str = Form(""),
    summary: str = Form("[]"),
    createdAt: str | None = Form(None),
    contentType: str = Form(""),
    tenantId: str = Form(""),
    actorUserId: str = Form(""),
    actorUsername: str = Form(""),
    file: UploadFile = File(...),
    history_writer_id: str | None = Header(None, alias="X-TOS-History-Writer-Id"),
    history_write_token: str | None = Header(None, alias="X-TOS-History-Write-Token"),
) -> dict[str, Any]:
    writer_scope = _authorize_history_writer(history_writer_id, history_write_token)
    data_scope = _resolve_history_write_scope(
        request,
        writer_scope=writer_scope,
        tenant_id_claim=tenantId,
        user_id_claim=actorUserId,
        username_claim=actorUsername,
    )
    module_id = normalize_process_history_module_id(_required_form_value(moduleId, "moduleId"))
    request_id = _required_form_value(requestId, "requestId")
    raw_filename = str(originalFilename or file.filename or "result.xlsx").strip()
    if not raw_filename or "/" in raw_filename or "\\" in raw_filename:
        raise HTTPException(status_code=400, detail="originalFilename 格式无效")
    safe_filename = sanitize_object_segment(raw_filename)
    if not any(safe_filename.lower().endswith(extension) for extension in RESULT_FILE_EXTENSIONS):
        raise HTTPException(status_code=400, detail="仅支持 Excel 或 PDF 结果文件")
    normalized_status = _normalize_status(status) or "success"
    content_type = str(contentType or file.content_type or DEFAULT_RESULT_CONTENT_TYPE).strip()
    archive_key = _optional_archive_key(archiveKey)
    history_record = {
        "record_id": request_id,
        "module_id": module_id,
        "module_name": str(moduleName or "").strip(),
        "status": normalized_status,
        "duration_ms": max(0, int(durationMs or 0)),
        "message": str(message or ""),
        "input_files": _parse_json_list_field(inputFiles, "inputFiles"),
        "output_file": sanitize_object_segment(outputFile or safe_filename),
        "summary": _parse_json_list_field(summary, "summary"),
        "created_at": _parse_created_at(createdAt),
        "source_system": "backend.result-history",
    }

    try:
        archive_payload = store_uploaded_process_result_file(
            file=file,
            context=ExcelResultHistoryContext(
                module_id=module_id,
                request_id=request_id,
                original_filename=safe_filename,
                content_type=content_type,
                archive_key=archive_key,
            ),
            history_record=history_record,
            data_scope=data_scope,
            allow_existing_tenant_actor=True,
        )
    except ProcessHistoryUploadTooLargeError as exc:
        raise HTTPException(
            status_code=413,
            detail=f"处理结果文件不能超过 {exc.max_bytes // (1024 * 1024)} MiB。",
        ) from exc
    except EmptyProcessHistoryUploadError as exc:
        raise HTTPException(status_code=400, detail="处理结果文件不能为空。") from exc
    except ProcessHistoryRecordDeletedError as exc:
        raise HTTPException(status_code=409, detail="执行记录已删除，不能重新归档。") from exc
    except ProcessHistoryArchiveConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception(
            "Failed to save process history result file: module_id=%s request_id=%s filename=%s",
            module_id,
            request_id,
            safe_filename,
        )
        raise HTTPException(
            status_code=503,
            detail="处理结果历史文件暂时无法保存，请稍后重试或联系管理员检查服务器 MinIO 存储连接。",
        ) from exc

    # store_uploaded_process_result_file 已在返回前提交历史与文件事务；复用本次
    # 可信输入构造观测事件，避免为了监控再执行一次数据库查询。
    _schedule_process_history_observation(
        background_tasks,
        {
            **history_record,
            "result_file_id": archive_payload.get("file_id")
            or archive_payload.get("result_file_id"),
        },
        data_scope,
    )
    return {
        "ok": True,
        **process_history_response_fields(request_id, archive_payload),
    }


@router.post("/failures")
def save_process_history_failure(
    background_tasks: BackgroundTasks = None,  # type: ignore[assignment]
    request: Request = None,  # type: ignore[assignment]
    moduleId: str = Form(...),
    requestId: str = Form(...),
    message: str = Form(""),
    durationMs: int = Form(0),
    history_writer_id: str | None = Header(None, alias="X-TOS-History-Writer-Id"),
    history_write_token: str | None = Header(None, alias="X-TOS-History-Write-Token"),
) -> dict[str, Any]:
    """接收没有结果文件的失败记录，写入范围仅由可信 writer binding 决定。"""

    writer_scope = _authorize_history_writer(history_writer_id, history_write_token)
    data_scope = _resolve_history_write_scope(request, writer_scope=writer_scope)
    module_id = normalize_process_history_module_id(_required_form_value(moduleId, "moduleId"))
    request_id = _required_form_value(requestId, "requestId")
    public_message = str(message or "").strip()[:2000]
    try:
        row = store_process_history_failure(
            module_id=module_id,
            request_id=request_id,
            message=public_message,
            duration_ms=max(0, int(durationMs or 0)),
            data_scope=data_scope,
            allow_existing_tenant_actor=True,
        )
    except ProcessHistoryRecordDeletedError as exc:
        raise HTTPException(status_code=409, detail="执行记录已删除，不能重新归档。") from exc
    except PermissionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception(
            "Failed to save process history failure: module_id=%s request_id=%s",
            module_id,
            request_id,
        )
        raise HTTPException(
            status_code=503,
            detail="处理失败记录暂时无法保存，请稍后重试。",
        ) from exc
    _schedule_process_history_observation(background_tasks, row, data_scope)
    return {
        "ok": True,
        "record": _record_payload(row),
    }


@router.post("/source-files")
def save_excel_source_file(
    request: Request = None,  # type: ignore[assignment]
    moduleId: str = Form(...),
    requestId: str = Form(...),
    archiveKey: str = Form(...),
    fileRole: str = Form(...),
    originalFilename: str = Form(""),
    contentType: str = Form(""),
    tenantId: str = Form(""),
    actorUserId: str = Form(""),
    actorUsername: str = Form(""),
    file: UploadFile = File(...),
    history_writer_id: str | None = Header(None, alias="X-TOS-History-Writer-Id"),
    history_write_token: str | None = Header(None, alias="X-TOS-History-Write-Token"),
) -> dict[str, Any]:
    writer_scope = _authorize_history_writer(history_writer_id, history_write_token)
    data_scope = _resolve_history_write_scope(
        request,
        writer_scope=writer_scope,
        tenant_id_claim=tenantId,
        user_id_claim=actorUserId,
        username_claim=actorUsername,
    )
    module_id = _validated_pattern_value(moduleId, MODULE_ID_PATTERN, "moduleId")
    request_id = _validated_pattern_value(requestId, REQUEST_ID_PATTERN, "requestId")
    archive_key = _validated_pattern_value(archiveKey, ARCHIVE_KEY_PATTERN, "archiveKey")
    file_role = _validated_pattern_value(fileRole, FILE_ROLE_PATTERN, "fileRole")
    raw_filename = str(originalFilename or file.filename or "source.xlsx").strip()
    if not raw_filename or "/" in raw_filename or "\\" in raw_filename:
        raise HTTPException(status_code=400, detail="originalFilename 格式无效")
    safe_filename = sanitize_object_segment(raw_filename)
    if not any(safe_filename.lower().endswith(extension) for extension in SOURCE_FILE_EXTENSIONS):
        raise HTTPException(status_code=400, detail="仅支持 Excel 或 PDF 文件")
    content_type = str(contentType or file.content_type or DEFAULT_EXCEL_CONTENT_TYPE).strip()

    try:
        if not data_scope.is_legacy_all:
            upsert_process_history_record(
                {
                    "record_id": request_id,
                    "module_id": module_id,
                    "module_name": module_id,
                    "status": "running",
                    "created_at": datetime.now(timezone.utc).replace(tzinfo=None),
                    "source_system": "backend.source-history",
                },
                preserve_existing_details=True,
                scope=data_scope,
            )
        file_record = store_uploaded_excel_upload_backup(
            file=file,
            context=ExcelUploadBackupContext(
                module_id=module_id,
                request_id=request_id,
                file_role=file_role,
                original_filename=safe_filename,
                content_type=content_type,
                archive_key=archive_key,
            ),
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception(
            "Failed to save process source backup: module_id=%s request_id=%s file_role=%s",
            module_id,
            request_id,
            file_role,
        )
        raise HTTPException(
            status_code=503,
            detail="处理源文件暂时无法归档，请稍后重试",
        ) from exc

    return {
        "ok": True,
        "file_id": int(file_record.get("id") or file_record.get("file_id") or 0),
        "request_id": request_id,
        "file_role": file_role,
        "original_filename": safe_filename,
    }


@router.get("/archive-jobs/{request_id}")
def read_process_history_archive_job(
    request_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope)
    try:
        status = get_process_history_archive_job(request_id, scope)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="归档任务编号格式无效。") from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="归档任务不存在。") from exc
    return {"ok": True, **status}


@router.post("/archive-jobs/{request_id}/retry")
def retry_process_history_archive(
    request_id: str,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    scope = _coerce_injected_scope(scope)
    try:
        status = retry_process_history_archive_job(request_id, scope)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="归档任务编号格式无效。") from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="归档任务不存在。") from exc
    return {"ok": True, **status}


@router.get("/archive-readiness")
def read_process_history_archive_readiness(
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    _coerce_injected_scope(scope)
    return {"ok": True, **process_history_archive_readiness()}


@router.get("/files/{file_id}/download")
def download_process_history_result_file(
    file_id: int,
    scope: DataScope = Depends(require_portal_data_scope),
):
    scope = _coerce_injected_scope(scope)
    try:
        row = (
            get_process_history_result_file(file_id)
            if scope.is_legacy_all
            else get_process_history_result_file(file_id, scope)
        )
    except Exception as exc:
        logger.exception(
            "Failed to query process history result file: file_id=%s",
            file_id,
        )
        raise HTTPException(
            status_code=503,
            detail="处理结果文件暂时无法查询，请稍后重试。",
        ) from exc
    if not row:
        raise HTTPException(status_code=404, detail="处理结果文件不存在或已被清理。")
    if row.get("availability_status") in {"missing", "superseded"}:
        raise HTTPException(status_code=404, detail="处理结果文件不存在或已被清理。")

    try:
        response = get_object_response(row["bucket"], row["object_key"])
    except ObjectStorageNotFoundError as exc:
        try:
            mark_process_history_file_availability_if_unchanged(
                file_id,
                "missing",
                "object_not_found",
                expected_status=str(row.get("availability_status") or "unknown"),
                expected_checked_at=row.get("availability_checked_at"),
                scope=scope,
            )
        except Exception:
            logger.warning(
                "Failed to mark missing process history result file: file_id=%s",
                file_id,
                exc_info=True,
            )
        raise HTTPException(status_code=404, detail="处理结果文件不存在或已被清理。") from exc
    except ObjectStorageUnavailableError as exc:
        logger.exception(
            "Failed to download process history result file: file_id=%s bucket=%s object_key=%s",
            file_id,
            row.get("bucket"),
            row.get("object_key"),
        )
        raise HTTPException(
            status_code=503,
            detail="处理结果文件暂时无法下载，请稍后重试或联系管理员检查 MinIO 存储连接。",
        ) from exc
    except Exception as exc:
        logger.exception("Unexpected process history download failure: file_id=%s", file_id)
        raise HTTPException(
            status_code=503,
            detail="处理结果文件暂时无法下载，请稍后重试。",
        ) from exc

    if row.get("availability_status") != "available":
        try:
            mark_process_history_file_availability_if_unchanged(
                file_id,
                "available",
                expected_status=str(row.get("availability_status") or "unknown"),
                expected_checked_at=row.get("availability_checked_at"),
                scope=scope,
            )
        except Exception:
            logger.warning(
                "Failed to confirm process history result availability: file_id=%s",
                file_id,
                exc_info=True,
            )

    filename = row.get("original_filename") or f"process-result-{file_id}.xlsx"
    headers = {
        "Content-Disposition": _attachment_content_disposition(filename),
        "Cache-Control": "no-store",
    }
    return StreamingResponse(
        response.stream(32 * 1024),
        media_type=row.get("content_type") or "application/octet-stream",
        headers=headers,
        background=BackgroundTask(response.close),
    )


def _split_module_ids(raw_value: str | None) -> list[str]:
    if not isinstance(raw_value, str):
        return []
    return [
        item.strip()
        for item in str(raw_value or "").split(",")
        if item.strip()
    ]


def _authorize_history_writer(
    writer_id: object,
    token: object,
) -> DataScope | None:
    normalized_writer_id = writer_id.strip().lower() if isinstance(writer_id, str) else ""
    normalized_token = token if isinstance(token, str) else ""
    if normalized_writer_id:
        if not WRITER_ID_PATTERN.fullmatch(normalized_writer_id):
            raise HTTPException(status_code=401, detail="处理结果历史归档无权限。")
        writer_bindings = _history_writer_bindings()
        binding = writer_bindings.get(normalized_writer_id)
        if binding is None or not normalized_token:
            raise HTTPException(status_code=401, detail="处理结果历史归档无权限。")
        expected_token_sha256, writer_scope = binding
        supplied_token_sha256 = hashlib.sha256(normalized_token.encode("utf-8")).hexdigest()
        if not secrets.compare_digest(supplied_token_sha256, expected_token_sha256):
            raise HTTPException(status_code=401, detail="处理结果历史归档无权限。")
        return writer_scope

    _verify_history_write_token(normalized_token)
    return None


def _verify_history_write_token(token: object) -> None:
    expected_token = os.environ.get(HISTORY_WRITE_TOKEN_ENV, "").strip()
    if not expected_token:
        raise HTTPException(
            status_code=503,
            detail="处理结果历史归档接口未配置写入 token，请联系管理员配置服务器后端。",
        )
    if not isinstance(token, str) or not token or not secrets.compare_digest(token, expected_token):
        raise HTTPException(status_code=401, detail="处理结果历史归档无权限。")


def _history_writer_bindings() -> dict[str, tuple[str, DataScope]]:
    raw_bindings = os.environ.get(HISTORY_WRITER_BINDINGS_ENV, "").strip()
    if not raw_bindings:
        return {}
    try:
        payload = json.loads(raw_bindings)
    except json.JSONDecodeError as exc:
        raise _writer_bindings_configuration_error() from exc
    if not isinstance(payload, list) or len(payload) > 100:
        raise _writer_bindings_configuration_error()

    bindings: dict[str, tuple[str, DataScope]] = {}
    for item in payload:
        if not isinstance(item, dict):
            raise _writer_bindings_configuration_error()
        writer_id = str(item.get("id") or "").strip().lower()
        token_sha256 = str(item.get("tokenSha256") or "").strip().lower()
        tenant_id = _canonical_service_uuid(item.get("tenantId"))
        user_id = _canonical_service_uuid(item.get("actorUserId"))
        username = str(item.get("actorUsername") or "").strip()
        if (
            not WRITER_ID_PATTERN.fullmatch(writer_id)
            or not TOKEN_SHA256_PATTERN.fullmatch(token_sha256)
            or not tenant_id
            or not user_id
            or not username
            or len(username) > 64
            or writer_id in bindings
        ):
            raise _writer_bindings_configuration_error()
        bindings[writer_id] = (
            token_sha256,
            DataScope(
                tenant_id=tenant_id,
                user_id=user_id,
                username=username,
                permissions=("tos.portal.use",),
                visibility="tenant",
            ),
        )
    return bindings


def _writer_bindings_configuration_error() -> HTTPException:
    return HTTPException(
        status_code=503,
        detail="处理历史归档发送方绑定配置无效，请联系管理员。",
    )


def _resolve_history_write_scope(
    request: Request | None,
    *,
    writer_scope: DataScope | None = None,
    tenant_id_claim: object = "",
    user_id_claim: object = "",
    username_claim: object = "",
) -> DataScope:
    """只使用可信登录身份或部署时绑定的发送方身份决定写入范围。"""

    claimed_scope = _claimed_history_write_scope(
        tenant_id_claim=tenant_id_claim,
        user_id_claim=user_id_claim,
        username_claim=username_claim,
    )
    identity = getattr(request.state, "tos_identity", None) if request is not None else None
    if isinstance(identity, RequestIdentity):
        if identity.is_trusted:
            request_scope = require_portal_data_scope(request)
            if writer_scope and not _history_scopes_match(writer_scope, request_scope):
                raise HTTPException(
                    status_code=403,
                    detail="处理历史归档发送方与当前登录账号不一致。",
                )
            if claimed_scope and not _history_scopes_match(claimed_scope, request_scope):
                raise HTTPException(
                    status_code=403,
                    detail="处理历史归档身份与当前登录账号不一致。",
                )
            return request_scope

    if writer_scope:
        if claimed_scope and not _history_scopes_match(claimed_scope, writer_scope):
            raise HTTPException(
                status_code=403,
                detail="处理历史归档身份超出发送方绑定范围。",
            )
        return writer_scope

    service_scope = _service_history_write_scope()
    if claimed_scope and not _history_scopes_match(claimed_scope, service_scope):
        raise HTTPException(
            status_code=403,
            detail="处理历史归档身份与服务器服务身份不一致。",
        )
    return service_scope


def _service_history_write_scope() -> DataScope:
    identity_mode = os.environ.get("TOS_FASTAPI_IDENTITY_MODE", "local").strip().lower()
    if identity_mode == "local":
        return LEGACY_LOCAL_DATA_SCOPE

    tenant_id = _canonical_service_uuid(os.environ.get(HISTORY_SERVICE_TENANT_ID_ENV))
    user_id = _canonical_service_uuid(os.environ.get(HISTORY_SERVICE_USER_ID_ENV))
    username = str(os.environ.get(HISTORY_SERVICE_USERNAME_ENV) or "").strip()
    if not tenant_id or not user_id or not username or len(username) > 64:
        raise HTTPException(
            status_code=503,
            detail="处理历史服务身份未配置，请联系管理员。",
        )
    return DataScope(
        tenant_id=tenant_id,
        user_id=user_id,
        username=username,
        permissions=("tos.portal.use",),
        visibility="tenant",
    )


def _history_scopes_match(first: DataScope, second: DataScope) -> bool:
    return (
        first.tenant_id == second.tenant_id
        and first.user_id == second.user_id
        and first.username == second.username
    )


def _claimed_history_write_scope(
    *,
    tenant_id_claim: object,
    user_id_claim: object,
    username_claim: object,
) -> DataScope | None:
    tenant_value = tenant_id_claim.strip() if isinstance(tenant_id_claim, str) else ""
    user_value = user_id_claim.strip() if isinstance(user_id_claim, str) else ""
    username = username_claim.strip() if isinstance(username_claim, str) else ""
    if not tenant_value and not user_value and not username:
        return None

    tenant_id = _canonical_service_uuid(tenant_value)
    user_id = _canonical_service_uuid(user_value)
    if not tenant_id or not user_id or not username or len(username) > 64:
        raise HTTPException(status_code=400, detail="处理历史归档身份格式无效。")
    return DataScope(
        tenant_id=tenant_id,
        user_id=user_id,
        username=username,
        permissions=("tos.portal.use",),
        visibility="tenant",
    )


def _canonical_service_uuid(raw_value: object) -> str | None:
    candidate = str(raw_value or "").strip().lower()
    if not candidate:
        return None
    try:
        canonical = str(UUID(candidate))
    except ValueError:
        return None
    return canonical if candidate == canonical else None


def _coerce_injected_scope(scope: object) -> DataScope:
    """兼容直接单元调用；HTTP 请求始终由 FastAPI 注入真实 DataScope。"""

    return scope if isinstance(scope, DataScope) else LEGACY_LOCAL_DATA_SCOPE


def _required_form_value(value: str, field_name: str) -> str:
    normalized_value = str(value or "").strip()
    if not normalized_value:
        raise HTTPException(status_code=400, detail=f"{field_name} 不能为空。")
    if len(normalized_value) > 128:
        raise HTTPException(status_code=400, detail=f"{field_name} 超过长度限制。")
    return normalized_value


def _validated_pattern_value(value: str, pattern: re.Pattern[str], field_name: str) -> str:
    normalized_value = str(value or "").strip()
    if not pattern.fullmatch(normalized_value):
        raise HTTPException(status_code=400, detail=f"{field_name} 格式无效")
    return normalized_value


def _optional_archive_key(value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        return ""
    return _validated_pattern_value(value, ARCHIVE_KEY_PATTERN, "archiveKey")


def _parse_json_list_field(raw_value: str, field_name: str) -> list[Any]:
    text = str(raw_value or "").strip()
    if not text:
        return []
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail=f"{field_name} 不是有效的 JSON 数组。") from exc
    if not isinstance(payload, list):
        raise HTTPException(status_code=400, detail=f"{field_name} 必须是 JSON 数组。")
    return payload


def _summary_item_payload(item: ProcessSummaryItem) -> dict[str, Any]:
    if hasattr(item, "model_dump"):
        return item.model_dump(exclude_none=True)
    return item.dict(exclude_none=True)


def _normalize_status(value: str | None) -> str | None:
    if not isinstance(value, str):
        return None
    status = str(value or "").strip().lower()
    if not status:
        return None
    if status in {"success", "error"}:
        return status
    raise HTTPException(status_code=400, detail="处理历史状态只支持 success 或 error。")


def _normalize_person_id(value: str | None) -> str | None:
    if not isinstance(value, str):
        return None
    person_id = str(value or "").strip()
    if not person_id:
        return None
    if len(person_id) > 64:
        raise HTTPException(status_code=400, detail="personId is too long.")
    return person_id


def _parse_optional_datetime(value: str | None, field_name: str) -> datetime | None:
    if not isinstance(value, str):
        return None
    raw_value = str(value or "").strip()
    if not raw_value:
        return None
    try:
        normalized_value = raw_value[:-1] + "+00:00" if raw_value.endswith("Z") else raw_value
        parsed = datetime.fromisoformat(normalized_value)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"{field_name} is not a valid ISO datetime.") from exc

    if parsed.tzinfo is not None:
        return parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def _parse_created_at(value: str | None) -> datetime:
    raw_value = str(value or "").strip()
    if not raw_value:
        return datetime.now(timezone.utc).replace(tzinfo=None)

    try:
        normalized_value = raw_value[:-1] + "+00:00" if raw_value.endswith("Z") else raw_value
        parsed = datetime.fromisoformat(normalized_value)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="createdAt 不是有效的 ISO 时间。") from exc

    if parsed.tzinfo is not None:
        return parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def _record_payload(row: dict[str, Any]) -> dict[str, Any]:
    result_file = _result_file_payload(row)
    payload = {
        "id": row["record_id"],
        "moduleId": row["module_id"],
        "moduleName": row.get("module_name", ""),
        "status": row.get("status", "success"),
        "durationMs": int(row.get("duration_ms") or 0),
        "message": row.get("message", ""),
        "inputFiles": _safe_json_list(row.get("input_files_json")),
        "outputFile": row.get("output_file", ""),
        "summary": _safe_json_list(row.get("summary_json")),
        "createdAt": _format_datetime(row.get("created_at")),
    }
    if row.get("person_id"):
        payload["personId"] = row["person_id"]
    if result_file:
        payload["resultFile"] = result_file
        payload["resultDownloadPath"] = result_file["downloadPath"]
    return payload


def _row_has_result_file(row: dict[str, Any]) -> bool:
    return int(row.get("result_file_id") or 0) > 0


def _result_file_payload(row: dict[str, Any]) -> dict[str, Any] | None:
    file_id = int(row.get("result_file_id") or 0)
    if file_id <= 0:
        return None
    return {
        "id": file_id,
        "filename": row.get("result_file_name", ""),
        "contentType": row.get("result_file_content_type", ""),
        "fileSize": int(row.get("result_file_size") or 0),
        "sha256": row.get("result_file_sha256", ""),
        "downloadPath": f"/api/process-history/files/{file_id}/download",
    }


def _safe_json_list(value: Any) -> list[Any]:
    if isinstance(value, list):
        return value
    if not value:
        return []
    try:
        parsed = json.loads(str(value))
    except json.JSONDecodeError:
        return []
    return parsed if isinstance(parsed, list) else []


def _format_datetime(value: Any) -> str:
    if isinstance(value, datetime):
        utc_value = value.replace(tzinfo=timezone.utc)
        return utc_value.isoformat().replace("+00:00", "Z")
    return str(value or "")


def _attachment_content_disposition(filename: str) -> str:
    ascii_filename = filename.encode("ascii", errors="ignore").decode("ascii").strip()
    fallback_filename = ascii_filename or "process-result.xlsx"
    quoted_filename = quote(filename, safe="")
    return f'attachment; filename="{fallback_filename}"; filename*=UTF-8\'\'{quoted_filename}'
