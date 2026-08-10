from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from typing import Any

import openpyxl
from openpyxl.styles import Alignment, Font, PatternFill

from modules.oc_master_data_module import parse_non_negative_decimal, required_text
from utils.excel_header_detection import locate_openpyxl_header, normalize_whitespace_header


RELEASE_HEADERS = (
    "Working Number",
    ("Order Quantity", "Order Quantity (Pieces)"),
    "PODD",
)
ZERO = Decimal("0")
THOUSAND = Decimal("1000")


def default_seasons_for_year(year: int) -> list[str]:
    current = year % 100
    following = (year + 1) % 100
    return [f"SS{current:02d}", f"FW{current:02d}", f"SS{following:02d}"]


def _row_value(values: tuple[Any, ...], column_number: int) -> Any:
    index = column_number - 1
    return values[index] if index < len(values) else None


def _parse_date_value(value: Any, *, row_number: int, field_label: str) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value or "").strip()
    try:
        return date.fromisoformat(text)
    except ValueError as exc:
        raise ValueError(f"第 {row_number} 行 {field_label} 必须是有效日期。") from exc


def parse_release_orders_workbook(path: str | Path, file_label: str) -> list[dict[str, Any]]:
    workbook = openpyxl.load_workbook(path, data_only=True, read_only=True)
    try:
        header = locate_openpyxl_header(
            workbook,
            RELEASE_HEADERS,
            file_label=file_label,
            role_label="Release Orders",
            preferred_sheet_names=("Release", "Release Orders"),
            normalizer=normalize_whitespace_header,
        )
        sheet = workbook[header.sheet_name]
        columns = header.columns
        rows: list[dict[str, Any]] = []
        for row_number, row_values in enumerate(
            sheet.iter_rows(min_row=header.header_row + 1, values_only=True),
            start=header.header_row + 1,
        ):
            values = [_row_value(row_values, column) for column in columns.values()]
            if all(value is None or str(value).strip() == "" for value in values):
                continue
            rows.append(
                {
                    "working_number": required_text(
                        _row_value(row_values, columns["working number"]),
                        row_number=row_number,
                        field_label="Working Number",
                    ),
                    "order_quantity": parse_non_negative_decimal(
                        _row_value(row_values, columns["order quantity"]),
                        row_number=row_number,
                        field_label="Order Quantity",
                    ),
                    "podd": _parse_date_value(
                        _row_value(row_values, columns["podd"]),
                        row_number=row_number,
                        field_label="PODD",
                    ),
                    "source_row_number": row_number,
                }
            )
        return rows
    finally:
        workbook.close()


def _decimal(value: Any) -> Decimal:
    if value is None:
        return ZERO
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def _to_k_pieces(value: Any) -> Decimal | None:
    if value is None:
        return None
    return _decimal(value) / THOUSAND


def _month_from_date(value: Any) -> str:
    if isinstance(value, datetime):
        return value.strftime("%Y-%m")
    if isinstance(value, date):
        return value.strftime("%Y-%m")
    return date.fromisoformat(str(value)).strftime("%Y-%m")


