from __future__ import annotations

import os
from datetime import date, datetime
from typing import Any, Optional, Sequence

from openpyxl import load_workbook

from modules.eric_workbook_utils import (
    QuantityKey,
    SheetRows,
    WorkbookRows,
    format_ytic_date,
    index_headers,
    is_meaningful_row,
    normalize_date_output_value,
    normalize_po_key,
    normalize_quantity,
    normalize_size_name,
    normalize_text_key,
    read_sheet_table,
    row_value,
)
from utils.public_error_utils import PublicProcessingError

try:
    import xlrd
except ImportError:  # pragma: no cover - backend requirements include xlrd
    xlrd = None


CHECK_OK = "OK"
CHECK_FINAL_ONLY = "FINAL_ONLY"
CHECK_YTIC_ONLY = "YTIC_ONLY"
CHECK_QTY_DIFF = "QTY_DIFF"
YTIC_DESTINATION_HEADERS = [
    "CUSTOMER PO NUMBER",
    "*STYLE NUMBER",
    "CUSTOMER SEASON",
    "CUSTOMER SEASON YEAR",
    "TMS OFFICE",
    "DISTRIBUTOR DIVISION",
    "*CUSTOMER DELIVERY DATE",
    "PODD",
    "DATE MARGIN",
    "*SHIP MODE",
    "SHIP MODE",
    "SHIP MODE NOTE",
    "*DESTINATION",
    "DESTINATION",
    "DESTINATION COUNT",
    "PO QTY",
    "SIZE RANGE",
    "UOM",
]
YTIC_SP_HEADERS = [
    "CUSTOMER PO NUMBER",
    "*STYLE NUMBER",
    "CUSTOMER SEASON",
    "CUSTOMER SEASON YEAR",
    "BILL TO",
    "CONSIGNEE",
    "SHIP TO",
    "CONSIGNEE ADDRESS",
    "*CUSTOMER DELIVERY DATE",
    "",
    "*SHIP MODE",
    "*DESTINATION",
    "PO QTY",
    "SIZE RANGE",
    "UOM",
]


def normalize_ship_mode(value: Any, destination: Any = None) -> str:
    text = normalize_text_key(value)
    if text in {"BY SEA", "SEA", "OCEAN"}:
        return "Ocean"
    if text in {"BY AIR", "AIR"}:
        return "Air"
    if text in {"BY COURIER", "COURIER", "AIR EXPRESS"}:
        # Germany 的 courier 在历史业务口径中归 Ocean，其它目的地仍归 Air Express。
        if normalize_text_key(destination) == "GERMANY":
            return "Ocean"
        return "Air Express"
    return "" if not text else str(value).strip()


def standardize_ytic_headers(headers: Sequence[str], standard_headers: Sequence[str]) -> list[str]:
    if len(headers) == len(standard_headers):
        return list(standard_headers)
    return list(headers)


def read_workbook_rows(file_path: str) -> WorkbookRows:
    extension = os.path.splitext(file_path)[1].lower()
    if extension == ".xls":
        if xlrd is None:
            raise PublicProcessingError("后端缺少 xlrd，无法读取 .xls 文件")
        # .xls 读取保持原始值，后续日期输出统一走 normalize_date_output_value 处理。
        book = xlrd.open_workbook(file_path, on_demand=True)
        try:
            return {
                sheet_name: [
                    [sheet.cell_value(row, col) for col in range(sheet.ncols)]
                    for row in range(sheet.nrows)
                ]
                for sheet_name in book.sheet_names()
                for sheet in [book.sheet_by_name(sheet_name)]
            }
        finally:
            book.release_resources()

    wb = load_workbook(file_path, read_only=True, data_only=True)
    try:
        return {
            ws.title: [list(row) for row in ws.iter_rows(values_only=True)]
            for ws in wb.worksheets
        }
    finally:
        wb.close()


