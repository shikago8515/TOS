from __future__ import annotations

import copy
import os
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Sequence, Tuple

from openpyxl.styles import numbers
from openpyxl.utils import get_column_letter

from utils.excel_legacy_conversion import ensure_openpyxl_workbook_path


DATE_FORMAT = "MM/DD/YYYY"
EXCEL_DATE_FORMAT = numbers.FORMAT_DATE_XLSX14
DATE_INPUT_FORMATS = ("%Y-%m-%d", "%Y/%m/%d", "%m/%d/%y", "%m/%d/%Y", "%d/%m/%y", "%d/%m/%Y")
DATE_SERIAL_MIN = 20000
DATE_SERIAL_MAX = 80000
SIZE_COL_START = 10
SIZE_NAME_ALIASES = {
    "A2XL": "A/2XL",
}
FINAL_DATA_MIN_WIDTHS = {
    1: 13,
    2: 18,
    3: 16,
    4: 12,
    5: 15,
    6: 21,
    7: 24,
    8: 13,
    9: 17,
    10: 10,
    11: 11,
}
FINAL_DATA_MAX_WIDTH = 36
MAX_AUTOFIT_SCAN_ROWS = 1000
MAX_AUTOFIT_SCAN_COLS = 80

SheetRows = List[List[Any]]
WorkbookRows = Dict[str, SheetRows]
QuantityKey = Tuple[str, str, str]


def ensure_dir(dir_path: str) -> None:
    os.makedirs(dir_path, exist_ok=True)


def get_actual_data_rows(ws: Any) -> int:
    actual_rows = 0
    for row in range(2, ws.max_row + 1):
        b_value = ws.cell(row=row, column=2).value
        if b_value is not None and b_value != "":
            actual_rows = row
    if actual_rows == 0:
        for col in range(1, ws.max_column + 1):
            for row in range(2, ws.max_row + 1):
                cell_value = ws.cell(row=row, column=col).value
                if cell_value is not None and cell_value != "":
                    actual_rows = max(row, actual_rows)
    return max(actual_rows, 2)


def is_header_row(ws: Any, row: int) -> bool:
    val = ws.cell(row=row, column=1).value
    return bool(val and 'PO Number' in str(val))


def is_empty_row(ws: Any, row: int, max_col: Optional[int] = None) -> bool:
    max_col = max_col or ws.max_column
    return all(ws.cell(row=row, column=col).value is None for col in range(1, max_col + 1))


def copy_cell_style(source: Any, target: Any) -> None:
    if not source.has_style:
        return
    try:
        target.font = copy.copy(source.font)
        target.border = copy.copy(source.border)
        target.fill = copy.copy(source.fill)
        target.number_format = source.number_format
        target.alignment = copy.copy(source.alignment)
    except Exception:
        pass


def copy_column_widths(source_ws: Any, target_ws: Any, col_count: int) -> None:
    for col in range(1, col_count + 1):
        col_letter = get_column_letter(col)
        if source_ws.column_dimensions[col_letter].width:
            target_ws.column_dimensions[col_letter].width = source_ws.column_dimensions[col_letter].width


def estimate_text_width(value: Any) -> int:
    if value is None:
        return 0
    return sum(2 if ord(char) > 255 else 1 for char in str(value))


def autofit_columns(ws: Any, min_width: int = 8, max_width: int = 50) -> None:
    max_row = min(ws.max_row, MAX_AUTOFIT_SCAN_ROWS)
    max_column = min(ws.max_column, MAX_AUTOFIT_SCAN_COLS)
    for col_idx in range(1, max_column + 1):
        max_length = 0
        column_letter = get_column_letter(col_idx)
        for row_idx in range(1, max_row + 1):
            try:
                cell = ws.cell(row=row_idx, column=col_idx)
                if cell.data_type == "f":
                    continue
                max_length = max(max_length, estimate_text_width(cell.value))
            except Exception:
                pass
        adjusted_width = min(max(max_length + 2, min_width), max_width)
        ws.column_dimensions[column_letter].width = adjusted_width


def apply_final_data_column_widths(ws: Any) -> None:
    autofit_columns(ws, min_width=8, max_width=FINAL_DATA_MAX_WIDTH)
    for col_index, min_width in FINAL_DATA_MIN_WIDTHS.items():
        col_letter = get_column_letter(col_index)
        current_width = ws.column_dimensions[col_letter].width or 0
        ws.column_dimensions[col_letter].width = max(current_width, min_width)


def add_auto_filter(ws: Any) -> None:
    if ws.max_column == 0:
        return
    max_col_letter = get_column_letter(ws.max_column)
    ws.auto_filter.ref = f"A1:{max_col_letter}{ws.max_row}"


