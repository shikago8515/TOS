# -*- coding: utf-8 -*-
"""
Jane-BOM 汇总 API Router
"""

import logging
import os
import shutil
from typing import List, Optional, Set
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from api.jane_schemas import JaneBomSummaryProcessResponse
from modules.jane_bom_summary_module import JaneBomSummaryModule
from utils.excel_legacy_conversion import ALLOWED_EXCEL_EXTENSIONS
from utils.excel_result_history import archive_process_output_history
from utils.request_identity import DataScope, require_portal_data_scope
from utils.excel_upload_backup import ExcelUploadBackupContext
from utils.file_utils import copy_upload_to_path
from utils.public_error_utils import public_failure_payload, sanitize_public_logs, sanitize_public_text


router = APIRouter(prefix="/jane-bom-summary", tags=["Jane-BOM汇总"])
jane_bom_summary_module = JaneBomSummaryModule()
logger = logging.getLogger(__name__)
PROCESSING_ERROR_MESSAGE = "处理失败，请查看诊断日志或稍后重试"
MODULE_ID = "jane-bom-summary"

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
    output_path = os.path.abspath(output_path)
    output_filename = os.path.basename(output_path)
    upload_output_path = os.path.join(UPLOAD_DIR, output_filename)
    if os.path.abspath(os.path.dirname(output_path)) != os.path.abspath(UPLOAD_DIR):
        shutil.copy2(output_path, upload_output_path)
    return output_filename


@router.post(
    "/process",
    response_model=JaneBomSummaryProcessResponse,
    response_model_exclude_none=True,
)
async def process_jane_bom_summary(
    bom_files: List[UploadFile] = File(...),
    pack_file: UploadFile = File(...),
    output_dir: Optional[str] = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
    """处理 Jane-BOM 汇总。"""

    if not bom_files:
        raise HTTPException(status_code=400, detail="请至少上传 1 个 BOM 文件")

    request_id = uuid4().hex
    work_dir = os.path.join(UPLOAD_DIR, f"jane_bom_summary_{request_id}")
    os.makedirs(work_dir, exist_ok=True)
    bom_paths: List[str] = []

    try:
        for bom_file in bom_files:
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
            bom_paths.append(bom_path)

        pack_name = _validate_excel_filename(
            pack_file.filename,
            ALLOWED_EXCEL_EXTENSIONS,
            "Pack 文件",
        )
        pack_path = os.path.join(work_dir, pack_name)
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

        target_output_dir = output_dir if output_dir else UPLOAD_DIR
        result = await run_in_threadpool(
            jane_bom_summary_module.process_reports,
            bom_paths,
            pack_path,
            target_output_dir,
        )
        if result["success"] and result["output_path"]:
            output_path = str(result["output_path"])
            output_filename = _copy_output_to_upload_dir(output_path)
            path_aliases = (
                [(output_path, output_filename), (pack_path, pack_name)]
                + [(path, os.path.basename(path)) for path in bom_paths]
            )
            return {
                "success": True,
                "message": sanitize_public_text(result["message"], path_aliases=path_aliases),
                "logs": sanitize_public_logs(result["logs"], path_aliases=path_aliases),
                "bom_count": result["bom_count"],
                "row_count": result["row_count"],
                "output_file": output_filename,
                **archive_process_output_history(
                    upload_dir=UPLOAD_DIR,
                    module_id=MODULE_ID,
                    request_id=request_id,
                    output_filename=output_filename,
                    data_scope=scope,
                ),
            }

        return public_failure_payload(
            result,
            path_aliases=[(pack_path, pack_name)] + [(path, os.path.basename(path)) for path in bom_paths],
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Jane BOM summary processing failed")
        raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


@router.get("/download/{filename}")
async def download_jane_bom_summary_result(filename: str):
    """下载 Jane-BOM 汇总结果。"""

    file_path = _download_path(filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="文件不存在")

    return FileResponse(
        file_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename,
    )
