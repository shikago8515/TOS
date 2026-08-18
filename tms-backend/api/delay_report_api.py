"""FastAPI router for the persistent Delay Report ledger."""

from __future__ import annotations

import hashlib
import logging
import os
import threading
import time
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from api.delay_report_schemas import (
    DelayReportBatchRequest,
    DelayReportImportCommitRequest,
    DelayReportImportPreviewRequest,
    DelayReportMappingProfileRequest,
)
from modules.delay_report_module import (
    DELAY_REPORT_FIELDS,
    DETAIL_REASON_OPTIONS,
    SUPPLIER_CONFIRMED_OPTIONS,
    build_delay_report_workbook,
    inspect_delay_report_workbook,
    preview_delay_report_import,
)
from utils.delay_report_store import (
    DelayReportOptimisticLockError,
    commit_delay_report_import,
    delete_mapping_profile,
    list_delay_report_filter_options,
    list_delay_reports,
    list_mapping_profiles,
    save_delay_report_batch,
    save_mapping_profile,
)
from utils.file_utils import copy_upload_to_path, validate_upload_filename


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/delay-reports", tags=["Delay Report"])

BACKEND_DATA_DIR = Path(
    os.environ.get("TMS_BACKEND_DATA_DIR", Path(__file__).resolve().parents[1])
).resolve()
IMPORT_SESSION_DIR = BACKEND_DATA_DIR / "uploads" / "delay-report-import-sessions"
IMPORT_SESSION_DIR.mkdir(parents=True, exist_ok=True)
IMPORT_SESSION_TTL_SECONDS = 30 * 60


@dataclass
class DelayReportImportSession:
    upload_token: str
    file_path: Path
    source_file_name: str
    source_file_sha256: str
    expires_at: float
    preview_config: dict[str, Any] | None = None
    normalized_rows: list[dict[str, Any]] | None = None


_import_sessions: dict[str, DelayReportImportSession] = {}
_import_sessions_lock = threading.Lock()


