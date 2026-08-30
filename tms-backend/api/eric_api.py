# -*- coding: utf-8 -*-
"""
Eric Excel integration API router.
"""

import logging
import os
import shutil
from time import perf_counter
from typing import Optional, Set
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from api.eric_schemas import EricProcessResponse
from modules.eric_module import EricModule
from utils.excel_legacy_conversion import ALLOWED_EXCEL_EXTENSIONS
from utils.excel_result_history import (
    archive_process_output_history,
    build_process_history_success_record,
    record_process_history_failure,
)
from utils.request_identity import DataScope, require_portal_data_scope
from utils.excel_upload_backup import ExcelUploadBackupContext
from utils.file_utils import copy_output_to_directory, copy_upload_to_path
from utils.public_error_utils import public_failure_payload, sanitize_public_logs, sanitize_public_text


router = APIRouter(prefix="/eric", tags=["Eric"])
eric_module = EricModule()
logger = logging.getLogger(__name__)
PROCESSING_ERROR_MESSAGE = "处理失败，请查看诊断日志或稍后重试"
MODULE_ID = "eric"

ALLOWED_PACK_EXTENSIONS = ALLOWED_EXCEL_EXTENSIONS
ALLOWED_YTIC_EXTENSIONS = ALLOWED_EXCEL_EXTENSIONS

UPLOAD_DIR = os.path.join(
    os.environ.get("TMS_BACKEND_DATA_DIR", os.path.join(os.path.dirname(__file__), "..")),
    "uploads"
)
os.makedirs(UPLOAD_DIR, exist_ok=True)


def _validate_excel_filename(
    filename: Optional[str],
    allowed_extensions: Set[str],
    label: str,
) -> str:
    safe_name = os.path.basename(filename or "")
    if not safe_name:
        raise HTTPException(status_code=400, detail=f"请选择要上传的 {label}")

    extension = os.path.splitext(safe_name)[1].lower()
    if extension not in allowed_extensions:
        allowed_text = " / ".join(sorted(allowed_extensions))
        raise HTTPException(status_code=400, detail=f"{label} 仅支持 {allowed_text}")

    return safe_name


def _download_path(filename: str) -> str:
    safe_name = os.path.basename(filename or "")
    if not safe_name:
        raise HTTPException(status_code=400, detail="文件名无效")

    root = os.path.abspath(UPLOAD_DIR)
    file_path = os.path.abspath(os.path.join(root, safe_name))
    if os.path.commonpath([root, file_path]) != root:
        raise HTTPException(status_code=400, detail="文件名无效")
    return file_path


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


def _copy_upload(
    upload: UploadFile,
    target_path: str,
    backup_context: ExcelUploadBackupContext | None = None,
) -> None:
    copy_upload_to_path(upload, target_path, backup_context=backup_context)


def _copy_output_to_upload_dir(output_path: str) -> str:
    return copy_output_to_directory(output_path, UPLOAD_DIR)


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
            "Eric failure history could not be queued: request_id=%s",
            request_id,
            exc_info=True,
        )


