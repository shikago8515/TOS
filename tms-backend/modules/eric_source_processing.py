# -*- coding: utf-8 -*-
"""Eric Pack Size 源文件处理。"""

import logging
import os
from contextlib import redirect_stdout
from io import StringIO
from typing import Any, Dict, List

from openpyxl import Workbook, load_workbook
from openpyxl.styles import numbers

from modules.eric_workbook_utils import (
    EXCEL_DATE_FORMAT,
    SIZE_COL_START,
    QuantityKey,
    add_auto_filter,
    apply_final_data_column_widths,
    convert_text_to_number,
    format_date_value,
    get_actual_data_rows,
    is_empty_row,
    is_header_row,
    is_meaningful_row,
    normalize_output_value,
    normalize_po_key,
    normalize_quantity,
    normalize_size_name,
    normalize_text_key,
    prepare_openpyxl_input,
)
from utils.file_utils import build_generated_output_filename, write_generated_output_atomically
from utils.public_error_utils import PublicProcessingError, module_failure_payload


logger = logging.getLogger(__name__)

__all__ = [
    "add_and_fill_columns",
    "process_split",
    "process_unpivot",
    "process_file",
    "read_final_data",
]


def add_and_fill_columns(input_file: str, output_file: str) -> str:
    print("[1/3] 添加 PO Number1 / Article Number1，并向下填充 PO Number1")
    prepared_input_file = prepare_openpyxl_input(
        input_file,
        os.path.dirname(output_file),
        "Pack Size breakdown",
    )
    wb = load_workbook(prepared_input_file)
    for sheet_name in wb.sheetnames:
        ws = wb[sheet_name]
        actual_rows = get_actual_data_rows(ws)
        print(f"  处理 Sheet: {sheet_name}，实际数据行: {actual_rows}")
        ws.insert_cols(8)
        ws.cell(row=1, column=8).value = "PO Number1"
        for row in range(2, actual_rows + 1):
            ws.cell(row=row, column=8).value = ws.cell(row=row, column=1).value
        ws.insert_cols(9)
        ws.cell(row=1, column=9).value = "Article Number1"
        for row in range(2, actual_rows + 1):
            ws.cell(row=row, column=9).value = ws.cell(row=row, column=3).value
        last_value = None
        filled_count = 0
        for row in range(2, actual_rows + 1):
            cell = ws.cell(row=row, column=8)
            current_val = cell.value
            if current_val is None or current_val == "":
                if last_value is not None:
                    cell.value = last_value
                    filled_count += 1
            else:
                last_value = current_val
        print(f"    PO Number1 空值填充: {filled_count}")
    wb.save(output_file)
    print(f"  输出 step1: {output_file}")
    return output_file


def process_split(input_file: str, output_file: str) -> str:
    print("[2/3] 按 PO 标题行拆分 Sheet")
    wb = load_workbook(input_file, data_only=True)
    new_wb = Workbook()
    new_wb.remove(new_wb.active)
    sheet_counter = 1
    for ws_name in wb.sheetnames:
        ws = wb[ws_name]
        header_rows = [r for r in range(1, ws.max_row + 1) if is_header_row(ws, r)]
        print(f"  原 Sheet: {ws_name}，找到数据块: {len(header_rows)}")
        for idx, header_row in enumerate(header_rows):
            data_end = header_rows[idx + 1] - 1 if idx + 1 < len(header_rows) else ws.max_row
            if idx + 1 == len(header_rows):
                data_end = max(
                    (r for r in range(ws.max_row, header_row, -1) if not is_empty_row(ws, r)),
                    default=ws.max_row,
                )
            new_ws = new_wb.create_sheet(title=str(sheet_counter))
            for source_row in range(header_row, data_end + 1):
                if is_empty_row(ws, source_row):
                    continue
                # 拆分文件只作为下一步数据源，跳过样式复制能明显降低大文件耗时。
                new_ws.append([
                    ws.cell(row=source_row, column=col).value
                    for col in range(1, ws.max_column + 1)
                ])
            first_po = ws.cell(row=header_row + 1, column=1).value if header_row + 1 <= data_end else "N/A"
            print(f"    拆分 Sheet {sheet_counter}，PO: {first_po}")
            sheet_counter += 1
    if not new_wb.sheetnames:
        raise PublicProcessingError("未找到包含 'PO Number' 的标题行，无法拆分数据块")
    new_wb.save(output_file)
    print(f"  输出 split: {output_file}")
    return output_file


