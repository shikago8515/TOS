# -*- coding: utf-8 -*-
"""Jane 成品表共享核对能力。"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any, Iterable, Mapping

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter


@dataclass(frozen=True)
class JaneDetailRecord:
    """一条可按 PO 与行项目唯一定位的成品表业务明细。"""

    working_sheet: str
    po_number: Any
    po_line_item: Any
    fields: Mapping[str, Any]
    source_role: str


@dataclass(frozen=True)
class JaneFieldDifference:
    """同一业务字段在来源和生成结果中的差异。"""

    field_name: str
    source_value: Any
    generated_value: Any


@dataclass
class JaneDetailComparison:
    """一个唯一键的核对结果。"""

    working_sheet: str
    display_po_number: str
    display_po_line_item: str
    source_record: JaneDetailRecord | None
    generated_record: JaneDetailRecord | None
    status: str
    remarks: str
    differences: list[JaneFieldDifference] = field(default_factory=list)


@dataclass(frozen=True)
class JaneComparisonStats:
    """写入核对 Sheet 后返回的统计。"""

    source_po_count: int
    generated_po_count: int
    detail_count: int
    different_field_count: int
    missing_record_count: int
    duplicate_key_count: int


class JaneWorkbookCompareModule:
    """比较 Jane 成品表来源明细与最终明细。"""

    PO_SHEET = "PO_Text_Compare"
    DETAILS_SHEET = "Details_Compare"
    IGNORED_SHEETS = {
        "Summary",
        "Sheet1",
        "错误信息",
        PO_SHEET,
        DETAILS_SHEET,
    }
    _NUMERIC_PATTERN = re.compile(r"^[+-]?\d+(?:\.\d+)?$")
    _PENDING_EACH_PO_TOTAL = object()
    _MISMATCH_FILL = PatternFill("solid", fgColor="FFC7CE")
    _STRUCTURE_FILL = PatternFill("solid", fgColor="FCE4D6")
    _HEADER_FILL = PatternFill("solid", fgColor="1F4E78")
    _THIN_BORDER = Border(
        left=Side(style="thin", color="D9E2F3"),
        right=Side(style="thin", color="D9E2F3"),
        top=Side(style="thin", color="D9E2F3"),
        bottom=Side(style="thin", color="D9E2F3"),
    )
    _PO_HEADER = "PO Number"
    _LINE_HEADER = "PO Line Item #"
    _PO_QTY_HEADER = "PO QTY"
    _EACH_PO_TOTAL_HEADER = "EACH PO TOTAL QTY"
    _DESTINATION_HEADER = "DESTINATION"
    _DATE_CHECK_HEADER = "CRD/PODD一致"

    @staticmethod
    def _normalize_text(value: Any) -> str:
        if value is None:
            return ""
        if isinstance(value, float) and math.isnan(value):
            return ""
        text = str(value).strip()
        if text.lower() in {"none", "nan", "nat"}:
            return ""
        return text

    @classmethod
    def normalize_key_identifier(cls, value: Any) -> str:
        """消除 Excel 数字存储差异，同时保留非数字业务标识。"""

        text = cls._normalize_text(value)
        if not text:
            return ""
        try:
            decimal_value = Decimal(text)
        except InvalidOperation:
            return text.upper()
        if decimal_value == decimal_value.to_integral_value():
            return str(int(decimal_value))
        return text.upper()

    @classmethod
    def _normalize_comparable_value(cls, value: Any) -> tuple[str, Any]:
        if value is None:
            return ("blank", "")
        if isinstance(value, datetime):
            return ("date", value.date().isoformat())
        if isinstance(value, date):
            return ("date", value.isoformat())
        if isinstance(value, float) and math.isnan(value):
            return ("blank", "")
        if isinstance(value, bool):
            return ("bool", value)

        text = cls._normalize_text(value)
        if not text:
            return ("blank", "")
        if cls._NUMERIC_PATTERN.fullmatch(text):
            try:
                return ("number", Decimal(text))
            except InvalidOperation:
                pass
        return ("text", text)

    @classmethod
    def _record_key(cls, record: JaneDetailRecord) -> tuple[str, str]:
        return (
            cls.normalize_key_identifier(record.po_number),
            cls.normalize_key_identifier(record.po_line_item),
        )

    @classmethod
    def _index_records(
        cls,
        records: Iterable[JaneDetailRecord],
    ) -> dict[tuple[str, str], list[JaneDetailRecord]]:
        index: dict[tuple[str, str], list[JaneDetailRecord]] = {}
        for record in records:
            index.setdefault(cls._record_key(record), []).append(record)
        return index

    @classmethod
    def _natural_sort_key(cls, value: str) -> tuple[tuple[int, Any], ...]:
        return tuple(
            (0, int(part)) if part.isdigit() else (1, part.upper())
            for part in re.split(r"(\d+)", value)
            if part
        )

    @classmethod
    def _detail_key_sort(
        cls,
        key: tuple[str, str],
    ) -> tuple[tuple[tuple[int, Any], ...], tuple[tuple[int, Any], ...]]:
        return (
            cls._natural_sort_key(key[0]),
            cls._natural_sort_key(key[1]),
        )

    @classmethod
    def _display_identifier(cls, value: Any) -> str:
        return cls._normalize_text(value)

    @classmethod
    def _format_remark_value(cls, value: Any) -> str:
        text = cls._normalize_text(value) or "<空>"
        return text if len(text) <= 120 else f"{text[:117]}..."

    @classmethod
    def _ordered_field_names(
        cls,
        source_record: JaneDetailRecord,
        generated_record: JaneDetailRecord,
    ) -> list[str]:
        names: list[str] = []
        for field_name in [
            *source_record.fields.keys(),
            *generated_record.fields.keys(),
        ]:
            if field_name not in names:
                names.append(field_name)
        return names

    def _compare_unique_records(
        self,
        source_record: JaneDetailRecord,
        generated_record: JaneDetailRecord,
    ) -> list[JaneFieldDifference]:
        differences: list[JaneFieldDifference] = []
        if self._normalize_text(source_record.working_sheet) != self._normalize_text(
            generated_record.working_sheet
        ):
            differences.append(
                JaneFieldDifference(
                    field_name="Working Sheet",
                    source_value=source_record.working_sheet,
                    generated_value=generated_record.working_sheet,
                )
            )

        for field_name in self._ordered_field_names(
            source_record,
            generated_record,
        ):
            source_value = source_record.fields.get(field_name)
            generated_value = generated_record.fields.get(field_name)
            if self._normalize_comparable_value(
                source_value
            ) == self._normalize_comparable_value(generated_value):
                continue
            differences.append(
                JaneFieldDifference(
                    field_name=field_name,
                    source_value=source_value,
                    generated_value=generated_value,
                )
            )
        return differences

    def _compare_key(
        self,
        source_records: list[JaneDetailRecord],
        generated_records: list[JaneDetailRecord],
    ) -> JaneDetailComparison:
        source_record = source_records[0] if source_records else None
        generated_record = generated_records[0] if generated_records else None
        display_record = source_record or generated_record
        if display_record is None:
            raise ValueError("核对键缺少来源和结果记录")

        working_sheet = (
            source_record.working_sheet
            if source_record is not None
            else generated_record.working_sheet
        )
        display_po_number = self._display_identifier(display_record.po_number)
        display_po_line_item = self._display_identifier(
            display_record.po_line_item
        )

        duplicate_reasons: list[str] = []
        if len(source_records) > 1:
            duplicate_reasons.append(
                f"来源出现 {len(source_records)} 条重复记录"
            )
        if len(generated_records) > 1:
            duplicate_reasons.append(
                f"生成结果出现 {len(generated_records)} 条重复记录"
            )
        if duplicate_reasons:
            return JaneDetailComparison(
                working_sheet=working_sheet,
                display_po_number=display_po_number,
                display_po_line_item=display_po_line_item,
                source_record=source_record,
                generated_record=generated_record,
                status="DUPLICATE_KEY",
                remarks="；".join(duplicate_reasons)
                + "，无法按 PO Number + PO Line Item # 一一核对。",
            )

        if source_record is None:
            return JaneDetailComparison(
                working_sheet=working_sheet,
                display_po_number=display_po_number,
                display_po_line_item=display_po_line_item,
                source_record=None,
                generated_record=generated_record,
                status="MISSING_IN_SOURCE",
                remarks=(
                    "最终成品表存在该 PO Number + PO Line Item #，"
                    "但来源数据未找到对应记录。"
                ),
            )
        if generated_record is None:
            return JaneDetailComparison(
                working_sheet=working_sheet,
                display_po_number=display_po_number,
                display_po_line_item=display_po_line_item,
                source_record=source_record,
                generated_record=None,
                status="MISSING_IN_OUTPUT",
                remarks=(
                    "来源存在该 PO Number + PO Line Item #，"
                    "但最终成品表未找到对应记录。"
                ),
            )

        differences = self._compare_unique_records(
            source_record,
            generated_record,
        )
        if not differences:
            return JaneDetailComparison(
                working_sheet=working_sheet,
                display_po_number=display_po_number,
                display_po_line_item=display_po_line_item,
                source_record=source_record,
                generated_record=generated_record,
                status="OK",
                remarks="",
            )

        remarks = "；".join(
            (
                f"{difference.field_name} 不一致："
                f"原表={self._format_remark_value(difference.source_value)}，"
                f"新表={self._format_remark_value(difference.generated_value)}"
            )
            for difference in differences
        )
        return JaneDetailComparison(
            working_sheet=working_sheet,
            display_po_number=display_po_number,
            display_po_line_item=display_po_line_item,
            source_record=source_record,
            generated_record=generated_record,
            status="DIFFERENT",
            remarks=remarks,
            differences=differences,
        )

    def compare_records(
        self,
        source_records: Iterable[JaneDetailRecord],
        generated_records: Iterable[JaneDetailRecord],
    ) -> list[JaneDetailComparison]:
        """按 PO Number + PO Line Item # 比较来源和生成结果。"""

        source_index = self._index_records(source_records)
        generated_index = self._index_records(generated_records)
        keys = sorted(
            set(source_index).union(generated_index),
            key=self._detail_key_sort,
        )
        return [
            self._compare_key(
                source_index.get(key, []),
                generated_index.get(key, []),
            )
            for key in keys
        ]

    @classmethod
    def _normalize_header(cls, value: Any) -> str:
        return re.sub(r"\s+", " ", cls._normalize_text(value)).strip()

    @classmethod
    def _to_number(cls, value: Any) -> float:
        if isinstance(value, bool):
            return 0.0
        if isinstance(value, (int, float, Decimal)):
            if isinstance(value, float) and math.isnan(value):
                return 0.0
            return float(value)
        text = cls._normalize_text(value)
        if not text or text.startswith("="):
            return 0.0
        try:
            return float(Decimal(text))
        except InvalidOperation:
            return 0.0

    @classmethod
    def _find_header_column(
        cls,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
        header_name: str,
        *,
        row_index: int = 1,
    ) -> int | None:
        target = cls._normalize_header(header_name).upper()
        for column_index in range(1, worksheet.max_column + 1):
            header = cls._normalize_header(
                worksheet.cell(row=row_index, column=column_index).value
            ).upper()
            if header == target:
                return column_index
        return None

    @classmethod
    def _visible_header(
        cls,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
        column_index: int,
        value: Any,
    ) -> str:
        column_letter = get_column_letter(column_index)
        if worksheet.column_dimensions[column_letter].hidden:
            return ""
        header = cls._normalize_header(value)
        if header.upper().startswith("_JANE_"):
            return ""
        return header

    @classmethod
    def _section_header_rows(
        cls,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
    ) -> list[int]:
        return [
            row_index
            for row_index in range(1, worksheet.max_row + 1)
            if cls._normalize_header(
                worksheet.cell(row=row_index, column=14).value
            ).upper()
            == "SOURCING SIZE"
        ]

    @classmethod
    def _section_data_end(
        cls,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
        data_start_row: int,
    ) -> int:
        for row_index in range(data_start_row, worksheet.max_row + 1):
            destination_marker = cls._normalize_header(
                worksheet.cell(row=row_index, column=14).value
            ).upper()
            first_cell = cls._normalize_header(
                worksheet.cell(row=row_index, column=1).value
            ).upper()
            if destination_marker in {"SUB. TOTAL", "SOURCING SIZE"}:
                return row_index - 1
            if first_cell == "TOTAL":
                return row_index - 1
        return worksheet.max_row

    def _base_field_columns(
        self,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
    ) -> list[tuple[int, str]]:
        fields: list[tuple[int, str]] = []
        for column_index in range(1, min(13, worksheet.max_column) + 1):
            header = self._visible_header(
                worksheet,
                column_index,
                worksheet.cell(row=1, column=column_index).value,
            )
            if not header or header in {self._PO_HEADER, self._LINE_HEADER}:
                continue
            fields.append((column_index, header))
        return fields

    def _extra_field_columns(
        self,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
        each_po_total_col: int,
    ) -> list[tuple[int, str]]:
        fields: list[tuple[int, str]] = []
        for column_index in range(
            each_po_total_col + 1,
            worksheet.max_column + 1,
        ):
            header = self._visible_header(
                worksheet,
                column_index,
                worksheet.cell(row=1, column=column_index).value,
            )
            if header:
                fields.append((column_index, header))
        return fields

    def _extract_section_records(
        self,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
        *,
        header_row: int,
        source_role: str,
        field_defaults: Mapping[str, Any],
        field_overrides: Mapping[str, Any],
    ) -> list[JaneDetailRecord]:
        po_qty_col = self._find_header_column(
            worksheet,
            self._PO_QTY_HEADER,
            row_index=header_row,
        )
        if po_qty_col is None:
            return []
        each_po_total_col = self._find_header_column(
            worksheet,
            self._EACH_PO_TOTAL_HEADER,
        )
        if each_po_total_col is None:
            each_po_total_col = po_qty_col + 1

        size_columns: list[tuple[int, str]] = []
        for column_index in range(15, po_qty_col):
            header = self._visible_header(
                worksheet,
                column_index,
                worksheet.cell(
                    row=header_row,
                    column=column_index,
                ).value,
            )
            if header:
                size_columns.append((column_index, header))

        jane_po_col = self._find_header_column(worksheet, "_Jane_PO")
        base_columns = self._base_field_columns(worksheet)
        extra_columns = self._extra_field_columns(
            worksheet,
            each_po_total_col,
        )
        normalized_defaults = {
            self._normalize_header(key): value
            for key, value in field_defaults.items()
        }
        normalized_overrides = {
            self._normalize_header(key): value
            for key, value in field_overrides.items()
        }
        date_check_requested = (
            self._DATE_CHECK_HEADER in normalized_defaults
            or self._DATE_CHECK_HEADER in normalized_overrides
            or any(
                header == self._DATE_CHECK_HEADER
                for _, header in extra_columns
            )
        )

        records: list[JaneDetailRecord] = []
        current_po = ""
        current_market_po: Any = None
        data_start_row = header_row + 2
        data_end_row = self._section_data_end(
            worksheet,
            data_start_row,
        )
        for row_index in range(data_start_row, data_end_row + 1):
            line_item = worksheet.cell(
                row=row_index,
                column=3,
            ).value
            if not self._normalize_text(line_item):
                continue

            displayed_po = worksheet.cell(
                row=row_index,
                column=1,
            ).value
            if self._normalize_text(displayed_po):
                current_po = self._normalize_text(displayed_po)
            elif jane_po_col is not None:
                helper_po = worksheet.cell(
                    row=row_index,
                    column=jane_po_col,
                ).value
                if self._normalize_text(helper_po):
                    current_po = self._normalize_text(helper_po)
            if not current_po:
                continue
            market_po_value = worksheet.cell(
                row=row_index,
                column=2,
            ).value
            if self._normalize_text(market_po_value):
                current_market_po = market_po_value

            fields: dict[str, Any] = {}
            for column_index, header in base_columns:
                field_value = worksheet.cell(
                    row=row_index,
                    column=column_index,
                ).value
                if (
                    header == "Market PO Number"
                    and not self._normalize_text(field_value)
                ):
                    field_value = current_market_po
                fields[header] = field_value
            fields[self._DESTINATION_HEADER] = worksheet.cell(
                row=row_index,
                column=14,
            ).value
            for column_index, header in size_columns:
                fields[header] = worksheet.cell(
                    row=row_index,
                    column=column_index,
                ).value
            fields[self._PO_QTY_HEADER] = sum(
                self._to_number(
                    worksheet.cell(
                        row=row_index,
                        column=column_index,
                    ).value
                )
                for column_index, _ in size_columns
            )

            each_po_cell_value = worksheet.cell(
                row=row_index,
                column=each_po_total_col,
            ).value
            fields[self._EACH_PO_TOTAL_HEADER] = (
                self._PENDING_EACH_PO_TOTAL
                if self._normalize_text(each_po_cell_value)
                else None
            )
            for column_index, header in extra_columns:
                fields[header] = worksheet.cell(
                    row=row_index,
                    column=column_index,
                ).value

            for header, value in normalized_defaults.items():
                if not self._normalize_text(fields.get(header)):
                    fields[header] = value
            fields.update(normalized_overrides)
            if date_check_requested:
                crd_value = fields.get("Customer Request Date (CRD)")
                podd_value = fields.get("PODD")
                fields[self._DATE_CHECK_HEADER] = (
                    "y"
                    if self._normalize_comparable_value(crd_value)
                    == self._normalize_comparable_value(podd_value)
                    else "n"
                )

            records.append(
                JaneDetailRecord(
                    working_sheet=worksheet.title,
                    po_number=current_po,
                    po_line_item=line_item,
                    fields=fields,
                    source_role=source_role,
                )
            )
        return records

    def _apply_each_po_totals(
        self,
        records: list[JaneDetailRecord],
    ) -> None:
        po_totals: dict[tuple[str, str], float] = {}
        for record in records:
            po_key = (
                self._normalize_text(record.working_sheet).upper(),
                self.normalize_key_identifier(record.po_number),
            )
            po_totals[po_key] = (
                po_totals.get(po_key, 0.0)
                + self._to_number(record.fields.get(self._PO_QTY_HEADER))
            )
        for record in records:
            fields = record.fields
            if not isinstance(fields, dict):
                continue
            if fields.get(
                self._EACH_PO_TOTAL_HEADER
            ) is self._PENDING_EACH_PO_TOTAL:
                po_key = (
                    self._normalize_text(record.working_sheet).upper(),
                    self.normalize_key_identifier(record.po_number),
                )
                fields[self._EACH_PO_TOTAL_HEADER] = po_totals.get(
                    po_key,
                    0.0,
                )

    def recalculate_each_po_totals(
        self,
        records: Iterable[JaneDetailRecord],
    ) -> None:
        """组合多个来源后，按款号 Sheet + PO 重算可见 PO 总数。"""

        record_list = list(records)
        totals: dict[tuple[str, str], float] = {}
        for record in record_list:
            total_key = (
                self._normalize_text(record.working_sheet).upper(),
                self.normalize_key_identifier(record.po_number),
            )
            totals[total_key] = (
                totals.get(total_key, 0.0)
                + self._to_number(record.fields.get(self._PO_QTY_HEADER))
            )
        for record in record_list:
            fields = record.fields
            if not isinstance(fields, dict):
                continue
            if fields.get(self._EACH_PO_TOTAL_HEADER) is None:
                continue
            total_key = (
                self._normalize_text(record.working_sheet).upper(),
                self.normalize_key_identifier(record.po_number),
            )
            fields[self._EACH_PO_TOTAL_HEADER] = totals.get(
                total_key,
                0.0,
            )

    def extract_detail_records(
        self,
        workbook: openpyxl.Workbook,
        *,
        source_role: str,
        field_defaults: Mapping[str, Any] | None = None,
        field_overrides: Mapping[str, Any] | None = None,
    ) -> list[JaneDetailRecord]:
        """从全部款号 Sheet 提取可比较的可见业务明细。"""

        records: list[JaneDetailRecord] = []
        for worksheet in workbook.worksheets:
            if worksheet.title in self.IGNORED_SHEETS:
                continue
            if self._find_header_column(
                worksheet,
                self._LINE_HEADER,
            ) is None:
                continue
            for header_row in self._section_header_rows(worksheet):
                records.extend(
                    self._extract_section_records(
                        worksheet,
                        header_row=header_row,
                        source_role=source_role,
                        field_defaults=field_defaults or {},
                        field_overrides=field_overrides or {},
                    )
                )
        self._apply_each_po_totals(records)
        return records

    @classmethod
    def _remove_existing_comparison_sheets(
        cls,
        workbook: openpyxl.Workbook,
    ) -> None:
        for sheet_name in (cls.PO_SHEET, cls.DETAILS_SHEET):
            if sheet_name in workbook.sheetnames:
                workbook.remove(workbook[sheet_name])

    @classmethod
    def _style_header(
        cls,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
    ) -> None:
        for cell in worksheet[1]:
            cell.fill = cls._HEADER_FILL
            cell.font = Font(color="FFFFFF", bold=True)
            cell.alignment = Alignment(
                horizontal="center",
                vertical="center",
                wrap_text=True,
            )
            cell.border = cls._THIN_BORDER

    @classmethod
    def _finish_diagnostic_sheet(
        cls,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
    ) -> None:
        worksheet.freeze_panes = "A2"
        worksheet.auto_filter.ref = worksheet.dimensions
        max_column = worksheet.max_column
        normal_alignment = Alignment(vertical="top", wrap_text=False)
        remarks_alignment = Alignment(vertical="top", wrap_text=True)
        max_lengths = [0] * max_column

        for row in worksheet.iter_rows(max_col=max_column):
            is_body_row = row[0].row >= 2
            for cell in row:
                max_lengths[cell.column - 1] = max(
                    max_lengths[cell.column - 1],
                    len(cls._normalize_text(cell.value)),
                )
                if is_body_row:
                    cell.border = cls._THIN_BORDER
                    cell.alignment = (
                        remarks_alignment
                        if cell.column == max_column
                        else normal_alignment
                    )

        for column_index, max_length in enumerate(max_lengths, start=1):
            column_letter = get_column_letter(column_index)
            worksheet.column_dimensions[column_letter].width = min(
                max(max_length + 2, 12),
                48,
            )

    @classmethod
    def _display_po_map(
        cls,
        records: Iterable[JaneDetailRecord],
    ) -> dict[str, str]:
        display_map: dict[str, str] = {}
        for record in records:
            po_key = cls.normalize_key_identifier(record.po_number)
            if not po_key or po_key in display_map:
                continue
            display_map[po_key] = cls._display_identifier(record.po_number)
        return display_map

    def _write_po_sheet(
        self,
        workbook: openpyxl.Workbook,
        source_records: list[JaneDetailRecord],
        generated_records: list[JaneDetailRecord],
    ) -> None:
        worksheet = workbook.create_sheet(self.PO_SHEET)
        worksheet.append(
            [
                "PO Number",
                "In Source Excel",
                "In Generated Excel",
                "Status",
                "Remarks",
            ]
        )
        source_map = self._display_po_map(source_records)
        generated_map = self._display_po_map(generated_records)
        for po_key in sorted(
            set(source_map).union(generated_map),
            key=self._natural_sort_key,
        ):
            in_source = po_key in source_map
            in_generated = po_key in generated_map
            if in_source and in_generated:
                status = "OK"
                remarks = ""
            elif in_source:
                status = "MISSING_IN_OUTPUT"
                remarks = "来源存在该 PO，但最终成品表未找到。"
            else:
                status = "MISSING_IN_SOURCE"
                remarks = "最终成品表存在该 PO，但来源数据未找到。"
            worksheet.append(
                [
                    source_map.get(po_key) or generated_map.get(po_key),
                    in_source,
                    in_generated,
                    status,
                    remarks,
                ]
            )
            if status == "MISSING_IN_OUTPUT":
                fill_columns = (3, 4, 5)
            elif status == "MISSING_IN_SOURCE":
                fill_columns = (2, 4, 5)
            else:
                fill_columns = ()
            for column_index in fill_columns:
                worksheet.cell(
                    row=worksheet.max_row,
                    column=column_index,
                ).fill = self._STRUCTURE_FILL
        self._style_header(worksheet)
        self._finish_diagnostic_sheet(worksheet)

    @classmethod
    def _comparison_field_names(
        cls,
        comparisons: Iterable[JaneDetailComparison],
    ) -> list[str]:
        field_names: list[str] = []
        for comparison in comparisons:
            for record in (
                comparison.generated_record,
                comparison.source_record,
            ):
                if record is None:
                    continue
                for field_name in record.fields:
                    if field_name not in field_names:
                        field_names.append(field_name)
        return field_names

    @staticmethod
    def _excel_value(value: Any) -> Any:
        if isinstance(value, Decimal):
            return (
                int(value)
                if value == value.to_integral_value()
                else float(value)
            )
        return value

    def _write_details_sheet(
        self,
        workbook: openpyxl.Workbook,
        comparisons: list[JaneDetailComparison],
    ) -> None:
        worksheet = workbook.create_sheet(self.DETAILS_SHEET)
        field_names = self._comparison_field_names(comparisons)
        headers = [
            "Working Sheet",
            self._PO_HEADER,
            self._LINE_HEADER,
        ]
        for field_name in field_names:
            headers.extend(
                [
                    f"Source - {field_name}",
                    f"Generated - {field_name}",
                ]
            )
        headers.extend(["Status", "Remarks"])
        worksheet.append(headers)
        status_col = len(headers) - 1
        remarks_col = len(headers)

        for comparison in comparisons:
            row_values: list[Any] = [
                comparison.working_sheet,
                comparison.display_po_number,
                comparison.display_po_line_item,
            ]
            for field_name in field_names:
                source_value = (
                    comparison.source_record.fields.get(field_name)
                    if comparison.source_record is not None
                    else None
                )
                generated_value = (
                    comparison.generated_record.fields.get(field_name)
                    if comparison.generated_record is not None
                    else None
                )
                row_values.extend(
                    [
                        self._excel_value(source_value),
                        self._excel_value(generated_value),
                    ]
                )
            row_values.extend([comparison.status, comparison.remarks or None])
            worksheet.append(row_values)
            output_row = worksheet.max_row

            if comparison.status in {
                "MISSING_IN_SOURCE",
                "MISSING_IN_OUTPUT",
                "DUPLICATE_KEY",
            }:
                for column_index in (1, 2, 3, status_col, remarks_col):
                    worksheet.cell(
                        row=output_row,
                        column=column_index,
                    ).fill = self._STRUCTURE_FILL
                continue

            for difference in comparison.differences:
                if difference.field_name == "Working Sheet":
                    worksheet.cell(row=output_row, column=1).fill = (
                        self._MISMATCH_FILL
                    )
                    continue
                field_index = field_names.index(difference.field_name)
                source_column = 4 + field_index * 2
                worksheet.cell(
                    row=output_row,
                    column=source_column,
                ).fill = self._MISMATCH_FILL
                worksheet.cell(
                    row=output_row,
                    column=source_column + 1,
                ).fill = self._MISMATCH_FILL

        self._style_header(worksheet)
        self._finish_diagnostic_sheet(worksheet)

    def _build_stats(
        self,
        source_records: list[JaneDetailRecord],
        generated_records: list[JaneDetailRecord],
        comparisons: list[JaneDetailComparison],
    ) -> JaneComparisonStats:
        source_pos = {
            self.normalize_key_identifier(record.po_number)
            for record in source_records
            if self.normalize_key_identifier(record.po_number)
        }
        generated_pos = {
            self.normalize_key_identifier(record.po_number)
            for record in generated_records
            if self.normalize_key_identifier(record.po_number)
        }
        return JaneComparisonStats(
            source_po_count=len(source_pos),
            generated_po_count=len(generated_pos),
            detail_count=len(comparisons),
            different_field_count=sum(
                len(comparison.differences)
                for comparison in comparisons
            ),
            missing_record_count=sum(
                comparison.status
                in {"MISSING_IN_SOURCE", "MISSING_IN_OUTPUT"}
                for comparison in comparisons
            ),
            duplicate_key_count=sum(
                comparison.status == "DUPLICATE_KEY"
                for comparison in comparisons
            ),
        )

    def write_comparison_sheets(
        self,
        workbook: openpyxl.Workbook,
        *,
        source_records: Iterable[JaneDetailRecord],
        generated_records: Iterable[JaneDetailRecord],
    ) -> JaneComparisonStats:
        """覆盖写入 PO 与逐字段核对 Sheet，并返回异常统计。"""

        source_list = list(source_records)
        generated_list = list(generated_records)
        comparisons = self.compare_records(
            source_list,
            generated_list,
        )
        self._remove_existing_comparison_sheets(workbook)
        self._write_po_sheet(
            workbook,
            source_list,
            generated_list,
        )
        self._write_details_sheet(workbook, comparisons)
        return self._build_stats(
            source_list,
            generated_list,
            comparisons,
        )
