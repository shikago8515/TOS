# -*- coding: utf-8 -*-
"""PDF核对 API Router。"""

from __future__ import annotations

import logging
import os
import shutil
from time import perf_counter
from typing import NoReturn, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from modules.draft_packing_compare_module import DraftPackingCompareModule
from utils.excel_result_history import (
    archive_process_output_history,
    build_process_history_success_record,
    record_process_history_failure,
)
from utils.excel_upload_backup import ExcelUploadBackupContext
from utils.request_identity import DataScope, require_portal_data_scope
from utils.file_utils import (
    copy_output_to_directory,
    copy_upload_to_path,
    resolve_download_path,
    sanitize_output_logs,
    sanitize_output_reference,
    validate_upload_filename,
)


router = APIRouter(prefix="/draft-packing-compare", tags=["PDF核对"])
draft_packing_compare_module = DraftPackingCompareModule()
logger = logging.getLogger(__name__)

ALLOWED_PDF_EXTENSIONS = {".pdf"}
MODULE_ID = "draft-packing-compare"
PROCESSING_ERROR_MESSAGE = "处理失败，请查看诊断日志或稍后重试"

UPLOAD_DIR = os.path.join(
    os.environ.get("TMS_BACKEND_DATA_DIR", os.path.join(os.path.dirname(__file__), "..")),
    "uploads",
)
os.makedirs(UPLOAD_DIR, exist_ok=True)


def _validate_pdf_filename(filename: Optional[str], label: str) -> str:
    try:
        return validate_upload_filename(filename, ALLOWED_PDF_EXTENSIONS, label)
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
    logger.exception("Draft Packing compare processing failed")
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


def _normalize_uploads(upload_or_uploads: UploadFile | list[UploadFile], label: str) -> list[UploadFile]:
    uploads = upload_or_uploads if isinstance(upload_or_uploads, list) else [upload_or_uploads]
    if not uploads:
        raise HTTPException(status_code=400, detail=f"请选择要上传的 {label}")
    return uploads


def _save_pdf_uploads(
    uploads: list[UploadFile],
    work_dir: str,
    prefix: str,
    label: str,
    *,
    request_id: str,
    file_role: str,
) -> list[str]:
    paths: list[str] = []
    multiple_files = len(uploads) > 1
    for index, upload in enumerate(uploads, start=1):
        safe_name = _validate_pdf_filename(upload.filename, label)
        file_prefix = f"{prefix}_{index}_" if multiple_files else f"{prefix}_"
        file_path = os.path.join(work_dir, f"{file_prefix}{safe_name}")
        copy_upload_to_path(
            upload,
            file_path,
            backup_context=ExcelUploadBackupContext(
                module_id=MODULE_ID,
                request_id=request_id,
                file_role=file_role,
                original_filename=safe_name,
                content_type=getattr(upload, "content_type", "") or "application/pdf",
            ),
        )
        paths.append(file_path)

    return paths


@router.post("/process")
async def process_draft_packing_compare(
    draft_file: list[UploadFile] = File(...),
    packing_file: list[UploadFile] = File(...),
    output_dir: Optional[str] = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
    """处理产地证与 Packing List PDF 核对。"""

    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"draft_packing_compare_{request_id}")

    try:
        os.makedirs(work_dir, exist_ok=True)
        draft_uploads = _normalize_uploads(draft_file, "产地证PDF")
        packing_uploads = _normalize_uploads(packing_file, "Packing List PDF")
        draft_paths = _save_pdf_uploads(
            draft_uploads,
            work_dir,
            "draft",
            "产地证PDF",
            request_id=request_id,
            file_role="draft_pdf",
        )
        packing_paths = _save_pdf_uploads(
            packing_uploads,
            work_dir,
            "packing",
            "Packing List PDF",
            request_id=request_id,
            file_role="packing_pdf",
        )

        if len(draft_paths) == 1 and len(packing_paths) == 1:
            result = await run_in_threadpool(
                draft_packing_compare_module.process_files,
                draft_pdf_path=draft_paths[0],
                packing_pdf_path=packing_paths[0],
                output_dir=work_dir,
                request_id=request_id,
            )
        else:
            result = await run_in_threadpool(
                draft_packing_compare_module.process_file_batches,
                draft_pdf_paths=draft_paths,
                packing_pdf_paths=packing_paths,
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
            "group_count": result["group_count"],
            "issue_count": result["issue_count"],
            "mismatch_count": result["mismatch_count"],
            "missing_field_count": result["missing_field_count"],
            "draft_count": result["draft_count"],
            "packing_count": result["packing_count"],
            "sheet_count": result.get("sheet_count", 1),
            "draft_file_count": result.get("draft_file_count", len(draft_paths)),
            "packing_file_count": result.get("packing_file_count", len(packing_paths)),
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
                    input_files=[*draft_paths, *packing_paths],
                    output_file=output_filename,
                    summary=[
                        {"label": "核对组数", "value": result["group_count"]},
                        {"label": "问题数", "value": result["issue_count"]},
                        {"label": "不一致数", "value": result["mismatch_count"]},
                        {"label": "缺失字段数", "value": result["missing_field_count"]},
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
async def download_draft_packing_compare_result(filename: str):
    """下载 PDF核对结果。"""

    file_path = _download_path(filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="文件不存在")

    return FileResponse(
        file_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename,
    )
