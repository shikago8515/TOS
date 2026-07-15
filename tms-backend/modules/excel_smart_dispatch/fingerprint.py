from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import openpyxl
import xlrd

from modules.excel_smart_dispatch.models import WorkbookFingerprint


MAX_SCAN_ROWS = 12
MAX_SCAN_COLUMNS = 100


def normalize_excel_text(value: Any) -> str:
    if value is None:
        return ""
    return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", str(value).strip().lower())


def fingerprint_workbook(path: Path) -> WorkbookFingerprint:
    extension = path.suffix.lower()
    if extension == ".xls":
        return _fingerprint_xls(path)
    if extension not in {".xlsx", ".xlsm"}:
        raise ValueError(f"暂不支持识别 {extension} 文件")

    workbook = openpyxl.load_workbook(
        path,
        read_only=True,
        data_only=False,
        keep_vba=extension == ".xlsm",
        keep_links=False,
    )
    try:
        headers: set[str] = set()
        sheet_names: list[str] = []
        for sheet in workbook.worksheets:
            sheet_names.append(sheet.title)
            for row in sheet.iter_rows(
                min_row=1,
                max_row=min(sheet.max_row, MAX_SCAN_ROWS),
                min_col=1,
                max_col=min(sheet.max_column, MAX_SCAN_COLUMNS),
                values_only=True,
            ):
                headers.update(
                    normalized
                    for value in row
                    if (normalized := normalize_excel_text(value))
                )
        return WorkbookFingerprint(
            sheet_names=tuple(sheet_names),
            headers=frozenset(headers),
        )
    finally:
        workbook.close()


def _fingerprint_xls(path: Path) -> WorkbookFingerprint:
    workbook = xlrd.open_workbook(str(path), on_demand=True)
    try:
        headers: set[str] = set()
        sheet_names: list[str] = []
        for sheet in workbook.sheets():
            sheet_names.append(sheet.name)
            for row_index in range(min(sheet.nrows, MAX_SCAN_ROWS)):
                for column_index in range(min(sheet.ncols, MAX_SCAN_COLUMNS)):
                    normalized = normalize_excel_text(
                        sheet.cell_value(row_index, column_index),
                    )
                    if normalized:
                        headers.add(normalized)
        return WorkbookFingerprint(
            sheet_names=tuple(sheet_names),
            headers=frozenset(headers),
        )
    finally:
        workbook.release_resources()
