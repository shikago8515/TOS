from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from typing import Any, Callable, Sequence

import openpyxl
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.worksheet import Worksheet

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


def default_packs_for_year(year: int) -> list[str]:
    """保留旧 API 导入兼容；这些值实际表示 Season。"""
    return default_seasons_for_year(year)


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
    styles: list[dict[str, Any]],
    capacities: list[dict[str, Any]],
    release_orders: list[dict[str, Any]],
    overrides: list[dict[str, Any]],
    *,
    year: int,
    factory_codes: Sequence[str],
    seasons: Sequence[str] = (),
    packs: Sequence[str] = (),
    months: Sequence[str] = (),
    sort_by: str = "factory_code",
    sort_order: str = "asc",
) -> dict[str, Any]:
    """按工厂、月份和 Pack 计算 OC 可用量及其汇总视图。

    Style 归属、页面可见性与数量汇总使用不同的数据集合：前者必须保持
    Working Number 的全局归属稳定，后两者才应用用户选择的筛选条件。
    """
    selected_factories = {code.strip().upper() for code in factory_codes if code.strip()}
    selected_seasons = {season.strip().upper() for season in seasons if season.strip()}
    requested_packs = {pack.strip().upper() for pack in packs if pack.strip()}
    selected_months = {month.strip() for month in months if month.strip()}
    year_prefix = f"{year:04d}-"

    # 归属集合用于把 Release Order 的 Working Number 映射到唯一工厂和 Pack，
    # 因此不能受页面上的工厂、季节、Pack 或月份筛选影响。
    attribution_styles: list[dict[str, Any]] = []
    visible_styles: list[dict[str, Any]] = []
    filtered_styles: list[dict[str, Any]] = []
    incomplete_forecast_rows: list[dict[str, Any]] = []
    for row in styles:
        factory_code = str(row.get("factory_code", "")).strip().upper()
        season = str(row.get("season", "")).strip().upper()
        pack = str(row.get("pack", "")).strip()
        fc_month = row.get("fc_month")
        fc_quantity = row.get("fc_quantity")
        has_month = fc_month not in (None, "")
        has_quantity = fc_quantity not in (None, "")
        is_empty_forecast = not has_month and not has_quantity
        is_current_year = has_month and str(fc_month).startswith(year_prefix)

        if is_empty_forecast or (has_quantity and is_current_year):
            attribution_styles.append(row)

        is_visible = not selected_factories or factory_code in selected_factories
        is_visible = is_visible and (not selected_seasons or season in selected_seasons)
        is_visible = is_visible and (not requested_packs or pack.upper() in requested_packs)
        if not is_visible:
            continue

        if not has_month or not has_quantity:
            if is_empty_forecast or is_current_year:
                incomplete_forecast_rows.append(row)
            if is_empty_forecast:
                visible_styles.append(row)
            continue
        month = str(fc_month)
        if not is_current_year:
            continue
        visible_styles.append(row)
        if selected_months and month not in selected_months:
            continue
        filtered_styles.append(row)

    pack_names_by_key: dict[str, str] = {}
    for row in visible_styles:
        pack = str(row.get("pack", "")).strip()
        if pack:
            pack_names_by_key.setdefault(pack.upper(), pack)
    selected_pack_keys = sorted(pack_names_by_key, key=lambda key: pack_names_by_key[key].casefold())
    selected_packs = [pack_names_by_key[key] for key in selected_pack_keys]

    factory_names: dict[str, str] = {}
    forecast_by_key: dict[tuple[str, str, str], Decimal] = defaultdict(Decimal)
    working_targets: dict[str, set[tuple[str, str]]] = defaultdict(set)
    for style in attribution_styles:
        factory_code = str(style["factory_code"]).upper()
        pack_key = str(style["pack"]).strip().upper()
        working_number = str(style["working_number"]).strip()
        working_targets[working_number].add((factory_code, pack_key))

    visible_targets: set[tuple[str, str]] = set()
    for style in visible_styles:
        factory_code = str(style["factory_code"]).upper()
        pack_key = str(style["pack"]).strip().upper()
        factory_names[factory_code] = str(style.get("factory_name", ""))
        visible_targets.add((factory_code, pack_key))

    for style in filtered_styles:
        factory_code = str(style["factory_code"]).upper()
        month = str(style["fc_month"])
        pack_key = str(style["pack"]).strip().upper()
        forecast_by_key[(factory_code, month, pack_key)] += _decimal(style["fc_quantity"])

    warnings: list[dict[str, Any]] = []
    if incomplete_forecast_rows:
        examples = sorted(
            {
                str(row.get("working_number") or row.get("id") or "unknown").strip()
                for row in incomplete_forecast_rows
            }
        )
        warnings.append(
            {
                "code": "incomplete_forecast",
                "count": len(incomplete_forecast_rows),
                "examples": examples[:5],
            }
        )
    # 只有唯一归属的 Working Number 才能计入已有订单；多归属或无归属时宁可
    # 产出 warning，也不能把订单猜测性地分配到某个工厂或 Pack。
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
        if (factory_code, pack) not in visible_targets:
            continue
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
        if selected_months and month not in selected_months:
            continue
        factory_names[factory_code] = str(capacity.get("factory_name", factory_names.get(factory_code, "")))
        capacity_by_key[(factory_code, month)] = _decimal(capacity["capacity_value"])

    # 手工状态是业务人员对自动完成判断的明确修正，必须优先于计算结果。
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
    for factory_code, month in row_keys:
        pack_values: dict[str, dict[str, Any]] = {}
        existing_total = ZERO
        planned_total = ZERO
        for pack_key in selected_pack_keys:
            pack = pack_names_by_key[pack_key]
            forecast = forecast_by_key.get((factory_code, month, pack_key), ZERO)
            existing = existing_by_key.get((factory_code, month, pack_key), ZERO)
            override_status = override_by_key.get((factory_code, month, pack_key))
            # Y 表示该 Pack 无需再计划；手工覆盖为 Y 时同样应将计划量归零。
            default_status = "Y" if existing >= forecast and forecast > ZERO else "N"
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
        # 未维护产能代表可用量未知，而非零产能；用 None 保留该不确定性给前端和导出。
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

    detail_sort_key_functions: dict[str, Callable[[dict[str, Any]], Any]] = {
        "factory_code": lambda row: str(row["factory_code"]).casefold(),
        "factory_name": lambda row: str(row["factory_name"]).casefold(),
        "month": lambda row: str(row["month"]),
        "capacity_value": lambda row: row["capacity_value"],
        "existing_order_quantity": lambda row: row["existing_order_quantity"],
        "planned_total_order": lambda row: row["planned_total_order"],
        "oc_available": lambda row: row["oc_available"],
    }
    if sort_by not in detail_sort_key_functions:
        raise ValueError(f"不支持的排序字段：{sort_by}")
    if sort_order not in {"asc", "desc"}:
        raise ValueError(f"不支持的排序方向：{sort_order}")

    # 先给出稳定默认顺序，再在目标字段排序后将缺失值始终置末，避免未知产能
    # 随 sort_order 在列表首尾跳动。
    details.sort(key=lambda row: (str(row["factory_code"]).casefold(), str(row["month"])))
    detail_sort_key = detail_sort_key_functions[sort_by]
    sortable_rows = [row for row in details if detail_sort_key(row) is not None]
    missing_rows = [row for row in details if detail_sort_key(row) is None]
    sortable_rows.sort(key=detail_sort_key, reverse=sort_order == "desc")
    details = sortable_rows + missing_rows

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
        factory_pairs = {
            (str(row["factory_code"]), str(row.get("factory_name", "")))
            for row in rows
        }
        summary.append(
            {
                "month": month,
                "factories": [
                    {"factory_code": code, "factory_name": name}
                    for code, name in sorted(factory_pairs)
                ],
                "factory_count": len(factory_pairs),
                "capacity_value": capacity_total,
                "existing_order_quantity": existing_total,
                "planned_total_order": planned_total,
                "oc_available": None if capacity_total is None else capacity_total - existing_total - planned_total,
            }
        )

    summary_sort_key_functions: dict[str, Callable[[dict[str, Any]], Any]] = {
        "month": lambda row: str(row["month"]),
        "capacity_value": lambda row: row["capacity_value"],
        "existing_order_quantity": lambda row: row["existing_order_quantity"],
        "planned_total_order": lambda row: row["planned_total_order"],
        "oc_available": lambda row: row["oc_available"],
    }
    summary.sort(key=lambda row: str(row["month"]))
    summary_sort_key = summary_sort_key_functions.get(sort_by)
    if summary_sort_key is not None:
        sortable_summary = [row for row in summary if summary_sort_key(row) is not None]
        missing_summary = [row for row in summary if summary_sort_key(row) is None]
        sortable_summary.sort(key=summary_sort_key, reverse=sort_order == "desc")
        summary = sortable_summary + missing_summary

    return {
        "year": year,
        "packs": selected_packs,
        "details": details,
        "summary": summary,
        "warnings": warnings,
    }


