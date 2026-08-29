# -*- coding: utf-8 -*-
"""
Eric Excel data processing integration module.

Flow:
1. Insert PO Number1 / Article Number1 helper columns.
2. Split repeated PO header blocks into separate sheets.
3. Unpivot size columns into a normalized Final_Data sheet.
"""

import logging
import os
from contextlib import redirect_stdout
from datetime import datetime
from io import StringIO
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Sequence, Tuple

from openpyxl import load_workbook

from utils.public_error_utils import PublicProcessingError, module_failure_payload

from modules.eric_workbook_utils import (
    DATE_FORMAT,
    DATE_INPUT_FORMATS,
    DATE_SERIAL_MAX,
    DATE_SERIAL_MIN,
    EXCEL_DATE_FORMAT,
    FINAL_DATA_MAX_WIDTH,
    FINAL_DATA_MIN_WIDTHS,
    MAX_AUTOFIT_SCAN_COLS,
    MAX_AUTOFIT_SCAN_ROWS,
    SIZE_COL_START,
    SIZE_NAME_ALIASES,
    QuantityKey,
    SheetRows,
    WorkbookRows,
    add_auto_filter,
    apply_date_column_formats,
    apply_final_data_column_widths,
    autofit_columns,
    clean_header,
    convert_text_to_number,
    copy_cell_style,
    copy_column_widths,
    ensure_dir,
    estimate_text_width,
    format_date_value,
    format_ytic_date,
    get_actual_data_rows,
    index_headers,
    is_empty_row,
    is_header_row,
    is_meaningful_row,
    is_output_date_header,
    normalize_date_output_value,
    normalize_output_value,
    normalize_po_key,
    normalize_quantity,
    normalize_size_name,
    normalize_text_key,
    prepare_openpyxl_input,
    read_sheet_table,
    row_value,
)
from modules.eric_source_processing import (
    add_and_fill_columns,
    process_split,
    process_unpivot,
    read_final_data,
)
from modules import eric_reconciliation
from modules.eric_ytic_parser import (
    CHECK_FINAL_ONLY,
    CHECK_OK,
    CHECK_QTY_DIFF,
    CHECK_YTIC_ONLY,
    YTIC_DESTINATION_HEADERS as parser_destination_headers,
    YTIC_SP_HEADERS as parser_sp_headers,
    calculate_date_margin,
    extract_destination_rows_from_source,
    extract_sp_rows_from_source,
    extract_ytic_size_rows_from_sheet,
    extract_ytic_size_rows_from_source,
    extract_ytic_tables,
    find_exact_section_label,
    find_first_section_data_row,
    find_row_containing,
    find_section_header,
    find_ytic_blocks,
    first_meaningful_row_after,
    normalize_destination_count_flag,
    normalize_destination_name,
    normalize_ship_mode,
    read_workbook_rows,
    standardize_ytic_headers,
    status_for_quantities,
    to_processed_ytic_row,
)

if TYPE_CHECKING:
    from openpyxl import Workbook


logger = logging.getLogger(__name__)
YTIC_DESTINATION_HEADERS = parser_destination_headers
YTIC_SP_HEADERS = parser_sp_headers

