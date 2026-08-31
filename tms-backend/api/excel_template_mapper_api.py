# -*- coding: utf-8 -*-
"""Generic Excel template mapper API router."""

from __future__ import annotations

import json
import logging
import os
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from time import perf_counter
from typing import Any, NoReturn, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from api.excel_template_mapper_schemas import (
    ExcelSmartArchiveStatusResponse,
    ExcelSmartDetectionResponse,
    ExcelSmartDispatchRequest,
    ExcelSmartDispatchResponse,
)

from modules.excel_template_mapper_module import (
    ExcelTemplateFieldMapping,
    ExcelTemplateMapperConfig,
    ExcelTemplateMapperModule,
)
from modules.excel_smart_dispatch import (
    BusinessProcessingError,
    DetectionBusyError,
    DetectionExpiredError,
    DetectionNotFoundError,
    DetectionUpload,
    ExcelSmartDispatchService,
    PublicBusinessProcessingError,
)
from modules.excel_smart_dispatch.archive_outbox import (
    DEFAULT_MAX_BYTES,
    ArchiveDestination,
    ExcelSmartArchiveOutbox,
    ExcelSmartArchiveWorker,
)
from modules.excel_smart_dispatch.archive_uploader import ExcelSmartArchiveUploader
from utils.excel_legacy_conversion import ALLOWED_EXCEL_EXTENSIONS
from utils.excel_result_history import (
    archive_process_output_history,
    build_process_history_success_record,
    record_process_history_failure,
)
from utils.request_identity import DataScope, require_portal_data_scope
from utils.excel_upload_backup import (
    ExcelUploadBackupContext,
    store_excel_upload_backup,
)
from utils.file_utils import (
    copy_output_to_directory,
    copy_upload_to_path,
    excel_upload_backup_enabled,
    resolve_download_path,
    sanitize_output_logs,
    sanitize_output_reference,
    validate_upload_filename,
)
from utils.minio_storage import get_object_response
from utils.mysql_store import get_excel_template
from utils.process_artifact_mirror import (
    enqueue_process_result_mirror,
    enqueue_process_source_mirror,
)
from utils.public_error_utils import sanitize_public_text


excel_template_mapper_module = ExcelTemplateMapperModule()
logger = logging.getLogger(__name__)

MODULE_ID = "excel-template-mapper-test"
PROCESSING_ERROR_MESSAGE = "处理失败，请查看诊断日志或稍后重试"
TEMPLATE_EXTENSIONS = {".xlsx", ".xlsm"}
WORKBOOK_ROLES = {"source", "template"}