def find_ytic_blocks(rows: SheetRows) -> list[tuple[int, int]]:
    # YTIC 明细按 PO 标题行分块；每个块内再找 Destination / Shipment 等小表。
    starts = [
        index
        for index, row in enumerate(rows[1:], 1)
        if normalize_po_key(row_value(row, 0))
    ]

    blocks = []
    for index, start in enumerate(starts):
        end = starts[index + 1] if index + 1 < len(starts) else len(rows)
        blocks.append((start, end))
    return blocks


def find_row_containing(rows: SheetRows, start: int, end: int, text: str) -> Optional[int]:
    needle = text.upper()
    for row_index in range(start, min(end, len(rows))):
        row_text = " | ".join(
            normalize_text_key(value)
            for value in rows[row_index]
            if value is not None
        )
        if needle in row_text:
            return row_index
    return None


def find_exact_section_label(
    rows: SheetRows,
    start: int,
    end: int,
    text: str,
) -> Optional[int]:
    needle = normalize_text_key(text)
    for row_index in range(start, min(end, len(rows))):
        if any(normalize_text_key(value) == needle for value in rows[row_index]):
            return row_index
    return None


def find_section_header(
    rows: SheetRows,
    start: int,
    end: int,
    required: Sequence[str],
) -> Optional[tuple[int, dict[str, int]]]:
    required_set = {item.upper() for item in required}
    for row_index in range(start, min(end, len(rows))):
        # 同一 PO 块内小节顺序会变，按必需表头集合定位，而不是固定行号。
        header_map = {
            normalize_text_key(value): col_index
            for col_index, value in enumerate(rows[row_index])
            if normalize_text_key(value)
        }
        if required_set.issubset(header_map.keys()):
            return row_index, header_map
    return None


def find_first_section_data_row(
    rows: SheetRows,
    section_row: int,
    block_end: int,
    required: Sequence[str],
) -> Optional[list[Any]]:
    header_result = find_section_header(rows, section_row + 1, block_end, required)
    if header_result is None:
        return None
    header_row, _header_map = header_result
    return first_meaningful_row_after(rows, header_row + 1, block_end)


def calculate_date_margin(left: Any, right: Any) -> Any:
    if left in (None, "") or right in (None, ""):
        return ""
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        margin = float(left) - float(right)
        return int(margin) if margin.is_integer() else margin

    # Date Margin 既要兼容 Excel 序列号，也要兼容文本日期；无法识别时保持空白，避免误导。
    left_date = normalize_date_output_value(left)
    right_date = normalize_date_output_value(right)
    if isinstance(left_date, (datetime, date)) and isinstance(right_date, (datetime, date)):
        return (left_date - right_date).days
    return ""


