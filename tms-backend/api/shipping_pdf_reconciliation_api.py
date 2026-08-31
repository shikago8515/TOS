# -*- coding: utf-8 -*-
"""VENT / YUEN TAI+XO Shipping PDF 结果核对 API。"""

from __future__ import annotations

import logging
import os
import shutil
from pathlib import Path
from time import monotonic
from typing import NoReturn
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from api.shipping_pdf_reconciliation_schemas import ShippingPdfReconciliationResponse
from modules.shipping_pdf_reconciliation_module import (
    ShippingPdfReconciliationError,
    ShippingPdfReconciliationModule,
)
from utils.excel_legacy_conversion import ALLOWED_EXCEL_EXTENSIONS
from utils.excel_result_history import (
    archive_process_output_history,
    build_process_history_success_record,
    record_process_history_failure,
)
from utils.excel_upload_backup import ExcelUploadBackupContext
from utils.file_utils import (
    backup_saved_upload_path,
    copy_upload_to_path,
    resolve_download_path,
    validate_upload_filename,
)
from utils.request_identity import DataScope, require_portal_data_scope


router = APIRouter(
    prefix="/shipping-pdf-reconciliation",
    tags=["Shipping PDF Reconciliation"],
)
logger = logging.getLogger(__name__)

MODULE_ID = "shipping-pdf-reconciliation"
ALLOWED_SOURCE_MODULE_IDS = {"shipping-automation", "xinlongtai-shipping-automation"}
ALLOWED_TRIGGER_MODES = {"automatic", "manual"}
MAX_EXCEL_FILE_BYTES = 50 * 1024 * 1024
MAX_PDF_FILE_BYTES = 25 * 1024 * 1024
MAX_TOTAL_PDF_BYTES = 200 * 1024 * 1024
MAX_PDF_FILES = 100
PROCESSING_ERROR_MESSAGE = "PDF 结果核对失败，请稍后重试或使用手工入口重新上传文件。"


def _record_failed_process(
    *,
    request_id: str,
    message: str,
    started_at: float,
    scope: DataScope,
) -> None:
    try:
        record_process_history_failure(
            module_id=MODULE_ID,
            request_id=request_id,
            message=message,
            duration_ms=max(0, int((monotonic() - started_at) * 1000)),
            data_scope=scope,
        )
    except Exception:
        # 统计写入失败不能覆盖原始业务错误；详细原因只进入受控日志。
        logger.warning(
            "Shipping PDF reconciliation failure history could not be saved: request_id=%s",
            request_id,
            exc_info=True,
        )

UPLOAD_DIR = os.path.join(
    os.environ.get("TMS_BACKEND_DATA_DIR", os.path.join(os.path.dirname(__file__), "..")),
    "uploads",
)
os.makedirs(UPLOAD_DIR, exist_ok=True)

shipping_pdf_reconciliation_module = ShippingPdfReconciliationModule()


@router.post(
    "/process",
    response_model=ShippingPdfReconciliationResponse,
    response_model_exclude_none=True,
)
async def process_shipping_pdf_reconciliation(
    excel_file: UploadFile = File(...),
    pdf_files: list[UploadFile] | None = File(None),
    source_module_id: str = Form("shipping-automation"),
    source_batch_id: str = Form(""),
    source_attempt_id: str = Form(""),
    trigger_mode: str = Form("manual"),
    expected_pdf_count: int = Form(0),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, object]:
    request_id = uuid4().hex
    started_at = monotonic()
    work_dir = Path(UPLOAD_DIR) / f"shipping_pdf_reconciliation_{request_id}"

    try:
        normalized_source_module_id = source_module_id.strip()
        if normalized_source_module_id not in ALLOWED_SOURCE_MODULE_IDS:
            raise HTTPException(status_code=400, detail="PDF 核对来源模块无效。")
        normalized_trigger_mode = trigger_mode.strip().lower()
        if normalized_trigger_mode not in ALLOWED_TRIGGER_MODES:
            raise HTTPException(status_code=400, detail="PDF 核对触发方式无效。")

        uploads = list(pdf_files or [])
        if not uploads:
            raise HTTPException(status_code=400, detail="请至少上传一份 PDF。")
        if len(uploads) > MAX_PDF_FILES:
            raise HTTPException(status_code=400, detail=f"一次最多核对 {MAX_PDF_FILES} 份 PDF。")

        if expected_pdf_count < 0:
            raise HTTPException(status_code=400, detail="expected_pdf_count 不能小于 0。")
        if (
            normalized_trigger_mode == "automatic"
            and expected_pdf_count > 0
            and len(uploads) != expected_pdf_count
        ):
            raise HTTPException(
                status_code=400,
                detail=(
                    f"自动核对 PDF 文件不完整：预期 {expected_pdf_count} 份，"
                    f"实际收到 {len(uploads)} 份。请保持本机执行器运行后重试。"
                ),
            )

        work_dir.mkdir(parents=True, exist_ok=True)
        excel_name = _validate_excel_upload(excel_file)
        await _validate_upload_size(
            excel_file,
            maximum_bytes=MAX_EXCEL_FILE_BYTES,
            detail="Excel 文件不能超过 50 MB。",
        )
        excel_path = work_dir / excel_name
        copy_upload_to_path(
            excel_file,
            str(excel_path),
            backup_context=ExcelUploadBackupContext(
                module_id=MODULE_ID,
                request_id=request_id,
                file_role="source_excel",
                original_filename=excel_name,
                content_type=excel_file.content_type or "",
            ),
        )

        pdf_paths = await _save_pdf_uploads(
            uploads,
            work_dir,
            request_id=request_id,
        )
        result = await run_in_threadpool(
            shipping_pdf_reconciliation_module.process,
            excel_path=excel_path,
            pdf_paths=pdf_paths,
            output_dir=UPLOAD_DIR,
            source_module_id=normalized_source_module_id,
            merge_with_source=normalized_trigger_mode == "automatic",
            request_id=request_id,
        )
        context_note = ""
        if source_batch_id.strip() or source_attempt_id.strip():
            context_note = "，并已关联本次自动化批次"
        completion_message = (
            f"PDF 核对完成：通过 {result.passed_count}，异常 {result.failed_count}{context_note}。"
        )
        result_summary = result.summary_dict()
        archive_payload = archive_process_output_history(
            upload_dir=UPLOAD_DIR,
            module_id=MODULE_ID,
            request_id=request_id,
            output_filename=result.output_filename,
            data_scope=scope,
            history_record=build_process_history_success_record(
                module_name=MODULE_ID,
                duration_ms=int((monotonic() - started_at) * 1000),
                message=completion_message,
                input_files=[excel_name, *[path.name for path in pdf_paths]],
                output_file=result.output_filename,
                summary=[
                    {"label": "Excel 发票数", "value": result.excel_invoice_count},
                    {"label": "PDF 文件数", "value": result.pdf_file_count},
                    {"label": "通过数", "value": result.passed_count},
                    {"label": "异常数", "value": result.failed_count},
                ],
            ),
        )
        return {
            "success": True,
            "message": completion_message,
            "request_id": request_id,
            "source_module_id": normalized_source_module_id,
            "trigger_mode": normalized_trigger_mode,
            "output_file": result.output_filename,
            "download_path": f"/api/shipping-pdf-reconciliation/download/{result.output_filename}",
            "summary": result_summary,
            "rows": [row.as_dict() for row in result.rows],
            **archive_payload,
        }
    except HTTPException as exc:
        _record_failed_process(
            request_id=request_id,
            message=str(exc.detail),
            started_at=started_at,
            scope=scope,
        )
        raise
    except ShippingPdfReconciliationError as exc:
        _record_failed_process(
            request_id=request_id,
            message=str(exc),
            started_at=started_at,
            scope=scope,
        )
        raise HTTPException(status_code=400, detail=str(exc)) from exc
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
async def download_shipping_pdf_reconciliation_result(filename: str) -> FileResponse:
    try:
        file_path = resolve_download_path(UPLOAD_DIR, filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="核对结果文件不存在或已清理。")
    return FileResponse(
        file_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename,
    )