def calculate_oc_matrix(
    *,
    styles: list[dict[str, Any]],
    capacities: list[dict[str, Any]],
    release_orders: list[dict[str, Any]],
    overrides: list[dict[str, Any]],
    year: int,
    factory_codes: list[str],
    packs: list[str],
    months: list[str] | None = None,
) -> dict[str, Any]:
    selected_factories = {code.strip().upper() for code in factory_codes if code.strip()}
    selected_packs = [pack.strip().upper() for pack in packs if pack.strip()]
    selected_pack_set = set(selected_packs)
    selected_months = {month.strip() for month in (months or []) if month.strip()}
    year_prefix = f"{year:04d}-"

    filtered_styles = [
        row
        for row in styles
        if str(row.get("fc_month", "")).startswith(year_prefix)
        and (not selected_months or str(row.get("fc_month", "")) in selected_months)
        and (not selected_factories or str(row.get("factory_code", "")).upper() in selected_factories)
        and (not selected_pack_set or str(row.get("pack", "")).upper() in selected_pack_set)
    ]
    if not selected_packs:
        selected_packs = sorted({str(row.get("pack", "")).upper() for row in filtered_styles if row.get("pack")})
        selected_pack_set = set(selected_packs)

    factory_names: dict[str, str] = {}
    forecast_by_key: dict[tuple[str, str, str], Decimal] = defaultdict(Decimal)
    working_targets: dict[str, set[tuple[str, str]]] = defaultdict(set)
    for style in filtered_styles:
        factory_code = str(style["factory_code"]).upper()
        factory_name = str(style.get("factory_name", ""))
        month = str(style["fc_month"])
        pack = str(style["pack"]).upper()
        working_number = str(style["working_number"]).strip()
        factory_names[factory_code] = factory_name
        forecast_by_key[(factory_code, month, pack)] += _decimal(style["fc_quantity"])
        working_targets[working_number].add((factory_code, pack))

    warnings: list[dict[str, Any]] = []
    ambiguous_working_numbers: set[str] = set()
    unmatched_working_numbers: set[str] = set()
    existing_by_key: dict[tuple[str, str, str], Decimal] = defaultdict(Decimal)
    for release_order in release_orders:
        month = _month_from_date(release_order["podd"])
        if not month.startswith(year_prefix):
            continue
        if selected_months and month not in selected_months:
            continue
        working_number = str(release_order["working_number"]).strip()
        targets = working_targets.get(working_number, set())
        if not targets:
            unmatched_working_numbers.add(working_number)
            continue
        if len(targets) != 1:
            ambiguous_working_numbers.add(working_number)
            continue
        factory_code, pack = next(iter(targets))
        existing_by_key[(factory_code, month, pack)] += _decimal(release_order["order_quantity"])

    if ambiguous_working_numbers:
        warnings.append(
            {
                "code": "ambiguous_working_number",
                "count": len(ambiguous_working_numbers),
                "examples": sorted(ambiguous_working_numbers)[:5],
            }
        )
    if unmatched_working_numbers:
        warnings.append(
            {
                "code": "unmatched_working_number",
                "count": len(unmatched_working_numbers),
                "examples": sorted(unmatched_working_numbers)[:5],
            }
        )

    capacity_by_key: dict[tuple[str, str], Decimal] = {}
    for capacity in capacities:
        factory_code = str(capacity["factory_code"]).upper()
        month = str(capacity["capacity_month"])
        if not month.startswith(year_prefix):
            continue
        if selected_months and month not in selected_months:
            continue
        if selected_factories and factory_code not in selected_factories:
            continue
        factory_names[factory_code] = str(capacity.get("factory_name", factory_names.get(factory_code, "")))
        capacity_by_key[(factory_code, month)] = _decimal(capacity["capacity_value"])

    override_by_key = {
        (
            str(item["factory_code"]).upper(),
            str(item["order_month"]),
            str(item["pack"]).upper(),
        ): str(item["status"]).upper()
        for item in overrides
    }

    row_keys = {(factory_code, month) for factory_code, month, _pack in forecast_by_key}
    row_keys.update((factory_code, month) for factory_code, month, _pack in existing_by_key)
    row_keys.update(capacity_by_key)

    details: list[dict[str, Any]] = []
    for factory_code, month in sorted(row_keys, key=lambda item: (item[1], item[0])):
        pack_values: dict[str, dict[str, Any]] = {}
        existing_total = ZERO
        planned_total = ZERO
        for pack in selected_packs:
            forecast = forecast_by_key.get((factory_code, month, pack), ZERO)
            existing = existing_by_key.get((factory_code, month, pack), ZERO)
            override_status = override_by_key.get((factory_code, month, pack))
            # Business rule from the OC Available specification: once a pack
            # has any released order quantity, it is considered ordered by
            # default. Users can still override an individual month to N.
            default_status = "Y" if existing > ZERO else "N"
            status = override_status or default_status
            planned = ZERO if status == "Y" else max(forecast - existing, ZERO)
            existing_total += existing
            planned_total += planned
            pack_values[pack] = {
                "forecast_quantity": forecast,
                "existing_quantity": existing,
                "planned_quantity": planned,
                "status": status,
                "status_source": "manual" if override_status else "calculated",
            }

        capacity = capacity_by_key.get((factory_code, month))
        available = None if capacity is None else capacity - existing_total - planned_total
        if capacity is None:
            warnings.append(
                {
                    "code": "missing_capacity",
                    "factory_code": factory_code,
                    "month": month,
                }
            )
        details.append(
            {
                "factory_code": factory_code,
                "factory_name": factory_names.get(factory_code, ""),
                "month": month,
                "capacity_value": capacity,
                "existing_order_quantity": existing_total,
                "planned_total_order": planned_total,
                "oc_available": available,
                "packs": pack_values,
            }
        )

    summary_by_month: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in details:
        summary_by_month[row["month"]].append(row)
    summary: list[dict[str, Any]] = []
    for month, rows in sorted(summary_by_month.items()):
        has_missing_capacity = any(row["capacity_value"] is None for row in rows)
        capacity_total = None if has_missing_capacity else sum(
            (_decimal(row["capacity_value"]) for row in rows),
            ZERO,
        )
        existing_total = sum((_decimal(row["existing_order_quantity"]) for row in rows), ZERO)
        planned_total = sum((_decimal(row["planned_total_order"]) for row in rows), ZERO)
        summary.append(
            {
                "month": month,
                "factory_count": len({row["factory_code"] for row in rows}),
                "factories": [
                    {"factory_code": factory_code, "factory_name": factory_name}
                    for factory_code, factory_name in sorted(
                        {
                            (str(row.get("factory_code", "")), str(row.get("factory_name", "")))
                            for row in rows
                            if row.get("factory_code")
                        }
                    )
                ],
                "capacity_value": capacity_total,
                "existing_order_quantity": existing_total,
                "planned_total_order": planned_total,
                "oc_available": None if capacity_total is None else capacity_total - existing_total - planned_total,
            }
        )

    return {
        "year": year,
        "packs": selected_packs,
        "details": details,
        "summary": summary,
        "warnings": warnings,
    }