def normalize_destination_count_flag(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    text = str(value).strip().lower()
    # 兼容 Excel 里可能被读成文本的 0/false。
    return text not in ("", "0", "false")


def extract_ytic_size_rows_from_source(
    rows: SheetRows,
    final_quantity_map: dict[QuantityKey, int],
) -> list[dict[str, Any]]:
    size_rows: list[dict[str, Any]] = []
    for block_start, block_end in find_ytic_blocks(rows):
        po_key = normalize_po_key(row_value(rows[block_start], 0))
        sub_detail_row = find_row_containing(rows, block_start, block_end, "PO Sub Details")
        if sub_detail_row is None:
            continue

        header_result = find_section_header(
            rows,
            sub_detail_row + 1,
            block_end,
            ("COLOR", "SIZE", "QTY"),
        )
        if header_result is None:
            continue

        header_row, header_map = header_result
        color_col = header_map["COLOR"]
        size_col = header_map["SIZE"]
        qty_col = header_map["QTY"]

        for row in rows[header_row + 1:block_end]:
            color = normalize_text_key(row_value(row, color_col))
            size = normalize_text_key(normalize_size_name(row_value(row, size_col)))
            qty = normalize_quantity(row_value(row, qty_col))
            if not (po_key and color and size and qty is not None):
                if is_meaningful_row(row):
                    continue
                break

            key = (po_key, color, size)
            actual_qty = final_quantity_map.get(key)
            size_rows.append({
                "po": po_key,
                "article": color,
                "size": size,
                "quantity": qty,
                "actual_quantity": actual_qty,
                "margin": None if actual_qty is None else actual_qty - qty,
                "status": status_for_quantities(actual_qty, qty),
            })

    return size_rows


def extract_ytic_size_rows_from_sheet(
    rows: SheetRows,
    final_quantity_map: dict[QuantityKey, int],
) -> list[dict[str, Any]]:
    headers, data_rows = read_sheet_table(rows)
    header_index = index_headers(headers)
    required = ("PO NO", "COLOR", "SIZE", "QTY")
    if not all(name in header_index for name in required):
        return []

    size_rows: list[dict[str, Any]] = []
    for row in data_rows:
        po_key = normalize_po_key(row_value(row, header_index["PO NO"]))
        article = normalize_text_key(row_value(row, header_index["COLOR"]))
        size = normalize_text_key(normalize_size_name(row_value(row, header_index["SIZE"])))
        qty = normalize_quantity(row_value(row, header_index["QTY"]))
        if not (po_key and article and size and qty is not None):
            continue

        key = (po_key, article, size)
        actual_qty = final_quantity_map.get(key)
        size_rows.append({
            "po": po_key,
            "article": article,
            "size": size,
            "quantity": qty,
            "actual_quantity": actual_qty,
            "margin": None if actual_qty is None else actual_qty - qty,
            "status": status_for_quantities(actual_qty, qty),
        })

    return size_rows


def extract_destination_rows_from_source(rows: SheetRows) -> list[list[Any]]:
    output_rows: list[list[Any]] = []
    for block_start, _block_end in find_ytic_blocks(rows):
        row = rows[block_start + 5] if block_start + 5 < len(rows) else []
        po_key = normalize_po_key(row_value(rows[block_start], 0))
        destination = row_value(row, 12)
        output_rows.append([
            po_key,
            row_value(row, 2),
            row_value(row, 4),
            row_value(row, 5),
            row_value(row, 7),
            row_value(row, 9),
            row_value(row, 10),
            format_ytic_date(row_value(row, 10)),
            0,
            row_value(row, 11),
            normalize_ship_mode(row_value(row, 11), destination),
            "",
            destination,
            normalize_destination_name(destination),
            1,
            row_value(row, 13),
            row_value(row, 14),
            row_value(row, 15),
        ])
    return output_rows


def normalize_destination_name(value: Any) -> str:
    text = "" if value is None else str(value).strip()
    # YTIC 参考表里 Peru 大小写不完全一致；源表无额外标记时保留原值。
    if text.upper() == "PERU":
        return text
    return normalize_text_key(value)


def to_processed_ytic_row(row: Sequence[Any]) -> list[Any]:
    return [
        value
        for index, value in enumerate(row)
        if index not in (1, 3)
    ]


def first_meaningful_row_after(
    rows: SheetRows,
    start: int,
    end: int,
) -> Optional[list[Any]]:
    for index in range(start, min(end, len(rows))):
        if is_meaningful_row(rows[index]):
            return rows[index]
    return None


def extract_sp_rows_from_source(rows: SheetRows) -> list[list[Any]]:
    output_rows: list[list[Any]] = []
    processed_rows = [to_processed_ytic_row(row) for row in rows]

    for block_start, block_end in find_ytic_blocks(rows):
        po_key = normalize_po_key(row_value(rows[block_start], 0))
        line_row = processed_rows[block_start + 5] if block_start + 5 < len(processed_rows) else []
        output_rows.append([
            po_key,
            *[row_value(line_row, index) for index in range(1, 8)],
            row_value(line_row, 8),
            "",
            *[row_value(line_row, index) for index in range(9, 14)],
        ])

        sales_data = None
        sales_row = find_exact_section_label(rows, block_start, block_end, "Sales Confirmation")
        if sales_row is not None:
            sales_data = find_first_section_data_row(
                rows,
                sales_row,
                block_end,
                ("CUSTOMER", "*SELLER/SUPPLIER", "*BILL TO", "*CONSIGNEE"),
            )

        purchase_data = None
        purchase_row = find_exact_section_label(rows, block_start, block_end, "Purchase Confirmation")
        if purchase_row is not None:
            purchase_data = find_first_section_data_row(
                rows,
                purchase_row,
                block_end,
                ("PC NUMBER", "FACTORY", "*BILL TO", "*CONSIGNEE", "SHIP TO"),
            )

        if sales_data:
            output_rows.append([
                "",
                "",
                row_value(sales_data, 4),
                row_value(sales_data, 5),
                row_value(sales_data, 6),
                row_value(sales_data, 7),
                row_value(sales_data, 8),
                row_value(sales_data, 9),
                row_value(sales_data, 10),
                calculate_date_margin(
                    row_value(sales_data, 10),
                    row_value(purchase_data or [], 10),
                ),
                row_value(sales_data, 11),
                row_value(sales_data, 12),
                "",
                "",
                "",
            ])

        if purchase_data:
            output_rows.append([
                "",
                "",
                row_value(purchase_data, 4),
                row_value(purchase_data, 5),
                row_value(purchase_data, 6),
                row_value(purchase_data, 7),
                row_value(purchase_data, 8),
                row_value(purchase_data, 9),
                row_value(purchase_data, 10),
                "",
                row_value(purchase_data, 11),
                row_value(purchase_data, 12),
                "",
                "",
                "",
            ])

    return output_rows


def extract_ytic_tables(
    ytic_file: str,
    final_quantity_map: dict[QuantityKey, int],
) -> dict[str, Any]:
    workbook_rows = read_workbook_rows(ytic_file)
    lower_name_map = {name.lower(): name for name in workbook_rows}
    source_sheet_name = lower_name_map.get("源表") or next(iter(workbook_rows))
    source_rows = workbook_rows[source_sheet_name]

    size_rows = []
    if "提取尺寸表" in workbook_rows:
        size_rows = extract_ytic_size_rows_from_sheet(
            workbook_rows["提取尺寸表"],
            final_quantity_map,
        )
    if not size_rows:
        size_rows = extract_ytic_size_rows_from_source(source_rows, final_quantity_map)

    if "提取目的地表" in workbook_rows:
        destination_headers, destination_rows = read_sheet_table(workbook_rows["提取目的地表"])
    else:
        destination_headers = list(YTIC_DESTINATION_HEADERS)
        destination_rows = extract_destination_rows_from_source(source_rows)
    destination_headers = standardize_ytic_headers(destination_headers, YTIC_DESTINATION_HEADERS)

    if "提取SP表" in workbook_rows:
        sp_headers, sp_rows = read_sheet_table(workbook_rows["提取SP表"])
    else:
        sp_headers = list(YTIC_SP_HEADERS)
        sp_rows = extract_sp_rows_from_source(source_rows)
    sp_headers = standardize_ytic_headers(sp_headers, YTIC_SP_HEADERS)

    quantity_map: dict[QuantityKey, int] = {}
    quantity_order: list[QuantityKey] = []
    po_set: set[str] = set()
    po_order: list[str] = []
    for row in size_rows:
        po_key = row["po"]
        article_key = row["article"]
        size_key = row["size"]
        quantity = row["quantity"]
        if po_key not in po_set:
            po_order.append(po_key)
            po_set.add(po_key)
        key = (po_key, article_key, size_key)
        if key not in quantity_map:
            quantity_order.append(key)
        quantity_map[key] = quantity_map.get(key, 0) + quantity

    return {
        "size_rows": size_rows,
        "quantity_map": quantity_map,
        "quantity_order": quantity_order,
        "po_set": po_set,
        "po_order": po_order,
        "destination_headers": destination_headers,
        "destination_rows": destination_rows,
        "sp_headers": sp_headers,
        "sp_rows": sp_rows,
        "source_sheet": source_sheet_name,
    }


def status_for_quantities(final_quantity: Optional[int], ytic_quantity: Optional[int]) -> str:
    if final_quantity is None:
        return CHECK_YTIC_ONLY
    if ytic_quantity is None:
        return CHECK_FINAL_ONLY
    if final_quantity == ytic_quantity:
        return CHECK_OK
    return CHECK_QTY_DIFF