class EricModule:
    """Excel\u6570\u636e\u5904\u7406\u6574\u5408\u5de5\u5177-Eric."""

    get_actual_data_rows = staticmethod(get_actual_data_rows)
    is_header_row = staticmethod(is_header_row)
    is_empty_row = staticmethod(is_empty_row)
    copy_cell_style = staticmethod(copy_cell_style)
    copy_column_widths = staticmethod(copy_column_widths)
    estimate_text_width = staticmethod(estimate_text_width)
    autofit_columns = staticmethod(autofit_columns)
    apply_final_data_column_widths = staticmethod(apply_final_data_column_widths)
    add_auto_filter = staticmethod(add_auto_filter)
    format_date_value = staticmethod(format_date_value)
    is_output_date_header = staticmethod(is_output_date_header)
    normalize_date_output_value = staticmethod(normalize_date_output_value)
    apply_date_column_formats = staticmethod(apply_date_column_formats)
    format_ytic_date = staticmethod(format_ytic_date)
    convert_text_to_number = staticmethod(convert_text_to_number)
    normalize_size_name = staticmethod(normalize_size_name)
    normalize_output_value = staticmethod(normalize_output_value)
    prepare_openpyxl_input = staticmethod(prepare_openpyxl_input)
    normalize_text_key = staticmethod(normalize_text_key)
    normalize_po_key = staticmethod(normalize_po_key)
    normalize_quantity = staticmethod(normalize_quantity)
    is_meaningful_row = staticmethod(is_meaningful_row)
    clean_header = staticmethod(clean_header)
    read_sheet_table = staticmethod(read_sheet_table)
    index_headers = staticmethod(index_headers)
    row_value = staticmethod(row_value)

    def add_and_fill_columns(self, input_file: str, output_file: str) -> str:
        return add_and_fill_columns(input_file, output_file)

    def process_split(self, input_file: str, output_file: str) -> str:
        return process_split(input_file, output_file)

    def process_unpivot(self, input_file: str, output_file: str) -> str:
        return process_unpivot(input_file, output_file)

    normalize_ship_mode = staticmethod(normalize_ship_mode)
    standardize_ytic_headers = staticmethod(standardize_ytic_headers)
    calculate_date_margin = staticmethod(calculate_date_margin)
    normalize_destination_count_flag = staticmethod(normalize_destination_count_flag)
    normalize_destination_name = staticmethod(normalize_destination_name)
    to_processed_ytic_row = staticmethod(to_processed_ytic_row)
    status_for_quantities = staticmethod(status_for_quantities)

    def read_workbook_rows(self, file_path: str) -> WorkbookRows:
        return read_workbook_rows(file_path)

    def read_final_data(self, final_file: str) -> Dict[str, Any]:
        return read_final_data(final_file)

    def find_ytic_blocks(self, rows: SheetRows) -> List[Tuple[int, int]]:
        return find_ytic_blocks(rows)

    def find_row_containing(self, rows: SheetRows, start: int, end: int, text: str) -> Optional[int]:
        return find_row_containing(rows, start, end, text)

    def find_exact_section_label(self, rows: SheetRows, start: int, end: int, text: str) -> Optional[int]:
        return find_exact_section_label(rows, start, end, text)

    def find_section_header(
        self,
        rows: SheetRows,
        start: int,
        end: int,
        required: Sequence[str],
    ) -> Optional[Tuple[int, Dict[str, int]]]:
        return find_section_header(rows, start, end, required)

    def find_first_section_data_row(
        self,
        rows: SheetRows,
        section_row: int,
        block_end: int,
        required: Sequence[str],
    ) -> Optional[List[Any]]:
        return find_first_section_data_row(rows, section_row, block_end, required)

    def extract_ytic_size_rows_from_source(
        self,
        rows: SheetRows,
        final_quantity_map: Dict[QuantityKey, int],
    ) -> List[Dict[str, Any]]:
        return extract_ytic_size_rows_from_source(rows, final_quantity_map)

    def extract_ytic_size_rows_from_sheet(
        self,
        rows: SheetRows,
        final_quantity_map: Dict[QuantityKey, int],
    ) -> List[Dict[str, Any]]:
        return extract_ytic_size_rows_from_sheet(rows, final_quantity_map)

    def extract_destination_rows_from_source(self, rows: SheetRows) -> List[List[Any]]:
        return extract_destination_rows_from_source(rows)

    def first_meaningful_row_after(self, rows: SheetRows, start: int, end: int) -> Optional[List[Any]]:
        return first_meaningful_row_after(rows, start, end)

    def extract_sp_rows_from_source(self, rows: SheetRows) -> List[List[Any]]:
        return extract_sp_rows_from_source(rows)

    def extract_ytic_tables(
        self,
        ytic_file: str,
        final_quantity_map: Dict[QuantityKey, int],
    ) -> Dict[str, Any]:
        return extract_ytic_tables(ytic_file, final_quantity_map)


# 核对逻辑已迁至独立模块；门面保留原有实例方法签名，避免既有 API 调用方变更。
ShipmentModeKey = eric_reconciliation.ShipmentModeKey
ShipmentModeStatus = eric_reconciliation.ShipmentModeStatus
ShipmentModeResolution = eric_reconciliation.ShipmentModeResolution
RowFillResolver = eric_reconciliation.RowFillResolver
ERIC_SP_COUNTRY_HIGHLIGHT_COLOR = eric_reconciliation.ERIC_SP_COUNTRY_HIGHLIGHT_COLOR
ERIC_SP_COUNTRY_HIGHLIGHT_DESTINATIONS = eric_reconciliation.ERIC_SP_COUNTRY_HIGHLIGHT_DESTINATIONS


