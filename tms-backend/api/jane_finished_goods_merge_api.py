# -*- coding: utf-8 -*-
"""Jane 成品表合并 API。"""

from __future__ import annotations

import logging
import os
import shutil
from time import perf_counter
from typing import NoReturn
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from api.jane_schemas import JaneFinishedGoodsMergeProcessResponse
from modules.jane_finished_goods_merge_module import JaneFinishedGoodsMergeModule
from utils.excel_legacy_conversion import ALLOWED_EXCEL_EXTENSIONS
from utils.excel_result_history import (
    archive_process_output_history,
    build_process_history_success_record,
    record_process_history_failure,
)
from utils.excel_upload_backup import ExcelUploadBackupContext
from utils.file_utils import (
    copy_output_to_directory,
    copy_upload_to_path,
    resolve_download_path,
    validate_upload_filename,
)
from utils.public_error_utils import public_failure_payload, sanitize_public_logs, sanitize_public_text
from utils.request_identity import DataScope, require_portal_data_scope


router = APIRouter(prefix="/jane-finished-goods-merge", tags=["Jane 成品表合并"])
jane_finished_goods_merge_module = JaneFinishedGoodsMergeModule()
logger = logging.getLogger(__name__)

MODULE_ID = "jane-finished-goods-merge"
PROCESSING_ERROR_MESSAGE = "处理失败，请查看诊断日志或稍后重试"
UPLOAD_DIR = os.path.join(
    os.environ.get("TMS_BACKEND_DATA_DIR", os.path.join(os.path.dirname(__file__), "..")),
    "uploads",
)
os.makedirs(UPLOAD_DIR, exist_ok=True)


def _validate_excel_filename(filename: str | None, label: str) -> str:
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
    logger.exception("Jane finished goods merge failed")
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
            "Jane finished goods merge failure history could not be queued: request_id=%s",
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
    return archive_process_output_history(
        upload_dir=UPLOAD_DIR,
        module_id=MODULE_ID,
        request_id=request_id,
        output_filename=output_filename,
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


@router.post(
    "/process",
    response_model=JaneFinishedGoodsMergeProcessResponse,
    response_model_exclude_none=True,
)
async def process_jane_finished_goods_merge(
    original_file: UploadFile = File(...),
    new_order_file: UploadFile = File(...),
    order_date: str | None = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
    """合并 Jane 成品表和新下单部分。"""

    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"jane_finished_goods_merge_{request_id}")
    os.makedirs(work_dir, exist_ok=True)

    try:
        original_name = _validate_excel_filename(original_file.filename, "原成品表")
        original_path = os.path.join(work_dir, original_name)
        copy_upload_to_path(
            original_file,
            original_path,
            backup_context=_backup_context(
                original_file,
                original_name,
                request_id=request_id,
                file_role="original",
            ),
        )

        new_order_name = _validate_excel_filename(new_order_file.filename, "新下单部分表")
        new_order_path = os.path.join(work_dir, new_order_name)
        copy_upload_to_path(
            new_order_file,
            new_order_path,
            backup_context=_backup_context(
                new_order_file,
                new_order_name,
                request_id=request_id,
                file_role="new_order",
            ),
        )

        result = await run_in_threadpool(
            jane_finished_goods_merge_module.process_reports,
            original_path=original_path,
            new_order_path=new_order_path,
            output_dir=UPLOAD_DIR,
            order_date=order_date,
            request_id=request_id,
        )

        if result.get("success") and result.get("output_path"):
            output_path = str(result["output_path"])
            output_filename = _copy_output_to_upload_dir(output_path)
            path_aliases = (
                (output_path, output_filename),
                (original_path, original_name),
                (new_order_path, new_order_name),
            )
            return {
                "success": True,
                "message": sanitize_public_text(result.get("message", ""), path_aliases=path_aliases),
                "logs": sanitize_public_logs(result.get("logs", []), path_aliases=path_aliases),
                "merged_sheet_count": result.get("merged_sheet_count"),
                "appended_row_count": result.get("appended_row_count"),
                "new_sheet_count": result.get("new_sheet_count"),
                "duplicate_po_count": result.get("duplicate_po_count"),
                "error_count": result.get("error_count"),
                "output_file": output_filename,
                **_archive_result_history(
                    output_filename,
                    request_id,
                    scope,
                    started_at=started_at,
                    message=result.get("message", "处理完成"),
                    input_files=[original_name, new_order_name],
                    summary=[
                        {"label": "合并 Sheet 数", "value": result.get("merged_sheet_count", 0)},
                        {"label": "追加行数", "value": result.get("appended_row_count", 0)},
                        {"label": "新增 Sheet 数", "value": result.get("new_sheet_count", 0)},
                        {"label": "重复 PO 数", "value": result.get("duplicate_po_count", 0)},
                    ],
                ),
            }

        failure_payload = {
            **public_failure_payload(
                result,
                path_aliases=((original_path, original_name), (new_order_path, new_order_name)),
            ),
            "merged_sheet_count": result.get("merged_sheet_count"),
            "appended_row_count": result.get("appended_row_count"),
            "new_sheet_count": result.get("new_sheet_count"),
            "duplicate_po_count": result.get("duplicate_po_count"),
            "error_count": result.get("error_count"),
        }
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
async def download_jane_finished_goods_merge_result(filename: str):
    """下载 Jane 成品表合并结果。"""

    file_path = _download_path(filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="文件不存在")

    return FileResponse(
        file_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename,
    )
