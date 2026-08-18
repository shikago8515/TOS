from __future__ import annotations

import tempfile
import uuid
import re
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile

from api.oc_master_data_api import _read_xlsx_upload, _store_error, _trusted_actor, _xlsx_response
from api.oc_schemas import StatusOverrideBatchPayload, StatusOverridePayload
from modules.oc_available_module import (
    build_oc_result_workbook,
    calculate_oc_matrix,
    default_seasons_for_year,
    parse_release_orders_workbook,
)
from utils.oc_store import (
    find_import_batch,
    list_oc_filter_options,
    load_oc_calculation_inputs,
    replace_release_orders,
    upsert_status_override,
    upsert_status_overrides_batch,
)
from utils.request_identity import require_portal_data_scope


router = APIRouter(
    prefix="/oc-available",
    tags=["OC Available"],
    dependencies=[Depends(require_portal_data_scope)],
)


def _season_key(value: str) -> str:
    text = re.sub(r"[^A-Z0-9]", "", value.upper())
    leading = re.fullmatch(r"(SS|FW|AW)(\d{2}|\d{4})", text)
    trailing = re.fullmatch(r"(\d{2}|\d{4})(SS|FW|AW)", text)
    if leading:
        code, year = leading.groups()
    elif trailing:
        year, code = trailing.groups()
    else:
        return text
    return f"{'FW' if code in {'FW', 'AW'} else 'SS'}{year[-2:]}"


def _selected_packs(year: int, packs: list[str]) -> list[str]:
    del year
    return [pack.upper() for pack in packs if pack.strip()]


def _matrix(
    year: int,
    factory_codes: list[str],
    packs: list[str],
    months: list[str],
) -> dict[str, Any]:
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
        months=months,
    )


@router.get("/filters")
def get_filters(year: int = Query(ge=2000, le=2100)) -> dict[str, Any]:
    try:
        options = list_oc_filter_options(year)
    except Exception as exc:
        raise _store_error(exc) from exc
    seasons = default_seasons_for_year(year)
    season_set = {season.upper() for season in seasons}
    pack_options = [
        {
            "pack": str(item.get("pack", "")).strip(),
            "season": str(item.get("season", "")).strip(),
        }
        for item in options.get("pack_options", [])
        if str(item.get("pack", "")).strip()
    ]
    database_packs = sorted({
        item["pack"]
        for item in pack_options
        if _season_key(item["season"]) in season_set
    })
    return {
        "year": year,
        "factories": options.get("factories", []),
        "packs": database_packs,
        "pack_options": pack_options,
        "default_packs": database_packs,
        "seasons": seasons,
    }


@router.get("/matrix")
def get_matrix(
    year: int = Query(ge=2000, le=2100),
    factory_codes: list[str] = Query(default=[]),
    packs: list[str] = Query(default=[]),
    months: list[str] = Query(default=[]),
) -> dict[str, Any]:
    return _matrix(year, factory_codes, packs, months)


@router.put("/status-overrides")
def put_status_override(
    payload: StatusOverridePayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    try:
        return upsert_status_override(payload.model_dump(), actor)
    except Exception as exc:
        raise _store_error(exc) from exc


@router.put("/status-overrides/batch")
def put_status_overrides_batch(
    payload: StatusOverrideBatchPayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    try:
        return upsert_status_overrides_batch(
            [item.model_dump() for item in payload.items],
            actor,
        )
    except Exception as exc:
        raise _store_error(exc) from exc


@router.post("/release-orders/import")
async def import_release_orders(
    file: UploadFile = File(...),
    actor: str = Depends(_trusted_actor),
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
            imported_by=actor,
        )
    except Exception as exc:
        raise _store_error(exc) from exc


@router.get("/export")
def export_oc_available(
    year: int = Query(ge=2000, le=2100),
    factory_codes: list[str] = Query(default=[]),
    packs: list[str] = Query(default=[]),
    months: list[str] = Query(default=[]),
    view: Literal["detail", "summary"] = Query(default="detail"),
) -> Any:
    result = _matrix(year, factory_codes, packs, months)
    filename = "oc-available-summary.xlsx" if view == "summary" else "oc-available-detail.xlsx"
    return _xlsx_response(build_oc_result_workbook(result, view), filename)