def _build_final_shipment_mode_index(
    self: EricModule,
    final_data: Dict[str, Any],
) -> Dict[ShipmentModeKey, ShipmentModeResolution]:
    return eric_reconciliation.build_final_shipment_mode_index(final_data)


def _build_size_check_rows(
    self: EricModule,
    final_quantity_map: Dict[QuantityKey, int],
    ytic_quantity_map: Dict[QuantityKey, int],
    preferred_order: Optional[Sequence[QuantityKey]] = None,
) -> List[List[Any]]:
    return eric_reconciliation.build_size_check_rows(
        final_quantity_map, ytic_quantity_map, preferred_order
    )


def _build_po_check_rows(
    self: EricModule,
    final_po_set: set[str],
    ytic_po_set: set[str],
    preferred_order: Optional[Sequence[str]] = None,
) -> List[List[Any]]:
    return eric_reconciliation.build_po_check_rows(
        final_po_set, ytic_po_set, preferred_order
    )


def _build_po_text_compare_rows(
    self: EricModule,
    final_data: Dict[str, Any],
    ytic_data: Dict[str, Any],
) -> List[List[Any]]:
    return eric_reconciliation.build_po_text_compare_rows(final_data, ytic_data)


def _write_table_sheet(
    self: EricModule,
    wb: "Workbook",
    title: str,
    headers: Sequence[str],
    rows: Sequence[Sequence[Any]],
    row_fill_resolver: Optional[RowFillResolver] = None,
    freeze_panes: str = "A2",
) -> None:
    eric_reconciliation.write_table_sheet(
        wb, title, headers, rows, row_fill_resolver, freeze_panes
    )


def _build_final_podd_by_po(self: EricModule, final_data: Dict[str, Any]) -> Dict[str, Any]:
    return eric_reconciliation.build_final_podd_by_po(final_data)


def _build_destination_rows_for_reconciliation(
    self: EricModule,
    final_data: Dict[str, Any],
    ytic_data: Dict[str, Any],
) -> List[List[Any]]:
    return eric_reconciliation.build_destination_rows_for_reconciliation(final_data, ytic_data)


def _write_reconciliation_workbook(
    self: EricModule,
    output_file: str,
    final_data: Dict[str, Any],
    ytic_data: Dict[str, Any],
    size_check_rows: List[List[Any]],
    po_check_rows: List[List[Any]],
    summary_rows: List[List[Any]],
) -> str:
    return eric_reconciliation.write_reconciliation_workbook(
        output_file, final_data, ytic_data, size_check_rows, po_check_rows, summary_rows
    )


def _process_reconciliation(
    self: EricModule,
    pack_file: str,
    ytic_file: str,
    output_dir: str,
) -> Dict[str, Any]:
    result: Dict[str, Any] = {
        "success": False,
        "message": "",
        "logs": [],
        "output_path": None,
        "row_count": 0,
        "difference_count": 0,
        "po_difference_count": 0,
        "size_check_count": 0,
    }

    ensure_dir(output_dir)
    buffer = StringIO()
    try:
        with redirect_stdout(buffer):
            final_result = self.process_file(pack_file, output_dir)
            if not final_result["success"] or not final_result["output_path"]:
                if final_result.get("public_error"):
                    raise PublicProcessingError(str(final_result["public_error"]))
                raise RuntimeError("Final_Data generation failed")

            final_data = self.read_final_data(final_result["output_path"])
            ytic_data = self.extract_ytic_tables(ytic_file, final_data["quantity_map"])
            size_check_rows = self.build_size_check_rows(
                final_data["quantity_map"],
                ytic_data["quantity_map"],
                ytic_data.get("quantity_order", []),
            )
            po_check_rows = self.build_po_text_compare_rows(final_data, ytic_data)

            difference_count = sum(1 for row in size_check_rows if row[-1] != CHECK_OK)
            po_difference_count = sum(1 for row in po_check_rows if row[-1] != CHECK_OK)
            final_only_count = sum(1 for row in size_check_rows if row[-1] == CHECK_FINAL_ONLY)
            ytic_only_count = sum(1 for row in size_check_rows if row[-1] == CHECK_YTIC_ONLY)
            qty_diff_count = sum(1 for row in size_check_rows if row[-1] == CHECK_QTY_DIFF)

            summary_rows = [
                ["Final_Data 行数", len(final_data["records"])],
                ["Final_Data PO 数", len(final_data["po_set"])],
                ["YTIC 尺寸行数", len(ytic_data["size_rows"])],
                ["YTIC PO 数", len(ytic_data["po_set"])],
                ["Size_Check 总项", len(size_check_rows)],
                ["数量完全一致项", len(size_check_rows) - difference_count],
                ["数量差异项", qty_diff_count],
                ["Final_Data 独有项", final_only_count],
                ["YTIC 独有项", ytic_only_count],
                ["PO 差异项", po_difference_count],
                ["YTIC 来源 Sheet", ytic_data["source_sheet"]],
                ["核对状态", "通过" if difference_count == 0 and po_difference_count == 0 else "存在差异"],
            ]

            base_name = os.path.splitext(os.path.basename(pack_file))[0]
            timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
            output_file = os.path.join(output_dir, f"{base_name}_eric_reconcile_{timestamp}.xlsx")
            self.write_reconciliation_workbook(
                output_file,
                final_data,
                ytic_data,
                size_check_rows,
                po_check_rows,
                summary_rows,
            )

            print(f"[4/4] 生成 Eric 核对诊断包: {output_file}")
            print(f"  Size_Check 总项: {len(size_check_rows)}")
            print(f"  数量差异项: {difference_count}")
            print(f"  PO 差异项: {po_difference_count}")

        result.update({
            "success": True,
            "message": "Eric 最终核对诊断包生成完成",
            "logs": [line for line in buffer.getvalue().splitlines() if line.strip()],
            "output_path": output_file,
            "row_count": len(final_data["records"]),
            "difference_count": difference_count,
            "po_difference_count": po_difference_count,
            "size_check_count": len(size_check_rows),
        })
    except Exception as exc:
        result.update(module_failure_payload(exc, logger=logger, log_message="Eric reconciliation failed"))

    return result