BACKEND_DATA_DIR = Path(
    os.environ.get("TMS_BACKEND_DATA_DIR", os.path.join(os.path.dirname(__file__), ".."))
).resolve()
UPLOAD_DIR = str(BACKEND_DATA_DIR / "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)


def _positive_int_environment(name: str, default: int) -> int:
    try:
        return max(0, int(os.environ.get(name, str(default))))
    except ValueError:
        logger.warning("Invalid integer environment value: %s", name)
        return default


def _archive_destination_from_environment() -> ArchiveDestination:
    mode = os.environ.get("TOS_EXCEL_SMART_ARCHIVE_MODE", "remote").strip().lower()
    if mode not in {"local", "remote"}:
        logger.warning("Invalid TOS_EXCEL_SMART_ARCHIVE_MODE; using remote mode")
        mode = "remote"
    return ArchiveDestination(
        mode=mode,
        base_url=os.environ.get("TOS_EXCEL_SMART_ARCHIVE_BASE_URL", "").strip(),
        token=os.environ.get("TOS_EXCEL_SMART_ARCHIVE_TOKEN", "").strip(),
        writer_id=os.environ.get("TOS_EXCEL_SMART_ARCHIVE_WRITER_ID", "").strip(),
    )


excel_smart_archive_outbox = ExcelSmartArchiveOutbox(
    BACKEND_DATA_DIR / "excel-smart-archive-outbox",
    max_bytes=_positive_int_environment(
        "TOS_EXCEL_SMART_OUTBOX_MAX_BYTES",
        DEFAULT_MAX_BYTES,
    ),
)
excel_smart_archive_destination = _archive_destination_from_environment()
excel_smart_archive_worker = ExcelSmartArchiveWorker(
    outbox=excel_smart_archive_outbox,
    destination=excel_smart_archive_destination,
    uploader=ExcelSmartArchiveUploader(excel_smart_archive_destination),
)


@asynccontextmanager
async def _excel_mapper_lifespan(_app: Any):
    excel_smart_archive_worker.start()
    try:
        yield
    finally:
        excel_smart_archive_worker.stop()


router = APIRouter(
    prefix="/excel-template-mapper",
    tags=["通用 Excel 处理"],
    lifespan=_excel_mapper_lifespan,
)


def _smart_upload_backup(
    module_id: str,
    request_id: str,
    file_role: str,
    file_path: Path,
    original_filename: str,
) -> str | None:
    local_spool_failed = False
    if excel_upload_backup_enabled():
        try:
            excel_smart_archive_outbox.enqueue_source(
                module_id=module_id,
                request_id=request_id,
                file_role=file_role,
                file_path=file_path,
                original_filename=original_filename,
            )
        except Exception:
            local_spool_failed = True
            logger.warning(
                "Excel smart source spool failed: module_id=%s request_id=%s file_role=%s",
                module_id,
                request_id,
                file_role,
                exc_info=True,
            )
    enqueue_process_source_mirror(
        module_id=module_id,
        request_id=request_id,
        file_role=file_role,
        file_path=file_path,
        original_filename=original_filename,
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    if local_spool_failed:
        return "部分源文件未进入历史归档队列，当前业务处理仍可继续"
    return None


def _smart_result_archive(
    module_id: str,
    request_id: str,
    file_path: Path,
    original_filename: str,
) -> str | None:
    enqueue_process_result_mirror(
        module_id=module_id,
        request_id=request_id,
        file_path=file_path,
        original_filename=original_filename,
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    try:
        excel_smart_archive_outbox.enqueue_result(
            module_id=module_id,
            request_id=request_id,
            file_path=file_path,
            original_filename=original_filename,
        )
    except Exception:
        logger.warning(
            "Excel smart result spool failed: module_id=%s request_id=%s",
            module_id,
            request_id,
            exc_info=True,
        )
        return "历史结果未进入后台归档队列，当前结果仍可通过本次下载入口获取"
    return None


excel_smart_dispatch_service = ExcelSmartDispatchService(
    session_root=Path(UPLOAD_DIR) / "excel_smart_dispatch_sessions",
    output_dir=Path(UPLOAD_DIR),
    input_backup_handler=_smart_upload_backup,
    result_archive_handler=_smart_result_archive,
)


def _validate_excel_filename(filename: Optional[str], label: str) -> str:
    try:
        return validate_upload_filename(filename, ALLOWED_EXCEL_EXTENSIONS, label)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _validate_workbook_role(workbook_role: str) -> str:
    normalized = str(workbook_role or "source").strip().lower()
    if normalized not in WORKBOOK_ROLES:
        raise HTTPException(status_code=400, detail="Excel 文件角色无效")
    return normalized


def _validate_template_filename(filename: Optional[str]) -> str:
    try:
        return validate_upload_filename(filename, TEMPLATE_EXTENSIONS, "模板文件")
    except ValueError as exc:
        if Path(str(filename or "")).suffix.lower() == ".xls":
            raise HTTPException(
                status_code=400,
                detail="模板文件仅支持 .xlsx / .xlsm，请先另存为 .xlsx",
            ) from exc
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _validate_exclusive_template_source(
    template_file: UploadFile | None,
    template_id: int | None,
) -> None:
    has_file = template_file is not None
    has_id = template_id is not None and template_id > 0
    if has_file and has_id:
        raise HTTPException(status_code=400, detail="模板文件和模板中心记录不能同时使用")
    if not has_file and not has_id:
        raise HTTPException(status_code=400, detail="请上传模板文件或选择模板")


def _download_path(filename: str) -> str:
    try:
        return resolve_download_path(UPLOAD_DIR, filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _template_download_media_type(filename: str) -> str:
    if Path(filename).suffix.lower() == ".xlsm":
        return "application/vnd.ms-excel.sheet.macroEnabled.12"
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _copy_output_to_upload_dir(output_path: str) -> str:
    try:
        return copy_output_to_directory(output_path, UPLOAD_DIR)
    except ValueError as exc:
        raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc


def _raise_processing_error(exc: Exception) -> NoReturn:
    logger.exception("Excel template mapper processing failed")
    raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc


def _record_process_failure(
    *,
    request_id: str,
    started_at: float,
    message: object,
    scope: DataScope,
) -> None:
    try:
        record_process_history_failure(
            module_id=MODULE_ID,
            request_id=request_id,
            message=str(message),
            duration_ms=max(0, int((perf_counter() - started_at) * 1000)),
            data_scope=scope,
        )
    except Exception:
        logger.warning(
            "Process history failure recording failed: module_id=%s request_id=%s",
            MODULE_ID,
            request_id,
            exc_info=True,
        )


@router.post("/detect", response_model=ExcelSmartDetectionResponse)
async def detect_excel_business(
    files: list[UploadFile] = File(...),
    preferred_module_id: str = Form(""),
):
    try:
        uploads = [
            DetectionUpload(filename=file.filename or "", file=file.file)
            for file in files
        ]
        return await run_in_threadpool(
            excel_smart_dispatch_service.detect_uploads,
            uploads,
            preferred_module_id=preferred_module_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Excel smart detection failed")
        raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc
    finally:
        for file in files:
            await file.close()


@router.post("/dispatch", response_model=ExcelSmartDispatchResponse)
async def dispatch_excel_business(request: ExcelSmartDispatchRequest):
    try:
        result = await run_in_threadpool(
            excel_smart_dispatch_service.dispatch,
            detection_id=request.detection_id,
            module_id=request.module_id,
            role_assignments=[
                assignment.model_dump()
                for assignment in request.role_assignments
            ],
            parameters=request.parameters,
        )
        output_path = str(result.pop("output_path"))
        output_filename = str(result["output_file"])
        result["message"] = sanitize_output_reference(
            str(result["message"]),
            output_path,
            output_filename,
        )
        result["logs"] = sanitize_output_logs(
            result.get("logs") or [],
            output_path,
            output_filename,
        )
        result["history_id"] = str(result["request_id"])
        if result.get("archive_job_id"):
            excel_smart_archive_worker.start()
        return result
    except DetectionExpiredError as exc:
        raise HTTPException(status_code=410, detail=str(exc)) from exc
    except DetectionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except DetectionBusyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except PublicBusinessProcessingError as exc:
        public_message = sanitize_public_text(
            exc.public_message,
            fallback=PROCESSING_ERROR_MESSAGE,
        )
        logger.info(
            "Excel smart business input rejected: module_id=%s detection_id=%s",
            request.module_id,
            request.detection_id,
        )
        raise HTTPException(status_code=422, detail=public_message) from exc
    except BusinessProcessingError as exc:
        logger.error(
            "Excel smart business processing failed: module_id=%s detection_id=%s",
            request.module_id,
            request.detection_id,
        )
        raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Excel smart dispatch failed")
        raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc


@router.get(
    "/archive-jobs/{request_id}",
    response_model=ExcelSmartArchiveStatusResponse,
)
async def get_excel_smart_archive_status(request_id: str):
    try:
        return await run_in_threadpool(
            excel_smart_archive_outbox.get_request_status,
            request_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post(
    "/archive-jobs/{request_id}/retry",
    response_model=ExcelSmartArchiveStatusResponse,
)
async def retry_excel_smart_archive(request_id: str):
    try:
        status = await run_in_threadpool(
            excel_smart_archive_outbox.retry_request,
            request_id,
        )
        excel_smart_archive_worker.start()
        return status
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/detections/{detection_id}", status_code=204)
async def delete_excel_business_detection(detection_id: str) -> None:
    try:
        await run_in_threadpool(
            excel_smart_dispatch_service.delete_detection,
            detection_id,
        )
    except DetectionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except DetectionExpiredError as exc:
        raise HTTPException(status_code=410, detail=str(exc)) from exc
    except DetectionBusyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


def _backup_context(
    upload: UploadFile,
    safe_name: str,
    *,
    request_id: str,
    file_role: str,
) -> ExcelUploadBackupContext:
    return ExcelUploadBackupContext(
        module_id=MODULE_ID,
        request_id=request_id,
        file_role=file_role,
        original_filename=safe_name,
        content_type=getattr(upload, "content_type", "") or "",
    )


@router.post("/inspect")
async def inspect_excel_template_mapper_workbook(
    excel_file: UploadFile | None = File(None),
    template_id: Optional[int] = Form(None),
    sheet_name: Optional[str] = Form(None),
    header_row: int = Form(1),
    workbook_role: str = Form("source"),
):
    request_id = uuid4().hex
    work_dir = os.path.join(UPLOAD_DIR, f"excel_template_mapper_inspect_{request_id}")
    os.makedirs(work_dir, exist_ok=True)

    try:
        normalized_workbook_role = _validate_workbook_role(workbook_role)
        excel_path = _resolve_inspect_workbook_path(
            work_dir=work_dir,
            request_id=request_id,
            excel_file=excel_file,
            template_id=template_id,
            workbook_role=normalized_workbook_role,
        )
        return excel_template_mapper_module.inspect_workbook(
            excel_path,
            sheet_name=sheet_name,
            header_row=header_row,
            workbook_role=normalized_workbook_role,
        )
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        _raise_processing_error(exc)
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


@router.post("/process")
async def process_excel_template_mapper_files(
    source_file: UploadFile = File(...),
    template_file: UploadFile | None = File(None),
    template_id: Optional[int] = Form(None),
    config_json: str = Form(...),
    output_dir: Optional[str] = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"excel_template_mapper_{request_id}")

    try:
        os.makedirs(work_dir, exist_ok=True)
        template_record = _prevalidate_process_template_source(
            template_file,
            template_id,
        )
        source_name = _validate_excel_filename(source_file.filename, "源文件")
        source_path = os.path.join(work_dir, f"source_{source_name}")
        copy_upload_to_path(
            source_file,
            source_path,
            backup_context=_backup_context(
                source_file,
                source_name,
                request_id=request_id,
                file_role="source",
            ),
        )

        template_path = _resolve_process_template_path(
            work_dir=work_dir,
            request_id=request_id,
            template_file=template_file,
            template_id=template_id,
            template_record=template_record,
        )
        config = _parse_config(config_json)

        result = excel_template_mapper_module.process_files(
            source_path=source_path,
            template_path=template_path,
            config=config,
            output_dir=work_dir,
            request_id=request_id,
        )
        output_path = result["output_path"]
        output_filename = _copy_output_to_upload_dir(output_path)
        public_message = sanitize_output_reference(
            result["message"],
            output_path,
            output_filename,
        )

        return {
            "success": True,
            "message": public_message,
            "output_file": output_filename,
            "source_row_count": result["source_row_count"],
            "written_row_count": result["written_row_count"],
            "mapped_field_count": result["mapped_field_count"],
            "unmapped_required_fields": result["unmapped_required_fields"],
            "template_warnings": result.get("template_warnings") or [],
            **archive_process_output_history(
                upload_dir=UPLOAD_DIR,
                module_id=MODULE_ID,
                request_id=request_id,
                output_filename=output_filename,
                data_scope=scope,
                history_record=build_process_history_success_record(
                    module_name=MODULE_ID,
                    duration_ms=int((perf_counter() - started_at) * 1000),
                    message=public_message,
                    input_files=[source_name, Path(template_path).name],
                    output_file=output_filename,
                    summary=[
                        {"label": "源数据行数", "value": result["source_row_count"]},
                        {"label": "写入行数", "value": result["written_row_count"]},
                        {"label": "映射字段数", "value": result["mapped_field_count"]},
                        {
                            "label": "未映射必填字段数",
                            "value": len(result["unmapped_required_fields"]),
                        },
                    ],
                ),
            ),
        }
    except HTTPException as exc:
        _record_process_failure(
            request_id=request_id,
            started_at=started_at,
            message=exc.detail,
            scope=scope,
        )
        raise
    except ValueError as exc:
        _record_process_failure(
            request_id=request_id,
            started_at=started_at,
            message=exc,
            scope=scope,
        )
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        _record_process_failure(
            request_id=request_id,
            started_at=started_at,
            message=PROCESSING_ERROR_MESSAGE,
            scope=scope,
        )
        _raise_processing_error(exc)
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


@router.get("/download/{filename}")
async def download_excel_template_mapper_result(filename: str):
    file_path = _download_path(filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="文件不存在")

    return FileResponse(
        file_path,
        media_type=_template_download_media_type(filename),
        filename=filename,
    )


def _resolve_inspect_workbook_path(
    *,
    work_dir: str,
    request_id: str,
    excel_file: UploadFile | None,
    template_id: int | None,
    workbook_role: str,
) -> str:
    _validate_exclusive_template_source(excel_file, template_id)
    if excel_file is not None:
        excel_name = (
            _validate_template_filename(excel_file.filename)
            if workbook_role == "template"
            else _validate_excel_filename(excel_file.filename, "Excel 文件")
        )
        excel_path = os.path.join(work_dir, excel_name)
        copy_upload_to_path(
            excel_file,
            excel_path,
            backup_context=_backup_context(
                excel_file,
                excel_name,
                request_id=request_id,
                file_role="inspect_excel",
            ),
        )
        return excel_path

    if template_id is not None:
        return _copy_template_record_to_path(template_id, work_dir)

    raise HTTPException(status_code=400, detail="请上传 Excel 文件或选择模板")


def _resolve_process_template_path(
    *,
    work_dir: str,
    request_id: str,
    template_file: UploadFile | None,
    template_id: int | None,
    template_record: dict[str, Any] | None = None,
) -> str:
    _validate_exclusive_template_source(template_file, template_id)
    if template_file is not None:
        template_name = _validate_template_filename(template_file.filename)
        template_path = os.path.join(work_dir, f"template_{template_name}")
        copy_upload_to_path(
            template_file,
            template_path,
            backup_context=_backup_context(
                template_file,
                template_name,
                request_id=request_id,
                file_role="template",
            ),
        )
        return template_path

    if template_id is not None:
        return _copy_template_record_to_path(
            template_id,
            work_dir,
            template_record=template_record,
        )

    raise HTTPException(status_code=400, detail="请上传模板文件或选择模板")


def _prevalidate_process_template_source(
    template_file: UploadFile | None,
    template_id: int | None,
) -> dict[str, Any] | None:
    _validate_exclusive_template_source(template_file, template_id)
    if template_file is not None:
        # 模板格式必须在源文件复制和备份之前完成预检，避免无效请求产生审计副作用。
        _validate_template_filename(template_file.filename)
        return None
    if template_id is not None:
        return _get_validated_template_record(template_id)
    return None


def _get_validated_template_record(template_id: int) -> dict[str, Any]:
    row = get_excel_template(template_id)
    if not row:
        raise HTTPException(status_code=404, detail="模板不存在或已停用")

    _validate_template_filename(
        row.get("original_filename") or f"template-{template_id}.xlsx"
    )
    return row


def _copy_template_record_to_path(
    template_id: int,
    work_dir: str,
    *,
    template_record: dict[str, Any] | None = None,
) -> str:
    row = (
        template_record
        if template_record is not None
        else _get_validated_template_record(template_id)
    )
    filename = _validate_template_filename(
        row.get("original_filename") or f"template-{template_id}.xlsx"
    )
    target_path = os.path.join(work_dir, f"template_record_{template_id}_{filename}")
    response = get_object_response(row["bucket"], row["object_key"])
    try:
        with open(target_path, "wb") as file_obj:
            for chunk in response.stream(32 * 1024):
                file_obj.write(chunk)
    finally:
        if hasattr(response, "close"):
            response.close()
        if hasattr(response, "release_conn"):
            response.release_conn()
    return target_path


def _parse_config(config_json: str) -> ExcelTemplateMapperConfig:
    try:
        payload = json.loads(config_json)
    except json.JSONDecodeError as exc:
        raise ValueError("字段映射 JSON 无效") from exc

    if not isinstance(payload, dict):
        raise ValueError("字段映射 JSON 无效")

    mappings_payload = payload.get("mappings")
    if not isinstance(mappings_payload, list):
        raise ValueError("缺少字段映射")

    return ExcelTemplateMapperConfig(
        source_sheet_name=_read_required_string(payload, "source_sheet_name"),
        template_sheet_name=_read_required_string(payload, "template_sheet_name"),
        source_header_row=_read_required_int(payload, "source_header_row"),
        source_data_start_row=_read_required_int(payload, "source_data_start_row"),
        template_header_row=_read_required_int(payload, "template_header_row"),
        template_data_start_row=_read_required_int(payload, "template_data_start_row"),
        mappings=[_parse_mapping(item) for item in mappings_payload],
    )


def _parse_mapping(value: Any) -> ExcelTemplateFieldMapping:
    if not isinstance(value, dict):
        raise ValueError("字段映射无效")
    return ExcelTemplateFieldMapping(
        target_column=_read_required_int(value, "target_column"),
        source_column=_read_required_int(value, "source_column"),
        target_header=_read_optional_string(value, "target_header", ""),
        source_header=_read_optional_string(value, "source_header", ""),
        required=_read_optional_bool(value, "required", True),
    )


def _read_required_string(payload: dict[str, Any], key: str) -> str:
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"缺少字段映射配置：{key}")
    return value.strip()


def _read_optional_string(payload: dict[str, Any], key: str, default: str) -> str:
    value = payload.get(key)
    if value is None:
        return default
    if not isinstance(value, str):
        raise ValueError(f"字段映射配置无效：{key}")
    return value.strip()


def _read_required_int(payload: dict[str, Any], key: str) -> int:
    value = payload.get(key)
    if not isinstance(value, int):
        raise ValueError(f"缺少字段映射配置：{key}")
    return value


def _read_optional_bool(payload: dict[str, Any], key: str, default: bool) -> bool:
    value = payload.get(key)
    if value is None:
        return default
    if not isinstance(value, bool):
        raise ValueError(f"字段映射配置无效：{key}")
    return value
