from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from io import BytesIO
from pathlib import Path
from typing import Any

import xlrd
from openpyxl import load_workbook


SUPPORTED_EXTENSIONS = {".xls", ".xlsx", ".xlsm"}


@dataclass(frozen=True)
class WorksheetData:
    name: str
    rows: list[list[Any]]


class WorkbookPreflightError(ValueError):
    def __init__(
        self,
        message: str,
        *,
        code: str = "WORKBOOK_PREFLIGHT_FAILED",
        validation: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.validation = validation


def read_workbook(content: bytes, filename: str) -> list[WorksheetData]:
    suffix = Path(filename or "").suffix.lower()
    if suffix not in SUPPORTED_EXTENSIONS:
        raise WorkbookPreflightError("Excel 前置校验仅支持 .xls / .xlsx / .xlsm 文件。")
    if not content:
        raise WorkbookPreflightError("Excel 文件内容为空，请重新上传。")

    try:
        if suffix == ".xls":
            return _read_xls(content)
        return _read_openpyxl(content)
    except WorkbookPreflightError:
        raise
    except Exception as exc:
        raise WorkbookPreflightError(f"Excel 解析失败：{exc}") from exc


def select_sheet(
    worksheets: list[WorksheetData],
    preferred_sheet_name: str = "",
) -> WorksheetData:
    if preferred_sheet_name:
        for sheet in worksheets:
            if sheet.name == preferred_sheet_name:
                return sheet
    if not worksheets:
        raise WorkbookPreflightError("Excel 中没有可读取的工作表。")
    return worksheets[0]


def cell_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, float):
        if not math.isfinite(value):
            return ""
        if value.is_integer():
            return str(int(value))
    return str(value).strip()


def normalize_scan_header(value: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", cell_text(value).lower())


def normalize_tc_header(value: Any) -> str:
    text = cell_text(value).replace("＃", "#")
    return re.sub(r"[\s_\-./:：()\[\]{}（）【】$]+", "", text).lower()


def normalize_xo_header(value: Any) -> str:
    text = cell_text(value).replace("＃", "#").replace("$", "usd")
    return re.sub(r"[^A-Za-z0-9#]+", "", text).lower()


def normalize_scan_date(value: Any) -> str:
    if isinstance(value, datetime):
        value = value.date()
    if isinstance(value, date):
        return value.isoformat() if 2000 <= value.year <= 2100 else ""

    text = cell_text(value)
    if not text or re.fullmatch(r"\d+(?:\.\d+)?", text):
        return ""
    text = text.replace("年", "/").replace("月", "/").replace("日", "").strip()
    match = re.fullmatch(r"(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", text)
    if match:
        return _normalize_date_parts(match.group(1), match.group(2), match.group(3), 2000, 2100)
    match = re.fullmatch(r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})", text)
    if match:
        return _normalize_date_parts(match.group(3), match.group(1), match.group(2), 2000, 2100)
    match = re.fullmatch(r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})", text)
    if match:
        return _normalize_date_parts(2000 + int(match.group(3)), match.group(1), match.group(2), 2000, 2100)
    return ""


def normalize_podd_date(value: Any) -> str:
    if isinstance(value, datetime):
        value = value.date()
    if isinstance(value, date):
        return value.isoformat()

    text = cell_text(value)
    if not text:
        return ""

    if re.fullmatch(r"\d{5,6}(?:\.\d+)?", text):
        try:
            return (date(1899, 12, 30) + timedelta(days=int(float(text)))).isoformat()
        except (OverflowError, ValueError):
            return ""

    match = re.fullmatch(r"(\d{4})(\d{2})(\d{2})", text)
    if match:
        return _normalize_date_parts(*match.groups())
    match = re.fullmatch(r"(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", text)
    if match:
        return _normalize_date_parts(*match.groups())
    match = re.fullmatch(r"(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日?", text)
    if match:
        return _normalize_date_parts(*match.groups())

    match = re.fullmatch(r"(\d{1,2})[-\s/]?([A-Za-z]{3,9})[-,\s/]+(\d{2,4})", text)
    if match:
        return _normalize_date_parts(match.group(3), _parse_month_name(match.group(2)), match.group(1))
    match = re.fullmatch(r"([A-Za-z]{3,9})[-\s/]+(\d{1,2})[-,\s/]+(\d{2,4})", text)
    if match:
        return _normalize_date_parts(match.group(3), _parse_month_name(match.group(1)), match.group(2))

    match = re.fullmatch(r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})", text)
    if match:
        first, second = int(match.group(1)), int(match.group(2))
        if first > 12:
            return _normalize_date_parts(match.group(3), second, first)
        return _normalize_date_parts(match.group(3), first, second)
    return ""


