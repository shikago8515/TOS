# -*- coding: utf-8 -*-
"""Jane 成品表合并模块。"""

from __future__ import annotations

import logging
import os
import re
import tempfile
import zipfile
import xml.etree.ElementTree as ET
from copy import copy
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, Callable

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from utils.excel_legacy_conversion import ensure_openpyxl_workbook_path
from utils.file_utils import build_generated_output_filename, ensure_dir, write_generated_output_atomically
from utils.public_error_utils import PROCESSING_ERROR_MESSAGE, PublicProcessingError
from modules.jane_workbook_compare_module import JaneWorkbookCompareModule


logger = logging.getLogger(__name__)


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


@dataclass(frozen=True)
class DetailRecord:
    working_number: str
    article_number: str
    podd: Any
    month_label: str
    country: str
    category: str
    quantity: float


class JaneFinishedGoodsMergeModule:
    """把新下单部分表合并到原成品表。"""

    SUMMARY_SHEET = "Summary"
    IGNORED_DETAIL_SHEETS = {
        "Summary",
        "Sheet1",
        "错误信息",
        JaneWorkbookCompareModule.PO_SHEET,
        JaneWorkbookCompareModule.DETAILS_SHEET,
    }
    ERROR_SHEET = "错误信息"
    BATCH_HEADER = "下单批次"
    DATE_CHECK_HEADER = "CRD/PODD一致"
    DUPLICATE_FILL = PatternFill("solid", fgColor="FFC7CE")
    CATEGORY_HEADERS = ("_Jane_CATEGORY", "_Jane_CA")
    JANE_PO_HEADER = "_Jane_PO"
    CATEGORY_ORDER = ["欧美单", "亚洲单", "中国单", "南非单", "其他"]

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
    def _normalize_header_key(cls, value: Any) -> str:
        text = cls._normalize_text(value)
        return re.sub(r"\s+", "", text).upper()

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
            # 前端未传下单日期时沿用当天，保持旧入口“一键合并”的默认行为。
            return self._today_provider()
        try:
            return datetime.strptime(order_date.strip(), "%Y-%m-%d").date()
        except ValueError as exc:
            raise PublicProcessingError("下单日期格式必须为 YYYY-MM-DD") from exc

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
        self._copy_sheet_source_context(source_ws, target_ws)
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

    @staticmethod
    def _is_pivot_cache_load_error(exc: Exception) -> bool:
        message = f"{type(exc).__name__}: {exc}"
        return any(token in message for token in ("pivot", "Pivot", "Nested.from_tree", "CacheDefinition"))

    def _remove_pivot_metadata_from_xml(self, name: str, data: bytes) -> bytes:
        if name == "[Content_Types].xml":
            root = ET.fromstring(data)
            changed = False
            for child in list(root):
                part_name = child.attrib.get("PartName", "")
                if "/pivotCache/" in part_name or "/pivotTables/" in part_name:
                    root.remove(child)
                    changed = True
            return ET.tostring(root, encoding="utf-8", xml_declaration=True) if changed else data

        if name == "xl/workbook.xml":
            root = ET.fromstring(data)
            changed = False
            for child in list(root):
                if child.tag.endswith("pivotCaches"):
                    root.remove(child)
                    changed = True
            return ET.tostring(root, encoding="utf-8", xml_declaration=True) if changed else data

        if name.endswith(".rels"):
            root = ET.fromstring(data)
            changed = False
            for child in list(root):
                target = child.attrib.get("Target", "")
                relationship_type = child.attrib.get("Type", "")
                if (
                    "pivotCache" in target
                    or "pivotTables" in target
                    or "pivotCacheDefinition" in relationship_type
                    or "pivotTable" in relationship_type
                ):
                    root.remove(child)
                    changed = True
            return ET.tostring(root, encoding="utf-8", xml_declaration=True) if changed else data

        if name.startswith("xl/worksheets/") and name.endswith(".xml"):
            root = ET.fromstring(data)
            changed = False
            for child in list(root):
                if child.tag.endswith("pivotTableDefinition"):
                    root.remove(child)
                    changed = True
            return ET.tostring(root, encoding="utf-8", xml_declaration=True) if changed else data

        return data

    def _copy_without_pivot_metadata(self, source_path: str, temp_dir: str) -> str:
        sanitized_path = os.path.join(temp_dir, f"pivot_safe_{os.path.basename(source_path)}")
        # 部分历史成品表含损坏/外链 PivotCache，openpyxl 会加载失败；复制一份临时安全文件，
        # 只移除透视表缓存元数据，不改用户原始上传文件。
        with zipfile.ZipFile(source_path, "r") as source_archive, zipfile.ZipFile(
            sanitized_path,
            "w",
            zipfile.ZIP_DEFLATED,
        ) as target_archive:
            for item in source_archive.infolist():
                name = item.filename
                if name.startswith("xl/pivotCache/") or name.startswith("xl/pivotTables/"):
                    continue
                data = source_archive.read(name)
                if name.endswith(".xml") or name.endswith(".rels"):
                    try:
                        data = self._remove_pivot_metadata_from_xml(name, data)
                    except ET.ParseError:
                        pass
                target_archive.writestr(item, data)
        return sanitized_path

    def _load_workbook(
        self,
        workbook_path: str,
        logs: list[str],
        workbook_role: str,
        temp_dir: str,
    ) -> openpyxl.Workbook:
        prepared_path = os.fspath(
            ensure_openpyxl_workbook_path(
                workbook_path,
                temp_dir,
                role_label=workbook_role,
                warnings=logs,
            ),
        )
        try:
            return openpyxl.load_workbook(prepared_path)
        except Exception as exc:
            if not self._is_pivot_cache_load_error(exc):
                raise
            # PivotCache 异常只影响加载，不影响本次合并所需明细数据；降级为安全加载。
            logs.append(f"{workbook_role} 启用 PivotCache 安全加载，已移除透视表缓存元数据")
            sanitized_path = self._copy_without_pivot_metadata(prepared_path, temp_dir)
            return openpyxl.load_workbook(sanitized_path)

    @classmethod
    def _find_header_column(cls, ws, header: str | tuple[str, ...]) -> int | None:
        headers = (header,) if isinstance(header, str) else header
        normalized_headers = {cls._normalize_header_key(candidate) for candidate in headers}
        for column_index in range(1, ws.max_column + 1):
            cell_header = cls._normalize_header_key(ws.cell(row=1, column=column_index).value)
            if cell_header in normalized_headers:
                return column_index
        return None

    @classmethod
    def _require_header_column(cls, ws, header: str | tuple[str, ...]) -> int:
        column_index = cls._find_header_column(ws, header)
        if column_index is None:
            raise PublicProcessingError(
                f"{cls._worksheet_context(ws)} 缺少必要列：{cls._format_header_candidates(header)}；"
                f"当前第1行列：{cls._header_preview(ws)}"
            )
        return column_index

    @classmethod
    def _annotate_workbook_sheets(cls, wb: openpyxl.Workbook, workbook_path: str, workbook_role: str) -> None:
        file_label = os.path.basename(workbook_path)
        for ws in wb.worksheets:
            setattr(ws, "_tos_source_file_label", file_label)
            setattr(ws, "_tos_source_workbook_role", workbook_role)

    @classmethod
    def _copy_sheet_source_context(cls, source_ws, target_ws) -> None:
        for attr_name in ("_tos_source_file_label", "_tos_source_workbook_role"):
            if hasattr(source_ws, attr_name):
                setattr(target_ws, attr_name, getattr(source_ws, attr_name))

    @classmethod
    def _worksheet_context(cls, ws) -> str:
        file_label = getattr(ws, "_tos_source_file_label", "")
        workbook_role = getattr(ws, "_tos_source_workbook_role", "")
        prefix = f"{workbook_role} " if workbook_role else ""
        if file_label:
            return f"{prefix}{file_label} / {ws.title}"
        return ws.title

    @classmethod
    def _format_header_candidates(cls, header: str | tuple[str, ...]) -> str:
        headers = (header,) if isinstance(header, str) else header
        return " / ".join(re.sub(r"\s+", " ", str(candidate)).strip() for candidate in headers)

    @classmethod
    def _header_preview(cls, ws, limit: int = 20) -> str:
        headers: list[str] = []
        for column_index in range(1, ws.max_column + 1):
            header_text = cls._normalize_text(ws.cell(row=1, column=column_index).value)
            if header_text:
                headers.append(header_text.replace("\n", " "))
            if len(headers) >= limit:
                break
        return ", ".join(headers) if headers else "无"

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

    def _each_po_total_column(self, ws) -> int:
        return self._require_header_column(ws, ("EACH PO\nTOTAL QTY", "EACH PO TOTAL QTY"))

    def _find_category_column(self, ws) -> int | None:
        return self._find_header_column(ws, self.CATEGORY_HEADERS)

    def _category_column(self, ws) -> int:
        column_index = self._find_category_column(ws)
        if column_index is None:
            raise PublicProcessingError(
                f"{self._worksheet_context(ws)} 缺少必要列：{self._format_header_candidates(self.CATEGORY_HEADERS)}；"
                f"当前第1行列：{self._header_preview(ws)}"
            )
        return column_index

    def _first_blank_header_column(self, ws, start_column: int) -> int:
        for column_index in range(start_column, ws.max_column + 1):
            if not self._normalize_text(ws.cell(row=1, column=column_index).value):
                return column_index
        return ws.max_column + 1

    def _ensure_header_column_after(
        self,
        ws,
        header: str,
        after_column: int,
        style_column: int,
    ) -> int:
        existing_column = self._find_header_column(ws, header)
        if existing_column:
            return existing_column

        target_column = self._first_blank_header_column(ws, after_column + 1)
        if target_column > ws.max_column:
            ws.insert_cols(target_column)
        self._copy_column_style(ws, style_column, target_column)
        ws.cell(row=1, column=target_column, value=header)
        return target_column

    @staticmethod
    def _infer_category_from_country(country: str) -> str:
        normalized_country = country.strip().upper()
        if not normalized_country:
            return "其他"
        if any(token in normalized_country for token in ("CHINA", "HONG KONG", "TAIWAN", "MACAU", "MACAO")):
            return "中国单"
        if "SOUTH AFRICA" in normalized_country:
            return "南非单"
        asia_tokens = (
            "JAPAN",
            "KOREA",
            "SINGAPORE",
            "MALAYSIA",
            "THAILAND",
            "VIETNAM",
            "INDONESIA",
            "PHILIPPINES",
            "INDIA",
        )
        if any(token in normalized_country for token in asia_tokens):
            return "亚洲单"
        western_tokens = (
            "UNITED",
            "ARGENTINA",
            "BRAZIL",
            "CHILE",
            "COLOMBIA",
            "GERMANY",
            "ITALY",
            "FRANCE",
            "SPAIN",
            "MOROCCO",
            "UKRAINE",
            "KAZAKHSTAN",
            "MEXICO",
            "CANADA",
            "AUSTRALIA",
            "NEW ZEALAND",
        )
        if any(token in normalized_country for token in western_tokens):
            return "欧美单"
        return "其他"

    def _ensure_jane_helper_columns(self, ws, logs: list[str] | None = None) -> tuple[int, int]:
        each_po_col = self._each_po_total_column(ws)
        category_col = self._find_category_column(ws)
        added_headers: list[str] = []
        if category_col is None:
            category_col = self._ensure_header_column_after(
                ws,
                self.CATEGORY_HEADERS[0],
                each_po_col,
                each_po_col,
            )
            added_headers.append(self.CATEGORY_HEADERS[0])

        jane_po_col = self._find_header_column(ws, self.JANE_PO_HEADER)
        if jane_po_col is None:
            jane_po_col = self._ensure_header_column_after(
                ws,
                self.JANE_PO_HEADER,
                category_col,
                category_col,
            )
            added_headers.append(self.JANE_PO_HEADER)

        current_po = ""
        current_category = ""
        for row_index in self._data_rows(ws):
            po_number = self._normalize_text(ws.cell(row=row_index, column=1).value)
            if po_number:
                current_po = po_number
            if current_po and not self._normalize_text(ws.cell(row=row_index, column=jane_po_col).value):
                ws.cell(row=row_index, column=jane_po_col, value=current_po)

            category = self._normalize_text(ws.cell(row=row_index, column=category_col).value)
            if category:
                current_category = category
                continue
            country = self._normalize_text(ws.cell(row=row_index, column=14).value)
            inferred_category = current_category or self._infer_category_from_country(country)
            ws.cell(row=row_index, column=category_col, value=inferred_category)
            current_category = inferred_category

        if logs is not None and added_headers:
            logs.append(f"{ws.title} 自动补充辅助列：{', '.join(added_headers)}")
        return category_col, jane_po_col

    def _normalize_detail_column_visibility(self, ws) -> None:
        po_qty_col = self._find_header_column(ws, "PO QTY")
        if not po_qty_col:
            return
        visible_headers = {
            self._normalize_header_key("PO QTY"),
            self._normalize_header_key("EACH PO TOTAL QTY"),
            self._normalize_header_key(self.BATCH_HEADER),
            self._normalize_header_key(self.DATE_CHECK_HEADER),
        }
        hidden_headers = {
            self._normalize_header_key(self.JANE_PO_HEADER),
            *(self._normalize_header_key(header) for header in self.CATEGORY_HEADERS),
        }
        for column_index in range(15, po_qty_col + 1):
            ws.column_dimensions[get_column_letter(column_index)].hidden = False
        for column_index in range(1, ws.max_column + 1):
            header_key = self._normalize_header_key(ws.cell(row=1, column=column_index).value)
            column_letter = get_column_letter(column_index)
            if header_key in hidden_headers:
                ws.column_dimensions[column_letter].hidden = True
            elif header_key in visible_headers:
                ws.column_dimensions[column_letter].hidden = False

    def _copy_column_style(self, ws, source_column: int, target_column: int) -> None:
        source_letter = get_column_letter(source_column)
        target_letter = get_column_letter(target_column)
        ws.column_dimensions[target_letter].width = ws.column_dimensions[source_letter].width
        ws.column_dimensions[target_letter].hidden = ws.column_dimensions[source_letter].hidden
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
        _, jane_po_col = self._ensure_jane_helper_columns(ws)
        existing_batch = self._find_header_column(ws, self.BATCH_HEADER)
        existing_check = self._find_header_column(ws, self.DATE_CHECK_HEADER)
        if existing_batch and existing_check:
            return existing_batch, existing_check

        batch_col = existing_batch or self._ensure_header_column_after(
            ws,
            self.BATCH_HEADER,
            jane_po_col,
            jane_po_col,
        )
        check_col = existing_check or self._ensure_header_column_after(
            ws,
            self.DATE_CHECK_HEADER,
            batch_col,
            batch_col,
        )
        return batch_col, check_col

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

        source_category_col = self._category_column(source_ws)
        target_category_col = self._category_column(target_ws)
        target_ws.cell(
            row=target_row,
            column=target_category_col,
            value=source_ws.cell(row=source_row, column=source_category_col).value,
        )
        source_jane_po_col = self._require_header_column(source_ws, self.JANE_PO_HEADER)
        target_jane_po_col = self._require_header_column(target_ws, self.JANE_PO_HEADER)
        target_ws.cell(
            row=target_row,
            column=target_jane_po_col,
            value=source_ws.cell(row=source_row, column=source_jane_po_col).value,
        )

        for column_index in range(1, target_ws.max_column + 1):
            template_row = max(target_row - 1, 1)
            self._copy_cell_style(
                target_ws.cell(row=template_row, column=column_index),
                target_ws.cell(row=target_row, column=column_index),
            )
        template_row_dimension = target_ws.row_dimensions[max(target_row - 1, 1)]
        target_ws.row_dimensions[target_row].height = template_row_dimension.height
        target_ws.row_dimensions[target_row].hidden = template_row_dimension.hidden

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
        self._ensure_jane_helper_columns(ws)
        po_qty_col = self._require_header_column(ws, "PO QTY")
        each_po_total_col = self._each_po_total_column(ws)
        jane_po_col = self._require_header_column(ws, self.JANE_PO_HEADER)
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
                # G/H 日期校验列保持公式，让用户打开 Excel 后仍能看到每行日期是否一致。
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

    def _summary_date_headers_and_batches(
        self,
        wb: openpyxl.Workbook,
        history_label: str,
        order_label: str,
    ) -> tuple[list[str], dict[tuple[str, str], dict[str, float]], bool]:
        headers: list[str] = []
        batches: dict[tuple[str, str], dict[str, float]] = {}
        if self.SUMMARY_SHEET in wb.sheetnames:
            ws = wb[self.SUMMARY_SHEET]
            # Summary 第 8 列以后是历史下单批次，合并时必须保留旧批次再追加本次日期列。
            for column_index in range(8, ws.max_column + 1):
                value = self._normalize_text(ws.cell(row=2, column=column_index).value)
                if value:
                    headers.append(value)

            current_working = ""
            for row_index in range(3, ws.max_row + 1):
                working = self._normalize_text(ws.cell(row=row_index, column=2).value)
                if working and working != "TOTAL":
                    current_working = working
                article = self._normalize_text(ws.cell(row=row_index, column=3).value)
                if not current_working or not article:
                    continue
                batch_values = batches.setdefault((current_working, article), {})
                for offset, header in enumerate(headers, 8):
                    value = ws.cell(row=row_index, column=offset).value
                    if isinstance(value, (int, float)):
                        batch_values[header] = batch_values.get(header, 0.0) + float(value)

        has_existing_date_headers = bool(headers)
        if not headers:
            headers.append(history_label)
        if order_label not in headers:
            headers.append(order_label)
        return headers, batches, has_existing_date_headers

    def _collect_summary_rows(
        self,
        wb: openpyxl.Workbook,
        metadata: dict[tuple[str, str], dict[str, str]],
        preserved_batches: dict[tuple[str, str], dict[str, float]],
        *,
        include_existing_detail_batches: bool,
        order_label: str,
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
                if batch and (include_existing_detail_batches or batch == order_label):
                    article_entry["batches"][batch] = article_entry["batches"].get(batch, 0) + quantity

        for (working, article), batch_values in preserved_batches.items():
            article_entry = summary.setdefault(working, {}).setdefault(
                article,
                {
                    "batches": {},
                    "metadata": metadata.get((working, article), {"color": "", "factory": ""}),
                },
            )
            for batch, quantity in batch_values.items():
                article_entry["batches"][batch] = article_entry["batches"].get(batch, 0) + quantity
        return summary

    def _rebuild_summary(
        self,
        wb: openpyxl.Workbook,
        date_headers: list[str],
        metadata: dict[tuple[str, str], dict[str, str]],
        preserved_batches: dict[tuple[str, str], dict[str, float]],
        *,
        include_existing_detail_batches: bool,
        order_label: str,
    ) -> None:
        if self.SUMMARY_SHEET in wb.sheetnames:
            ws = wb[self.SUMMARY_SHEET]
            if wb.sheetnames.index(self.SUMMARY_SHEET) != 0:
                wb.move_sheet(ws, offset=-wb.sheetnames.index(self.SUMMARY_SHEET))
        else:
            ws = wb.create_sheet(self.SUMMARY_SHEET, 0)
        # Summary 会重建展示区，但旧日期批次由 preserved_batches 写回，避免历史数量丢失。
        summary = self._collect_summary_rows(
            wb,
            metadata,
            preserved_batches,
            include_existing_detail_batches=include_existing_detail_batches,
            order_label=order_label,
        )

        thin_black = Side(style="thin", color="000000")
        border = Border(left=thin_black, right=thin_black, top=thin_black, bottom=thin_black)
        header_fill = PatternFill("solid", fgColor="B7DEE8")
        header_font = Font(name="Arial", size=10, bold=True)
        body_font = Font(name="Arial", size=10)
        qty_font = Font(name="Arial", size=10, bold=True)
        headers = ["Sketch", "Working#", "Article#", "Color", "Factory", "QTY", "Remark", *date_headers]
        clear_max_row = max(ws.max_row, 3 + sum(len(articles) for articles in summary.values()) + 2)
        clear_max_col = max(ws.max_column, len(headers))
        for merged_range in list(ws.merged_cells.ranges):
            if merged_range.max_row >= 3 and merged_range.min_col <= clear_max_col:
                ws.unmerge_cells(str(merged_range))
        for row_index in range(2, clear_max_row + 1):
            for column_index in range(1, clear_max_col + 1):
                ws.cell(row=row_index, column=column_index).value = None

        for column_index, header in enumerate(headers, 1):
            cell = ws.cell(row=2, column=column_index, value=header)
            template_column = min(column_index, max(1, ws.max_column))
            self._copy_cell_style(ws.cell(row=2, column=template_column), cell)
            cell.fill = header_fill
            cell.font = header_font
            cell.border = border
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            if column_index >= 8:
                previous_letter = get_column_letter(max(8, column_index - 1))
                current_letter = get_column_letter(column_index)
                ws.column_dimensions[current_letter].width = (
                    ws.column_dimensions[previous_letter].width or ws.column_dimensions[current_letter].width or 13
                )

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
                    self._copy_cell_style(ws.cell(row=max(3, min(row_index, clear_max_row)), column=column_index), cell)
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
                    self._copy_cell_style(ws.cell(row=max(3, min(row_index, clear_max_row)), column=min(offset, clear_max_col)), cell)
                    cell.border = border
                    cell.font = qty_font
                    cell.number_format = "0"
                    cell.alignment = Alignment(horizontal="center", vertical="center")
                row_index += 1

            group_end = row_index - 1
            if group_end >= group_start:
                if group_end > group_start:
                    ws.merge_cells(start_row=group_start, start_column=1, end_row=group_end, end_column=1)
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
            ws.cell(row=row_index, column=offset).number_format = "0"

        default_widths = {"A": 35, "B": 18, "C": 18, "D": 44, "E": 18, "F": 13, "G": 22}
        for column_letter, width in default_widths.items():
            if ws.column_dimensions[column_letter].width is None:
                ws.column_dimensions[column_letter].width = width
        for column_index in range(8, len(headers) + 1):
            column_letter = get_column_letter(column_index)
            if ws.column_dimensions[column_letter].width is None:
                ws.column_dimensions[column_letter].width = 13
        ws.freeze_panes = "A3"

    @staticmethod
    def _display_quantity(value: float) -> int | float:
        return int(value) if float(value).is_integer() else value

    @staticmethod
    def _month_label(value: Any) -> str:
        if isinstance(value, datetime):
            return value.strftime("%b")
        if isinstance(value, date):
            return value.strftime("%b")
        text = str(value).strip() if value is not None else ""
        # PODD 可能来自 openpyxl 日期对象，也可能来自用户编辑后的文本日期，统一转月份标签。
        for date_format in ("%Y-%m-%d", "%Y/%m/%d", "%m/%d/%Y", "%m/%d/%y"):
            try:
                return datetime.strptime(text, date_format).strftime("%b")
            except ValueError:
                continue
        return text

    def _podd_sort_key(self, value: Any) -> tuple[int, Any]:
        if isinstance(value, datetime):
            return (0, value)
        if isinstance(value, date):
            return (0, datetime(value.year, value.month, value.day))
        return (1, self._natural_sort_key(value))

    def _collect_detail_records(self, wb: openpyxl.Workbook) -> list[DetailRecord]:
        records: list[DetailRecord] = []
        for sheet_name in wb.sheetnames:
            if not self._is_detail_sheet(sheet_name):
                continue
            ws = wb[sheet_name]
            if self._find_header_column(ws, "PO QTY") is None:
                continue
            category_col, _ = self._ensure_jane_helper_columns(ws)
            # 明细 sheet 中 Working/Article/Country 常通过合并单元格展示，向下继承最近非空值。
            current_working = sheet_name
            current_article = ""
            current_country = ""
            current_category = ""
            for row_index in self._data_rows(ws):
                working = self._normalize_text(ws.cell(row=row_index, column=5).value)
                article = self._normalize_text(ws.cell(row=row_index, column=6).value)
                country = self._normalize_text(ws.cell(row=row_index, column=14).value)
                category = self._normalize_text(ws.cell(row=row_index, column=category_col).value)
                if working:
                    current_working = working
                if article:
                    current_article = article
                if country:
                    current_country = country
                if category:
                    current_category = category
                quantity = self._row_quantity(ws, row_index)
                if not current_working or not current_article or quantity <= 0:
                    continue
                podd = ws.cell(row=row_index, column=8).value
                records.append(
                    DetailRecord(
                        working_number=current_working,
                        article_number=current_article,
                        podd=podd,
                        month_label=self._month_label(podd),
                        country=current_country or "UNKNOWN",
                        category=current_category or self._infer_category_from_country(current_country),
                        quantity=quantity,
                    )
                )
        return records

    def _sheet1_cell(self, ws, row: int, column: int, value: Any, *, template_row: int = 3) -> None:
        template = ws.cell(row=min(max(template_row, 1), max(ws.max_row, 1)), column=min(column, max(ws.max_column, 1)))
        cell = ws.cell(row=row, column=column, value=value)
        self._copy_cell_style(template, cell)
        if isinstance(value, (int, float)):
            cell.number_format = "0"

    def _sum_records(self, records: list[DetailRecord]) -> float:
        return sum(record.quantity for record in records)

    def _write_sheet1_article_podd_block(
        self,
        ws,
        start_row: int,
        start_col: int,
        working: str,
        records: list[DetailRecord],
    ) -> int:
        self._sheet1_cell(ws, start_row, start_col, "Row Labels")
        self._sheet1_cell(ws, start_row, start_col + 1, "Sum of PO QTY")
        row_index = start_row + 1
        total = self._sum_records(records)
        self._sheet1_cell(ws, row_index, start_col, working)
        self._sheet1_cell(ws, row_index, start_col + 1, self._display_quantity(total))
        row_index += 1
        article_groups: dict[str, list[DetailRecord]] = {}
        for record in records:
            article_groups.setdefault(record.article_number, []).append(record)
        for article in sorted(article_groups, key=self._natural_sort_key):
            article_records = article_groups[article]
            self._sheet1_cell(ws, row_index, start_col, article)
            self._sheet1_cell(ws, row_index, start_col + 1, self._display_quantity(self._sum_records(article_records)))
            row_index += 1
            podd_groups: dict[Any, float] = {}
            for record in article_records:
                podd_groups[record.podd] = podd_groups.get(record.podd, 0.0) + record.quantity
            for podd in sorted(podd_groups, key=self._podd_sort_key):
                self._sheet1_cell(ws, row_index, start_col, podd)
                self._sheet1_cell(ws, row_index, start_col + 1, self._display_quantity(podd_groups[podd]))
                row_index += 1
        self._sheet1_cell(ws, row_index, start_col, "Grand Total")
        self._sheet1_cell(ws, row_index, start_col + 1, self._display_quantity(total))
        return row_index

    def _write_sheet1_country_block(
        self,
        ws,
        start_row: int,
        start_col: int,
        working: str,
        records: list[DetailRecord],
    ) -> int:
        self._sheet1_cell(ws, start_row, start_col, "Row Labels")
        self._sheet1_cell(ws, start_row, start_col + 1, "Sum of PO QTY")
        self._sheet1_cell(ws, start_row, start_col + 2, "比例")
        row_index = start_row + 1
        total = self._sum_records(records)
        self._sheet1_cell(ws, row_index, start_col, working)
        self._sheet1_cell(ws, row_index, start_col + 1, self._display_quantity(total))
        self._sheet1_cell(ws, row_index, start_col + 2, 1 if total else 0)
        ws.cell(row=row_index, column=start_col + 2).number_format = "0.00%"
        row_index += 1
        country_totals: dict[str, float] = {}
        for record in records:
            country_totals[record.country] = country_totals.get(record.country, 0.0) + record.quantity
        for country in sorted(country_totals, key=self._natural_sort_key):
            quantity = country_totals[country]
            self._sheet1_cell(ws, row_index, start_col, country)
            self._sheet1_cell(ws, row_index, start_col + 1, self._display_quantity(quantity))
            self._sheet1_cell(ws, row_index, start_col + 2, quantity / total if total else 0)
            ws.cell(row=row_index, column=start_col + 2).number_format = "0.00%"
            row_index += 1
        self._sheet1_cell(ws, row_index, start_col, "Grand Total")
        self._sheet1_cell(ws, row_index, start_col + 1, self._display_quantity(total))
        self._sheet1_cell(ws, row_index, start_col + 2, 1 if total else 0)
        ws.cell(row=row_index, column=start_col + 2).number_format = "0.00%"
        return row_index

    def _write_sheet1_simple_group_block(
        self,
        ws,
        start_row: int,
        start_col: int,
        working: str,
        records: list[DetailRecord],
        group_getter: Callable[[DetailRecord], str],
        *,
        include_total_row: bool = True,
    ) -> int:
        self._sheet1_cell(ws, start_row, start_col, "Row Labels")
        self._sheet1_cell(ws, start_row, start_col + 1, "Sum of PO QTY")
        row_index = start_row + 1
        total = self._sum_records(records)
        self._sheet1_cell(ws, row_index, start_col, working)
        self._sheet1_cell(ws, row_index, start_col + 1, self._display_quantity(total))
        row_index += 1
        grouped_totals: dict[str, float] = {}
        for record in records:
            group = group_getter(record) or "UNKNOWN"
            grouped_totals[group] = grouped_totals.get(group, 0.0) + record.quantity
        ordered_groups = sorted(grouped_totals, key=self._natural_sort_key)
        if set(grouped_totals).issubset(set(self.CATEGORY_ORDER)):
            ordered_groups = [category for category in self.CATEGORY_ORDER if category in grouped_totals]
        for group in ordered_groups:
            self._sheet1_cell(ws, row_index, start_col, group)
            self._sheet1_cell(ws, row_index, start_col + 1, self._display_quantity(grouped_totals[group]))
            row_index += 1
        if include_total_row:
            self._sheet1_cell(ws, row_index, start_col, "Grand Total")
            self._sheet1_cell(ws, row_index, start_col + 1, self._display_quantity(total))
            return row_index
        return row_index - 1

    def _sync_sheet1(self, wb: openpyxl.Workbook, logs: list[str]) -> None:
        if "Sheet1" not in wb.sheetnames:
            return
        records = self._collect_detail_records(wb)
        if not records:
            logs.append("Sheet1 未同步：明细表没有可汇总数量")
            return
        ws = wb["Sheet1"]
        working_groups: dict[str, list[DetailRecord]] = {}
        for record in records:
            working_groups.setdefault(record.working_number, []).append(record)
        workings = sorted(working_groups, key=self._natural_sort_key)
        block_step = 4
        max_col = max(ws.max_column, 1 + (len(workings) - 1) * block_step + 3)
        estimated_rows = max(ws.max_row, 120)
        for merged_range in list(ws.merged_cells.ranges):
            if merged_range.max_row >= 3 and merged_range.min_col <= max_col:
                ws.unmerge_cells(str(merged_range))
        for row_index in range(3, estimated_rows + 1):
            for column_index in range(1, max_col + 1):
                ws.cell(row=row_index, column=column_index).value = None

        article_end = 3
        for offset, working in enumerate(workings):
            article_end = max(
                article_end,
                self._write_sheet1_article_podd_block(
                    ws,
                    3,
                    1 + offset * block_step,
                    working,
                    working_groups[working],
                ),
            )

        country_start = article_end + 10
        country_end = country_start
        for offset, working in enumerate(workings):
            country_end = max(
                country_end,
                self._write_sheet1_country_block(
                    ws,
                    country_start,
                    1 + offset * block_step,
                    working,
                    working_groups[working],
                ),
            )

        month_start = country_end + 7
        month_end = month_start
        for offset, working in enumerate(workings):
            month_end = max(
                month_end,
                self._write_sheet1_simple_group_block(
                    ws,
                    month_start,
                    1 + offset * block_step,
                    working,
                    working_groups[working],
                    lambda record: record.month_label,
                ),
            )

        category_start = month_end + 5
        category_end = category_start
        for offset, working in enumerate(workings):
            start_col = 1 + offset * (block_step + 2)
            category_end = max(
                category_end,
                self._write_sheet1_simple_group_block(
                    ws,
                    category_start,
                    start_col,
                    working,
                    working_groups[working],
                    lambda record: record.category,
                ),
            )
            self._write_sheet1_simple_group_block(
                ws,
                category_start,
                start_col + 3,
                working,
                working_groups[working],
                lambda record: record.article_number,
                include_total_row=False,
            )

        ws.auto_filter.ref = None
        logs.append("Sheet1 已同步更新 Article/PODD、国家占比、月份和分类汇总")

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
        request_id: str = "",
    ) -> dict[str, Any]:
        logs: list[str] = []
        try:
            resolved_date = self._resolve_order_date(order_date)
            context = MergeContext(
                history_label=self._history_label(resolved_date),
                order_label=self._order_label(resolved_date),
            )
            ensure_dir(output_dir)
            with tempfile.TemporaryDirectory() as temp_dir:
                original_wb = self._load_workbook(original_path, logs, "原表", temp_dir)
                new_order_wb = self._load_workbook(new_order_path, logs, "新下单表", temp_dir)
                self._annotate_workbook_sheets(original_wb, original_path, "原表")
                self._annotate_workbook_sheets(new_order_wb, new_order_path, "新下单表")
                comparison_module = JaneWorkbookCompareModule()
                original_records = comparison_module.extract_detail_records(
                    original_wb,
                    source_role="原成品表",
                    field_defaults={
                        self.BATCH_HEADER: context.history_label,
                        self.DATE_CHECK_HEADER: None,
                    },
                )
                new_order_records = comparison_module.extract_detail_records(
                    new_order_wb,
                    source_role="新下单部分表",
                    field_overrides={
                        self.BATCH_HEADER: context.order_label,
                        self.DATE_CHECK_HEADER: None,
                    },
                )
                source_records = [
                    *original_records,
                    *new_order_records,
                ]
                comparison_module.recalculate_each_po_totals(
                    source_records
                )
                metadata = self._summary_metadata(original_wb, new_order_wb)
                date_headers, preserved_batches, has_existing_date_headers = self._summary_date_headers_and_batches(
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
                    self._ensure_jane_helper_columns(ws, logs)
                    self._ensure_batch_columns(ws)
                    self._rewrite_detail_formulas_and_labels(ws, context.history_label)

                for sheet_name in new_order_wb.sheetnames:
                    if not self._is_detail_sheet(sheet_name):
                        continue
                    source_ws = new_order_wb[sheet_name]
                    if self._find_header_column(source_ws, "PO QTY") is None:
                        continue
                    self._ensure_jane_helper_columns(source_ws, logs)
                    if sheet_name in original_wb.sheetnames:
                        self._append_rows_to_existing_sheet(original_wb[sheet_name], source_ws, context)
                    else:
                        cloned_ws = self._clone_sheet(source_ws, original_wb, sheet_name)
                        self._prepare_new_sheet(cloned_ws, context)
                        context.new_sheet_count += 1

                self._rebuild_summary(
                    original_wb,
                    date_headers,
                    metadata,
                    preserved_batches,
                    include_existing_detail_batches=not has_existing_date_headers,
                    order_label=context.order_label,
                )
                self._sync_sheet1(original_wb, logs)
                for sheet_name in original_wb.sheetnames:
                    if not self._is_detail_sheet(sheet_name):
                        continue
                    self._normalize_detail_column_visibility(original_wb[sheet_name])
                self._write_error_sheet(original_wb, context.duplicate_issues)
                generated_records = comparison_module.extract_detail_records(
                    original_wb,
                    source_role="合并结果",
                )
                comparison_stats = comparison_module.write_comparison_sheets(
                    original_wb,
                    source_records=source_records,
                    generated_records=generated_records,
                )
                logs.append(
                    f"核对完成：来源 PO {comparison_stats.source_po_count}，"
                    f"结果 PO {comparison_stats.generated_po_count}，"
                    f"明细 {comparison_stats.detail_count}，"
                    f"字段差异 {comparison_stats.different_field_count}，"
                    f"缺失记录 {comparison_stats.missing_record_count}，"
                    f"重复键 {comparison_stats.duplicate_key_count}"
                )

                output_path = os.path.join(
                    output_dir,
                    build_generated_output_filename("jane_finished_goods_merge", request_id),
                )
                original_wb.calculation.calcMode = "auto"
                original_wb.calculation.fullCalcOnLoad = True
                original_wb.calculation.forceFullCalc = True
                write_generated_output_atomically(output_path, original_wb.save)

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
        except PublicProcessingError as exc:
            public_error = str(exc)
            return {
                "success": False,
                "message": public_error,
                "logs": [public_error],
                "public_error": public_error,
                "output_path": None,
                "merged_sheet_count": 0,
                "appended_row_count": 0,
                "new_sheet_count": 0,
                "duplicate_po_count": 0,
                "error_count": 0,
            }
        except Exception:
            logger.exception("Jane finished goods merge failed")
            return {
                "success": False,
                "message": PROCESSING_ERROR_MESSAGE,
                "logs": [PROCESSING_ERROR_MESSAGE],
                "output_path": None,
                "merged_sheet_count": 0,
                "appended_row_count": 0,
                "new_sheet_count": 0,
                "duplicate_po_count": 0,
                "error_count": 0,
            }
