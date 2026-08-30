
# -*- coding: utf-8 -*-
"""
Jane API Router
"""

import logging
import os
import shutil
from time import perf_counter
from typing import NoReturn, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from api.jane_schemas import JaneProcessResponse

# 导入模块
import sys
sys.path.append(os.path.join(os.path.dirname(__file__), '..'))
from modules.jane_module import JaneModule
from utils.excel_legacy_conversion import ALLOWED_EXCEL_EXTENSIONS
from utils.excel_result_history import (
    archive_excel_result_history,
    build_process_history_success_record,
    process_history_response_fields,
    record_process_history_failure,
)
from utils.excel_upload_backup import ExcelUploadBackupContext
from utils.file_utils import (
    copy_output_to_directory,
    copy_upload_to_path,
    resolve_download_path,
    validate_upload_filename,
)
from utils.public_error_utils import (
    public_failure_payload,
    sanitize_public_logs,
    sanitize_public_text,
)
from utils.request_identity import DataScope, require_portal_data_scope


router = APIRouter(prefix="/jane", tags=["Jane"])
jane_module = JaneModule()
logger = logging.getLogger(__name__)

MODULE_ID = "jane"
PROCESSING_ERROR_MESSAGE = "处理失败，请查看诊断日志或稍后重试"

# 临时目录
UPLOAD_DIR = os.path.join(
    os.environ.get("TMS_BACKEND_DATA_DIR", os.path.join(os.path.dirname(__file__), "..")),
    "uploads"
)
os.makedirs(UPLOAD_DIR, exist_ok=True)


def _validate_excel_filename(filename: Optional[str], label: str) -> str:
    try:
        return validate_upload_filename(filename, ALLOWED_EXCEL_EXTENSIONS, label)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _download_path(filename: str) -> str:
    try:
        return resolve_download_path(UPLOAD_DIR, filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _copy_output_to_upload_dir(output_path: str) -> str:
    try:
        return copy_output_to_directory(output_path, UPLOAD_DIR)
    except ValueError as exc:
        raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc


def _raise_processing_error(exc: Exception) -> NoReturn:
    logger.exception("Jane processing failed")
    raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc


def _record_failed_process(
    *,
    request_id: str,
    message: object,
    started_at: float,
    scope: DataScope,
) -> None:
    """记录公开失败摘要；归档异常不得覆盖原始处理结果。"""

    try:
        record_process_history_failure(
            module_id=MODULE_ID,
            request_id=request_id,
            message=sanitize_public_text(message),
            duration_ms=max(0, int((perf_counter() - started_at) * 1000)),
            data_scope=scope,
        )
    except Exception:
        logger.warning(
            "Jane failure history could not be queued: request_id=%s",
            request_id,
            exc_info=True,
        )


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


def _archive_result_history(
    output_filename: str,
    request_id: str,
    scope: DataScope,
    *,
    started_at: float,
    message: object,
    input_files: list[str],
    summary: list[dict[str, object]],
) -> dict[str, object]:
    payload = archive_excel_result_history(
        file_path=os.path.join(UPLOAD_DIR, output_filename),
        module_id=MODULE_ID,
        request_id=request_id,
        original_filename=output_filename,
        data_scope=scope,
        history_record=build_process_history_success_record(
            module_name=MODULE_ID,
            duration_ms=int((perf_counter() - started_at) * 1000),
            message=message,
            input_files=input_files,
            output_file=output_filename,
            summary=summary,
        ),
    )
    return process_history_response_fields(request_id, payload)


@router.post("/test")
async def test_jane(
    tms_file: UploadFile = File(...),
    country_file: UploadFile = File(...),
    scope: DataScope = Depends(require_portal_data_scope),
):
    """
    Jane 测试验证
    """

    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"jane_test_{request_id}")
    os.makedirs(work_dir, exist_ok=True)
    try:
        tms_name = _validate_excel_filename(tms_file.filename, "TMS 文件")
        tms_path = os.path.join(work_dir, tms_name)
        copy_upload_to_path(
            tms_file,
            tms_path,
            backup_context=_backup_context(
                tms_file,
                tms_name,
                request_id=request_id,
                file_role="tms",
            ),
        )

        country_name = _validate_excel_filename(country_file.filename, "Country 文件")
        country_path = os.path.join(work_dir, country_name)
        copy_upload_to_path(
            country_file,
            country_path,
            backup_context=_backup_context(
                country_file,
                country_name,
                request_id=request_id,
                file_role="country",
            ),
        )

        result = await run_in_threadpool(
            jane_module.process_reports,
            tms_path=tms_path,
            country_path=country_path,
            output_dir=work_dir,
            request_id=request_id,
        )
        if result.get("success") and result.get("output_path"):
            output_path = result["output_path"]
            output_filename = _copy_output_to_upload_dir(output_path)
            path_aliases = (
                (output_path, output_filename),
                (tms_path, tms_name),
                (country_path, country_name),
            )
            result = {
                **result,
                "message": sanitize_public_text(result.get("message", ""), path_aliases=path_aliases),
                "logs": sanitize_public_logs(result.get("logs", []), path_aliases=path_aliases),
                "output_path": output_filename,
                "output_file": output_filename,
                **_archive_result_history(
                    output_filename,
                    request_id,
                    scope,
                    started_at=started_at,
                    message=result.get("message", "处理完成"),
                    input_files=[tms_name, country_name],
                    summary=[
                        {"label": "Working 数量", "value": result.get("working_count", 0)},
                    ],
                ),
            }
            return result
        failure_payload = public_failure_payload(
            result,
            path_aliases=((tms_path, tms_name), (country_path, country_name)),
        )
        _record_failed_process(
            request_id=request_id,
            message=failure_payload.get("message", PROCESSING_ERROR_MESSAGE),
            started_at=started_at,
            scope=scope,
        )
        return failure_payload
    except HTTPException as exc:
        _record_failed_process(
            request_id=request_id,
            message=exc.detail,
            started_at=started_at,
            scope=scope,
        )
        raise
    except Exception as exc:
        _record_failed_process(
            request_id=request_id,
            message=PROCESSING_ERROR_MESSAGE,
            started_at=started_at,
            scope=scope,
        )
        _raise_processing_error(exc)
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


