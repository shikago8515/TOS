# -*- coding: utf-8 -*-
"""
TMS 财务 - Work Sales 数据写入 API Router
"""

from __future__ import annotations

import logging
import os
import shutil
from time import perf_counter
from typing import NoReturn, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from api.tms_finance_schemas import TmsFinanceWorkSalesProcessResponse
from modules.tms_finance_work_sales_module import TmsFinanceWorkSalesModule
from utils.excel_legacy_conversion import ALLOWED_EXCEL_EXTENSIONS
from utils.excel_result_history import (
    archive_process_output_history,
    build_process_history_success_record,
    record_process_history_failure,
)
from utils.request_identity import DataScope, require_portal_data_scope
from utils.excel_upload_backup import ExcelUploadBackupContext
from utils.file_utils import (
    copy_output_to_directory,
    copy_upload_to_path,
    resolve_download_path,
    sanitize_output_logs,
    sanitize_output_reference,
    validate_upload_filename,
)
from utils.public_error_utils import (
    PROCESSING_ERROR_MESSAGE,
    PublicProcessingError,
    sanitize_public_text,
)


router = APIRouter(
    prefix="/tms-finance/work-sales",
    tags=["TMS财务-Work Sales数据写入"],
)
tms_finance_work_sales_module = TmsFinanceWorkSalesModule()
logger = logging.getLogger(__name__)

ALLOWED_BULK_SALES_EXTENSIONS = ALLOWED_EXCEL_EXTENSIONS
ALLOWED_TURNOVER_EXTENSIONS = ALLOWED_EXCEL_EXTENSIONS
MODULE_ID = "tms-finance-work-sales"

UPLOAD_DIR = os.path.join(
    os.environ.get("TMS_BACKEND_DATA_DIR", os.path.join(os.path.dirname(__file__), "..")),
    "uploads",
)
os.makedirs(UPLOAD_DIR, exist_ok=True)


def _validate_upload(
    filename: Optional[str],
    label: str,
    allowed_extensions: set[str],
) -> str:
    try:
        return validate_upload_filename(filename, allowed_extensions, label)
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
    logger.exception("TMS finance Work Sales processing failed")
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


def _public_workbook_diagnostic(
    exc: PublicProcessingError,
    *,
    path_aliases: list[tuple[str, str]],
) -> str | None:
    raw_message = str(exc).strip()
    message = sanitize_public_text(
        raw_message,
        path_aliases=path_aliases,
        fallback=PROCESSING_ERROR_MESSAGE,
    )
    return message if message != PROCESSING_ERROR_MESSAGE else None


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


@router.post(
    "/process",
    response_model=TmsFinanceWorkSalesProcessResponse,
    response_model_exclude_none=True,
)
async def process_work_sales(
    bulk_sales_file: Optional[UploadFile] = File(None),
    turnover_file: UploadFile = File(...),
    iplix_file: Optional[UploadFile] = File(None),
    output_dir: Optional[str] = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
    """处理 Work Sales 数据写入。"""

    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"tms_finance_work_sales_{request_id}")
    public_path_aliases: list[tuple[str, str]] = []

    try:
        os.makedirs(work_dir, exist_ok=True)
        selected_bulk_file = bulk_sales_file or iplix_file
        if selected_bulk_file is None:
            raise HTTPException(status_code=400, detail="请上传 BULK Sales 导出表")

        bulk_sales_name = _validate_upload(
            selected_bulk_file.filename,
            "BULK Sales 导出表",
            ALLOWED_BULK_SALES_EXTENSIONS,
        )
        turnover_name = _validate_upload(
            turnover_file.filename,
            "TURNOVER 目标表",
            ALLOWED_TURNOVER_EXTENSIONS,
        )
        bulk_sales_path = os.path.join(work_dir, f"bulk_sales_{bulk_sales_name}")
        turnover_path = os.path.join(work_dir, f"turnover_{turnover_name}")
        public_path_aliases.extend(
            [
                (bulk_sales_path, bulk_sales_name),
                (os.path.basename(bulk_sales_path), bulk_sales_name),
                (turnover_path, turnover_name),
                (os.path.basename(turnover_path), turnover_name),
            ]
        )
        copy_upload_to_path(
            selected_bulk_file,
            bulk_sales_path,
            backup_context=_backup_context(
                selected_bulk_file,
                bulk_sales_name,
                request_id=request_id,
                file_role="bulk_sales",
            ),
        )
        copy_upload_to_path(
            turnover_file,
            turnover_path,
            backup_context=_backup_context(
                turnover_file,
                turnover_name,
                request_id=request_id,
                file_role="turnover",
            ),
        )

        result = tms_finance_work_sales_module.process_files(
            bulk_sales_path=bulk_sales_path,
            turnover_path=turnover_path,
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
            "logs": sanitize_output_logs(result["logs"], output_path, output_filename),
            "output_file": output_filename,
            "extracted_count": result["extracted_count"],
            "source_row_count": result["source_row_count"],
            "sales_written_count": result["sales_written_count"],
            "purchase_written_count": result["purchase_written_count"],
            "cleared_sales_count": result["cleared_sales_count"],
            "cleared_purchase_count": result["cleared_purchase_count"],
            "sales_appended_count": result["sales_appended_count"],
            "purchase_appended_count": result["purchase_appended_count"],
            "duplicate_count": result["duplicate_count"],
            "diagnostic_count": result["diagnostic_count"],
            "diagnostics": result["diagnostics"],
            "totals": result["totals"],
            "source_summary": result["source_summary"],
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
                    input_files=[bulk_sales_name, turnover_name],
                    output_file=output_filename,
                    summary=[
                        {"label": "提取行数", "value": result["extracted_count"]},
                        {"label": "Sales 写入数", "value": result["sales_written_count"]},
                        {"label": "Purchase 写入数", "value": result["purchase_written_count"]},
                        {"label": "重复数", "value": result["duplicate_count"]},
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
    except PublicProcessingError as exc:
        public_message = _public_workbook_diagnostic(
            exc,
            path_aliases=public_path_aliases,
        )
        if public_message is None:
            _record_process_failure(
                request_id=request_id,
                started_at=started_at,
                message=PROCESSING_ERROR_MESSAGE,
                scope=scope,
            )
            _raise_processing_error(exc)
        _record_process_failure(
            request_id=request_id,
            started_at=started_at,
            message=public_message,
            scope=scope,
        )
        raise HTTPException(status_code=422, detail=public_message) from exc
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
async def download_work_sales_result(filename: str):
    """下载 Work Sales 数据写入结果。"""

    file_path = _download_path(filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="文件不存在")

    return FileResponse(
        file_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename,
    )