def is_valid_currency_input(value: Any) -> bool:
    text = cell_text(value)
    if not text:
        return True
    normalized = re.sub(r"\b(?:USD|RMB|CNY|HKD)\b", "", text, flags=re.IGNORECASE)
    normalized = re.sub(r"[,$￥¥€£\s()]", "", normalized)
    if not re.fullmatch(r"-?\d+(?:\.\d+)?", normalized):
        return False
    try:
        return math.isfinite(float(normalized))
    except ValueError:
        return False


def validation_error(row_index: int, column: str, value: Any, reason: str) -> dict[str, Any]:
    return {
        "rowIndex": int(row_index or 0),
        "column": str(column or "").strip(),
        "value": cell_text(value),
        "reason": reason,
    }


def format_validation_message(
    title: str,
    validation: dict[str, Any],
    guidance: str,
) -> str:
    visible = []
    errors = list(validation.get("errors") or [])
    for item in errors[:8]:
        row_index = int(item.get("rowIndex") or 0)
        location = f"第 {row_index} 行" if row_index else "Excel"
        value = _truncate(item.get("value"))
        reason = str(item.get("reason") or "")
        value_text = f"当前值“{value}”{reason}" if value else reason
        visible.append(f"{location}“{item.get('column') or ''}”{value_text}")
    remaining = max(0, len(errors) - len(visible))
    remaining_text = f"；另有 {remaining} 处错误" if remaining else ""
    return f"{title}：{'；'.join(visible)}{remaining_text}。{guidance}"


def _read_openpyxl(content: bytes) -> list[WorksheetData]:
    workbook = load_workbook(BytesIO(content), read_only=True, data_only=True)
    try:
        sheets = []
        for worksheet in workbook.worksheets:
            rows = [[cell.value for cell in row] for row in worksheet.iter_rows()]
            sheets.append(WorksheetData(name=worksheet.title, rows=rows))
        return sheets
    finally:
        workbook.close()


def _read_xls(content: bytes) -> list[WorksheetData]:
    workbook = xlrd.open_workbook(file_contents=content, on_demand=True)
    try:
        sheets = []
        for name in workbook.sheet_names():
            worksheet = workbook.sheet_by_name(name)
            rows: list[list[Any]] = []
            for row_index in range(worksheet.nrows):
                values = []
                for column_index in range(worksheet.ncols):
                    cell = worksheet.cell(row_index, column_index)
                    if cell.ctype == xlrd.XL_CELL_DATE:
                        values.append(xlrd.xldate_as_datetime(cell.value, workbook.datemode))
                    elif cell.ctype in {xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK}:
                        values.append("")
                    else:
                        values.append(cell.value)
                rows.append(values)
            sheets.append(WorksheetData(name=name, rows=rows))
        return sheets
    finally:
        workbook.release_resources()


def _normalize_date_parts(
    year_value: Any,
    month_value: Any,
    day_value: Any,
    minimum_year: int = 1900,
    maximum_year: int = 9999,
) -> str:
    try:
        year = int(year_value)
        month = int(month_value)
        day = int(day_value)
        if 0 <= year < 100:
            year = 1900 + year if year >= 70 else 2000 + year
        if year < minimum_year or year > maximum_year:
            return ""
        return date(year, month, day).isoformat()
    except (TypeError, ValueError):
        return ""


def _parse_month_name(value: Any) -> int:
    months = {
        "jan": 1, "january": 1, "feb": 2, "february": 2,
        "mar": 3, "march": 3, "apr": 4, "april": 4,
        "may": 5, "jun": 6, "june": 6, "jul": 7, "july": 7,
        "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9,
        "oct": 10, "october": 10, "nov": 11, "november": 11,
        "dec": 12, "december": 12,
    }
    return months.get(cell_text(value).lower(), 0)


def _truncate(value: Any) -> str:
    text = re.sub(r"\s+", " ", cell_text(value)).strip()
    return f"{text[:37]}..." if len(text) > 40 else text
