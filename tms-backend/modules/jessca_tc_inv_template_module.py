from __future__ import annotations

import re
from copy import copy
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from typing import Any

import openpyxl
from openpyxl.worksheet.cell_range import CellRange, MultiCellRange

from utils.file_utils import build_generated_output_filename, write_generated_output_atomically


@dataclass(frozen=True)
class TcInvTemplateExtractedPage:
    text: str
    tables: list[list[list[str | None]]] = field(default_factory=list)
    page_number: int = 1
    width: float = 0
    height: float = 0
    words: list["TcInvTemplateWord"] = field(default_factory=list)


@dataclass(frozen=True)
class TcInvTemplateWord:
    text: str
    x0: float
    x1: float
    top: float
    bottom: float


@dataclass(frozen=True)
class TcInvSourceDates:
    document_date: date | None = None
    invoice_date: date | None = None
    fcr_date: date | None = None
    ex_factory_date: date | None = None


@dataclass(frozen=True)
class TcInvTemplateLine:
    po_number: str
    working_number: str
    article_number: str
    goods_description: str
    quantity: float
    price: float
    total_amount: float


@dataclass(frozen=True)
class TcInvTemplateSummary:
    total_quantity: float | None = None
    total_carton: float | None = None
    total_vat: float | None = None
    invoice_total: float | None = None


@dataclass(frozen=True)
class TcInvTemplateDocument:
    source_file: str
    invoice_number: str
    invoice_date: date | None
    delivery_date: date | None
    lines: list[TcInvTemplateLine]
    summary: TcInvTemplateSummary
    shas_rate: float | None = None
    shas_charge: float | None = None
    warnings: list[str] = field(default_factory=list)
    source_dates: TcInvSourceDates = field(default_factory=TcInvSourceDates)


