from __future__ import annotations

import re
from io import BytesIO
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

import openpyxl
from openpyxl.styles import Alignment, Font, PatternFill

from utils.excel_header_detection import locate_openpyxl_header, normalize_whitespace_header


ALL_STYLES_HEADERS = (
    "Pack",
    "Season",
    "Working Number",
    "Factory Code",
    ("Factory", "Factory Name"),
    "Merch",
    ("FC Month", "Factory Month"),
    ("FC Quantity", "FC Quantity (pcs)", "FC Quantity (Pieces)"),
)
FACTORY_CAPACITY_HEADERS = (
    "Factory Code",
    ("Factory", "Factory Name"),
    "Month",
    ("OC", "Capacity", "OC (pcs)", "OC (Pieces)"),
)
ALL_STYLES_EXPORT_HEADERS = (
    "Pack",
    "Season",
    "Working Number",
    "Factory Code",
    "Factory",
    "Merch",
    "FC Month",
    "FC Quantity (pcs)",
)
FACTORY_CAPACITY_EXPORT_HEADERS = ("Factory Code", "Factory", "Month", "OC (pcs)")
MONTH_PATTERN = re.compile(r"^(\d{4})-(\d{2})$")


def normalize_month_value(value: Any, *, row_number: int, field_label: str) -> str:
    if isinstance(value, (datetime, date)):
        return value.strftime("%Y-%m")

    text = str(value or "").strip()
    match = MONTH_PATTERN.fullmatch(text)
    if not match:
        raise ValueError(f"第 {row_number} 行 {field_label} 必须使用 YYYY-MM 格式。")
    month = int(match.group(2))
    if month < 1 or month > 12:
        raise ValueError(f"第 {row_number} 行 {field_label} 必须使用 YYYY-MM 格式。")
    return f"{match.group(1)}-{month:02d}"


def normalize_optional_month_value(value: Any, *, row_number: int, field_label: str) -> str | None:
    if value is None or str(value).strip() == "":
        return None
    return normalize_month_value(value, row_number=row_number, field_label=field_label)


def parse_non_negative_decimal(value: Any, *, row_number: int, field_label: str) -> Decimal:
    if isinstance(value, bool) or value is None:
        raise ValueError(f"第 {row_number} 行 {field_label} 必须是有效数字。")
    text = str(value).replace(",", "").strip()
    try:
        number = Decimal(text)
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"第 {row_number} 行 {field_label} 必须是有效数字。") from exc
    if not number.is_finite():
        raise ValueError(f"第 {row_number} 行 {field_label} 必须是有效数字。")
    if number < 0:
        raise ValueError(f"第 {row_number} 行 {field_label} 不能为负数。")
    return number


def parse_optional_non_negative_decimal(
    value: Any,
    *,
    row_number: int,
    field_label: str,
) -> Decimal | None:
    if value is None or str(value).strip() == "":
        return None
    return parse_non_negative_decimal(value, row_number=row_number, field_label=field_label)


def required_text(value: Any, *, row_number: int, field_label: str) -> str:
    text = str(value or "").strip()
    if not text:
        raise ValueError(f"第 {row_number} 行 {field_label} 不能为空。")
    return text


def _row_value(values: tuple[Any, ...], column_number: int) -> Any:
    index = column_number - 1
    return values[index] if index < len(values) else None


def _is_blank(value: Any) -> bool:
    return value is None or str(value).strip() == ""


