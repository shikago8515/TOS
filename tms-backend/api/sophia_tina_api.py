
# -*- coding: utf-8 -*-
"""
Sophia & Tina API Router
"""

import logging
import os
import shutil
from time import perf_counter
from typing import List, NoReturn, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from api.sophia_tina_schemas import SophiaTinaProcessResponse

# 导入模块
import sys
sys.path.append(os.path.join(os.path.dirname(__file__), '..'))
from modules.sophia_tina_module import SophiaTinaModule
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
    validate_upload_filename,
)
from utils.public_error_utils import public_failure_payload, sanitize_public_logs, sanitize_public_text


router = APIRouter(prefix="/sophia-tina", tags=["Sophia & Tina"])
st_module = SophiaTinaModule()
logger = logging.getLogger(__name__)

MODULE_ID = "sophia-tina"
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
    logger.exception("Sophia/Tina processing failed")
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


def _save_uploads(
    files: List[UploadFile],
    work_dir: str,
    label: str,
    *,
    request_id: str,
    file_role: str,
) -> List[str]:
    paths = []
    for index, upload in enumerate(files, start=1):
        safe_name = _validate_excel_filename(upload.filename, label)
        file_path = os.path.join(work_dir, f"{index}_{safe_name}")
        copy_upload_to_path(
            upload,
            file_path,
            backup_context=_backup_context(
                upload,
                safe_name,
                request_id=request_id,
                file_role=file_role,
            ),
        )
        paths.append(file_path)

    return paths


@router.post(
    "/process",
    response_model=SophiaTinaProcessResponse,
    response_model_exclude_none=True,
)
async def process_sophia_tina(
    tms_files: List[UploadFile] = File(...),
    tms_price_files: Optional[List[UploadFile]] = File(None),
    article_files: Optional[List[UploadFile]] = File(None),
    price_files: List[UploadFile] = File(...),
    pack_files: Optional[List[UploadFile]] = File(None),
    allocation_files: Optional[List[UploadFile]] = File(None),
    shipment_method_files: Optional[List[UploadFile]] = File(None),
    output_dir: Optional[str] = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
    """
    处理 Sophia & Tina 报表生成
    """

    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"sophia_tina_process_{request_id}")
    try:
        os.makedirs(work_dir, exist_ok=True)
        tms_paths = _save_uploads(
            tms_files,
            work_dir,
            "TMS 文件",
            request_id=request_id,
            file_role="tms",
        )
        tms_price_uploads = tms_price_files or article_files or []
        if not tms_price_uploads:
            raise HTTPException(status_code=400, detail="请选择要上传的 TMS Price 文件")
        tms_price_paths = _save_uploads(
            tms_price_uploads,
            work_dir,
            "TMS Price 文件",
            request_id=request_id,
            file_role="tms_price",
        )
        price_paths = _save_uploads(
            price_files,
            work_dir,
            "Price 文件",
            request_id=request_id,
            file_role="price",
        )
        pack_paths = (
            _save_uploads(
                pack_files or [],
                work_dir,
                "Pack 文件",
                request_id=request_id,
                file_role="pack",
            )
            if pack_files
            else None
        )
        allocation_paths = (
            _save_uploads(
                allocation_files or [],
                work_dir,
                "Allocation Factory 文件",
                request_id=request_id,
                file_role="allocation",
            )
            if allocation_files
            else None
        )
        shipment_method_paths = (
            _save_uploads(
                shipment_method_files or [],
                work_dir,
                "Shipment Method 文件",
                request_id=request_id,
                file_role="shipment_method",
            )
            if shipment_method_files
            else None
        )

        result = st_module.process_reports(
            tms_paths, 
            tms_price_paths,
            price_paths, 
            pack_paths,
            work_dir,
            allocation_paths=allocation_paths,
            shipment_method_paths=shipment_method_paths,
            request_id=request_id,
        )
        input_path_aliases = [
            *((path, os.path.basename(upload.filename or path)) for path, upload in zip(tms_paths, tms_files)),
            *((path, os.path.basename(upload.filename or path)) for path, upload in zip(tms_price_paths, tms_price_uploads)),
            *((path, os.path.basename(upload.filename or path)) for path, upload in zip(price_paths, price_files)),
            *((path, os.path.basename(upload.filename or path)) for path, upload in zip(pack_paths or [], pack_files or [])),
            *((path, os.path.basename(upload.filename or path)) for path, upload in zip(allocation_paths or [], allocation_files or [])),
            *((path, os.path.basename(upload.filename or path)) for path, upload in zip(shipment_method_paths or [], shipment_method_files or [])),
        ]
        
        # 返回结果
        if result['success'] and result['output_path']:
            output_path = result['output_path']
            output_filename = _copy_output_to_upload_dir(output_path)
            path_aliases = [(output_path, output_filename), *input_path_aliases]
            return {
                "success": True,
                "message": sanitize_public_text(result['message'], path_aliases=path_aliases),
                "logs": sanitize_public_logs(result['logs'], path_aliases=path_aliases),
                "working_count": result['working_count'],
                "result_count": result.get('result_count', 0),
                "diagnostics_count": result.get('diagnostics_count', 0),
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
                        input_files=[alias[1] for alias in input_path_aliases],
                        output_file=output_filename,
                        summary=[
                            {"label": "Working 数量", "value": result["working_count"]},
                            {"label": "结果数量", "value": result.get("result_count", 0)},
                            {"label": "诊断数量", "value": result.get("diagnostics_count", 0)},
                        ],
                    ),
                ),
            }
        else:
            failure_payload = public_failure_payload(
                result,
                path_aliases=input_path_aliases,
            )
            _record_process_failure(
                request_id=request_id,
                started_at=started_at,
                message=failure_payload["message"],
                scope=scope,
            )
            return failure_payload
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
async def download_st_result(filename: str):
    """
    下载 Sophia & Tina 处理结果
    """
    file_path = _download_path(filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="文件不存在")
    
    return FileResponse(
        file_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename
    )