@router.post("/process", response_model=EricProcessResponse, response_model_exclude_none=True)
async def process_eric(
    excel_file: UploadFile = File(...),
    output_dir: Optional[str] = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
    """Process one Eric source workbook and return a normalized Final_Data workbook."""

    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"eric_upload_{request_id}")
    try:
        safe_name = _validate_excel_filename(
            excel_file.filename,
            ALLOWED_PACK_EXTENSIONS,
            "Pack Size breakdown 文件",
        )
        os.makedirs(work_dir, exist_ok=True)
        file_path = os.path.join(work_dir, safe_name)
        _copy_upload(
            excel_file,
            file_path,
            backup_context=_backup_context(
                excel_file,
                safe_name,
                request_id=request_id,
                file_role="pack",
            ),
        )

        # 兼容接收旧 output_dir 字段，但结果只能写入受控下载目录。
        target_output_dir = work_dir
        result = eric_module.process_file(file_path, target_output_dir)
        if result["success"] and result["output_path"]:
            output_path = str(result["output_path"])
            output_filename = _copy_output_to_upload_dir(output_path)
            path_aliases = ((output_path, output_filename), (file_path, safe_name))

            return {
                "success": True,
                "message": sanitize_public_text(result["message"], path_aliases=path_aliases),
                "logs": sanitize_public_logs(result["logs"], path_aliases=path_aliases),
                "row_count": result["row_count"],
                "output_file": output_filename,
                **archive_process_output_history(
                    upload_dir=UPLOAD_DIR,
                    module_id=MODULE_ID,
                    request_id=request_id,
                    output_filename=output_filename,
                    data_scope=scope,
                    history_record=build_process_history_success_record(
                        module_name=MODULE_ID,
                        duration_ms=int((perf_counter() - started_at) * 1000),
                        message=result["message"],
                        input_files=[safe_name],
                        output_file=output_filename,
                        summary=[{"label": "处理行数", "value": result["row_count"]}],
                    ),
                ),
            }
        failure_payload = public_failure_payload(
            result,
            path_aliases=((file_path, safe_name),),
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
        logger.exception("Eric processing failed")
        raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


@router.post("/reconcile", response_model=EricProcessResponse, response_model_exclude_none=True)
async def reconcile_eric(
    pack_file: UploadFile = File(...),
    ytic_file: UploadFile = File(...),
    output_dir: Optional[str] = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
    """Generate Final_Data, parse the YTIC check workbook, and return a reconciliation package."""

    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"eric_reconcile_{request_id}")

    try:
        pack_name = _validate_excel_filename(
            pack_file.filename,
            ALLOWED_PACK_EXTENSIONS,
            "Pack Size breakdown 文件",
        )
        ytic_name = _validate_excel_filename(
            ytic_file.filename,
            ALLOWED_YTIC_EXTENSIONS,
            "YTIC check 文件",
        )
        os.makedirs(work_dir, exist_ok=True)
        pack_path = os.path.join(work_dir, pack_name)
        ytic_path = os.path.join(work_dir, ytic_name)
        _copy_upload(
            pack_file,
            pack_path,
            backup_context=_backup_context(
                pack_file,
                pack_name,
                request_id=request_id,
                file_role="pack",
            ),
        )
        _copy_upload(
            ytic_file,
            ytic_path,
            backup_context=_backup_context(
                ytic_file,
                ytic_name,
                request_id=request_id,
                file_role="ytic",
            ),
        )

        # 兼容接收旧 output_dir 字段，但结果只能写入受控下载目录。
        target_output_dir = work_dir
        result = eric_module.process_reconciliation(
            pack_path,
            ytic_path,
            target_output_dir,
        )
        if result["success"] and result["output_path"]:
            output_path = str(result["output_path"])
            output_filename = _copy_output_to_upload_dir(output_path)
            path_aliases = (
                (output_path, output_filename),
                (pack_path, pack_name),
                (ytic_path, ytic_name),
            )
            return {
                "success": True,
                "message": sanitize_public_text(result["message"], path_aliases=path_aliases),
                "logs": sanitize_public_logs(result["logs"], path_aliases=path_aliases),
                "row_count": result["row_count"],
                "output_file": output_filename,
                "difference_count": result["difference_count"],
                "po_difference_count": result["po_difference_count"],
                "size_check_count": result["size_check_count"],
                **archive_process_output_history(
                    upload_dir=UPLOAD_DIR,
                    module_id=MODULE_ID,
                    request_id=request_id,
                    output_filename=output_filename,
                    data_scope=scope,
                    history_record=build_process_history_success_record(
                        module_name=MODULE_ID,
                        duration_ms=int((perf_counter() - started_at) * 1000),
                        message=result["message"],
                        input_files=[pack_name, ytic_name],
                        output_file=output_filename,
                        summary=[
                            {"label": "处理行数", "value": result["row_count"]},
                            {"label": "差异数", "value": result["difference_count"]},
                            {"label": "PO 差异数", "value": result["po_difference_count"]},
                            {"label": "尺码核对数", "value": result["size_check_count"]},
                        ],
                    ),
                ),
            }

        failure_payload = public_failure_payload(
            result,
            path_aliases=((pack_path, pack_name), (ytic_path, ytic_name)),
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
        logger.exception("Eric reconciliation failed")
        raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


@router.get("/download/{filename}")
async def download_eric_result(filename: str):
    file_path = _download_path(filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="文件不存在")

    return FileResponse(
        file_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename
    )