def format_date_value(value: Any) -> Any:
    if value is None or value == "":
        return ""
    return normalize_date_output_value(value)


def is_output_date_header(header: Any) -> bool:
    text = re.sub(r"\s+", " ", str(header or "").strip().upper())
    if text == "PODD":
        return True
    return "DATE" in text and "MARGIN" not in text


def normalize_date_output_value(value: Any) -> Any:
    if value is None or value == "":
        return value
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if DATE_SERIAL_MIN <= float(value) <= DATE_SERIAL_MAX:
            try:
                # Excel 日期序列号按 1899-12-30 epoch 转换，避免输出 PODD/Date Margin 时显示裸数字。
                excel_epoch = datetime(1899, 12, 30)
                return (excel_epoch + timedelta(days=float(value))).date()
            except Exception:
                return value
        return value
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return ""
        if re.fullmatch(r"\d+(?:\.\d+)?", text):
            numeric_value = float(text)
            if DATE_SERIAL_MIN <= numeric_value <= DATE_SERIAL_MAX:
                try:
                    # 某些导出会把日期序列号存成文本，这里与数值日期走同一套转换。
                    excel_epoch = datetime(1899, 12, 30)
                    return (excel_epoch + timedelta(days=numeric_value)).date()
                except Exception:
                    return value
        for fmt in DATE_INPUT_FORMATS:
            try:
                return datetime.strptime(text, fmt).date()
            except ValueError:
                continue
        return value
    return value


def apply_date_column_formats(ws: Any, headers: Sequence[str]) -> None:
    date_columns = [
        index
        for index, header in enumerate(headers, start=1)
        if is_output_date_header(header)
    ]
    for column in date_columns:
        for row in range(2, ws.max_row + 1):
            cell = ws.cell(row=row, column=column)
            if isinstance(cell.value, (datetime, date)):
                cell.number_format = EXCEL_DATE_FORMAT


def format_ytic_date(value: Any) -> Any:
    return normalize_date_output_value(value)


def convert_text_to_number(value: Any) -> Any:
    if value is None or value == "":
        return value
    try:
        return int(value)
    except (ValueError, TypeError):
        try:
            return float(value)
        except (ValueError, TypeError):
            return value


def normalize_size_name(value: Any) -> str:
    if value is None:
        return ""
    size_name = str(value).strip()
    return SIZE_NAME_ALIASES.get(size_name, size_name)


def normalize_output_value(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, str) and not value.strip():
        return None
    return value


def prepare_openpyxl_input(input_file: str, temp_dir: str, role_label: str) -> str:
    warnings: list[str] = []
    prepared_path = ensure_openpyxl_workbook_path(
        input_file,
        temp_dir,
        role_label=role_label,
        warnings=warnings,
    )
    for warning in warnings:
        print(f"WARN: {warning}")
    return os.fspath(prepared_path)


def normalize_text_key(value: Any) -> str:
    if value is None:
        return ""
    return str(value).strip().upper()


def normalize_po_key(value: Any) -> str:
    if value is None or value == "":
        return ""
    text = str(value).strip()
    if text.endswith(".0"):
        text = text[:-2]
    digits = re.sub(r"\D", "", text)
    if not digits:
        return ""
    return digits.zfill(10)


def normalize_quantity(value: Any) -> Optional[int]:
    if value is None or value == "":
        return None
    try:
        return int(round(float(value)))
    except (TypeError, ValueError):
        return None


def is_meaningful_row(row: Sequence[Any]) -> bool:
    return any(value is not None and str(value).strip() != "" for value in row)


def clean_header(value: Any, fallback_index: int) -> str:
    if value is None or str(value).strip() == "":
        return f"Column {fallback_index + 1}"
    return str(value).strip()


def read_sheet_table(rows: SheetRows) -> tuple[list[str], list[list[Any]]]:
    if not rows:
        return [], []

    header_index = 0
    for index, row in enumerate(rows):
        if is_meaningful_row(row):
            # YTIC 原始表前面可能有空行，首个有效行才是实际表头。
            header_index = index
            break

    headers = [clean_header(value, index) for index, value in enumerate(rows[header_index])]
    data_rows = [list(row) for row in rows[header_index + 1:] if is_meaningful_row(row)]
    return headers, data_rows


def index_headers(headers: Sequence[str]) -> Dict[str, int]:
    return {str(header).strip().upper(): index for index, header in enumerate(headers)}


def row_value(row: Sequence[Any], index: int) -> Any:
    if 0 <= index < len(row):
        return row[index]
    return None