def _summary_factory_label(row: dict[str, Any]) -> str:
    factory_code = str(row.get("factory_code", "")).strip()
    factory_name = str(row.get("factory_name", "")).strip()
    if factory_code and factory_name:
        return f"{factory_code} - {factory_name}"
    return factory_code or factory_name


def _append_summary_group(
    sheet: Worksheet,
    label: str,
    rows: Sequence[dict[str, Any]],
) -> None:
    if not rows:
        return

    start_row = sheet.max_row + 1
    for index, row in enumerate(rows):
        sheet.append(
            [
                label if index == 0 else None,
                row.get("month", ""),
                _to_k_pieces(row.get("capacity_value")),
                _to_k_pieces(row.get("existing_order_quantity", 0)),
                _to_k_pieces(row.get("planned_total_order", 0)),
                _to_k_pieces(row.get("oc_available")),
            ]
        )

    end_row = sheet.max_row
    if end_row > start_row:
        sheet.merge_cells(start_row=start_row, start_column=1, end_row=end_row, end_column=1)
    sheet.cell(start_row, 1).alignment = Alignment(horizontal="center", vertical="center")


def build_oc_result_workbook(result: dict[str, Any], view: str) -> BytesIO:
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet["A1"] = "Unit: K"
    sheet["A1"].font = Font(bold=True)
    if view == "summary":
        sheet.title = "OC Summary"
        headers = [
            "Factory",
            "Month",
            "OC (K pcs)",
            "Existing Order (K pcs)",
            "Planned Total (K pcs)",
            "OC Available (K pcs)",
        ]
        sheet.append(headers)
        detail_rows = sorted(
            result.get("details", []),
            key=lambda row: (
                str(row.get("factory_code", "")).strip().upper(),
                str(row.get("month", "")),
            ),
        )
        factory_groups: dict[str, tuple[str, list[dict[str, Any]]]] = {}
        for row in detail_rows:
            factory_code = str(row.get("factory_code", "")).strip()
            factory_name = str(row.get("factory_name", "")).strip()
            group_key = factory_code.upper() or f"name:{factory_name.casefold()}"
            if group_key not in factory_groups:
                factory_groups[group_key] = (_summary_factory_label(row), [])
            factory_groups[group_key][1].append(row)

        for label, rows in factory_groups.values():
            _append_summary_group(sheet, label, rows)

        if len(factory_groups) > 1:
            total_rows = sorted(result.get("summary", []), key=lambda row: str(row.get("month", "")))
            _append_summary_group(sheet, "所选工厂合计", total_rows)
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
                (
                    f"{pack} FC Quantity (K pcs)",
                    f"{pack} Existing Quantity (K pcs)",
                    f"{pack} Status",
                )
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
    for cell in sheet[2]:
        cell.font = Font(color="FFFFFF", bold=True)
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center")
    sheet.freeze_panes = "A3"
    last_column = openpyxl.utils.get_column_letter(sheet.max_column)
    sheet.auto_filter.ref = f"A2:{last_column}{sheet.max_row}"
    for column_number in range(1, sheet.max_column + 1):
        letter = openpyxl.utils.get_column_letter(column_number)
        sheet.column_dimensions[letter].width = 18
        if column_number >= (3 if view == "summary" else 4):
            for cell in sheet[letter][2:]:
                if isinstance(cell.value, (int, float, Decimal)):
                    cell.number_format = "#,##0.000"

    output = BytesIO()
    workbook.save(output)
    workbook.close()
    output.seek(0)
    return output