@router.post("/process", response_model=JaneProcessResponse, response_model_exclude_none=True)
async def process_jane(
    tms_file: UploadFile = File(...),
    country_file: UploadFile = File(...),
    working_filters: Optional[str] = Form(None),
    output_dir: Optional[str] = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
    """
    处理 Jane 成品表生成
    """

    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"jane_process_{request_id}")
    os.makedirs(work_dir, exist_ok=True)
    try:
        tms_name = _validate_excel_filename(tms_file.filename, "TMS 文件")
        tms_path = os.path.join(work_dir, tms_name)
        copy_upload_to_path(
            tms_file,
            tms_path,
            backup_context=_backup_context(
                tms_file,
                tms_name,
                request_id=request_id,
                file_role="tms",
            ),
        )

        country_name = _validate_excel_filename(country_file.filename, "Country 文件")
        country_path = os.path.join(work_dir, country_name)
        copy_upload_to_path(
            country_file,
            country_path,
            backup_context=_backup_context(
                country_file,
                country_name,
                request_id=request_id,
                file_role="country",
            ),
        )

        filters_list = working_filters.split(',') if working_filters else None
        result = await run_in_threadpool(
            jane_module.process_reports,
            tms_path=tms_path,
            country_path=country_path,
            working_filters=filters_list,
            output_dir=UPLOAD_DIR,
            request_id=request_id,
        )
        
        # 返回结果
        if result['success'] and result['output_path']:
            output_path = result['output_path']
            output_filename = _copy_output_to_upload_dir(output_path)
            path_aliases = (
                (output_path, output_filename),
                (tms_path, tms_name),
                (country_path, country_name),
            )
            return {
                "success": True,
                "message": sanitize_public_text(result['message'], path_aliases=path_aliases),
                "logs": sanitize_public_logs(result['logs'], path_aliases=path_aliases),
                "working_count": result['working_count'],
                "output_file": output_filename,
                **_archive_result_history(
                    output_filename,
                    request_id,
                    scope,
                    started_at=started_at,
                    message=result["message"],
                    input_files=[tms_name, country_name],
                    summary=[
                        {"label": "Working 数量", "value": result["working_count"]},
                    ],
                ),
            }
        else:
            failure_payload = public_failure_payload(
                result,
                path_aliases=((tms_path, tms_name), (country_path, country_name)),
            )
            _record_failed_process(
                request_id=request_id,
                message=failure_payload.get("message", PROCESSING_ERROR_MESSAGE),
                started_at=started_at,
                scope=scope,
            )
            return failure_payload
    except HTTPException as exc:
        _record_failed_process(
            request_id=request_id,
            message=exc.detail,
            started_at=started_at,
            scope=scope,
        )
        raise
    except Exception as exc:
        _record_failed_process(
            request_id=request_id,
            message=PROCESSING_ERROR_MESSAGE,
            started_at=started_at,
            scope=scope,
        )
        _raise_processing_error(exc)
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


@router.get("/download/{filename}")
async def download_jane_result(filename: str):
    """
    下载 Jane 处理结果
    """
    file_path = _download_path(filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="文件不存在")
    
    return FileResponse(
        file_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename
    )
