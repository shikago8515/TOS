from __future__ import annotations

from pathlib import Path
from typing import Any
from uuid import uuid4

import openpyxl
import xlrd
from xlrd.xldate import xldate_as_datetime


ALLOWED_EXCEL_EXTENSIONS = {".xls", ".xlsx", ".xlsm"}


def ensure_openpyxl_workbook_path(
    source_path: str | Path,
    temp_dir: str | Path,
    *,
    role_label: str,
    warnings: list[str] | None = None,
) -> Path:
    workbook_path = Path(source_path)
    if workbook_path.suffix.lower() != ".xls":
        return workbook_path

    target_dir = Path(temp_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    converted_path = target_dir / f"{workbook_path.stem}-openpyxl-{uuid4().hex}.xlsx"

    try:
        book = xlrd.open_workbook(str(workbook_path), formatting_info=True)
    except Exception as exc:
        raise ValueError(
            f"{role_label} 无法读取 .xls，请确认文件未加密且可被 Excel 打开后另存为 .xlsx"
        ) from exc

    try:
        converted_workbook = openpyxl.Workbook()
        default_sheet = converted_workbook.active
        converted_workbook.remove(default_sheet)

        for sheet_index in range(book.nsheets):
            source_sheet = book.sheet_by_index(sheet_index)
            target_sheet = converted_workbook.create_sheet(title=source_sheet.name)
            _copy_sheet_values(source_sheet, target_sheet, book.datemode)
            _copy_merged_ranges(source_sheet, target_sheet)

        if not converted_workbook.sheetnames:
            converted_workbook.create_sheet(title="Sheet1")

        converted_workbook.save(converted_path)
    finally:
        release_resources = getattr(book, "release_resources", None)
        if callable(release_resources):
            release_resources()

    if warnings is not None:
        warnings.append(
            f"{role_label} 为 .xls，已按值优先转换为临时 .xlsx；格式、宏、公式和透视表不会保留。"
        )

    return converted_path


def _copy_sheet_values(source_sheet: Any, target_sheet: openpyxl.worksheet.worksheet.Worksheet, datemode: int) -> None:
    for row_index in range(source_sheet.nrows):
        for column_index in range(source_sheet.ncols):
            cell = source_sheet.cell(row_index, column_index)
            value = _convert_xlrd_cell_value(cell, datemode)
            if value is None:
                continue
            target_sheet.cell(row=row_index + 1, column=column_index + 1, value=value)


def _copy_merged_ranges(source_sheet: Any, target_sheet: openpyxl.worksheet.worksheet.Worksheet) -> None:
    for row_start, row_end, column_start, column_end in getattr(source_sheet, "merged_cells", []):
        if row_end - row_start <= 1 and column_end - column_start <= 1:
            continue
        target_sheet.merge_cells(
            start_row=row_start + 1,
            start_column=column_start + 1,
            end_row=row_end,
            end_column=column_end,
        )


def _convert_xlrd_cell_value(cell: Any, datemode: int) -> object | None:
    if cell.ctype in {xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK}:
        return None
    if cell.ctype == xlrd.XL_CELL_DATE:
        return xldate_as_datetime(cell.value, datemode)
    if cell.ctype == xlrd.XL_CELL_BOOLEAN:
        return bool(cell.value)
    if cell.ctype == xlrd.XL_CELL_ERROR:
        return xlrd.error_text_from_code.get(int(cell.value), str(cell.value))
    return cell.value
