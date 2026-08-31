# -*- coding: utf-8 -*-
"""iPlex 双表数据核对模块。"""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Sequence
import openpyxl
import xlrd
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from utils.excel_header_detection import format_available_sheets
from utils.file_utils import (
    build_generated_output_filename,
    write_generated_output_atomically,
)


@dataclass(frozen=True)
class IplexDualTableCompareConfig:
    main_sheet_name: str
    lookup_sheet_name: str
    main_header_row: int
    lookup_header_row: int
    main_key_column: int
    lookup_key_column: int
    four_digit_main_column: int
    four_digit_lookup_column: int
    two_digit_main_column: int
    two_digit_lookup_column: int
    four_digit_result_header: str = "4位小数差值"
    two_digit_result_header: str = "2位小数差值"


@dataclass(frozen=True)
class SheetData:
    name: str
    rows: list[list[Any]]
    max_row: int
    max_column: int


class IplexDualTableCompareModule:
    """按用户指定列生成 VLOOKUP 差值核对 Excel。"""

    EXCEPTION_SHEET_NAME = "核对异常列表"
    HELPER_SHEET_NAME = "_iplex_lookup"
    HEADER_FILL = PatternFill("solid", fgColor="FFD9EAF7")
    EXCEPTION_HEADER_FILL = PatternFill("solid", fgColor="FFFFEFEF")
    EXCEPTION_STATUS_FILL = PatternFill("solid", fgColor="FFFFC7CE")
    EXCEPTION_OK_FILL = PatternFill("solid", fgColor="FFE2F4EA")
    MISMATCH_FILL = PatternFill("solid", fgColor="FFFFC7CE")
    EXCEPTION_BORDER = Border(
        bottom=Side(style="thin", color="FFFFD6D6"),
    )
    SHORT_DATE_FORMAT = "yyyy-mm-dd"

    def inspect_workbook(
        self,
        workbook_path: str | os.PathLike[str],
        *,
        sheet_name: str | None = None,
        header_row: int = 1,
    ) -> dict[str, Any]:
        file_label = Path(workbook_path).name
        sheets = self._read_workbook(workbook_path)
        if not sheets:
            raise ValueError(f"{file_label}: 工作簿中没有可读取的 sheet")

        selected = self._select_sheet(sheets, sheet_name, file_label=file_label)
        self._validate_row_index(header_row, selected.max_row, "表头行", file_label=file_label, sheet_name=selected.name)
        header_values = selected.rows[header_row - 1] if header_row <= len(selected.rows) else []
        sample_values = (
            selected.rows[header_row]
            if header_row < len(selected.rows)
            else []
        )

        return {
            "sheets": [
                {
                    "name": sheet.name,
                    "max_row": sheet.max_row,
                    "max_column": sheet.max_column,
                }
                for sheet in sheets
            ],
            "selected_sheet": {
                "name": selected.name,
                "header_row": header_row,
                "max_row": selected.max_row,
                "max_column": selected.max_column,
                "data_row_count": max(selected.max_row - header_row, 0),
                "headers": [
                    {
                        "index": index,
                        "letter": get_column_letter(index),
                        "label": self._display_text(self._read_cell(header_values, index)),
                        "sample_value": self._display_text(self._read_cell(sample_values, index)),
                    }
                    for index in range(1, selected.max_column + 1)
                ],
            },
        }

    def process_files(
        self,
        *,
        main_path: str | os.PathLike[str],
        lookup_path: str | os.PathLike[str],
        config: IplexDualTableCompareConfig,
        output_dir: str | os.PathLike[str],
        request_id: str = "",
    ) -> dict[str, Any]:
        main_label = Path(main_path).name
        lookup_label = Path(lookup_path).name
        main_sheet = self._select_sheet(
            self._read_workbook(main_path),
            config.main_sheet_name,
            file_label=main_label,
        )
        lookup_sheet = self._select_sheet(
            self._read_workbook(lookup_path, data_only=True),
            config.lookup_sheet_name,
            file_label=lookup_label,
        )
        self._validate_config(config, main_sheet, lookup_sheet, main_label=main_label, lookup_label=lookup_label)

        output_workbook = openpyxl.Workbook()
        exception_sheet = output_workbook.active
        exception_sheet.title = self.EXCEPTION_SHEET_NAME
        result_sheet = output_workbook.create_sheet(self._safe_sheet_title(main_sheet.name))
        helper_sheet = output_workbook.create_sheet(self.HELPER_SHEET_NAME)
        # 查找表写入隐藏 helper sheet，结果列继续用 Excel 公式，方便用户打开文件后复核计算来源。
        helper_sheet.sheet_state = "hidden"

        main_max_column = main_sheet.max_column
        four_result_column = main_max_column + 1
        two_result_column = main_max_column + 2
        self._write_main_values(result_sheet, main_sheet, main_max_column)
        self._write_helper_sheet(helper_sheet, lookup_sheet, config)
        lookup_last_row = max(lookup_sheet.max_row - config.lookup_header_row + 1, 1)
        helper_last_row = max(lookup_last_row, 2)
        helper_range = f"'{self.HELPER_SHEET_NAME}'!$A$2:$C${helper_last_row}"

        result_sheet.cell(config.main_header_row, four_result_column).value = config.four_digit_result_header
        result_sheet.cell(config.main_header_row, two_result_column).value = config.two_digit_result_header

        preview_rows = self._build_preview_rows(main_sheet, lookup_sheet, config)
        mismatch_row_numbers = {row["row_number"] for row in preview_rows}
        self._write_exception_summary_sheet(exception_sheet, preview_rows)

        for row_index in range(config.main_header_row + 1, main_sheet.max_row + 1):
            row_values = main_sheet.rows[row_index - 1] if row_index - 1 < len(main_sheet.rows) else []
            key = self._normalize_key(self._read_cell(row_values, config.main_key_column))
            if not key:
                continue

            key_ref = f"{get_column_letter(config.main_key_column)}{row_index}"
            four_main_ref = f"{get_column_letter(config.four_digit_main_column)}{row_index}"
            two_main_ref = f"{get_column_letter(config.two_digit_main_column)}{row_index}"
            # 输出保留公式而不是写死差值，用户在 Excel 中调整查找数据后仍能重新计算。
            result_sheet.cell(row_index, four_result_column).value = (
                f"=ROUND({four_main_ref}-VLOOKUP({key_ref},{helper_range},2,FALSE),4)"
            )
            result_sheet.cell(row_index, two_result_column).value = (
                f"=ROUND({two_main_ref}-VLOOKUP({key_ref},{helper_range},3,FALSE),2)"
            )
            result_sheet.cell(row_index, four_result_column).number_format = "0.0000"
            result_sheet.cell(row_index, two_result_column).number_format = "0.00"
            if row_index in mismatch_row_numbers:
                for column_index in range(1, two_result_column + 1):
                    result_sheet.cell(row_index, column_index).fill = self.MISMATCH_FILL

        self._style_result_sheet(
            result_sheet,
            header_row=config.main_header_row,
            max_row=main_sheet.max_row,
            max_column=two_result_column,
        )

        output_path = Path(output_dir) / build_generated_output_filename(
            "iplex_dual_table_compare",
            request_id,
        )
        try:
            write_generated_output_atomically(
                str(output_path),
                output_workbook.save,
            )
        finally:
            output_workbook.close()

        summary = self._build_summary(main_sheet, lookup_sheet, config)
        return {
            "success": True,
            "message": f"iPlex 双表核对完成，结果文件：{output_path}",
            "logs": [],
            "output_path": str(output_path),
            "preview_rows": preview_rows,
            **summary,
        }

    def _read_workbook(
        self,
        workbook_path: str | os.PathLike[str],
        *,
        data_only: bool = False,
    ) -> list[SheetData]:
        path = Path(workbook_path)
        suffix = path.suffix.lower()
        if suffix == ".xls":
            return self._read_xls_workbook(path)
        if suffix in {".xlsx", ".xlsm"}:
            return self._read_openpyxl_workbook(path, data_only=data_only)
        raise ValueError("仅支持 .xls / .xlsx / .xlsm 文件")

    def _read_openpyxl_workbook(
        self,
        path: Path,
        *,
        data_only: bool = False,
    ) -> list[SheetData]:
        workbook = openpyxl.load_workbook(path, data_only=data_only, read_only=True)
        try:
            sheets: list[SheetData] = []
            for worksheet in workbook.worksheets:
                max_row = worksheet.max_row or 0
                max_column = worksheet.max_column or 0
                rows = [
                    list(row)
                    for row in worksheet.iter_rows(
                        min_row=1,
                        max_row=max_row,
                        max_col=max_column,
                        values_only=True,
                    )
                ]
                sheets.append(
                    SheetData(
                        name=worksheet.title,
                        rows=rows,
                        max_row=max_row,
                        max_column=max_column,
                    )
                )
            return sheets
        finally:
            workbook.close()

    def _read_xls_workbook(self, path: Path) -> list[SheetData]:
        book = xlrd.open_workbook(str(path), on_demand=True)
        try:
            sheets: list[SheetData] = []
            for sheet in book.sheets():
                rows = [
                    [
                        self._read_xls_cell(sheet, row_index, column_index, book.datemode)
                        for column_index in range(sheet.ncols)
                    ]
                    for row_index in range(sheet.nrows)
                ]
                sheets.append(
                    SheetData(
                        name=sheet.name,
                        rows=rows,
                        max_row=sheet.nrows,
                        max_column=sheet.ncols,
                    )
                )
            return sheets
        finally:
            book.release_resources()

    def _read_xls_cell(self, sheet: xlrd.sheet.Sheet, row_index: int, column_index: int, datemode: int) -> Any:
        value = sheet.cell_value(row_index, column_index)
        # `.xls` 日期是序列号，先转为 datetime，后续写入 `.xlsx` 时才能套用日期格式。
        if sheet.cell_type(row_index, column_index) == xlrd.XL_CELL_DATE:
            return xlrd.xldate.xldate_as_datetime(value, datemode)
        return value

    def _select_sheet(self, sheets: Sequence[SheetData], sheet_name: str | None, *, file_label: str) -> SheetData:
        # iPlex 是用户配置型工具；显式传入 sheet 时不做 fallback，避免误核对错误 sheet。
        if sheet_name:
            for sheet in sheets:
                if sheet.name == sheet_name:
                    return sheet
            raise ValueError(
                f"{file_label}: 未找到 sheet：{sheet_name}；"
                f"{format_available_sheets(file_label, [sheet.name for sheet in sheets])}"
            )
        return sheets[0]

    def _validate_config(
        self,
        config: IplexDualTableCompareConfig,
        main_sheet: SheetData,
        lookup_sheet: SheetData,
        *,
        main_label: str,
        lookup_label: str,
    ) -> None:
        self._validate_row_index(
            config.main_header_row,
            main_sheet.max_row,
            "主表表头行",
            file_label=main_label,
            sheet_name=main_sheet.name,
        )
        self._validate_row_index(
            config.lookup_header_row,
            lookup_sheet.max_row,
            "查找表表头行",
            file_label=lookup_label,
            sheet_name=lookup_sheet.name,
        )
        for label, column, max_column, file_label, sheet_name in (
            ("主表关键列", config.main_key_column, main_sheet.max_column, main_label, main_sheet.name),
            ("查找表关键列", config.lookup_key_column, lookup_sheet.max_column, lookup_label, lookup_sheet.name),
            ("主表 4 位数值列", config.four_digit_main_column, main_sheet.max_column, main_label, main_sheet.name),
            ("查找表 4 位数值列", config.four_digit_lookup_column, lookup_sheet.max_column, lookup_label, lookup_sheet.name),
            ("主表 2 位数值列", config.two_digit_main_column, main_sheet.max_column, main_label, main_sheet.name),
            ("查找表 2 位数值列", config.two_digit_lookup_column, lookup_sheet.max_column, lookup_label, lookup_sheet.name),
        ):
            if column < 1 or column > max_column:
                raise ValueError(f"{file_label} / {sheet_name}: {label} 超出可用列范围；可用列范围 1-{max_column}")

    def _validate_row_index(
        self,
        row_index: int,
        max_row: int,
        label: str,
        *,
        file_label: str | None = None,
        sheet_name: str | None = None,
    ) -> None:
        if row_index < 1 or row_index > max(max_row, 1):
            location = ""
            if file_label and sheet_name:
                location = f"{file_label} / {sheet_name}: "
            raise ValueError(f"{location}{label} 超出可用行范围；可用行范围 1-{max(max_row, 1)}")

    def _write_main_values(
        self,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
        sheet: SheetData,
        max_column: int,
    ) -> None:
        for row_index, row_values in enumerate(sheet.rows, start=1):
            for column_index in range(1, max_column + 1):
                value = self._read_cell(row_values, column_index)
                cell = worksheet.cell(row_index, column_index)
                cell.value = value
                if isinstance(value, (datetime, date)):
                    cell.number_format = self.SHORT_DATE_FORMAT

    def _write_helper_sheet(
        self,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
        lookup_sheet: SheetData,
        config: IplexDualTableCompareConfig,
    ) -> None:
        worksheet.append(["Lookup Key", "4 Digit Lookup Value", "2 Digit Lookup Value"])
        for source_row in lookup_sheet.rows[config.lookup_header_row:]:
            worksheet.append(
                [
                    self._read_cell(source_row, config.lookup_key_column),
                    self._read_cell(source_row, config.four_digit_lookup_column),
                    self._read_cell(source_row, config.two_digit_lookup_column),
                ]
            )

    def _style_result_sheet(
        self,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
        *,
        header_row: int,
        max_row: int,
        max_column: int,
    ) -> None:
        for cell in worksheet[header_row]:
            if cell.column <= max_column:
                cell.font = Font(bold=True)
                cell.fill = self.HEADER_FILL

        worksheet.auto_filter.ref = (
            f"A{header_row}:{get_column_letter(max_column)}{max(max_row, header_row)}"
        )
        worksheet.freeze_panes = f"A{header_row + 1}"
        for column_index in range(1, max_column + 1):
            column_letter = get_column_letter(column_index)
            width = min(
                max(
                    len(self._display_text(worksheet.cell(row=row_index, column=column_index).value))
                    for row_index in range(1, min(max_row, 50) + 1)
                )
                + 2,
                36,
            )
            worksheet.column_dimensions[column_letter].width = max(width, 10)

    def _write_exception_summary_sheet(
        self,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
        preview_rows: Sequence[dict[str, Any]],
    ) -> None:
        headers = [
            "目标表行号",
            "PO Number",
            "状态",
            "目标表单价",
            "汇总表单价",
            "单价差值",
            "目标表金额",
            "汇总表金额",
            "金额差值",
        ]
        worksheet.append(headers)

        if preview_rows:
            for preview_row in preview_rows:
                worksheet.append(
                    [
                        preview_row.get("row_number"),
                        preview_row.get("key"),
                        preview_row.get("status"),
                        None,
                        None,
                        None,
                        None,
                        None,
                        None,
                    ]
                )
                current_row = worksheet.max_row
                four_digit = preview_row.get("four_digit", {})
                two_digit = preview_row.get("two_digit", {})
                self._write_exception_number(
                    worksheet.cell(current_row, 4),
                    four_digit.get("main_value"),
                    "0.0000",
                )
                self._write_exception_number(
                    worksheet.cell(current_row, 5),
                    four_digit.get("lookup_value"),
                    "0.0000",
                )
                self._write_exception_number(
                    worksheet.cell(current_row, 6),
                    four_digit.get("difference"),
                    "0.0000",
                )
                self._write_exception_number(
                    worksheet.cell(current_row, 7),
                    two_digit.get("main_value"),
                    "0.00",
                )
                self._write_exception_number(
                    worksheet.cell(current_row, 8),
                    two_digit.get("lookup_value"),
                    "0.00",
                )
                self._write_exception_number(
                    worksheet.cell(current_row, 9),
                    two_digit.get("difference"),
                    "0.00",
                )
        else:
            worksheet.append([None, None, "全部一致", None, None, None, None, None, None])

        self._style_exception_summary_sheet(worksheet)

    def _write_exception_number(
        self,
        cell: openpyxl.cell.cell.Cell,
        value: Any,
        number_format: str,
    ) -> None:
        if value in (None, ""):
            cell.value = None
            return

        decimal_value = self._to_decimal(value)
        if decimal_value is None:
            cell.value = value
            return

        cell.value = float(decimal_value)
        cell.number_format = number_format

    def _style_exception_summary_sheet(
        self,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
    ) -> None:
        max_row = max(worksheet.max_row, 1)
        max_column = 9
        widths = [12, 16, 12, 14, 14, 12, 14, 14, 12]

        for column_index in range(1, max_column + 1):
            header_cell = worksheet.cell(row=1, column=column_index)
            header_cell.font = Font(bold=True, color="FF8A1F1F")
            header_cell.fill = self.EXCEPTION_HEADER_FILL
            header_cell.alignment = Alignment(horizontal="center", vertical="center")
            header_cell.border = self.EXCEPTION_BORDER
            worksheet.column_dimensions[get_column_letter(column_index)].width = widths[column_index - 1]

        for row_index in range(2, max_row + 1):
            worksheet.cell(row=row_index, column=2).number_format = "@"
            for column_index in range(1, max_column + 1):
                cell = worksheet.cell(row=row_index, column=column_index)
                cell.border = self.EXCEPTION_BORDER
                if column_index in {1, 4, 5, 6, 7, 8, 9}:
                    cell.alignment = Alignment(horizontal="right", vertical="center")
                else:
                    cell.alignment = Alignment(horizontal="left", vertical="center")

            status_cell = worksheet.cell(row=row_index, column=3)
            status_cell.font = Font(bold=True, color="FF9F1239")
            status_cell.fill = (
                self.EXCEPTION_OK_FILL
                if status_cell.value == "全部一致"
                else self.EXCEPTION_STATUS_FILL
            )

        worksheet.auto_filter.ref = f"A1:I{max_row}"
        worksheet.freeze_panes = "A2"

    def _build_summary(
        self,
        main_sheet: SheetData,
        lookup_sheet: SheetData,
        config: IplexDualTableCompareConfig,
    ) -> dict[str, int]:
        lookup_map = self._build_lookup_row_map(lookup_sheet, config)

        matched_count = 0
        main_row_count = 0
        four_digit_mismatch_count = 0
        two_digit_mismatch_count = 0
        for row in main_sheet.rows[config.main_header_row:]:
            key = self._normalize_key(self._read_cell(row, config.main_key_column))
            if not key:
                continue

            main_row_count += 1
            lookup_row = lookup_map.get(key)
            if lookup_row is None:
                continue
            matched_count += 1
            if self._rounded_difference(
                self._read_cell(row, config.four_digit_main_column),
                self._read_cell(lookup_row, config.four_digit_lookup_column),
                4,
            ) not in (None, Decimal("0.0000")):
                four_digit_mismatch_count += 1
            if self._rounded_difference(
                self._read_cell(row, config.two_digit_main_column),
                self._read_cell(lookup_row, config.two_digit_lookup_column),
                2,
            ) not in (None, Decimal("0.00")):
                two_digit_mismatch_count += 1

        lookup_row_count = max(lookup_sheet.max_row - config.lookup_header_row, 0)
        return {
            "main_row_count": main_row_count,
            "lookup_row_count": lookup_row_count,
            "matched_count": matched_count,
            "unmatched_count": max(main_row_count - matched_count, 0),
            "four_digit_mismatch_count": four_digit_mismatch_count,
            "two_digit_mismatch_count": two_digit_mismatch_count,
        }

    def _build_preview_rows(
        self,
        main_sheet: SheetData,
        lookup_sheet: SheetData,
        config: IplexDualTableCompareConfig,
    ) -> list[dict[str, Any]]:
        lookup_map = self._build_lookup_row_map(lookup_sheet, config)

        preview_rows: list[dict[str, Any]] = []
        for row_index, row in enumerate(main_sheet.rows[config.main_header_row:], start=config.main_header_row + 1):
            key = self._normalize_key(self._read_cell(row, config.main_key_column))
            if not key:
                continue

            lookup_row = lookup_map.get(key)
            four_main_value = self._read_cell(row, config.four_digit_main_column)
            two_main_value = self._read_cell(row, config.two_digit_main_column)

            if lookup_row is None:
                preview_rows.append(
                    {
                        "row_number": row_index,
                        "key": key,
                        "status": "未匹配",
                        "four_digit": {
                            "main_value": self._format_decimal_value(four_main_value, 4),
                            "lookup_value": "#N/A",
                            "difference": "#N/A",
                        },
                        "two_digit": {
                            "main_value": self._format_decimal_value(two_main_value, 2),
                            "lookup_value": "#N/A",
                            "difference": "#N/A",
                        },
                    }
                )
                continue

            four_lookup_value = self._read_cell(lookup_row, config.four_digit_lookup_column)
            two_lookup_value = self._read_cell(lookup_row, config.two_digit_lookup_column)
            four_difference = self._rounded_difference(four_main_value, four_lookup_value, 4)
            two_difference = self._rounded_difference(two_main_value, two_lookup_value, 2)
            has_four_mismatch = four_difference not in (None, Decimal("0.0000"))
            has_two_mismatch = two_difference not in (None, Decimal("0.00"))
            if not has_four_mismatch and not has_two_mismatch:
                continue

            preview_rows.append(
                {
                    "row_number": row_index,
                    "key": key,
                    "status": "不一致",
                    "four_digit": {
                        "main_value": self._format_decimal_value(four_main_value, 4),
                        "lookup_value": self._format_decimal_value(four_lookup_value, 4),
                        "difference": self._format_decimal(four_difference, 4),
                    },
                    "two_digit": {
                        "main_value": self._format_decimal_value(two_main_value, 2),
                        "lookup_value": self._format_decimal_value(two_lookup_value, 2),
                        "difference": self._format_decimal(two_difference, 2),
                    },
                }
            )

        return preview_rows

    def _build_lookup_row_map(
        self,
        lookup_sheet: SheetData,
        config: IplexDualTableCompareConfig,
    ) -> dict[str, list[Any]]:
        lookup_map: dict[str, list[Any]] = {}
        for row in lookup_sheet.rows[config.lookup_header_row:]:
            key = self._normalize_key(self._read_cell(row, config.lookup_key_column))
            # 查找表重复 key 时沿用首条记录，和原 VLOOKUP 行为一致。
            if key and key not in lookup_map:
                lookup_map[key] = row
        return lookup_map

    def _rounded_difference(self, left: Any, right: Any, digits: int) -> Decimal | None:
        left_decimal = self._to_decimal(left)
        right_decimal = self._to_decimal(right)
        if left_decimal is None or right_decimal is None:
            return None

        # 预览统计按结果列展示精度判断差异，避免 Excel 公式四舍五入后与接口摘要不一致。
        quant = Decimal("1").scaleb(-digits)
        return (left_decimal - right_decimal).quantize(quant, rounding=ROUND_HALF_UP)

    def _format_decimal_value(self, value: Any, digits: int) -> str:
        decimal_value = self._to_decimal(value)
        if decimal_value is None:
            return ""
        return self._format_decimal(decimal_value, digits)

    def _format_decimal(self, value: Decimal | None, digits: int) -> str:
        if value is None:
            return ""
        quant = Decimal("1").scaleb(-digits)
        return format(value.quantize(quant, rounding=ROUND_HALF_UP), f".{digits}f")

    def _to_decimal(self, value: Any) -> Decimal | None:
        if value in (None, ""):
            return None
        try:
            return Decimal(str(value))
        except (InvalidOperation, ValueError):
            return None

    def _read_cell(self, row_values: Sequence[Any], one_based_column: int) -> Any:
        index = one_based_column - 1
        return row_values[index] if 0 <= index < len(row_values) else None

    def _display_text(self, value: Any) -> str:
        if value is None:
            return ""
        return str(value).replace("\n", " ").strip()

    def _normalize_key(self, value: Any) -> str:
        if value is None:
            return ""
        if isinstance(value, float) and value.is_integer():
            return str(int(value))
        return str(value).strip()

    def _safe_sheet_title(self, title: str) -> str:
        return title[:31] or "Result"
