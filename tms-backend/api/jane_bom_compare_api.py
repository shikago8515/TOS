# -*- coding: utf-8 -*-
"""
Jane PRODUCTION 核对 API Router
"""

import logging
import os
import shutil
from typing import List, Optional, Set
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from api.jane_schemas import JaneBomCompareProcessResponse
from modules.jane_bom_compare_module import JaneBomCompareModule
from utils.excel_legacy_conversion import ALLOWED_EXCEL_EXTENSIONS
from utils.excel_result_history import archive_process_output_history
from utils.excel_upload_backup import ExcelUploadBackupContext
from utils.file_utils import copy_upload_to_path
from utils.public_error_utils import public_failure_payload, sanitize_public_logs, sanitize_public_text
from utils.request_identity import DataScope, require_portal_data_scope


router = APIRouter(prefix="/jane-bom-compare", tags=["Jane-PRODUCTION核对"])
jane_bom_compare_module = JaneBomCompareModule()
logger = logging.getLogger(__name__)
PROCESSING_ERROR_MESSAGE = "处理失败，请查看诊断日志或稍后重试"
MODULE_ID = "jane-bom-compare"

UPLOAD_DIR = os.path.join(
    os.environ.get("TMS_BACKEND_DATA_DIR", os.path.join(os.path.dirname(__file__), "..")),
    "uploads",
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
    output_path = os.path.abspath(output_path)
    output_filename = os.path.basename(output_path)
    upload_output_path = os.path.join(UPLOAD_DIR, output_filename)
    if os.path.abspath(os.path.dirname(output_path)) != os.path.abspath(UPLOAD_DIR):
        shutil.copy2(output_path, upload_output_path)
    return output_filename


@router.post(
    "/process",
    response_model=JaneBomCompareProcessResponse,
    response_model_exclude_none=True,
)
async def process_jane_bom_compare(
    production_file: UploadFile = File(...),
    bom_summary_file: Optional[UploadFile] = File(None),
    bom_files: Optional[List[UploadFile]] = File(None),
    output_dir: Optional[str] = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
    """处理 Jane PRODUCTION 核对。"""

    if bom_summary_file is None and not bom_files:
        raise HTTPException(status_code=400, detail="请上传 BOM汇总 文件")

    request_id = uuid4().hex
    work_dir = os.path.join(UPLOAD_DIR, f"jane_bom_compare_{request_id}")
    os.makedirs(work_dir, exist_ok=True)

    try:
        production_name = _validate_excel_filename(
            production_file.filename,
            ALLOWED_EXCEL_EXTENSIONS,
            "T1 PRODUCTION 文件",
        )
        production_path = os.path.join(work_dir, production_name)
        _copy_upload(
            production_file,
            production_path,
            backup_context=_backup_context(
                production_file,
                production_name,
                request_id=request_id,
                file_role="production",
            ),
        )

        if bom_summary_file is not None:
            bom_summary_name = _validate_excel_filename(
                bom_summary_file.filename,
                ALLOWED_EXCEL_EXTENSIONS,
                "BOM汇总 文件",
            )
            bom_source = os.path.join(work_dir, bom_summary_name)
            _copy_upload(
                bom_summary_file,
                bom_source,
                backup_context=_backup_context(
                    bom_summary_file,
                    bom_summary_name,
                    request_id=request_id,
                    file_role="bom_summary",
                ),
            )
        else:
            bom_source = []
            for bom_file in bom_files or []:
                bom_name = _validate_excel_filename(
                    bom_file.filename,
                    ALLOWED_EXCEL_EXTENSIONS,
                    "BOM 文件",
                )
                bom_path = os.path.join(work_dir, bom_name)
                _copy_upload(
                    bom_file,
                    bom_path,
                    backup_context=_backup_context(
                        bom_file,
                        bom_name,
                        request_id=request_id,
                        file_role="bom",
                    ),
                )
                bom_source.append(bom_path)

        target_output_dir = output_dir if output_dir else UPLOAD_DIR
        result = await run_in_threadpool(
            jane_bom_compare_module.process_reports,
            production_path,
            bom_source,
            target_output_dir,
        )
        if result["success"] and result["output_path"]:
            output_path = str(result["output_path"])
            output_filename = _copy_output_to_upload_dir(output_path)
            path_aliases = [(output_path, output_filename), (production_path, production_name)]
            if isinstance(bom_source, str):
                path_aliases.append((bom_source, os.path.basename(bom_source)))
            else:
                path_aliases.extend((path, os.path.basename(path)) for path in bom_source)
            return {
                "success": True,
                "message": sanitize_public_text(result["message"], path_aliases=path_aliases),
                "logs": sanitize_public_logs(result["logs"], path_aliases=path_aliases),
                "bom_count": result["bom_count"],
                "bom_material_row_count": result["bom_material_row_count"],
                "checked_row_count": result["checked_row_count"],
                "mismatch_cell_count": result["mismatch_cell_count"],
                "inconsistent_group_count": result["inconsistent_group_count"],
                "extra_material_row_count": result["extra_material_row_count"],
                "missing_row_count": result["missing_row_count"],
                "rate_row_count": result["rate_row_count"],
                "no_bom_key_count": result["no_bom_key_count"],
                "output_file": output_filename,
                **archive_process_output_history(
                    upload_dir=UPLOAD_DIR,
                    module_id=MODULE_ID,
                    request_id=request_id,
                    output_filename=output_filename,
                    data_scope=scope,
                ),
            }

        failure_aliases = [(production_path, production_name)]
        if isinstance(bom_source, str):
            failure_aliases.append((bom_source, os.path.basename(bom_source)))
        else:
            failure_aliases.extend((path, os.path.basename(path)) for path in bom_source)
        return public_failure_payload(result, path_aliases=failure_aliases)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Jane PRODUCTION compare processing failed")
        raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


@router.get("/download/{filename}")
async def download_jane_bom_compare_result(filename: str):
    """下载 Jane PRODUCTION 核对结果。"""

    file_path = _download_path(filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="文件不存在")

    return FileResponse(
        file_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename,
    )
