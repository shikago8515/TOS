from __future__ import annotations

import logging
import os
import shutil
from time import perf_counter
from typing import List, NoReturn, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse

from api.jessca_schemas import JesscaPackingGoodsDescriptionResponse
from modules.jessca_packing_goods_description_module import JesscaPackingGoodsDescriptionModule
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


router = APIRouter(prefix="/jessca/packing-goods-description-check", tags=["Jessca"])
logger = logging.getLogger(__name__)
jessca_packing_goods_description_module = JesscaPackingGoodsDescriptionModule()

ALLOWED_PDF_EXTENSIONS = {".pdf"}
MODULE_ID = "jessca-packing-goods-description-check"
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
    logger.exception("Jessca packing goods description processing failed")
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


def _save_packing_uploads(
    files: List[UploadFile],
    work_dir: str,
    *,
    request_id: str,
) -> List[str]:
    paths: list[str] = []
    multiple_files = len(files) > 1
    for index, upload in enumerate(files, start=1):
        safe_name = _validate_pdf_filename(upload.filename, "Packing List PDF")
        prefix = f"{index}_" if multiple_files else "packing_"
        file_path = os.path.join(work_dir, f"{prefix}{safe_name}")
        copy_upload_to_path(
            upload,
            file_path,
            backup_context=ExcelUploadBackupContext(
                module_id=MODULE_ID,
                request_id=request_id,
                file_role="packing_pdf",
                original_filename=safe_name,
                content_type=getattr(upload, "content_type", "") or "application/pdf",
            ),
        )
        paths.append(file_path)
    return paths


@router.post("/process", response_model=JesscaPackingGoodsDescriptionResponse)
async def process_jessca_packing_goods_description_check(
    packing_file: List[UploadFile] = File(...),
    scope: DataScope = Depends(require_portal_data_scope),
):
    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"jessca_packing_goods_description_{request_id}")
    try:
        os.makedirs(work_dir, exist_ok=True)
        packing_paths = _save_packing_uploads(
            packing_file,
            work_dir,
            request_id=request_id,
        )
        result = jessca_packing_goods_description_module.process_pdfs(
            packing_paths,
            UPLOAD_DIR,
            request_id=request_id,
        )
        output_path = result["output_path"]
        output_filename = _copy_output_to_upload_dir(output_path)
        return {
            "success": True,
            "message": sanitize_output_reference(result.get("message", ""), output_path, output_filename),
            "logs": sanitize_output_logs(result.get("logs", []), output_path, output_filename),
            "output_file": output_filename,
            "file_count": result.get("file_count", 0),
            "record_count": result.get("record_count", 0),
            "ok_count": result.get("ok_count", 0),
            "missing_count": result.get("missing_count", 0),
            "unrecognized_count": result.get("unrecognized_count", 0),
            "issue_count": result.get("issue_count", 0),
            **archive_process_output_history(
                upload_dir=UPLOAD_DIR,
                module_id=MODULE_ID,
                request_id=request_id,
                output_filename=output_filename,
                data_scope=scope,
                history_record=build_process_history_success_record(
                    module_name=MODULE_ID,
                    duration_ms=int((perf_counter() - started_at) * 1000),
                    message=result.get("message", "处理完成"),
                    input_files=[os.path.basename(path) for path in packing_paths],
                    output_file=output_filename,
                    summary=[
                        {"label": "文件数", "value": result.get("file_count", 0)},
                        {"label": "记录数", "value": result.get("record_count", 0)},
                        {"label": "缺失数", "value": result.get("missing_count", 0)},
                        {"label": "问题数", "value": result.get("issue_count", 0)},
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
async def download_jessca_packing_goods_description_check_result(filename: str):
    file_path = _download_path(filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="文件不存在")

    return FileResponse(
        file_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename,
    )