def build_oc_result_workbook(result: dict[str, Any], view: str) -> BytesIO:
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    if view == "summary":
        sheet.title = "OC Summary"
        headers = [
            "Month",
            "Factories",
            "OC (K pcs)",
            "Existing Order (K pcs)",
            "Planned Total (K pcs)",
            "OC Available (K pcs)",
        ]
        sheet.append(headers)
        for row in result.get("summary", []):
            sheet.append(
                [
                    row.get("month", ""),
                    "、".join(
                        f"{factory.get('factory_code', '')} · {factory.get('factory_name', '')}"
                        for factory in row.get("factories", [])
                    ) or row.get("factory_count", 0),
                    _to_k_pieces(row.get("capacity_value")),
                    _to_k_pieces(row.get("existing_order_quantity", 0)),
                    _to_k_pieces(row.get("planned_total_order", 0)),
                    _to_k_pieces(row.get("oc_available")),
                ]
            )
    else:
        sheet.title = "OC Available"
        packs = list(result.get("packs", []))
        headers = [
            "Factory Code",
            "Factory",
            "Month",
            "OC (K pcs)",
            "Existing Order (K pcs)",
            "Planned Total (K pcs)",
            "OC Available (K pcs)",
        ]
        for pack in packs:
            headers.extend(
                (f"{pack} FC Quantity (K pcs)", f"{pack} Existing Quantity (K pcs)", f"{pack} Status")
            )
        sheet.append(headers)
        for row in result.get("details", []):
            values: list[Any] = [
                row.get("factory_code", ""),
                row.get("factory_name", ""),
                row.get("month", ""),
                _to_k_pieces(row.get("capacity_value")),
                _to_k_pieces(row.get("existing_order_quantity", 0)),
                _to_k_pieces(row.get("planned_total_order", 0)),
                _to_k_pieces(row.get("oc_available")),
            ]
            pack_values = row.get("packs", {})
            for pack in packs:
                item = pack_values.get(pack, {})
                values.extend(
                    (
                        _to_k_pieces(item.get("forecast_quantity", 0)),
                        _to_k_pieces(item.get("existing_quantity", 0)),
                        item.get("status", "N"),
                    )
                )
            sheet.append(values)

    header_fill = PatternFill("solid", fgColor="1F4E78")
    for cell in sheet[1]:
        cell.font = Font(color="FFFFFF", bold=True)
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center")
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions
    for column_number in range(1, sheet.max_column + 1):
        letter = openpyxl.utils.get_column_letter(column_number)
        sheet.column_dimensions[letter].width = 18
        if column_number >= (3 if view == "summary" else 4):
            for cell in sheet[letter][1:]:
                if isinstance(cell.value, (int, float, Decimal)):
                    cell.number_format = "#,##0.000"

    output = BytesIO()
    workbook.save(output)
    workbook.close()
    output.seek(0)
    return output