def process_unpivot(input_file: str, output_file: str) -> str:
    print("[3/3] 逆透视尺码列并生成 Final_Data")
    wb = load_workbook(input_file, data_only=True)
    new_wb = Workbook()
    new_wb.remove(new_wb.active)
    new_headers = [
        "PO Number", "Working Number", "Article Number", "PODD", "Shipment Mode",
        "Gps Customer Number", "Country", "PO Number1", "Article Number1", "Size", "Quantity",
    ]
    ws_out = new_wb.create_sheet("Final_Data")
    for c, header in enumerate(new_headers, 1):
        ws_out.cell(row=1, column=c, value=header)
    row_count = 0
    emitted_po_keys = set()

    def append_final_row(fixed_values: List[Any], size_name: Any, quantity: Any) -> None:
        nonlocal row_count
        row_values = list(fixed_values)
        po_key = row_values[7] or row_values[0]
        if po_key:
            if po_key in emitted_po_keys:
                row_values[0] = None
            else:
                emitted_po_keys.add(po_key)
        output_row = [
            normalize_output_value(value)
            for value in row_values + [normalize_size_name(size_name), quantity]
        ]
        ws_out.append(output_row)
        row_count += 1
        current_row = ws_out.max_row
        ws_out.cell(row=current_row, column=4).number_format = EXCEL_DATE_FORMAT
        ws_out.cell(row=current_row, column=8).number_format = numbers.FORMAT_GENERAL
        ws_out.cell(row=current_row, column=6).number_format = "@"
        ws_out.cell(row=current_row, column=10).number_format = "@"

    for ws_name in wb.sheetnames:
        ws = wb[ws_name]
        headers = [ws.cell(row=1, column=col).value for col in range(1, ws.max_column + 1)]
        size_cols = [(c, headers[c - 1]) for c in range(SIZE_COL_START, ws.max_column + 1) if headers[c - 1]]
        print(f"  处理 Sheet: {ws_name}，尺码列: {len(size_cols)}")
        for row in range(2, ws.max_row + 1):
            if is_empty_row(ws, row, 9):
                continue
            fixed = [ws.cell(row=row, column=c).value or "" for c in range(1, 10)]
            fixed[3] = format_date_value(fixed[3])
            fixed[7] = convert_text_to_number(fixed[7])
            has_qty = False
            for col, size_name in size_cols:
                val = ws.cell(row=row, column=col).value
                if val is None or not str(val).strip():
                    continue
                try:
                    qty = float(val)
                except (TypeError, ValueError):
                    continue
                if qty > 0:
                    append_final_row(fixed, size_name, int(qty))
                    has_qty = True
            if not has_qty:
                append_final_row(fixed, "", "")
    apply_final_data_column_widths(ws_out)
    add_auto_filter(ws_out)
    new_wb.save(output_file)
    print(f"  输出 final: {output_file}")
    print(f"  Final_Data 行数: {row_count}")
    return output_file


def read_final_data(final_file: str) -> dict[str, Any]:
    wb = load_workbook(final_file, read_only=True, data_only=True)
    try:
        if "Final_Data" not in wb.sheetnames:
            raise PublicProcessingError("结果文件缺少 Final_Data 工作表")
        ws = wb["Final_Data"]
        row_iter = ws.iter_rows(values_only=True)
        header_row = next(row_iter, None)
        if not header_row:
            raise PublicProcessingError("Final_Data 工作表为空")
        headers = [str(value).strip() if value is not None else "" for value in header_row]
        records = [
            dict(zip(headers, row))
            for row in row_iter
            if is_meaningful_row(row)
        ]
    finally:
        wb.close()
    quantity_map: Dict[QuantityKey, int] = {}
    quantity_order: List[QuantityKey] = []
    po_set = set()
    po_order: List[str] = []
    for record in records:
        po_key = normalize_po_key(record.get("PO Number1") or record.get("PO Number"))
        article_key = normalize_text_key(record.get("Article Number1") or record.get("Article Number"))
        size_key = normalize_text_key(normalize_size_name(record.get("Size")))
        quantity = normalize_quantity(record.get("Quantity"))
        if po_key:
            if po_key not in po_set:
                po_order.append(po_key)
                po_set.add(po_key)
        if po_key and article_key and size_key and quantity is not None:
            key = (po_key, article_key, size_key)
            if key not in quantity_map:
                quantity_order.append(key)
            quantity_map[key] = quantity_map.get(key, 0) + quantity
    return {
        "headers": headers,
        "records": records,
        "quantity_map": quantity_map,
        "quantity_order": quantity_order,
        "po_set": po_set,
        "po_order": po_order,
    }


def process_file(self: Any, input_file: str, output_dir: str) -> Dict[str, Any]:
    """执行 Eric 三步转换，并只在完整结果生成后原子发布最终文件。"""

    result: Dict[str, Any] = {
        "success": False,
        "message": "",
        "logs": [],
        "output_path": None,
        "row_count": 0,
    }
    os.makedirs(output_dir, exist_ok=True)
    request_id = os.path.basename(os.path.normpath(output_dir)).rsplit("_", 1)[-1]
    final_name = build_generated_output_filename("eric_result", request_id)
    output_prefix = os.path.join(output_dir, os.path.splitext(final_name)[0])
    step1 = f"{output_prefix}_step1.xlsx"
    step2 = f"{output_prefix}_split.xlsx"
    final = os.path.join(output_dir, final_name)

    buffer = StringIO()
    try:
        with redirect_stdout(buffer):
            self.add_and_fill_columns(input_file, step1)
            self.process_split(step1, step2)
            write_generated_output_atomically(
                final,
                lambda temporary_path: self.process_unpivot(step2, temporary_path),
            )

        workbook = load_workbook(final, read_only=True, data_only=True)
        try:
            row_count = (
                max(workbook["Final_Data"].max_row - 1, 0)
                if "Final_Data" in workbook.sheetnames
                else 0
            )
        finally:
            workbook.close()
        result.update(
            success=True,
            message="Eric Excel 数据处理完成",
            logs=[line for line in buffer.getvalue().splitlines() if line.strip()],
            output_path=final,
            row_count=row_count,
        )
    except Exception as exc:
        result.update(
            module_failure_payload(
                exc,
                logger=logger,
                log_message="Eric Excel processing failed",
            )
        )
    return result
