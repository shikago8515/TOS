# -*- coding: utf-8 -*-
"""
TMS 财务 - 内销对账单导入 API Router
"""

from __future__ import annotations

import logging
import os
import shutil
from time import perf_counter
from typing import List, NoReturn, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from api.tms_finance_schemas import TmsFinanceInternalReconciliationProcessResponse
from modules.tms_finance_internal_reconciliation_module import (
    TmsFinanceInternalReconciliationModule,
)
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


router = APIRouter(
    prefix="/tms-finance/internal-reconciliation",
    tags=["TMS财务-内销对账单"],
)
tms_finance_module = TmsFinanceInternalReconciliationModule()
logger = logging.getLogger(__name__)

MODULE_ID = "tms-finance-internal-reconciliation"
PROCESSING_ERROR_MESSAGE = "处理失败，请查看诊断日志或稍后重试"

UPLOAD_DIR = os.path.join(
    os.environ.get("TMS_BACKEND_DATA_DIR", os.path.join(os.path.dirname(__file__), "..")),
    "uploads",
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
    logger.exception("TMS finance internal reconciliation processing failed")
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
    response_model=TmsFinanceInternalReconciliationProcessResponse,
    response_model_exclude_none=True,
)
async def process_internal_reconciliation(
    target_file: UploadFile = File(...),
    source_files: Optional[List[UploadFile]] = File(None),
    sample_file: Optional[UploadFile] = File(None),
    bulk_file: Optional[UploadFile] = File(None),
    output_dir: Optional[str] = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
    """处理内销对账表数据提取。"""

    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"tms_finance_internal_reconciliation_{request_id}")

    try:
        os.makedirs(work_dir, exist_ok=True)
        source_uploads: List[UploadFile] = []
        if source_files:
            source_uploads.extend(source_files)
        if sample_file is not None:
            source_uploads.append(sample_file)
        if bulk_file is not None:
            source_uploads.append(bulk_file)

        if not source_uploads:
            raise HTTPException(status_code=400, detail="请至少上传一个 Sample/Bulk 来源文件")

        source_paths: List[str] = []
        for index, source_upload in enumerate(source_uploads, start=1):
            source_name = _validate_excel_filename(source_upload.filename, f"来源文件 {index}")
            source_path = os.path.join(work_dir, f"source_{index}_{source_name}")
            copy_upload_to_path(
                source_upload,
                source_path,
                backup_context=_backup_context(
                    source_upload,
                    source_name,
                    request_id=request_id,
                    file_role="source",
                ),
            )
            source_paths.append(source_path)

        target_name = _validate_excel_filename(target_file.filename, "内销对账单 文件")
        target_path = os.path.join(work_dir, f"target_{target_name}")
        copy_upload_to_path(
            target_file,
            target_path,
            backup_context=_backup_context(
                target_file,
                target_name,
                request_id=request_id,
                file_role="target",
            ),
        )

        result = tms_finance_module.process_files(
            source_paths=source_paths,
            target_path=target_path,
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
            "updated_count": result["updated_count"],
            "source_row_count": result["source_row_count"],
            "target_row_count": result["target_row_count"],
            "excluded_rows": result["excluded_rows"],
            "excluded_columns": result["excluded_columns"],
            "appended_count": result.get("appended_count", 0),
            "skipped_count": result.get("skipped_count", 0),
            "duplicate_count": result.get("duplicate_count", 0),
            "similar_count": result.get("similar_count", 0),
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
                    input_files=[
                        *[os.path.basename(upload.filename or "") for upload in source_uploads],
                        target_name,
                    ],
                    output_file=output_filename,
                    summary=[
                        {"label": "更新行数", "value": result["updated_count"]},
                        {"label": "来源行数", "value": result["source_row_count"]},
                        {"label": "目标行数", "value": result["target_row_count"]},
                        {"label": "诊断数", "value": result["diagnostic_count"]},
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
async def download_internal_reconciliation_result(filename: str):
    """下载内销对账单导入结果。"""

    file_path = _download_path(filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="文件不存在")

    return FileResponse(
        file_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename,
    )