def _file_sha256(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def _remove_import_session(upload_token: str) -> None:
    with _import_sessions_lock:
        session = _import_sessions.pop(upload_token, None)
    if session is not None:
        session.file_path.unlink(missing_ok=True)


def _cleanup_expired_sessions() -> None:
    now = time.monotonic()
    with _import_sessions_lock:
        expired_tokens = [token for token, session in _import_sessions.items() if session.expires_at <= now]
    for token in expired_tokens:
        _remove_import_session(token)


def _get_import_session(upload_token: str) -> DelayReportImportSession:
    _cleanup_expired_sessions()
    with _import_sessions_lock:
        session = _import_sessions.get(upload_token)
    if session is None or not session.file_path.is_file():
        raise HTTPException(status_code=404, detail="上传会话已失效，请重新上传 Excel")
    if _file_sha256(session.file_path) != session.source_file_sha256:
        _remove_import_session(upload_token)
        raise HTTPException(status_code=409, detail="上传文件状态已变化，请重新上传")
    return session


@router.get("")
def get_delay_reports(
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=500),
    search: str = Query("", max_length=255),
    factory_code: list[str] = Query(default=[]),
    po_number: list[str] = Query(default=[]),
    new_podd_from: str | None = Query(default=None),
    new_podd_to: str | None = Query(default=None),
    t2_name: list[str] = Query(default=[]),
    supplier_confirmed: list[str] = Query(default=[]),
    sort_by: str = Query("updated_at"),
    sort_order: str = Query("desc"),
) -> dict[str, Any]:
    try:
        return list_delay_reports(
            page=page,
            page_size=page_size,
            search=search,
            factory_codes=factory_code,
            po_numbers=po_number,
            new_podd_from=new_podd_from,
            new_podd_to=new_podd_to,
            t2_names=t2_name,
            supplier_confirmed=supplier_confirmed,
            sort_by=sort_by,
            sort_order=sort_order,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/filter-options")
def get_delay_report_filter_options() -> dict[str, Any]:
    result = list_delay_report_filter_options()
    result["detail_reasons"] = [
        {"label": option.label, "code": option.code}
        for option in DETAIL_REASON_OPTIONS
    ]
    result["supplier_confirmed_options"] = list(SUPPLIER_CONFIRMED_OPTIONS)
    result["fields"] = [
        {
            "key": field.key,
            "label": field.label,
            "group": field.group,
            "data_type": field.data_type,
            "required": field.required,
        }
        for field in DELAY_REPORT_FIELDS
    ]
    return result


@router.post("/batch")
def post_delay_report_batch(
    request: DelayReportBatchRequest,
    actor: str = Header(default="tos-user", alias="X-TOS-User"),
) -> dict[str, int]:
    try:
        return save_delay_report_batch(request.model_dump(mode="json"), (actor or "tos-user").strip()[:96])
    except DelayReportOptimisticLockError as exc:
        raise HTTPException(status_code=409, detail="记录已被其他用户修改，请刷新后重新处理") from exc


@router.get("/export")
def export_delay_reports(
    search: str = Query("", max_length=255),
    factory_code: list[str] = Query(default=[]),
    po_number: list[str] = Query(default=[]),
    new_podd_from: str | None = Query(default=None),
    new_podd_to: str | None = Query(default=None),
    t2_name: list[str] = Query(default=[]),
    supplier_confirmed: list[str] = Query(default=[]),
) -> StreamingResponse:
    result = list_delay_reports(
        page=1,
        page_size=5000,
        search=search,
        factory_codes=factory_code,
        po_numbers=po_number,
        new_podd_from=new_podd_from,
        new_podd_to=new_podd_to,
        t2_names=t2_name,
        supplier_confirmed=supplier_confirmed,
        sort_by="updated_at",
        sort_order="desc",
    )
    content = build_delay_report_workbook(result["items"])
    return StreamingResponse(
        BytesIO(content),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="delay-report.xlsx"'},
    )


@router.post("/import/inspect")
async def inspect_delay_report_import(
    excel_file: UploadFile = File(...),
    sheet_name: str | None = Form(default=None),
    header_row: int | None = Form(default=None, ge=1, le=10000),
) -> dict[str, Any]:
    upload_token = uuid4().hex
    target_path = IMPORT_SESSION_DIR / f"{upload_token}.xlsx"
    try:
        safe_name = validate_upload_filename(excel_file.filename, {".xlsx"}, "Delay Report Excel")
        await run_in_threadpool(copy_upload_to_path, excel_file, str(target_path))
        source_hash = await run_in_threadpool(_file_sha256, target_path)
        inspection = await run_in_threadpool(
            inspect_delay_report_workbook,
            target_path,
            sheet_name=sheet_name,
            header_row=header_row,
        )
        session = DelayReportImportSession(
            upload_token=upload_token,
            file_path=target_path,
            source_file_name=safe_name,
            source_file_sha256=source_hash,
            expires_at=time.monotonic() + IMPORT_SESSION_TTL_SECONDS,
        )
        with _import_sessions_lock:
            _import_sessions[upload_token] = session
        return {"upload_token": upload_token, **inspection}
    except ValueError as exc:
        target_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except HTTPException:
        target_path.unlink(missing_ok=True)
        raise
    except Exception as exc:
        target_path.unlink(missing_ok=True)
        logger.exception("Delay Report workbook inspection failed")
        raise HTTPException(status_code=400, detail="Excel 文件无法读取，请检查文件格式和内容") from exc
    finally:
        await excel_file.close()


@router.post("/import/preview")
async def preview_delay_report_import_api(request: DelayReportImportPreviewRequest) -> dict[str, Any]:
    session = _get_import_session(request.upload_token)
    try:
        preview = await run_in_threadpool(
            preview_delay_report_import,
            session.file_path,
            sheet_name=request.sheet_name,
            header_row=request.header_row,
            mapping=request.mapping,
            duplicate_mode=request.duplicate_mode,
            match_fields=request.match_fields,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    normalized_rows = list(preview.pop("normalized_rows"))
    session.preview_config = request.model_dump()
    session.normalized_rows = normalized_rows if preview["commit_ready"] else None
    session.expires_at = time.monotonic() + IMPORT_SESSION_TTL_SECONDS
    return preview


@router.post("/import/commit")
async def commit_delay_report_import_api(
    request: DelayReportImportCommitRequest,
    actor: str = Header(default="tos-user", alias="X-TOS-User"),
) -> dict[str, Any]:
    session = _get_import_session(request.upload_token)
    if session.preview_config is None or session.normalized_rows is None:
        raise HTTPException(status_code=409, detail="请先完成无错误的数据预览")
    config = session.preview_config
    batch_id = uuid4().hex
    try:
        result = await run_in_threadpool(
            commit_delay_report_import,
            rows=session.normalized_rows,
            duplicate_mode=config["duplicate_mode"],
            match_fields=config["match_fields"],
            import_metadata={
                "batch_id": batch_id,
                "source_file_name": session.source_file_name,
                "source_file_sha256": session.source_file_sha256,
                "sheet_name": config["sheet_name"],
                "header_row": config["header_row"],
                "mapping": config["mapping"],
            },
            actor=(actor or "tos-user").strip()[:96],
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    _remove_import_session(request.upload_token)
    return result


@router.get("/mapping-profiles")
def get_delay_report_mapping_profiles() -> list[dict[str, Any]]:
    return list_mapping_profiles()


@router.post("/mapping-profiles")
def post_delay_report_mapping_profile(
    request: DelayReportMappingProfileRequest,
    actor: str = Header(default="tos-user", alias="X-TOS-User"),
) -> dict[str, Any]:
    try:
        return save_mapping_profile(request.model_dump(), (actor or "tos-user").strip()[:96])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/mapping-profiles/{profile_id}")
def remove_delay_report_mapping_profile(profile_id: int) -> dict[str, bool]:
    if profile_id <= 0:
        raise HTTPException(status_code=400, detail="映射方案编号无效")
    if not delete_mapping_profile(profile_id):
        raise HTTPException(status_code=404, detail="映射方案不存在")
    return {"deleted": True}
