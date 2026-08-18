from __future__ import annotations

import hashlib
import logging
import tempfile
import uuid
from collections.abc import Callable
from io import BytesIO
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import StreamingResponse

from api.oc_schemas import (
    AllStyleBatchPayload,
    AllStylePayload,
    FactoryCapacityBatchPayload,
    FactoryCapacityPayload,
    FactoryDirectoryBatchPayload,
    FactoryDirectoryPayload,
)
from modules.oc_master_data_module import (
    build_all_styles_workbook,
    build_factory_capacity_workbook,
    parse_all_styles_workbook,
    parse_factory_capacity_workbook,
)
from utils.oc_store import (
    bulk_upsert_all_styles,
    bulk_upsert_factory_capacities,
    create_all_style,
    create_factory_directory,
    create_factory_capacity,
    delete_all_style,
    delete_factory_directory,
    delete_factory_capacity,
    find_import_batch,
    list_all_styles,
    list_all_styles_summary,
    list_all_style_filter_options,
    list_factory_directory,
    list_factory_capacities,
    list_factory_capacity_filter_options,
    save_factory_capacities_batch,
    save_factory_directory_batch,
    save_all_styles_batch,
    update_all_style,
    update_factory_directory,
    update_factory_capacity,
)
from utils.request_identity import require_portal_data_scope


router = APIRouter(
    prefix="/oc-master-data",
    tags=["OC Master Data"],
    dependencies=[Depends(require_portal_data_scope)],
)
logger = logging.getLogger(__name__)
MAX_UPLOAD_BYTES = 20 * 1024 * 1024


def _actor(header_value: str | None) -> str:
    actor = (header_value or "tos-user").strip()
    return actor[:96] or "tos-user"


def _trusted_actor(request: Request) -> str:
    scope = require_portal_data_scope(request)
    if scope.is_legacy_all:
        return _actor(request.headers.get("X-TOS-User"))
    return _actor(scope.username)


def _store_error(exc: Exception) -> HTTPException:
    error_code = exc.args[0] if getattr(exc, "args", None) else None
    if error_code == 1062:
        return HTTPException(status_code=409, detail="相同业务键的数据已经存在。")
    logger.exception("OC master data store operation failed")
    return HTTPException(status_code=503, detail="数据服务暂时不可用，请稍后重试。")


def _xlsx_response(content: BytesIO, filename: str) -> StreamingResponse:
    return StreamingResponse(
        content,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


async def _read_xlsx_upload(file: UploadFile) -> tuple[str, bytes, str]:
    raw_name = str(file.filename or "")
    safe_name = Path(raw_name.replace("\\", "/")).name
    if not safe_name or Path(safe_name).suffix.lower() != ".xlsx":
        raise HTTPException(status_code=400, detail="仅支持上传 .xlsx 文件。")
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if not content:
        raise HTTPException(status_code=400, detail="上传文件为空。")
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="上传文件不能超过 20 MB。")
    return safe_name, content, hashlib.sha256(content).hexdigest()


@router.get("/all-styles")
def get_all_styles(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    pack: list[str] | None = Query(default=None),
    season: list[str] | None = Query(default=None),
    factory_code: list[str] | None = Query(default=None),
    factory_name: list[str] | None = Query(default=None),
    merch: list[str] | None = Query(default=None),
    month: list[str] | None = Query(default=None),
    search: str = Query(default="", max_length=128),
) -> dict[str, Any]:
    try:
        return list_all_styles(
            page=page,
            page_size=page_size,
            pack=pack or [],
            season=season or [],
            factory_code=factory_code or [],
            factory_name=factory_name or [],
            merch=merch or [],
            month=month or [],
            search=search,
        )
    except Exception as exc:
        raise _store_error(exc) from exc