def _process_file(self: EricModule, input_file: str, output_dir: str) -> Dict[str, Any]:
    result: Dict[str, Any] = {
        "success": False, "message": "", "logs": [], "output_path": None, "row_count": 0,
    }
    ensure_dir(output_dir)
    base_name = os.path.splitext(os.path.basename(input_file))[0]
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    output_prefix = os.path.join(output_dir, f"{base_name}_eric_{timestamp}")
    step1 = f"{output_prefix}_step1.xlsx"
    step2 = f"{output_prefix}_split.xlsx"
    final = f"{output_prefix}_final.xlsx"

    buffer = StringIO()
    try:
        with redirect_stdout(buffer):
            self.add_and_fill_columns(input_file, step1)
            self.process_split(step1, step2)
            self.process_unpivot(step2, final)

        row_count = 0
        wb = load_workbook(final, read_only=True, data_only=True)
        if "Final_Data" in wb.sheetnames:
            row_count = max(wb["Final_Data"].max_row - 1, 0)
        wb.close()
        result.update(
            success=True, message="Eric Excel 数据处理完成",
            logs=[line for line in buffer.getvalue().splitlines() if line.strip()],
            output_path=final, row_count=row_count,
        )
    except Exception as exc:
        result.update(module_failure_payload(exc, logger=logger, log_message="Eric Excel processing failed"))
    return result


EricModule.size_check_remark = staticmethod(eric_reconciliation.size_check_remark)
EricModule.normalize_compare_text = staticmethod(eric_reconciliation.normalize_compare_text)
EricModule.ordered_unique_text = staticmethod(eric_reconciliation.ordered_unique_text)
EricModule.po_text_compare_status_label = staticmethod(
    eric_reconciliation.po_text_compare_status_label
)
EricModule.build_ytic_sp_row_fill_resolver = staticmethod(
    eric_reconciliation.build_ytic_sp_row_fill_resolver
)
EricModule.build_final_data_rows_for_reconciliation = staticmethod(
    eric_reconciliation.build_final_data_rows_for_reconciliation
)
EricModule.build_final_shipment_mode_index = _build_final_shipment_mode_index
EricModule.build_size_check_rows = _build_size_check_rows
EricModule.build_po_check_rows = _build_po_check_rows
EricModule.build_po_text_compare_rows = _build_po_text_compare_rows
EricModule.write_table_sheet = _write_table_sheet
EricModule.build_final_podd_by_po = _build_final_podd_by_po
EricModule.build_destination_rows_for_reconciliation = _build_destination_rows_for_reconciliation
EricModule.write_reconciliation_workbook = _write_reconciliation_workbook
EricModule.process_reconciliation = _process_reconciliation
EricModule.process_file = _process_file
