# -*- coding: utf-8 -*-
"""
Jane PRODUCTION 核对 API Router
"""

import logging
import os
import shutil
from time import perf_counter
from typing import List, Optional, Set
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from api.jane_schemas import JaneBomCompareProcessResponse
from modules.jane_bom_compare_module import JaneBomCompareModule
from utils.excel_legacy_conversion import ALLOWED_EXCEL_EXTENSIONS
from utils.excel_result_history import (
    archive_process_output_history,
    build_process_history_success_record,
    record_process_history_failure,
)
from utils.excel_upload_backup import ExcelUploadBackupContext
from utils.file_utils import copy_output_to_directory, copy_upload_to_path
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
            "Jane PRODUCTION compare failure history could not be queued: request_id=%s",
            request_id,
            exc_info=True,
        )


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

    request_id = uuid4().hex
    started_at = perf_counter()
    work_dir = os.path.join(UPLOAD_DIR, f"jane_bom_compare_{request_id}")

    try:
        if bom_summary_file is None and not bom_files:
            raise HTTPException(status_code=400, detail="请上传 BOM汇总 文件")
        os.makedirs(work_dir, exist_ok=True)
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

        # 兼容接收旧 output_dir 字段，但结果只能写入受控下载目录。
        target_output_dir = work_dir
        result = await run_in_threadpool(
            jane_bom_compare_module.process_reports,
            production_path,
            bom_source,
            target_output_dir,
            request_id=request_id,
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
                    history_record=build_process_history_success_record(
                        module_name=MODULE_ID,
                        duration_ms=int((perf_counter() - started_at) * 1000),
                        message=result["message"],
                        input_files=[
                            production_name,
                            *(
                                [os.path.basename(bom_source)]
                                if isinstance(bom_source, str)
                                else [os.path.basename(path) for path in bom_source]
                            ),
                        ],
                        output_file=output_filename,
                        summary=[
                            {"label": "BOM 数量", "value": result["bom_count"]},
                            {"label": "核对行数", "value": result["checked_row_count"]},
                            {"label": "不一致单元格数", "value": result["mismatch_cell_count"]},
                            {"label": "缺失行数", "value": result["missing_row_count"]},
                        ],
                    ),
                ),
            }

        failure_aliases = [(production_path, production_name)]
        if isinstance(bom_source, str):
            failure_aliases.append((bom_source, os.path.basename(bom_source)))
        else:
            failure_aliases.extend((path, os.path.basename(path)) for path in bom_source)
        failure_payload = public_failure_payload(result, path_aliases=failure_aliases)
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