@router.post("/all-styles", status_code=status.HTTP_201_CREATED)
def post_all_style(
    payload: AllStylePayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    try:
        return create_all_style(payload.model_dump(), actor)
    except Exception as exc:
        raise _store_error(exc) from exc


@router.get("/all-styles/summary")
def get_all_styles_summary(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    group_by: list[str] | None = Query(default=None),
    pack: list[str] | None = Query(default=None),
    season: list[str] | None = Query(default=None),
    factory_code: list[str] | None = Query(default=None),
    factory_name: list[str] | None = Query(default=None),
    merch: list[str] | None = Query(default=None),
    month: list[str] | None = Query(default=None),
    search: str = Query(default="", max_length=128),
) -> dict[str, Any]:
    try:
        return list_all_styles_summary(
            page=page,
            page_size=page_size,
            group_by=group_by or [],
            pack=pack or [],
            season=season or [],
            factory_code=factory_code or [],
            factory_name=factory_name or [],
            merch=merch or [],
            month=month or [],
            search=search,
        )
    except Exception as exc:
        raise _store_error(exc) from exc


@router.post("/all-styles/batch")
def post_all_styles_batch(
    payload: AllStyleBatchPayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, int]:
    try:
        return save_all_styles_batch(
            upserts=[item.model_dump() for item in payload.upserts],
            delete_ids=payload.delete_ids,
            actor=actor,
        )
    except Exception as exc:
        raise _store_error(exc) from exc


@router.get("/all-styles/filter-options")
def get_all_style_filter_options() -> dict[str, Any]:
    try:
        return list_all_style_filter_options()
    except Exception as exc:
        raise _store_error(exc) from exc


@router.get("/factories")
def get_factory_directory() -> list[dict[str, Any]]:
    try:
        return list_factory_directory()
    except Exception as exc:
        raise _store_error(exc) from exc


@router.post("/factories", status_code=status.HTTP_201_CREATED)
def post_factory_directory(
    payload: FactoryDirectoryPayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    try:
        return create_factory_directory(payload.model_dump(), actor)
    except Exception as exc:
        raise _store_error(exc) from exc


@router.post("/factories/batch")
def post_factory_directory_batch(
    payload: FactoryDirectoryBatchPayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    try:
        return save_factory_directory_batch(
            [item.model_dump() for item in payload.items],
            actor,
        )
    except Exception as exc:
        raise _store_error(exc) from exc


@router.put("/factories/{factory_code}")
def put_factory_directory(
    factory_code: str,
    payload: FactoryDirectoryPayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    if payload.factory_code.strip().upper() != factory_code.strip().upper():
        raise HTTPException(status_code=400, detail="Factory Code 创建后不可修改。")
    try:
        record = update_factory_directory(
            factory_code,
            payload.factory_name,
            actor,
        )
    except Exception as exc:
        raise _store_error(exc) from exc
    if record is None:
        raise HTTPException(status_code=404, detail="工厂不存在。")
    return record


@router.delete("/factories/{factory_code}")
def delete_factory_directory_record(factory_code: str) -> dict[str, Any]:
    try:
        result = delete_factory_directory(factory_code)
    except Exception as exc:
        raise _store_error(exc) from exc
    if result["all_styles_count"] or result["capacity_count"]:
        raise HTTPException(
            status_code=409,
            detail=(
                f"工厂 {result['factory_code']} 已被业务数据引用："
                f"All Styles {result['all_styles_count']} 条，"
                f"Factory OC {result['capacity_count']} 条，不能直接删除。"
            ),
        )
    if not result["deleted"]:
        raise HTTPException(status_code=404, detail="工厂目录中不存在该记录。")
    return result


@router.put("/all-styles/{record_id}")
def put_all_style(
    record_id: int,
    payload: AllStylePayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    try:
        record = update_all_style(record_id, payload.model_dump(), actor)
    except Exception as exc:
        raise _store_error(exc) from exc
    if record is None:
        raise HTTPException(status_code=404, detail="All Styles 记录不存在。")
    return record


@router.delete("/all-styles/{record_id}")
def remove_all_style(record_id: int) -> dict[str, bool]:
    try:
        deleted = delete_all_style(record_id)
    except Exception as exc:
        raise _store_error(exc) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="All Styles 记录不存在。")
    return {"ok": True}


@router.get("/all-styles/template")
def download_all_styles_template() -> StreamingResponse:
    return _xlsx_response(build_all_styles_workbook(), "all-styles-template.xlsx")


@router.get("/all-styles/export")
def export_all_styles(
    pack: list[str] | None = Query(default=None),
    season: list[str] | None = Query(default=None),
    factory_code: list[str] | None = Query(default=None),
    factory_name: list[str] | None = Query(default=None),
    merch: list[str] | None = Query(default=None),
    month: list[str] | None = Query(default=None),
    search: str = Query(default="", max_length=128),
) -> StreamingResponse:
    try:
        result = list_all_styles(
            page=1,
            page_size=100000,
            pack=pack or [],
            season=season or [],
            factory_code=factory_code or [],
            factory_name=factory_name or [],
            merch=merch or [],
            month=month or [],
            search=search,
        )
    except Exception as exc:
        raise _store_error(exc) from exc
    return _xlsx_response(build_all_styles_workbook(result["items"]), "all-styles.xlsx")


@router.post("/all-styles/import")
async def import_all_styles(
    file: UploadFile = File(...),
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    return await _import_master_data(
        file=file,
        import_type="all_styles",
        parser=parse_all_styles_workbook,
        saver=bulk_upsert_all_styles,
        actor=actor,
    )


@router.get("/factory-capacities")
def get_factory_capacities(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    factory_code: list[str] | None = Query(default=None),
    factory_name: list[str] | None = Query(default=None),
    month: list[str] | None = Query(default=None),
    search: str = Query(default="", max_length=128),
) -> dict[str, Any]:
    try:
        return list_factory_capacities(
            page=page,
            page_size=page_size,
            factory_code=factory_code or [],
            factory_name=factory_name or [],
            month=month or [],
            search=search,
        )
    except Exception as exc:
        raise _store_error(exc) from exc


@router.post("/factory-capacities/batch")
def post_factory_capacities_batch(
    payload: FactoryCapacityBatchPayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, int]:
    try:
        return save_factory_capacities_batch(
            upserts=[item.model_dump() for item in payload.upserts],
            delete_ids=payload.delete_ids,
            actor=actor,
        )
    except Exception as exc:
        raise _store_error(exc) from exc


@router.get("/factory-capacities/filter-options")
def get_factory_capacity_filter_options() -> dict[str, Any]:
    try:
        return list_factory_capacity_filter_options()
    except Exception as exc:
        raise _store_error(exc) from exc


@router.post("/factory-capacities", status_code=status.HTTP_201_CREATED)
def post_factory_capacity(
    payload: FactoryCapacityPayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    try:
        return create_factory_capacity(payload.model_dump(), actor)
    except Exception as exc:
        raise _store_error(exc) from exc


@router.put("/factory-capacities/{record_id}")
def put_factory_capacity(
    record_id: int,
    payload: FactoryCapacityPayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    try:
        record = update_factory_capacity(record_id, payload.model_dump(), actor)
    except Exception as exc:
        raise _store_error(exc) from exc
    if record is None:
        raise HTTPException(status_code=404, detail="Factory OC 记录不存在。")
    return record


@router.delete("/factory-capacities/{record_id}")
def remove_factory_capacity(record_id: int) -> dict[str, bool]:
    try:
        deleted = delete_factory_capacity(record_id)
    except Exception as exc:
        raise _store_error(exc) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="Factory OC 记录不存在。")
    return {"ok": True}


@router.get("/factory-capacities/template")
def download_factory_capacity_template() -> StreamingResponse:
    return _xlsx_response(build_factory_capacity_workbook(), "factory-oc-template.xlsx")


@router.get("/factory-capacities/export")
def export_factory_capacities(
    factory_code: list[str] | None = Query(default=None),
    factory_name: list[str] | None = Query(default=None),
    month: list[str] | None = Query(default=None),
    search: str = Query(default="", max_length=128),
) -> StreamingResponse:
    try:
        result = list_factory_capacities(
            page=1,
            page_size=100000,
            factory_code=factory_code or [],
            factory_name=factory_name or [],
            month=month or [],
            search=search,
        )
    except Exception as exc:
        raise _store_error(exc) from exc
    return _xlsx_response(build_factory_capacity_workbook(result["items"]), "factory-oc.xlsx")


@router.post("/factory-capacities/import")
async def import_factory_capacities(
    file: UploadFile = File(...),
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    return await _import_master_data(
        file=file,
        import_type="factory_capacity",
        parser=parse_factory_capacity_workbook,
        saver=bulk_upsert_factory_capacities,
        actor=actor,
    )


async def _import_master_data(
    *,
    file: UploadFile,
    import_type: str,
    parser: Callable[[Path, str], list[dict[str, Any]]],
    saver: Callable[..., dict[str, Any]],
    actor: str,
) -> dict[str, Any]:
    safe_name, content, sha256 = await _read_xlsx_upload(file)
    try:
        duplicate = find_import_batch(import_type, sha256)
    except Exception as exc:
        raise _store_error(exc) from exc
    if duplicate:
        return {
            "batch_id": duplicate["batch_id"],
            "imported_count": int(duplicate.get("imported_count", 0)),
            "duplicate": True,
        }

    with tempfile.TemporaryDirectory(prefix="tos-oc-import-") as temp_dir:
        temp_path = Path(temp_dir) / safe_name
        temp_path.write_bytes(content)
        try:
            rows = parser(temp_path, safe_name)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return saver(
            batch_id=uuid.uuid4().hex,
            source_file_name=safe_name,
            source_file_sha256=sha256,
            rows=rows,
            imported_by=actor,
        )
    except Exception as exc:
        raise _store_error(exc) from exc