class JesscaTcInvTemplateModule:
    """Fill the fixed Jessca TMS commercial invoice template from a TC INV PDF."""

    DETAIL_START_ROW = 26
    TEMPLATE_FILENAME = "jessca_tms_invoice_template.xlsx"
    SOURCE_DATE_LABELS = {
        "document_date": "Document Date",
        "invoice_date": "Invoice Date",
        "fcr_date": "FCR Date",
        "ex_factory_date": "Ex-Factory Date",
    }
    DATE_COLUMN_BOUNDARY_LABELS = (*SOURCE_DATE_LABELS.values(), "Ship Mode")
    ISO_DATE_CANDIDATE_PATTERN = r"\d{4}-\d{2}-\d{2}(?:[0-9A-Za-z_][^\s]*)?"

    def __init__(self, template_path: str | Path | None = None) -> None:
        self.template_path = Path(template_path) if template_path is not None else self._default_template_path()

    @classmethod
    def _default_template_path(cls) -> Path:
        return Path(__file__).resolve().parent.parent / "templates" / cls.TEMPLATE_FILENAME

    def process_pdf(
        self,
        tc_invoice_path: str | Path,
        output_dir: str | Path,
        request_id: str = "",
    ) -> dict[str, Any]:
        document = self.read_pdf(tc_invoice_path)
        return self.fill_template(document, output_dir, request_id=request_id)

    def read_pdf(self, tc_invoice_path: str | Path) -> TcInvTemplateDocument:
        import pdfplumber

        pages: list[TcInvTemplateExtractedPage] = []
        source_path = Path(tc_invoice_path)
        with pdfplumber.open(str(source_path)) as pdf:
            for page_number, page in enumerate(pdf.pages, start=1):
                words = [
                    TcInvTemplateWord(
                        text=str(word.get("text") or ""),
                        x0=float(word["x0"]),
                        x1=float(word["x1"]),
                        top=float(word["top"]),
                        bottom=float(word["bottom"]),
                    )
                    for word in page.extract_words(x_tolerance=1, y_tolerance=3)
                ]
                pages.append(
                    TcInvTemplateExtractedPage(
                        text=page.extract_text(x_tolerance=1, y_tolerance=3) or "",
                        page_number=page_number,
                        width=float(page.width),
                        height=float(page.height),
                        words=words,
                    )
                )
        return self.parse_pdf_pages(pages, source_path.name)

    def parse_pdf_pages(
        self,
        pages: list[TcInvTemplateExtractedPage],
        source_file: str,
    ) -> TcInvTemplateDocument:
        full_text = "\n".join(page.text for page in pages)
        invoice_number = self._extract_invoice_number(full_text)
        source_dates, date_warnings = self._extract_source_dates(pages)
        invoice_date = source_dates.invoice_date
        if invoice_date is None:
            raise ValueError("TC INV PDF 未识别到 Invoice Date")

        delivery_date = source_dates.ex_factory_date
        if delivery_date is None:
            delivery_date = invoice_date
            date_warnings.append("TC INV PDF 未识别到 Ex-Factory Date，Delivery Date 已回退使用 Invoice Date")
        descriptions = self._extract_goods_descriptions(full_text)
        detail_rows = self._extract_detail_rows(full_text)
        money_rows = self._extract_money_rows(full_text)
        shas_rate, shas_charge = self._extract_shas_summary(full_text)
        warnings = list(date_warnings)

        if not detail_rows:
            raise ValueError("TC INV PDF 未识别到明细行")
        if len(money_rows) < len(detail_rows):
            warnings.append("部分 TC INV 明细未识别到 Price / Total Amount")

        lines: list[TcInvTemplateLine] = []
        for index, detail_row in enumerate(detail_rows):
            money_row = money_rows[index] if index < len(money_rows) else {}
            lines.append(
                TcInvTemplateLine(
                    po_number=str(detail_row["po_number"]),
                    working_number=str(detail_row["working_number"]),
                    article_number=str(detail_row["article_number"]),
                    goods_description=descriptions[index] if index < len(descriptions) else "",
                    quantity=self._as_output_number(money_row.get("quantity", detail_row["quantity"])),
                    price=self._as_output_number(money_row.get("price")),
                    total_amount=self._as_output_number(money_row.get("total_amount")),
                )
            )

        summary = TcInvTemplateSummary(
            total_quantity=self._extract_labeled_number(full_text, "Total Quantity")
            or self._sum_numbers(line.quantity for line in lines),
            total_carton=self._extract_labeled_number(full_text, "Total Carton"),
            total_vat=self._extract_labeled_number(full_text, "Total VAT"),
            invoice_total=self._extract_labeled_number(full_text, "Invoice Total"),
        )

        return TcInvTemplateDocument(
            source_file=source_file,
            invoice_number=invoice_number,
            invoice_date=invoice_date,
            delivery_date=delivery_date,
            lines=lines,
            summary=summary,
            shas_rate=shas_rate,
            shas_charge=shas_charge,
            warnings=warnings,
            source_dates=source_dates,
        )

    def fill_template(
        self,
        document: TcInvTemplateDocument,
        output_dir: str | Path,
        request_id: str = "",
    ) -> dict[str, Any]:
        if document.invoice_date is None:
            raise ValueError("TC INV PDF 未识别到 Invoice Date，无法生成 TMS Invoice")
        if document.delivery_date is None:
            raise ValueError("TC INV PDF 未识别到 Delivery Date，无法生成 TMS Invoice")
        if not self.template_path.exists():
            raise ValueError("Jessca TMS Invoice 模板不存在")

        workbook = openpyxl.load_workbook(self.template_path, data_only=False, keep_links=False)
        try:
            sheet = workbook["TMS INV"] if "TMS INV" in workbook.sheetnames else workbook.worksheets[0]
            total_row = self._find_total_row(sheet)
            detail_capacity = total_row - self.DETAIL_START_ROW
            if detail_capacity <= 0:
                raise ValueError("Jessca TMS Invoice 模板明细区域无效")

            overflow_rows = max(0, len(document.lines) - detail_capacity)
            if overflow_rows:
                row_template = self._capture_row_template(sheet, total_row - 1)
                shifted_merged_ranges = self._capture_shifted_merged_ranges(
                    sheet,
                    insertion_row=total_row,
                    row_count=overflow_rows,
                )
                sheet.insert_rows(total_row, overflow_rows)
                self._restore_merged_ranges(sheet, shifted_merged_ranges)
                self._expand_print_area_for_insert(
                    sheet,
                    insertion_row=total_row,
                    row_count=overflow_rows,
                )
                for row_index in range(total_row, total_row + overflow_rows):
                    self._apply_row_template(sheet, row_index, row_template)
                total_row += overflow_rows

            self._write_header(sheet, document)
            self._write_detail_rows(sheet, document.lines, total_row)
            self._write_total_rows(sheet, document, total_row)

            output_path = self._build_output_path(document, output_dir, request_id=request_id)
            output_path.parent.mkdir(parents=True, exist_ok=True)
            write_generated_output_atomically(str(output_path), workbook.save)
        finally:
            workbook.close()

        return {
            "success": True,
            "message": f"TC INV 生成 TMS Invoice 完成，共写入 {len(document.lines)} 行",
            "output_path": str(output_path),
            "invoice_number": document.invoice_number,
            "invoice_date": document.invoice_date.isoformat() if document.invoice_date else "",
            "delivery_date": document.delivery_date.isoformat() if document.delivery_date else "",
            "line_count": len(document.lines),
            "total_quantity": self._as_output_number(
                document.summary.total_quantity or self._sum_numbers(line.quantity for line in document.lines)
            ),
            "invoice_total": self._as_output_number(document.summary.invoice_total),
            "warnings": document.warnings,
        }

    def _write_header(
        self,
        sheet: openpyxl.worksheet.worksheet.Worksheet,
        document: TcInvTemplateDocument,
    ) -> None:
        sheet["A17"] = document.invoice_number
        # 模板包含示例值，必须无条件覆盖，避免识别失败后残留旧日期。
        sheet["C17"] = document.invoice_date
        sheet["J17"] = document.delivery_date

    def _write_detail_rows(
        self,
        sheet: openpyxl.worksheet.worksheet.Worksheet,
        lines: list[TcInvTemplateLine],
        total_row: int,
    ) -> None:
        last_detail_row = total_row - 1
        for row_index in range(self.DETAIL_START_ROW, last_detail_row + 1):
            sheet[f"B{row_index}"] = None
            sheet[f"D{row_index}"] = None
            sheet[f"F{row_index}"] = None
            sheet[f"I{row_index}"] = None
            sheet[f"J{row_index}"] = f"=I{row_index}*F{row_index}"

        for offset, line in enumerate(lines):
            row_index = self.DETAIL_START_ROW + offset
            sheet[f"B{row_index}"] = f"{line.working_number}/\n{line.po_number}"
            sheet[f"D{row_index}"] = self._template_goods_name(line.goods_description)
            sheet[f"F{row_index}"] = self._as_output_number(line.quantity)
            sheet[f"I{row_index}"] = self._as_output_number(line.price)
            sheet[f"J{row_index}"] = f"=I{row_index}*F{row_index}"

    def _write_total_rows(
        self,
        sheet: openpyxl.worksheet.worksheet.Worksheet,
        document: TcInvTemplateDocument,
        total_row: int,
    ) -> None:
        total_quantity = self._as_output_number(
            document.summary.total_quantity or self._sum_numbers(line.quantity for line in document.lines)
        )
        total_carton = self._as_output_number(document.summary.total_carton)
        invoice_total_row = total_row + 1
        shas_row = total_row + 3
        vat_row = total_row + 4
        final_total_row = total_row + 5
        amount_words_row = total_row + 7
        last_detail_row = total_row - 1

        sheet[f"D{total_row}"] = (
            f"TOTAL \n{self._format_number_text(total_quantity)} pcs. only = "
            f"{self._format_number_text(total_carton)} {self._carton_label(total_carton)}"
        )
        sheet[f"F{invoice_total_row}"] = total_quantity
        sheet[f"J{invoice_total_row}"] = f"=SUM(J{self.DETAIL_START_ROW}:J{last_detail_row})"
        sheet[f"D{shas_row}"] = f"SHAS price {self._format_decimal_text(document.shas_rate)}  CNY per unit"
        sheet[f"J{shas_row}"] = self._as_output_number(document.shas_charge)
        sheet[f"J{vat_row}"] = self._as_output_number(document.summary.total_vat)
        sheet[f"J{final_total_row}"] = f"=SUM(J{invoice_total_row}:J{vat_row})"
        sheet[f"A{amount_words_row}"] = self._amount_to_rmb_words(document.summary.invoice_total)

    @staticmethod
    def _find_total_row(sheet: openpyxl.worksheet.worksheet.Worksheet) -> int:
        for row_index in range(1, sheet.max_row + 1):
            value = str(sheet.cell(row=row_index, column=4).value or "").strip().upper()
            if value.startswith("TOTAL"):
                return row_index
        raise ValueError("Jessca TMS Invoice 模板缺少 TOTAL 行")

    def _capture_row_template(
        self,
        sheet: openpyxl.worksheet.worksheet.Worksheet,
        row_index: int,
    ) -> dict[str, Any]:
        return {
            "height": sheet.row_dimensions[row_index].height,
            "cells": [
                self._capture_cell_style(sheet.cell(row=row_index, column=column_index))
                for column_index in range(1, sheet.max_column + 1)
            ],
            "merges": [
                (range_ref.min_col, range_ref.max_col)
                for range_ref in sheet.merged_cells.ranges
                if range_ref.min_row == row_index and range_ref.max_row == row_index
            ],
        }

    @staticmethod
    def _capture_shifted_merged_ranges(
        sheet: openpyxl.worksheet.worksheet.Worksheet,
        insertion_row: int,
        row_count: int,
    ) -> list[CellRange]:
        shifted_ranges: list[CellRange] = []
        for merged_range in sheet.merged_cells.ranges:
            shifted_range = CellRange(str(merged_range))
            if shifted_range.min_row >= insertion_row:
                shifted_range.shift(row_shift=row_count)
            elif shifted_range.max_row >= insertion_row:
                shifted_range.expand(down=row_count)
            shifted_ranges.append(shifted_range)
        return shifted_ranges

    @staticmethod
    def _restore_merged_ranges(
        sheet: openpyxl.worksheet.worksheet.Worksheet,
        merged_ranges: list[CellRange],
    ) -> None:
        sheet.merged_cells = MultiCellRange()
        for merged_range in merged_ranges:
            sheet.merge_cells(merged_range.coord)

    @staticmethod
    def _expand_print_area_for_insert(
        sheet: openpyxl.worksheet.worksheet.Worksheet,
        insertion_row: int,
        row_count: int,
    ) -> None:
        if not sheet.print_area:
            return

        print_ranges = [
            CellRange(reference.replace("$", ""))
            for reference in re.findall(
                r"\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?",
                str(sheet.print_area),
            )
        ]
        for print_range in print_ranges:
            if print_range.min_row >= insertion_row:
                print_range.shift(row_shift=row_count)
            elif print_range.max_row >= insertion_row:
                print_range.expand(down=row_count)
        if print_ranges:
            sheet.print_area = [print_range.coord for print_range in print_ranges]

    def _apply_row_template(
        self,
        sheet: openpyxl.worksheet.worksheet.Worksheet,
        row_index: int,
        row_template: dict[str, Any],
    ) -> None:
        sheet.row_dimensions[row_index].height = row_template["height"]
        for column_index, style in enumerate(row_template["cells"], start=1):
            cell = sheet.cell(row=row_index, column=column_index)
            cell._style = copy(style["style"])
            cell.number_format = style["number_format"]
            cell.font = copy(style["font"])
            cell.fill = copy(style["fill"])
            cell.border = copy(style["border"])
            cell.alignment = copy(style["alignment"])
            cell.protection = copy(style["protection"])

        for min_col, max_col in row_template["merges"]:
            range_ref = (
                f"{openpyxl.utils.get_column_letter(min_col)}{row_index}:"
                f"{openpyxl.utils.get_column_letter(max_col)}{row_index}"
            )
            if range_ref not in {str(existing) for existing in sheet.merged_cells.ranges}:
                sheet.merge_cells(range_ref)

    @staticmethod
    def _capture_cell_style(cell: openpyxl.cell.cell.Cell) -> dict[str, Any]:
        return {
            "style": copy(cell._style),
            "number_format": cell.number_format,
            "font": copy(cell.font),
            "fill": copy(cell.fill),
            "border": copy(cell.border),
            "alignment": copy(cell.alignment),
            "protection": copy(cell.protection),
        }

    @classmethod
    def _extract_invoice_number(cls, text: str) -> str:
        candidates = re.findall(r"\b[A-Z]{1,4}\d{6,}\b", text or "")
        return candidates[0] if candidates else ""

    @classmethod
    def _extract_source_dates(
        cls,
        pages: list[TcInvTemplateExtractedPage],
    ) -> tuple[TcInvSourceDates, list[str]]:
        coordinate_dates = cls._extract_source_dates_from_words(pages)
        text_dates = cls._extract_source_dates_from_pages(pages)
        coordinate_available = any(page.words for page in pages)
        text_date_values = {
            "document_date": text_dates.document_date,
            "invoice_date": text_dates.invoice_date,
            "fcr_date": text_dates.fcr_date,
            "ex_factory_date": text_dates.ex_factory_date,
        }
        resolved_dates: dict[str, date | None] = {}
        text_fallback_labels: list[str] = []

        for field_name, label in cls.SOURCE_DATE_LABELS.items():
            coordinate_value = coordinate_dates.get(field_name)
            text_value = text_date_values[field_name]
            if (
                coordinate_value is not None
                and text_value is not None
                and coordinate_value != text_value
            ):
                raise ValueError(
                    f"TC INV PDF 中 {label} 的坐标识别结果与文本识别结果不一致："
                    f"{coordinate_value.isoformat()}、{text_value.isoformat()}"
                )
            resolved_dates[field_name] = coordinate_value or text_value
            if coordinate_available and coordinate_value is None and text_value is not None:
                text_fallback_labels.append(label)

        warnings: list[str] = []
        if text_fallback_labels:
            warnings.append(
                f"TC INV {' / '.join(text_fallback_labels)} 使用文本兼容模式识别，请核对日期"
            )
        elif not coordinate_available and any(resolved_dates.values()):
            warnings.append("TC INV 日期使用文本兼容模式识别，请核对 Invoice Date / Ex-Factory Date")

        return (
            TcInvSourceDates(
                document_date=resolved_dates["document_date"],
                invoice_date=resolved_dates["invoice_date"],
                fcr_date=resolved_dates["fcr_date"],
                ex_factory_date=resolved_dates["ex_factory_date"],
            ),
            warnings,
        )

    @classmethod
    def _extract_source_dates_from_pages(
        cls,
        pages: list[TcInvTemplateExtractedPage],
    ) -> TcInvSourceDates:
        page_dates = [cls._extract_source_dates_from_text(page.text) for page in pages]
        return TcInvSourceDates(
            document_date=cls._resolve_unique_date_values(
                "Document Date",
                [item.document_date for item in page_dates],
            ),
            invoice_date=cls._resolve_unique_date_values(
                "Invoice Date",
                [item.invoice_date for item in page_dates],
            ),
            fcr_date=cls._resolve_unique_date_values(
                "FCR Date",
                [item.fcr_date for item in page_dates],
            ),
            ex_factory_date=cls._resolve_unique_date_values(
                "Ex-Factory Date",
                [item.ex_factory_date for item in page_dates],
            ),
        )

    @staticmethod
    def _resolve_unique_date_values(label: str, values: list[date | None]) -> date | None:
        unique_values = sorted({value for value in values if value is not None})
        if len(unique_values) > 1:
            formatted_values = "、".join(value.isoformat() for value in unique_values)
            raise ValueError(f"TC INV PDF 中 {label} 存在多个不一致日期：{formatted_values}")
        return unique_values[0] if unique_values else None

    @classmethod
    def _extract_source_dates_from_text(cls, text: str) -> TcInvSourceDates:
        return TcInvSourceDates(
            document_date=cls._extract_text_date_field(
                text,
                label="Document Date",
                header_pattern=r"Document Date\s+Invoice Date",
                date_index=0,
                expected_date_count=2,
            ),
            invoice_date=cls._extract_text_date_field(
                text,
                label="Invoice Date",
                header_pattern=r"Document Date\s+Invoice Date",
                date_index=1,
                expected_date_count=2,
            ),
            fcr_date=cls._extract_text_date_field(
                text,
                label="FCR Date",
                header_pattern=r"FCR Date\s+Ex-Factory Date(?:\s+Ship Mode)?",
                date_index=0,
                expected_date_count=2,
            ),
            ex_factory_date=cls._extract_text_date_field(
                text,
                label="Ex-Factory Date",
                header_pattern=r"FCR Date\s+Ex-Factory Date(?:\s+Ship Mode)?",
                date_index=1,
                expected_date_count=2,
            ),
        )

    @classmethod
    def _extract_text_date_field(
        cls,
        text: str,
        header_pattern: str,
        label: str,
        date_index: int,
        expected_date_count: int,
    ) -> date | None:
        header_value = cls._extract_date_from_header_block(
            text,
            header_pattern,
            date_index=date_index,
            expected_date_count=expected_date_count,
            field_label=label,
        )
        labeled_value = cls._extract_date_after_label(text, label)
        candidates = {value for value in (header_value, labeled_value) if value is not None}
        if len(candidates) > 1:
            formatted_values = "、".join(value.isoformat() for value in sorted(candidates))
            raise ValueError(f"TC INV PDF 中 {label} 存在多个不一致日期：{formatted_values}")
        return next(iter(candidates)) if candidates else None

    @classmethod
    def _extract_source_dates_from_words(
        cls,
        pages: list[TcInvTemplateExtractedPage],
    ) -> dict[str, date]:
        collected_dates: dict[str, list[date]] = {
            field_name: [] for field_name in cls.SOURCE_DATE_LABELS
        }
        for page in pages:
            for field_name, value in cls._extract_page_source_dates(page.words).items():
                collected_dates[field_name].append(value)

        resolved_dates: dict[str, date] = {}
        for field_name, values in collected_dates.items():
            unique_values = sorted(set(values))
            if len(unique_values) > 1:
                label = cls.SOURCE_DATE_LABELS[field_name]
                formatted_values = "、".join(value.isoformat() for value in unique_values)
                raise ValueError(f"TC INV PDF 中 {label} 存在多个不一致日期：{formatted_values}")
            if unique_values:
                resolved_dates[field_name] = unique_values[0]
        return resolved_dates

    @classmethod
    def _extract_page_source_dates(cls, words: list[TcInvTemplateWord]) -> dict[str, date]:
        if not words:
            return {}

        word_heights = sorted(max(0.1, word.bottom - word.top) for word in words)
        median_height = word_heights[len(word_heights) // 2]
        line_tolerance = max(1.5, min(4.0, median_height * 0.45))
        vertical_window = max(12.0, median_height * 4)
        lines = cls._group_words_by_line(words, line_tolerance)
        resolved_dates: dict[str, date] = {}

        for line_index, line in enumerate(lines):
            label_spans = cls._find_label_spans(line)
            if line_index + 1 < len(lines):
                for label, span in cls._find_multiline_label_spans(
                    line,
                    lines[line_index + 1],
                ).items():
                    label_spans.setdefault(label, span)
            # 单标签无法推导可靠列边界，交给严格文本路径处理，禁止退化为整页搜索。
            if len(label_spans) < 2:
                continue

            ordered_spans = sorted(
                label_spans.items(),
                key=lambda item: (item[1][0] + item[1][1]) / 2,
            )
            for field_name, source_label in cls.SOURCE_DATE_LABELS.items():
                if source_label not in label_spans:
                    continue

                span_position = next(
                    index for index, item in enumerate(ordered_spans) if item[0] == source_label
                )
                source_center = cls._span_center(label_spans[source_label])
                left_boundary = float("-inf")
                right_boundary = float("inf")
                if span_position > 0:
                    previous_center = cls._span_center(ordered_spans[span_position - 1][1])
                    left_boundary = (previous_center + source_center) / 2
                elif len(ordered_spans) > 1:
                    next_center = cls._span_center(ordered_spans[1][1])
                    left_boundary = source_center - (next_center - source_center) / 2
                if span_position + 1 < len(ordered_spans):
                    next_center = cls._span_center(ordered_spans[span_position + 1][1])
                    right_boundary = (source_center + next_center) / 2
                elif span_position > 0:
                    previous_center = cls._span_center(ordered_spans[span_position - 1][1])
                    right_boundary = source_center + (source_center - previous_center) / 2

                label_top = label_spans[source_label][2]
                candidate_value = cls._find_date_in_column(
                    lines,
                    start_line_index=line_index,
                    label_top=label_top,
                    source_label=source_label,
                    left_boundary=left_boundary,
                    right_boundary=right_boundary,
                    vertical_window=vertical_window,
                )
                if candidate_value is None:
                    continue
                previous_value = resolved_dates.get(field_name)
                if previous_value is not None and previous_value != candidate_value:
                    raise ValueError(
                        f"TC INV PDF 中 {source_label} 存在多个不一致日期："
                        f"{previous_value.isoformat()}、{candidate_value.isoformat()}"
                    )
                resolved_dates[field_name] = candidate_value

        return resolved_dates

    @classmethod
    def _find_date_in_column(
        cls,
        lines: list[list[TcInvTemplateWord]],
        start_line_index: int,
        label_top: float,
        source_label: str,
        left_boundary: float,
        right_boundary: float,
        vertical_window: float,
    ) -> date | None:
        candidate_dates: set[date] = set()
        for candidate_line in lines[start_line_index:]:
            candidate_top = min(word.top for word in candidate_line)
            if candidate_top < label_top - 1:
                continue
            if candidate_top - label_top > vertical_window:
                break

            for word in candidate_line:
                if not left_boundary <= (word.x0 + word.x1) / 2 < right_boundary:
                    continue
                if not cls._looks_like_iso_date_token(word.text):
                    continue
                parsed_date = cls._parse_iso_date_token(word.text)
                if parsed_date is None:
                    raise ValueError(f"TC INV PDF 中 {source_label} 日期值无效：{word.text}")
                candidate_dates.add(parsed_date)
        if len(candidate_dates) > 1:
            formatted_values = "、".join(value.isoformat() for value in sorted(candidate_dates))
            raise ValueError(f"TC INV PDF 日期列存在多个候选值：{formatted_values}")
        return next(iter(candidate_dates)) if candidate_dates else None

    @classmethod
    def _find_label_spans(
        cls,
        line: list[TcInvTemplateWord],
    ) -> dict[str, tuple[float, float, float, float]]:
        spans: dict[str, tuple[float, float, float, float]] = {}
        for label in cls.DATE_COLUMN_BOUNDARY_LABELS:
            span = cls._find_phrase_span(line, cls._normalize_label_text(label), max_words=4)
            if span is not None:
                spans[label] = span
        return spans

    @classmethod
    def _find_multiline_label_spans(
        cls,
        upper_line: list[TcInvTemplateWord],
        lower_line: list[TcInvTemplateWord],
    ) -> dict[str, tuple[float, float, float, float]]:
        spans: dict[str, tuple[float, float, float, float]] = {}
        for label in cls.DATE_COLUMN_BOUNDARY_LABELS:
            label_parts = label.split()
            if len(label_parts) != 2:
                continue
            upper_span = cls._find_phrase_span(upper_line, cls._normalize_label_text(label_parts[0]))
            lower_spans = cls._find_phrase_spans(lower_line, cls._normalize_label_text(label_parts[1]))
            if upper_span is None or not lower_spans:
                continue

            upper_width = upper_span[1] - upper_span[0]
            lower_span = min(
                lower_spans,
                key=lambda candidate: abs(
                    cls._span_center(upper_span) - cls._span_center(candidate)
                ),
            )
            lower_width = lower_span[1] - lower_span[0]
            center_distance = abs(cls._span_center(upper_span) - cls._span_center(lower_span))
            if center_distance > max(upper_width, lower_width, 20.0):
                continue
            spans[label] = (
                min(upper_span[0], lower_span[0]),
                max(upper_span[1], lower_span[1]),
                min(upper_span[2], lower_span[2]),
                max(upper_span[3], lower_span[3]),
            )
        return spans

    @classmethod
    def _find_phrase_span(
        cls,
        line: list[TcInvTemplateWord],
        phrase_key: str,
        max_words: int = 3,
    ) -> tuple[float, float, float, float] | None:
        spans = cls._find_phrase_spans(line, phrase_key, max_words=max_words)
        return spans[0] if spans else None

    @classmethod
    def _find_phrase_spans(
        cls,
        line: list[TcInvTemplateWord],
        phrase_key: str,
        max_words: int = 3,
    ) -> list[tuple[float, float, float, float]]:
        normalized_words = [
            (word, cls._normalize_label_text(word.text))
            for word in line
            if cls._normalize_label_text(word.text)
        ]
        spans: list[tuple[float, float, float, float]] = []
        for start_index in range(len(normalized_words)):
            combined_key = ""
            for end_index in range(start_index, min(len(normalized_words), start_index + max_words)):
                combined_key += normalized_words[end_index][1]
                if combined_key == phrase_key:
                    matched_words = [
                        item[0] for item in normalized_words[start_index : end_index + 1]
                    ]
                    spans.append(
                        (
                            min(word.x0 for word in matched_words),
                            max(word.x1 for word in matched_words),
                            min(word.top for word in matched_words),
                            max(word.bottom for word in matched_words),
                        )
                    )
                    break
                if not phrase_key.startswith(combined_key):
                    break
        return spans

    @staticmethod
    def _group_words_by_line(
        words: list[TcInvTemplateWord],
        tolerance: float,
    ) -> list[list[TcInvTemplateWord]]:
        lines: list[list[TcInvTemplateWord]] = []
        line_tops: list[float] = []
        for word in sorted(words, key=lambda item: (item.top, item.x0)):
            if not lines or abs(word.top - line_tops[-1]) > tolerance:
                lines.append([word])
                line_tops.append(word.top)
                continue
            lines[-1].append(word)
            line_tops[-1] = sum(item.top for item in lines[-1]) / len(lines[-1])
        for line in lines:
            line.sort(key=lambda item: item.x0)
        return lines

    @staticmethod
    def _normalize_label_text(value: str) -> str:
        return re.sub(r"[^a-z0-9]", "", (value or "").casefold())

    @staticmethod
    def _span_center(span: tuple[float, float, float, float]) -> float:
        return (span[0] + span[1]) / 2

    @staticmethod
    def _parse_iso_date_token(value: str) -> date | None:
        if not JesscaTcInvTemplateModule._looks_like_iso_date_token(value):
            return None
        try:
            return date.fromisoformat(value)
        except ValueError:
            return None

    @staticmethod
    def _looks_like_iso_date_token(value: str) -> bool:
        return re.fullmatch(r"\d{4}-\d{2}-\d{2}", value or "") is not None

    @classmethod
    def _extract_date_from_header_block(
        cls,
        text: str,
        header_pattern: str,
        date_index: int,
        expected_date_count: int | None = None,
        field_label: str = "日期字段",
    ) -> date | None:
        matches = re.finditer(
            rf"(?im)^[^\r\n]*{header_pattern}[^\r\n]*\r?\n(?P<values>[^\r\n]*)",
            text or "",
        )
        candidates: set[date] = set()
        for match in matches:
            date_tokens = re.findall(
                rf"(?<!\d){cls.ISO_DATE_CANDIDATE_PATTERN}",
                match.group("values"),
            )
            if expected_date_count is not None and len(date_tokens) != expected_date_count:
                continue
            if date_index < 0 or date_index >= len(date_tokens):
                continue
            date_token = date_tokens[date_index]
            parsed_date = cls._parse_iso_date_token(date_token)
            if parsed_date is None:
                raise ValueError(f"TC INV PDF 中 {field_label} 日期值无效：{date_token}")
            candidates.add(parsed_date)
        if len(candidates) > 1:
            formatted_values = "、".join(value.isoformat() for value in sorted(candidates))
            raise ValueError(f"TC INV PDF 中 {field_label} 存在多个不一致日期：{formatted_values}")
        return next(iter(candidates)) if candidates else None

    @classmethod
    def _extract_date_after_label(cls, text: str, label: str) -> date | None:
        label_pattern = r"[ \t\r\n]+".join(
            re.escape(part) for part in re.split(r"\s+", label.strip()) if part
        )
        date_candidate_pattern = cls.ISO_DATE_CANDIDATE_PATTERN
        patterns = (
            rf"{label_pattern}[ \t]*:?[ \t]*(?P<value>{date_candidate_pattern})(?![0-9A-Za-z_])",
            rf"(?im)^[ \t]*{label_pattern}[ \t]*:?[ \t]*\r?\n"
            rf"[ \t]*(?P<value>{date_candidate_pattern})(?![0-9A-Za-z_])"
            rf"(?:[ \t]+[^\r\n]*)?[ \t]*$",
        )
        candidates: set[date] = set()
        for pattern in patterns:
            for match in re.finditer(pattern, text or "", flags=re.IGNORECASE):
                date_token = match.group("value")
                parsed_date = cls._parse_iso_date_token(date_token)
                if parsed_date is None:
                    raise ValueError(f"TC INV PDF 中 {label} 日期值无效：{date_token}")
                candidates.add(parsed_date)
        if len(candidates) > 1:
            formatted_values = "、".join(value.isoformat() for value in sorted(candidates))
            raise ValueError(f"TC INV PDF 中 {label} 存在多个不一致日期：{formatted_values}")
        return next(iter(candidates)) if candidates else None

    @classmethod
    def _extract_goods_descriptions(cls, text: str) -> list[str]:
        descriptions: list[str] = []
        pattern = re.compile(
            r"Goods Description\s+(?P<description>.*?)(?=\n(?:PO No\b|Customer Size\s+Sourcing Size|"
            r"HTS\s+Description|Total Quantity\b|Total Carton\b|Total Gross Weight\b|Total Net Weight\b|"
            r"Total PO Net Amount\b|Net Amount\b|Additional charge\b|Documentation charge\b|Total VAT\b|"
            r"Invoice Total\b|For and on behalf\b|Page\s+\d+\s+of\s+\d+\b|Goods Description\b)|\Z)",
            re.IGNORECASE | re.DOTALL,
        )
        for match in pattern.finditer(text or ""):
            description = cls._normalize_spaces(match.group("description"))
            if description:
                descriptions.append(description)
        return descriptions

    @classmethod
    def _extract_detail_rows(cls, text: str) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        pattern = re.compile(
            r"(?m)^(?P<po>\d{8,12})\s+\d+\s+(?P<working>[A-Z0-9]+)\s+"
            r"(?P<article>[A-Z0-9]+)\s+.+?\s+(?P<qty>\d+(?:\.\d+)?)$"
        )
        for match in pattern.finditer(text or ""):
            rows.append(
                {
                    "po_number": match.group("po"),
                    "working_number": match.group("working"),
                    "article_number": match.group("article"),
                    "quantity": cls._parse_number(match.group("qty")) or 0,
                }
            )
        return rows

    @classmethod
    def _extract_money_rows(cls, text: str) -> list[dict[str, float]]:
        rows: list[dict[str, float]] = []
        for line in (text or "").splitlines():
            if not line.strip().upper().startswith("QTY "):
                continue
            numbers = re.findall(r"[-+]?\d[\d,]*(?:\.\d+)?", line)
            # TC INV 的 QTY 行前面可能包含 customer size，末尾三列才是 Total Qty / Price / Amount。
            if len(numbers) < 3:
                continue
            quantity, price, total_amount = numbers[-3:]
            rows.append(
                {
                    "quantity": cls._parse_number(quantity) or 0,
                    "price": cls._parse_number(price) or 0,
                    "total_amount": cls._parse_number(total_amount) or 0,
                }
            )
        return rows

    @classmethod
    def _extract_shas_summary(cls, text: str) -> tuple[float | None, float | None]:
        normalized = cls._normalize_spaces(text)
        pattern = re.compile(
            r"SHAS\s+price\s+(?P<rate>\d+(?:\.\d+)?)\s+CNY\s+per\s+"
            r"(?P<quantity>\d+(?:\.\d+)?)\s+(?P<charge>\d+(?:\.\d+)?)",
            re.IGNORECASE,
        )
        rates: list[float] = []
        charges: list[float] = []
        for match in pattern.finditer(normalized):
            rate = cls._parse_number(match.group("rate"))
            charge = cls._parse_number(match.group("charge"))
            if rate is not None:
                rates.append(rate)
            if charge is not None:
                charges.append(charge)
        if not rates and not charges:
            return None, None
        return rates[0] if rates else None, round(sum(charges), 2)

    @classmethod
    def _extract_labeled_number(cls, text: str, label: str) -> float | None:
        matches = list(
            re.finditer(
                rf"{re.escape(label)}\s+([-+]?\d[\d,]*(?:\.\d+)?)",
                text or "",
                flags=re.IGNORECASE,
            )
        )
        if not matches:
            return None
        return cls._parse_number(matches[-1].group(1))

    @staticmethod
    def _parse_number(value: Any) -> float | None:
        if value in (None, ""):
            return None
        try:
            return float(str(value).replace(",", "").strip())
        except (TypeError, ValueError):
            return None

    @classmethod
    def _as_output_number(cls, value: Any) -> float | int:
        number = cls._parse_number(value)
        if number is None:
            return 0
        return int(number) if float(number).is_integer() else number

    @classmethod
    def _sum_numbers(cls, values: Any) -> float | int:
        total = sum(cls._parse_number(value) or 0 for value in values)
        return cls._as_output_number(total)

    @staticmethod
    def _normalize_spaces(value: Any) -> str:
        return re.sub(r"\s+", " ", str(value or "")).strip()

    @classmethod
    def _template_goods_name(cls, value: str) -> str:
        return cls._normalize_spaces(value.split(",", 1)[0])

    @classmethod
    def _format_number_text(cls, value: Any) -> str:
        number = cls._parse_number(value)
        if number is None:
            return "0"
        return str(int(number)) if number.is_integer() else f"{number:g}"

    @classmethod
    def _format_decimal_text(cls, value: Any) -> str:
        number = cls._parse_number(value)
        if number is None:
            return "0"
        text = f"{number:.6f}".rstrip("0").rstrip(".")
        return text or "0"

    @staticmethod
    def _carton_label(value: Any) -> str:
        try:
            return "Carton" if float(value) == 1 else "Cartons"
        except (TypeError, ValueError):
            return "Cartons"

    @classmethod
    def _build_output_path(
        cls,
        document: TcInvTemplateDocument,
        output_dir: str | Path,
        request_id: str = "",
    ) -> Path:
        invoice_number = re.sub(r"[^A-Za-z0-9_-]+", "_", document.invoice_number or "tc_inv").strip("_")
        return Path(output_dir) / build_generated_output_filename(
            f"TMS_INV_{invoice_number}",
            request_id,
        )

    @classmethod
    def _amount_to_rmb_words(cls, amount: Any) -> str:
        number = Decimal(str(amount or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        whole = int(number)
        cents = int((number - Decimal(whole)) * 100)
        return (
            f"SAY TOTAL RMB {cls._integer_to_words(whole)}  "
            f"AND CENTS {cls._integer_to_words(cents)} ONLY"
        )

    @classmethod
    def _integer_to_words(cls, value: int) -> str:
        if value == 0:
            return "ZERO"

        units = ["", "ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT", "NINE"]
        teens = {
            10: "TEN",
            11: "ELEVEN",
            12: "TWELVE",
            13: "THIRTEEN",
            14: "FOURTEEN",
            15: "FIFTEEN",
            16: "SIXTEEN",
            17: "SEVENTEEN",
            18: "EIGHTEEN",
            19: "NINETEEN",
        }
        tens = ["", "", "TWENTY", "THIRTY", "FORTY", "FIFTY", "SIXTY", "SEVENTY", "EIGHTY", "NINETY"]

        def under_thousand(number: int) -> str:
            words: list[str] = []
            if number >= 100:
                words.extend([units[number // 100], "HUNDRED"])
                number %= 100
            if 10 <= number <= 19:
                words.append(teens[number])
            else:
                if number >= 20:
                    words.append(tens[number // 10])
                    number %= 10
                if number > 0:
                    words.append(units[number])
            return " ".join(words)

        parts: list[str] = []
        for scale, scale_name in ((1_000_000, "MILLION"), (1_000, "THOUSAND"), (1, "")):
            chunk = value // scale
            if chunk:
                parts.append(under_thousand(chunk))
                if scale_name:
                    parts.append(scale_name)
                value %= scale
        return " ".join(parts)