def parse_all_styles_workbook(path: str | Path, file_label: str) -> list[dict[str, Any]]:
    workbook = openpyxl.load_workbook(path, data_only=True, read_only=True)
    try:
        header = locate_openpyxl_header(
            workbook,
            ALL_STYLES_HEADERS,
            file_label=file_label,
            role_label="All Styles",
            preferred_sheet_names=("All Styles", "Forecast view"),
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
            if all(_is_blank(value) for value in values):
                continue
            fc_month_value = _row_value(row_values, columns["fc month"])
            fc_quantity_value = _row_value(row_values, columns["fc quantity"])
            fc_month_blank = _is_blank(fc_month_value)
            fc_quantity_blank = _is_blank(fc_quantity_value)
            if fc_month_blank != fc_quantity_blank:
                raise ValueError(
                    f"第 {row_number} 行 FC Month 与 FC Quantity 必须同时填写或同时为空。"
                )
            rows.append(
                {
                    "pack": required_text(
                        _row_value(row_values, columns["pack"]),
                        row_number=row_number,
                        field_label="Pack",
                    ).upper(),
                    "season": required_text(
                        _row_value(row_values, columns["season"]),
                        row_number=row_number,
                        field_label="Season",
                    ),
                    "working_number": required_text(
                        _row_value(row_values, columns["working number"]),
                        row_number=row_number,
                        field_label="Working Number",
                    ),
                    "factory_code": required_text(
                        _row_value(row_values, columns["factory code"]),
                        row_number=row_number,
                        field_label="Factory Code",
                    ).upper(),
                    "factory_name": required_text(
                        _row_value(row_values, columns["factory"]),
                        row_number=row_number,
                        field_label="Factory",
                    ),
                    "merch": required_text(
                        _row_value(row_values, columns["merch"]),
                        row_number=row_number,
                        field_label="Merch",
                    ),
                    "fc_month": None
                    if fc_month_blank
                    else normalize_month_value(
                        fc_month_value,
                        row_number=row_number,
                        field_label="FC Month",
                    ),
                    "fc_quantity": None
                    if fc_quantity_blank
                    else parse_non_negative_decimal(
                        fc_quantity_value,
                        row_number=row_number,
                        field_label="FC Quantity",
                    ),
                    "source_row_number": row_number,
                }
            )
        return rows
    finally:
        workbook.close()


def parse_factory_capacity_workbook(path: str | Path, file_label: str) -> list[dict[str, Any]]:
    workbook = openpyxl.load_workbook(path, data_only=True, read_only=True)
    try:
        header = locate_openpyxl_header(
            workbook,
            FACTORY_CAPACITY_HEADERS,
            file_label=file_label,
            role_label="Factory OC",
            preferred_sheet_names=("Factory OC",),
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
            if all(_is_blank(value) for value in values):
                continue
            rows.append(
                {
                    "factory_code": required_text(
                        _row_value(row_values, columns["factory code"]),
                        row_number=row_number,
                        field_label="Factory Code",
                    ).upper(),
                    "factory_name": required_text(
                        _row_value(row_values, columns["factory"]),
                        row_number=row_number,
                        field_label="Factory",
                    ),
                    "capacity_month": normalize_month_value(
                        _row_value(row_values, columns["month"]),
                        row_number=row_number,
                        field_label="Month",
                    ),
                    "capacity_value": parse_non_negative_decimal(
                        _row_value(row_values, columns["oc"]),
                        row_number=row_number,
                        field_label="OC",
                    ),
                    "source_row_number": row_number,
                }
            )
        return rows
    finally:
        workbook.close()


def build_all_styles_workbook(rows: list[dict[str, Any]] | None = None) -> BytesIO:
    values = [
        [
            row.get("pack", ""),
            row.get("season", ""),
            row.get("working_number", ""),
            row.get("factory_code", ""),
            row.get("factory_name", ""),
            row.get("merch", ""),
            row.get("fc_month") or "",
            "" if row.get("fc_quantity") is None else row["fc_quantity"],
        ]
        for row in (rows or [])
    ]
    return _build_workbook("All Styles", ALL_STYLES_EXPORT_HEADERS, values)


def build_factory_capacity_workbook(rows: list[dict[str, Any]] | None = None) -> BytesIO:
    values = [
        [
            row.get("factory_code", ""),
            row.get("factory_name", ""),
            row.get("capacity_month", ""),
            row.get("capacity_value", 0),
        ]
        for row in (rows or [])
    ]
    return _build_workbook("Factory OC", FACTORY_CAPACITY_EXPORT_HEADERS, values)


def _build_workbook(sheet_name: str, headers: tuple[str, ...], rows: list[list[Any]]) -> BytesIO:
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = sheet_name
    sheet.append(list(headers))
    for row in rows:
        sheet.append(row)

    header_fill = PatternFill("solid", fgColor="1F4E78")
    for cell in sheet[1]:
        cell.font = Font(color="FFFFFF", bold=True)
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center")
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions
    for index, header in enumerate(headers, start=1):
        sheet.column_dimensions[openpyxl.utils.get_column_letter(index)].width = max(14, len(header) + 4)
    if sheet.max_column:
        sheet.column_dimensions[openpyxl.utils.get_column_letter(sheet.max_column)].width = 18

    output = BytesIO()
    workbook.save(output)
    workbook.close()
    output.seek(0)
    return output