def _validate_excel_upload(upload: UploadFile) -> str:
    try:
        return validate_upload_filename(upload.filename, ALLOWED_EXCEL_EXTENSIONS, "Excel 文件")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def _validate_upload_size(
    upload: UploadFile,
    *,
    maximum_bytes: int,
    detail: str,
) -> None:
    total_bytes = 0
    await upload.seek(0)
    while True:
        chunk = await upload.read(1024 * 1024)
        if not chunk:
            break
        total_bytes += len(chunk)
        if total_bytes > maximum_bytes:
            await upload.seek(0)
            raise HTTPException(status_code=413, detail=detail)
    await upload.seek(0)


async def _save_pdf_uploads(
    uploads: list[UploadFile],
    work_dir: Path,
    *,
    request_id: str,
) -> list[Path]:
    saved_paths: list[Path] = []
    total_bytes = 0
    used_names: set[str] = set()
    for index, upload in enumerate(uploads, 1):
        try:
            safe_name = validate_upload_filename(upload.filename, {".pdf"}, "PDF 文件")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        unique_name = _unique_upload_name(safe_name, used_names, index)
        target_path = work_dir / unique_name
        file_bytes = 0
        await upload.seek(0)
        with target_path.open("wb") as target:
            while True:
                chunk = await upload.read(1024 * 1024)
                if not chunk:
                    break
                file_bytes += len(chunk)
                total_bytes += len(chunk)
                if file_bytes > MAX_PDF_FILE_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=f"PDF“{safe_name}”不能超过 25 MB。",
                    )
                if total_bytes > MAX_TOTAL_PDF_BYTES:
                    raise HTTPException(status_code=413, detail="本次 PDF 总大小不能超过 200 MB。")
                target.write(chunk)
        if file_bytes <= 0:
            raise HTTPException(status_code=400, detail=f"PDF“{safe_name}”内容为空。")
        backup_saved_upload_path(
            str(target_path),
            ExcelUploadBackupContext(
                module_id=MODULE_ID,
                request_id=request_id,
                file_role="source_pdf",
                original_filename=safe_name,
                content_type=getattr(upload, "content_type", "") or "application/pdf",
            ),
        )
        saved_paths.append(target_path)
    return saved_paths


def _unique_upload_name(safe_name: str, used_names: set[str], index: int) -> str:
    lowered = safe_name.lower()
    if lowered not in used_names:
        used_names.add(lowered)
        return safe_name
    path = Path(safe_name)
    candidate = f"{path.stem}-{index}{path.suffix.lower()}"
    serial = index
    while candidate.lower() in used_names:
        serial += 1
        candidate = f"{path.stem}-{serial}{path.suffix.lower()}"
    used_names.add(candidate.lower())
    return candidate


def _raise_processing_error(exc: Exception) -> NoReturn:
    logger.exception("Shipping PDF reconciliation failed")
    raise HTTPException(status_code=500, detail=PROCESSING_ERROR_MESSAGE) from exc
