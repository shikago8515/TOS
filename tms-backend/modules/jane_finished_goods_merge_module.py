# -*- coding: utf-8 -*-
"""Jane 成品表合并模块。"""

from __future__ import annotations

import os
import re
from copy import copy
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, Callable

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from utils.file_utils import ensure_dir


@dataclass
class DuplicatePoIssue:
    working_number: str
    article_number: str
    po_number: str
    market_po_number: str
    po_line_item: str
    source_sheet: str
    message: str


@dataclass
class MergeContext:
    history_label: str
    order_label: str
    original_po_numbers: set[str] = field(default_factory=set)
    duplicate_issues: list[DuplicatePoIssue] = field(default_factory=list)
    appended_row_count: int = 0
    new_sheet_count: int = 0
    merged_sheet_count: int = 0


class JaneFinishedGoodsMergeModule:
    """把新下单部分表合并到原成品表。"""

    SUMMARY_SHEET = "Summary"
    IGNORED_DETAIL_SHEETS = {"Summary", "Sheet1", "错误信息"}
    ERROR_SHEET = "错误信息"
    BATCH_HEADER = "下单批次"
    DATE_CHECK_HEADER = "CRD/PODD一致"
    DUPLICATE_FILL = PatternFill("solid", fgColor="FFC7CE")

    def __init__(self, today_provider: Callable[[], date] | None = None) -> None:
        self._today_provider = today_provider or date.today

    @staticmethod
    def _normalize_text(value: Any) -> str:
        if value is None:
            return ""
        text = str(value).strip()
        if text.lower() in {"none", "nan", "nat"}:
            return ""
        if text.endswith(".0") and text[:-2].isdigit():
            return text[:-2]
        return text

    @classmethod
    def _normalize_key(cls, value: Any) -> str:
        return cls._normalize_text(value).upper()

    @classmethod
    def _normalize_po_key(cls, value: Any) -> str:
        text = cls._normalize_text(value)
        if text.isdigit():
            return str(int(text))
        return text.upper()

    @classmethod
    def _natural_sort_key(cls, value: Any) -> tuple[tuple[int, Any], ...]:
        text = cls._normalize_text(value).upper()
        return tuple(
            (0, int(part)) if part.isdigit() else (1, part)
            for part in re.split(r"(\d+)", text)
            if part
        )

    @classmethod
    def _size_sort_key(cls, value: Any) -> tuple[int, int, str]:
        text = cls._normalize_text(value).upper()
        if text.isdigit():
            return (0, int(text), text)
        if len(text) > 1 and text[0] == "A" and text[1:].isdigit():
            return (1, int(text[1:]), text)
        return (2, 0, text)

    def _resolve_order_date(self, order_date: str | None) -> date:
        if not order_date or not order_date.strip():
            return self._today_provider()
        try:
            return datetime.strptime(order_date.strip(), "%Y-%m-%d").date()
        except ValueError as exc:
            raise ValueError("下单日期格式必须为 YYYY-MM-DD") from exc

    @staticmethod
    def _order_label(value: date) -> str:
        return f"{value.month}/{value.day}下单"

    @staticmethod
    def _history_label(value: date) -> str:
        return f"{value.month}/{value.day}前下单"

    @classmethod
    def _is_detail_sheet(cls, sheet_name: str) -> bool:
        return sheet_name not in cls.IGNORED_DETAIL_SHEETS

    @staticmethod
    def _copy_cell_style(source, target) -> None:
        if source.has_style:
            target._style = copy(source._style)
        if source.number_format:
            target.number_format = source.number_format
        if source.alignment:
            target.alignment = copy(source.alignment)
        if source.font:
            target.font = copy(source.font)
        if source.fill:
            target.fill = copy(source.fill)
        if source.border:
            target.border = copy(source.border)

    def _clone_sheet(self, source_ws, target_wb: openpyxl.Workbook, title: str):
        target_ws = target_wb.create_sheet(title)
        for row in source_ws.iter_rows():
            for source_cell in row:
                target_cell = target_ws.cell(
                    row=source_cell.row,
                    column=source_cell.column,
                    value=source_cell.value,
                )
                self._copy_cell_style(source_cell, target_cell)
        for merged_range in source_ws.merged_cells.ranges:
            target_ws.merge_cells(str(merged_range))
        for column_letter, dimension in source_ws.column_dimensions.items():
            target_ws.column_dimensions[column_letter].width = dimension.width
            target_ws.column_dimensions[column_letter].hidden = dimension.hidden
        for row_index, dimension in source_ws.row_dimensions.items():
            target_ws.row_dimensions[row_index].height = dimension.height
            target_ws.row_dimensions[row_index].hidden = dimension.hidden
        target_ws.freeze_panes = source_ws.freeze_panes
        if source_ws.auto_filter and source_ws.auto_filter.ref:
            target_ws.auto_filter.ref = source_ws.auto_filter.ref
        return target_ws

    @classmethod
    def _find_header_column(cls, ws, header: str) -> int | None:
        for column_index in range(1, ws.max_column + 1):
            if cls._normalize_text(ws.cell(row=1, column=column_index).value) == header:
                return column_index
        return None

    @classmethod
    def _require_header_column(cls, ws, header: str) -> int:
        column_index = cls._find_header_column(ws, header)
        if column_index is None:
            raise ValueError(f"{ws.title} 缺少必要列：{header}")
        return column_index

    @classmethod
    def _find_subtotal_row(cls, ws) -> int:
        for row_index in range(1, ws.max_row + 1):
            label = cls._normalize_text(ws.cell(row=row_index, column=14).value)
            if label.startswith("Sub. Total"):
                return row_index
        for row_index in range(1, ws.max_row + 1):
            if cls._normalize_text(ws.cell(row=row_index, column=1).value) == "Total":
                return row_index
        return ws.max_row + 1

    def _size_columns(self, ws) -> dict[str, int]:
        po_qty_col = self._require_header_column(ws, "PO QTY")
        sizes: dict[str, int] = {}
        for column_index in range(15, po_qty_col):
            size = self._normalize_text(ws.cell(row=1, column=column_index).value)
            if size:
                sizes[size] = column_index
        return sizes

    def _copy_column_style(self, ws, source_column: int, target_column: int) -> None:
        source_letter = get_column_letter(source_column)
        target_letter = get_column_letter(target_column)
        ws.column_dimensions[target_letter].width = ws.column_dimensions[source_letter].width
        for row_index in range(1, ws.max_row + 1):
            self._copy_cell_style(
                ws.cell(row=row_index, column=source_column),
                ws.cell(row=row_index, column=target_column),
            )

    def _ensure_size_columns(self, target_ws, source_ws) -> None:
        target_sizes = self._size_columns(target_ws)
        source_sizes = self._size_columns(source_ws)
        desired_sizes = sorted(
            set(target_sizes).union(source_sizes),
            key=self._size_sort_key,
        )

        current_column = 15
        for desired_size in desired_sizes:
            current_value = self._normalize_text(target_ws.cell(row=1, column=current_column).value)
            if current_value == desired_size:
                current_column += 1
                continue

            if desired_size not in self._size_columns(target_ws):
                target_ws.insert_cols(current_column)
                style_source_col = max(current_column - 1, 15)
                self._copy_column_style(target_ws, style_source_col, current_column)
                target_ws.cell(row=1, column=current_column, value=desired_size)
                customer_size = source_ws.cell(row=2, column=source_sizes[desired_size]).value
                target_ws.cell(row=2, column=current_column, value=customer_size)
                current_column += 1
                continue

            current_column += 1

    def _ensure_batch_columns(self, ws) -> tuple[int, int]:
        jane_po_col = self._require_header_column(ws, "_Jane_PO")
        existing_batch = self._find_header_column(ws, self.BATCH_HEADER)
        existing_check = self._find_header_column(ws, self.DATE_CHECK_HEADER)
        if existing_batch and existing_check:
            return existing_batch, existing_check

        insert_at = jane_po_col + 1
        ws.insert_cols(insert_at, 2)
        self._copy_column_style(ws, jane_po_col, insert_at)
        self._copy_column_style(ws, jane_po_col, insert_at + 1)
        ws.cell(row=1, column=insert_at, value=self.BATCH_HEADER)
        ws.cell(row=1, column=insert_at + 1, value=self.DATE_CHECK_HEADER)
        return insert_at, insert_at + 1

    def _data_rows(self, ws) -> range:
        subtotal_row = self._find_subtotal_row(ws)
        return range(3, subtotal_row)

    def _collect_original_po_numbers(self, wb: openpyxl.Workbook) -> set[str]:
        po_numbers: set[str] = set()
        for sheet_name in wb.sheetnames:
            if not self._is_detail_sheet(sheet_name):
                continue
            ws = wb[sheet_name]
            if self._find_header_column(ws, "PO Number") is None:
                continue
            current_po = ""
            for row_index in self._data_rows(ws):
                po_text = self._normalize_text(ws.cell(row=row_index, column=1).value)
                if po_text:
                    current_po = po_text
                    po_numbers.add(self._normalize_po_key(current_po))
        return po_numbers

    def _copy_row_values(
        self,
        source_ws,
        source_row: int,
        target_ws,
        target_row: int,
    ) -> None:
        target_po_qty_col = self._require_header_column(target_ws, "PO QTY")
        source_po_qty_col = self._require_header_column(source_ws, "PO QTY")
        target_size_map = self._size_columns(target_ws)
        source_size_map = self._size_columns(source_ws)

        for column_index in range(1, 15):
            target_ws.cell(
                row=target_row,
                column=column_index,
                value=source_ws.cell(row=source_row, column=column_index).value,
            )
        for size, target_column in target_size_map.items():
            source_column = source_size_map.get(size)
            value = source_ws.cell(row=source_row, column=source_column).value if source_column else None
            target_ws.cell(row=target_row, column=target_column, value=value)

        for header in ["_Jane_CATEGORY", "_Jane_PO"]:
            source_column = self._require_header_column(source_ws, header)
            target_column = self._require_header_column(target_ws, header)
            target_ws.cell(
                row=target_row,
                column=target_column,
                value=source_ws.cell(row=source_row, column=source_column).value,
            )

        for column_index in range(1, target_ws.max_column + 1):
            template_row = max(target_row - 1, 1)
            self._copy_cell_style(
                target_ws.cell(row=template_row, column=column_index),
                target_ws.cell(row=target_row, column=column_index),
            )

        first_size_letter = get_column_letter(15)
        last_size_letter = get_column_letter(target_po_qty_col - 1)
        target_ws.cell(
            row=target_row,
            column=target_po_qty_col,
            value=f"=SUM({first_size_letter}{target_row}:{last_size_letter}{target_row})",
        )
        target_ws.cell(
            row=target_row,
            column=target_po_qty_col + 1,
            value=source_ws.cell(row=source_row, column=source_po_qty_col + 1).value,
        )

    def _row_quantity(self, ws, row_index: int) -> float:
        po_qty_col = self._require_header_column(ws, "PO QTY")
        total = 0.0
        for column_index in range(15, po_qty_col):
            value = ws.cell(row=row_index, column=column_index).value
            if isinstance(value, (int, float)):
                total += float(value)
        return total

    def _rewrite_detail_formulas_and_labels(
        self,
        ws,
        default_batch_label: str,
        *,
        duplicate_rows: set[int] | None = None,
    ) -> None:
        duplicate_rows = duplicate_rows or set()
        po_qty_col = self._require_header_column(ws, "PO QTY")
        each_po_total_col = self._require_header_column(ws, "EACH PO\nTOTAL QTY")
        jane_po_col = self._require_header_column(ws, "_Jane_PO")
        batch_col, date_check_col = self._ensure_batch_columns(ws)
        subtotal_row = self._find_subtotal_row(ws)
        first_size_letter = get_column_letter(15)
        last_size_letter = get_column_letter(po_qty_col - 1)
        po_qty_letter = get_column_letter(po_qty_col)
        jane_po_letter = get_column_letter(jane_po_col)
        each_po_letter = get_column_letter(each_po_total_col)

        current_batch = ""
        for row_index in range(3, subtotal_row):
            if self._normalize_text(ws.cell(row=row_index, column=6).value):
                ws.cell(
                    row=row_index,
                    column=po_qty_col,
                    value=f"=SUM({first_size_letter}{row_index}:{last_size_letter}{row_index})",
                )
                if self._normalize_text(ws.cell(row=row_index, column=1).value):
                    ws.cell(
                        row=row_index,
                        column=each_po_total_col,
                        value=(
                            f"=SUMIFS(${po_qty_letter}:${po_qty_letter},"
                            f"${jane_po_letter}:${jane_po_letter},"
                            f"${jane_po_letter}{row_index})"
                        ),
                    )
                if not self._normalize_text(ws.cell(row=row_index, column=batch_col).value):
                    ws.cell(row=row_index, column=batch_col, value=default_batch_label)
                current_batch = self._normalize_text(ws.cell(row=row_index, column=batch_col).value)
                ws.cell(row=row_index, column=date_check_col, value=f'=IF(G{row_index}=H{row_index},"y","n")')

            if not self._normalize_text(ws.cell(row=row_index, column=batch_col).value) and current_batch:
                ws.cell(row=row_index, column=batch_col, value=current_batch)

            if row_index in duplicate_rows:
                for column_index in range(1, ws.max_column + 1):
                    ws.cell(row=row_index, column=column_index).fill = self.DUPLICATE_FILL

        for column_index in range(15, po_qty_col + 1):
            letter = get_column_letter(column_index)
            ws.cell(
                row=subtotal_row,
                column=column_index,
                value=f"=SUM({letter}3:{letter}{subtotal_row - 1})",
            )
        total_row = subtotal_row + 1
        if self._normalize_text(ws.cell(row=total_row, column=1).value) == "Total":
            ws.cell(
                row=total_row,
                column=each_po_total_col,
                value=f"=SUM({each_po_letter}3:{each_po_letter}{subtotal_row})",
            )
        ws.auto_filter.ref = f"A1:{get_column_letter(ws.max_column)}{subtotal_row}"

    def _append_rows_to_existing_sheet(
        self,
        target_ws,
        source_ws,
        context: MergeContext,
    ) -> None:
        self._ensure_size_columns(target_ws, source_ws)
        self._ensure_batch_columns(target_ws)
        self._ensure_batch_columns(source_ws)
        subtotal_row = self._find_subtotal_row(target_ws)
        source_rows = list(self._data_rows(source_ws))
        target_ws.insert_rows(subtotal_row, len(source_rows))

        duplicate_rows: set[int] = set()
        current_po = ""
        for offset, source_row in enumerate(source_rows):
            target_row = subtotal_row + offset
            self._copy_row_values(source_ws, source_row, target_ws, target_row)
            batch_col, _ = self._ensure_batch_columns(target_ws)
            target_ws.cell(row=target_row, column=batch_col, value=context.order_label)
            po_text = self._normalize_text(source_ws.cell(row=source_row, column=1).value)
            if po_text:
                current_po = po_text
            po_key = self._normalize_po_key(current_po)
            if po_key and po_key in context.original_po_numbers:
                duplicate_rows.add(target_row)
                context.duplicate_issues.append(
                    DuplicatePoIssue(
                        working_number=self._normalize_text(target_ws.cell(row=target_row, column=5).value),
                        article_number=self._normalize_text(target_ws.cell(row=target_row, column=6).value),
                        po_number=current_po,
                        market_po_number=self._normalize_text(target_ws.cell(row=target_row, column=2).value),
                        po_line_item=self._normalize_text(target_ws.cell(row=target_row, column=3).value),
                        source_sheet=source_ws.title,
                        message="新下单表 PO Number 在原成品表中已存在，已追加并高亮。",
                    )
                )

        context.appended_row_count += len(source_rows)
        context.merged_sheet_count += 1
        self._rewrite_detail_formulas_and_labels(
            target_ws,
            context.history_label,
            duplicate_rows=duplicate_rows,
        )

    def _prepare_new_sheet(self, ws, context: MergeContext) -> None:
        batch_col, _ = self._ensure_batch_columns(ws)
        duplicate_rows: set[int] = set()
        current_po = ""
        for row_index in self._data_rows(ws):
            po_text = self._normalize_text(ws.cell(row=row_index, column=1).value)
            if po_text:
                current_po = po_text
            ws.cell(row=row_index, column=batch_col, value=context.order_label)
            if self._normalize_po_key(current_po) in context.original_po_numbers:
                duplicate_rows.add(row_index)
                context.duplicate_issues.append(
                    DuplicatePoIssue(
                        working_number=self._normalize_text(ws.cell(row=row_index, column=5).value),
                        article_number=self._normalize_text(ws.cell(row=row_index, column=6).value),
                        po_number=current_po,
                        market_po_number=self._normalize_text(ws.cell(row=row_index, column=2).value),
                        po_line_item=self._normalize_text(ws.cell(row=row_index, column=3).value),
                        source_sheet=ws.title,
                        message="新下单表 PO Number 在原成品表中已存在，已追加并高亮。",
                    )
                )
        self._rewrite_detail_formulas_and_labels(
            ws,
            context.order_label,
            duplicate_rows=duplicate_rows,
        )

    def _summary_metadata(self, *workbooks: openpyxl.Workbook) -> dict[tuple[str, str], dict[str, str]]:
        metadata: dict[tuple[str, str], dict[str, str]] = {}
        for wb in workbooks:
            if self.SUMMARY_SHEET not in wb.sheetnames:
                continue
            ws = wb[self.SUMMARY_SHEET]
            current_working = ""
            for row_index in range(3, ws.max_row + 1):
                working = self._normalize_text(ws.cell(row=row_index, column=2).value)
                if working and working != "TOTAL":
                    current_working = working
                article = self._normalize_text(ws.cell(row=row_index, column=3).value)
                if not current_working or not article:
                    continue
                metadata.setdefault(
                    (current_working, article),
                    {
                        "color": self._normalize_text(ws.cell(row=row_index, column=4).value),
                        "factory": self._normalize_text(ws.cell(row=row_index, column=5).value),
                    },
                )
        return metadata

    def _existing_summary_date_headers(
        self,
        wb: openpyxl.Workbook,
        history_label: str,
        order_label: str,
    ) -> list[str]:
        headers: list[str] = []
        if self.SUMMARY_SHEET in wb.sheetnames:
            ws = wb[self.SUMMARY_SHEET]
            for column_index in range(8, ws.max_column + 1):
                value = self._normalize_text(ws.cell(row=2, column=column_index).value)
                if value:
                    headers.append(value)
        if not headers:
            headers.append(history_label)
        if order_label not in headers:
            headers.append(order_label)
        return headers

    def _collect_summary_rows(
        self,
        wb: openpyxl.Workbook,
        metadata: dict[tuple[str, str], dict[str, str]],
    ) -> dict[str, dict[str, dict[str, Any]]]:
        summary: dict[str, dict[str, dict[str, Any]]] = {}
        for sheet_name in wb.sheetnames:
            if not self._is_detail_sheet(sheet_name):
                continue
            ws = wb[sheet_name]
            if self._find_header_column(ws, "PO QTY") is None:
                continue
            batch_col, _ = self._ensure_batch_columns(ws)
            for row_index in self._data_rows(ws):
                working = self._normalize_text(ws.cell(row=row_index, column=5).value) or sheet_name
                article = self._normalize_text(ws.cell(row=row_index, column=6).value)
                if not article:
                    continue
                batch = self._normalize_text(ws.cell(row=row_index, column=batch_col).value)
                quantity = self._row_quantity(ws, row_index)
                article_entry = summary.setdefault(working, {}).setdefault(
                    article,
                    {
                        "batches": {},
                        "metadata": metadata.get((working, article), {"color": "", "factory": ""}),
                    },
                )
                article_entry["batches"][batch] = article_entry["batches"].get(batch, 0) + quantity
        return summary

    def _rebuild_summary(
        self,
        wb: openpyxl.Workbook,
        date_headers: list[str],
        metadata: dict[tuple[str, str], dict[str, str]],
    ) -> None:
        if self.SUMMARY_SHEET in wb.sheetnames:
            del wb[self.SUMMARY_SHEET]
        ws = wb.create_sheet(self.SUMMARY_SHEET, 0)
        summary = self._collect_summary_rows(wb, metadata)

        thin_black = Side(style="thin", color="000000")
        border = Border(left=thin_black, right=thin_black, top=thin_black, bottom=thin_black)
        header_fill = PatternFill("solid", fgColor="B7DEE8")
        header_font = Font(name="Arial", size=10, bold=True)
        body_font = Font(name="Arial", size=10)
        qty_font = Font(name="Arial", size=10, bold=True)
        headers = ["Sketch", "Working#", "Article#", "Color", "Factory", "QTY", "Remark", *date_headers]
        for column_index, header in enumerate(headers, 1):
            cell = ws.cell(row=2, column=column_index, value=header)
            cell.fill = header_fill
            cell.font = header_font
            cell.border = border
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

        row_index = 3
        for working in sorted(summary, key=self._natural_sort_key):
            group_start = row_index
            articles = summary[working]
            for article in sorted(articles, key=self._natural_sort_key):
                entry = articles[article]
                detail_ws = wb[working] if working in wb.sheetnames else None
                po_qty_col = self._require_header_column(detail_ws, "PO QTY") if detail_ws else None
                article_col = self._require_header_column(detail_ws, "Article Number") if detail_ws else None
                qty_formula = ""
                if detail_ws and po_qty_col and article_col:
                    sheet_ref = f"'{working.replace(chr(39), chr(39) * 2)}'"
                    qty_letter = get_column_letter(po_qty_col)
                    article_letter = get_column_letter(article_col)
                    qty_formula = (
                        f"=SUMIFS({sheet_ref}!${qty_letter}:${qty_letter},"
                        f"{sheet_ref}!${article_letter}:${article_letter},C{row_index})"
                    )
                row_values = [
                    None,
                    working,
                    article,
                    entry["metadata"].get("color", ""),
                    entry["metadata"].get("factory", ""),
                    qty_formula,
                    None,
                ]
                for column_index, value in enumerate(row_values, 1):
                    cell = ws.cell(row=row_index, column=column_index, value=value)
                    cell.border = border
                    cell.font = qty_font if column_index == 6 else body_font
                    cell.alignment = Alignment(
                        horizontal="center" if column_index in {1, 2, 3, 5, 6, 7} else "left",
                        vertical="center",
                        wrap_text=True,
                    )
                    if column_index == 6:
                        cell.number_format = "0"
                for offset, header in enumerate(date_headers, 8):
                    value = entry["batches"].get(header)
                    cell = ws.cell(row=row_index, column=offset, value=int(value) if value else None)
                    cell.border = border
                    cell.font = qty_font
                    cell.number_format = "0"
                    cell.alignment = Alignment(horizontal="center", vertical="center")
                row_index += 1

            group_end = row_index - 1
            if group_end >= group_start:
                if group_end > group_start:
                    ws.merge_cells(start_row=group_start, start_column=2, end_row=group_end, end_column=2)
                    ws.merge_cells(start_row=group_start, start_column=7, end_row=group_end, end_column=7)
                ws.cell(row=group_start, column=7, value=f"=SUM(F{group_start}:F{group_end})")
                ws.cell(row=group_start, column=7).font = qty_font
                ws.cell(row=group_start, column=7).number_format = "0"

        for column_index in range(1, len(headers) + 1):
            cell = ws.cell(row=row_index, column=column_index)
            cell.border = border
            cell.font = qty_font
            cell.alignment = Alignment(horizontal="center", vertical="center")
        ws.cell(row=row_index, column=2, value="TOTAL")
        ws.cell(row=row_index, column=6, value=f"=SUM(F3:F{row_index - 1})")
        for offset in range(8, len(headers) + 1):
            letter = get_column_letter(offset)
            ws.cell(row=row_index, column=offset, value=f"=SUM({letter}3:{letter}{row_index - 1})")

        widths = {"A": 35, "B": 18, "C": 18, "D": 44, "E": 18, "F": 13, "G": 22}
        for column_letter, width in widths.items():
            ws.column_dimensions[column_letter].width = width
        for column_index in range(8, len(headers) + 1):
            ws.column_dimensions[get_column_letter(column_index)].width = 13
        ws.freeze_panes = "A3"

    def _write_error_sheet(self, wb: openpyxl.Workbook, issues: list[DuplicatePoIssue]) -> None:
        if self.ERROR_SHEET in wb.sheetnames:
            del wb[self.ERROR_SHEET]
        if not issues:
            return
        ws = wb.create_sheet(self.ERROR_SHEET)
        headers = [
            "Working#",
            "Article#",
            "PO Number",
            "Market PO Number",
            "PO Line Item #",
            "来源",
            "错误类型",
            "说明",
        ]
        ws.append(headers)
        for issue in issues:
            ws.append(
                [
                    issue.working_number,
                    issue.article_number,
                    issue.po_number,
                    issue.market_po_number,
                    issue.po_line_item,
                    issue.source_sheet,
                    "重复PO",
                    issue.message,
                ]
            )
        header_fill = PatternFill("solid", fgColor="F4CCCC")
        for cell in ws[1]:
            cell.font = Font(bold=True)
            cell.fill = header_fill
        ws.freeze_panes = "A2"
        ws.auto_filter.ref = ws.dimensions
        for column_cells in ws.columns:
            max_length = max(len(self._normalize_text(cell.value)) for cell in column_cells)
            ws.column_dimensions[column_cells[0].column_letter].width = min(max(max_length + 2, 12), 48)

    def process_reports(
        self,
        original_path: str,
        new_order_path: str,
        output_dir: str,
        order_date: str | None = None,
    ) -> dict[str, Any]:
        logs: list[str] = []
        try:
            resolved_date = self._resolve_order_date(order_date)
            context = MergeContext(
                history_label=self._history_label(resolved_date),
                order_label=self._order_label(resolved_date),
            )
            ensure_dir(output_dir)
            original_wb = openpyxl.load_workbook(original_path)
            new_order_wb = openpyxl.load_workbook(new_order_path)
            metadata = self._summary_metadata(original_wb, new_order_wb)
            date_headers = self._existing_summary_date_headers(
                original_wb,
                context.history_label,
                context.order_label,
            )
            context.original_po_numbers = self._collect_original_po_numbers(original_wb)

            for sheet_name in original_wb.sheetnames:
                if not self._is_detail_sheet(sheet_name):
                    continue
                ws = original_wb[sheet_name]
                if self._find_header_column(ws, "PO QTY") is None:
                    continue
                self._ensure_batch_columns(ws)
                self._rewrite_detail_formulas_and_labels(ws, context.history_label)

            for sheet_name in new_order_wb.sheetnames:
                if not self._is_detail_sheet(sheet_name):
                    continue
                source_ws = new_order_wb[sheet_name]
                if self._find_header_column(source_ws, "PO QTY") is None:
                    continue
                if sheet_name in original_wb.sheetnames:
                    self._append_rows_to_existing_sheet(original_wb[sheet_name], source_ws, context)
                else:
                    cloned_ws = self._clone_sheet(source_ws, original_wb, sheet_name)
                    self._prepare_new_sheet(cloned_ws, context)
                    context.new_sheet_count += 1

            self._rebuild_summary(original_wb, date_headers, metadata)
            self._write_error_sheet(original_wb, context.duplicate_issues)

            timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
            output_path = os.path.join(output_dir, f"jane_finished_goods_merge_{timestamp}.xlsx")
            original_wb.calculation.calcMode = "auto"
            original_wb.calculation.fullCalcOnLoad = True
            original_wb.calculation.forceFullCalc = True
            original_wb.save(output_path)

            duplicate_count = len({issue.po_number for issue in context.duplicate_issues})
            message = "Jane 成品表合并完成"
            if duplicate_count:
                message += f"，发现 {duplicate_count} 个重复 PO，详见错误信息 sheet"
            return {
                "success": True,
                "message": message,
                "logs": logs,
                "output_path": output_path,
                "merged_sheet_count": context.merged_sheet_count,
                "appended_row_count": context.appended_row_count,
                "new_sheet_count": context.new_sheet_count,
                "duplicate_po_count": duplicate_count,
                "error_count": len(context.duplicate_issues),
            }
        except Exception as exc:
            logs.append(f"ERROR: {exc}")
            return {
                "success": False,
                "message": str(exc),
                "logs": logs,
                "output_path": None,
                "merged_sheet_count": 0,
                "appended_row_count": 0,
                "new_sheet_count": 0,
                "duplicate_po_count": 0,
                "error_count": 0,
            }
