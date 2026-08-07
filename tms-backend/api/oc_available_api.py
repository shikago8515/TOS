from __future__ import annotations

import tempfile
import uuid
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, File, Header, HTTPException, Query, UploadFile

from api.oc_master_data_api import _actor, _read_xlsx_upload, _store_error, _xlsx_response
from api.oc_schemas import StatusOverridePayload
from modules.oc_available_module import (
    build_oc_result_workbook,
    calculate_oc_matrix,
    default_packs_for_year,
    parse_release_orders_workbook,
)
from utils.oc_store import (
    find_import_batch,
    list_oc_filter_options,
    load_oc_calculation_inputs,
    replace_release_orders,
    upsert_status_override,
)


router = APIRouter(prefix="/oc-available", tags=["OC Available"])


def _selected_packs(year: int, packs: list[str]) -> list[str]:
    return [pack.upper() for pack in packs if pack.strip()] or default_packs_for_year(year)


def _matrix(year: int, factory_codes: list[str], packs: list[str]) -> dict[str, Any]:
    selected_packs = _selected_packs(year, packs)
    try:
        inputs = load_oc_calculation_inputs(
            year=year,
            factory_codes=factory_codes,
            packs=selected_packs,
        )
    except Exception as exc:
        raise _store_error(exc) from exc
    return calculate_oc_matrix(
        styles=inputs["styles"],
        capacities=inputs["capacities"],
        release_orders=inputs["release_orders"],
        overrides=inputs["overrides"],
        year=year,
        factory_codes=factory_codes,
        packs=selected_packs,
    )


@router.get("/filters")
def get_filters(year: int = Query(ge=2000, le=2100)) -> dict[str, Any]:
    try:
        options = list_oc_filter_options(year)
    except Exception as exc:
        raise _store_error(exc) from exc
    defaults = default_packs_for_year(year)
    database_packs = [str(pack).upper() for pack in options.get("packs", [])]
    packs = defaults + sorted(pack for pack in set(database_packs) if pack not in defaults)
    return {"year": year, "factories": options.get("factories", []), "packs": packs}


@router.get("/matrix")
def get_matrix(
    year: int = Query(ge=2000, le=2100),
    factory_codes: list[str] = Query(default=[]),
    packs: list[str] = Query(default=[]),
) -> dict[str, Any]:
    return _matrix(year, factory_codes, packs)


@router.put("/status-overrides")
def put_status_override(
    payload: StatusOverridePayload,
    x_tos_user: str | None = Header(default=None),
) -> dict[str, Any]:
    try:
        return upsert_status_override(payload.model_dump(), _actor(x_tos_user))
    except Exception as exc:
        raise _store_error(exc) from exc


@router.post("/release-orders/import")
async def import_release_orders(
    file: UploadFile = File(...),
    x_tos_user: str | None = Header(default=None),
) -> dict[str, Any]:
    safe_name, content, sha256 = await _read_xlsx_upload(file)
    try:
        duplicate = find_import_batch("release_orders", sha256)
    except Exception as exc:
        raise _store_error(exc) from exc
    if duplicate:
        return {
            "batch_id": duplicate["batch_id"],
            "imported_count": int(duplicate.get("imported_count", 0)),
            "duplicate": True,
        }

    with tempfile.TemporaryDirectory(prefix="tos-oc-release-") as temp_dir:
        temp_path = Path(temp_dir) / safe_name
        temp_path.write_bytes(content)
        try:
            rows = parse_release_orders_workbook(temp_path, safe_name)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return replace_release_orders(
            batch_id=uuid.uuid4().hex,
            source_file_name=safe_name,
            source_file_sha256=sha256,
            rows=rows,
            imported_by=_actor(x_tos_user),
        )
    except Exception as exc:
        raise _store_error(exc) from exc


@router.get("/export")
def export_oc_available(
    year: int = Query(ge=2000, le=2100),
    factory_codes: list[str] = Query(default=[]),
    packs: list[str] = Query(default=[]),
    view: Literal["detail", "summary"] = Query(default="detail"),
) -> Any:
    result = _matrix(year, factory_codes, packs)
    filename = "oc-available-summary.xlsx" if view == "summary" else "oc-available-detail.xlsx"
    return _xlsx_response(build_oc_result_workbook(result, view), filename)
