from __future__ import annotations

from dataclasses import dataclass
import re
import tempfile
import uuid
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile

from api.oc_master_data_api import _read_xlsx_upload, _store_error, _trusted_actor, _xlsx_response
from api.oc_schemas import (
    StatusOverrideBatchPayload,
    StatusOverrideBatchRequest,
    StatusOverridePayload,
)
from modules.oc_available_module import (
    build_oc_result_workbook,
    calculate_oc_matrix,
    default_seasons_for_year,
    parse_release_orders_workbook,
)
from utils.oc_store import (
    find_import_batch,
    get_oc_revision,
    list_oc_filter_options,
    load_oc_calculation_inputs,
    replace_release_orders,
    save_status_overrides_batch,
    upsert_status_overrides_batch,
)
from utils.request_identity import require_portal_data_scope


router = APIRouter(
    prefix="/oc-available",
    tags=["OC Available"],
    dependencies=[Depends(require_portal_data_scope)],
)

SortBy = Literal[
    "factory_code",
    "factory_name",
    "month",
    "capacity_value",
    "existing_order_quantity",
    "planned_total_order",
    "oc_available",
]
SortOrder = Literal["asc", "desc"]


@dataclass(frozen=True)
class OcMatrixQuery:
    year: int
    factory_codes: list[str]
    seasons: list[str]
    packs: list[str]
    months: list[str]
    sort_by: SortBy
    sort_order: SortOrder


def _matrix_query(
    year: int = Query(ge=2000, le=2100),
    factory_codes: list[str] | None = Query(default=None),
    seasons: list[str] | None = Query(default=None),
    packs: list[str] | None = Query(default=None),
    months: list[str] | None = Query(default=None),
    sort_by: SortBy = Query(default="factory_code"),
    sort_order: SortOrder = Query(default="asc"),
) -> OcMatrixQuery:
    return OcMatrixQuery(
        year=year,
        factory_codes=factory_codes or [],
        seasons=seasons or [],
        packs=packs or [],
        months=months or [],
        sort_by=sort_by,
        sort_order=sort_order,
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


def _selected_seasons(year: int, seasons: list[str]) -> list[str]:
    selected = [season.strip().upper() for season in seasons if season.strip()]
    return selected or default_seasons_for_year(year)


def _matrix(query: OcMatrixQuery) -> dict[str, Any]:
    selected_seasons = _selected_seasons(query.year, query.seasons)
    selected_packs = [pack.strip().upper() for pack in query.packs if pack.strip()]
    try:
        inputs = load_oc_calculation_inputs(
            year=query.year,
            factory_codes=query.factory_codes,
            seasons=selected_seasons,
            packs=selected_packs,
            months=query.months,
        )
        return calculate_oc_matrix(
            styles=inputs["styles"],
            capacities=inputs["capacities"],
            release_orders=inputs["release_orders"],
            overrides=inputs["overrides"],
            year=query.year,
            factory_codes=query.factory_codes,
            seasons=selected_seasons,
            packs=selected_packs,
            months=query.months,
            sort_by=query.sort_by,
            sort_order=query.sort_order,
        )
    except Exception as exc:
        raise _store_error(exc) from exc


@router.get("/filters")
def get_filters(
    year: int = Query(ge=2000, le=2100),
    seasons: list[str] | None = Query(default=None),
) -> dict[str, Any]:
    selected_seasons = _selected_seasons(year, seasons or [])
    try:
        options = list_oc_filter_options(year, selected_seasons)
    except Exception as exc:
        raise _store_error(exc) from exc

    raw_pack_options = options.get("pack_options") or options.get("packs") or []
    pack_options = [
        {
            "pack": str(item.get("pack", "")).strip(),
            "season": str(item.get("season", "")).strip(),
        }
        for item in raw_pack_options
        if isinstance(item, dict) and str(item.get("pack", "")).strip()
    ]
    selected_season_keys = {_season_key(season) for season in selected_seasons}
    database_packs = sorted(
        {
            item["pack"]
            for item in pack_options
            if not selected_season_keys
            or _season_key(item["season"]) in selected_season_keys
        }
    )
    defaults = default_seasons_for_year(year)
    database_seasons = {
        str(season).strip().upper()
        for season in options.get("seasons", [])
        if str(season).strip()
    }
    available_seasons = defaults + sorted(database_seasons.difference(defaults))
    return {
        "year": year,
        "factories": options.get("factories", []),
        "packs": database_packs,
        "pack_options": pack_options,
        "default_packs": database_packs,
        "seasons": available_seasons,
        "months": options.get("months", []),
    }


@router.get("/matrix")
def get_matrix(
    query: OcMatrixQuery = Depends(_matrix_query),
) -> dict[str, Any]:
    return _matrix(query)


@router.put("/status-overrides")
def put_status_override(
    payload: StatusOverridePayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    cell = payload.model_dump()
    try:
        save_status_overrides_batch([cell], actor)
    except Exception as exc:
        raise _store_error(exc) from exc
    return {
        "factory_code": str(cell["factory_code"]).strip().upper(),
        "order_month": str(cell["order_month"]).strip(),
        "pack": str(cell["pack"]).strip().upper(),
        "status": str(cell["status"]).strip().upper(),
        "updated_by": actor,
    }


@router.put("/status-overrides/batch")
def put_status_overrides_batch(
    payload: StatusOverrideBatchRequest | StatusOverrideBatchPayload,
    actor: str = Depends(_trusted_actor),
) -> dict[str, Any]:
    try:
        if isinstance(payload, StatusOverrideBatchRequest):
            return save_status_overrides_batch(
                [cell.model_dump() for cell in payload.cells],
                actor,
            )
        return upsert_status_overrides_batch(
            [item.model_dump() for item in payload.items],
            actor,
        )
    except Exception as exc:
        raise _store_error(exc) from exc


@router.get("/revision")
def get_revision() -> dict[str, Any]:
    try:
        revision = get_oc_revision()
    except Exception as exc:
        raise _store_error(exc) from exc
    return {
        "revision": int(revision.get("revision", 0)),
        "timestamp": revision.get("updated_at"),
    }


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
    query: OcMatrixQuery = Depends(_matrix_query),
    view: Literal["detail", "summary"] = Query(default="detail"),
) -> Any:
    result = _matrix(query)
    filename = "oc-available-summary.xlsx" if view == "summary" else "oc-available-detail.xlsx"
    return _xlsx_response(build_oc_result_workbook(result, view), filename)
