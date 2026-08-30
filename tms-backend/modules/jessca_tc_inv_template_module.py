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


class JesscaTcInvTemplateModule:
    """Fill the fixed Jessca TMS commercial invoice template from a TC INV PDF."""

    DETAIL_START_ROW = 26
    TEMPLATE_FILENAME = "jessca_tms_invoice_template.xlsx"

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
            for page in pdf.pages:
                pages.append(
                    TcInvTemplateExtractedPage(
                        text=page.extract_text(x_tolerance=1, y_tolerance=3) or "",
                        tables=page.extract_tables() or [],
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
        invoice_date = self._extract_date_from_header_block(
            full_text,
            r"Document Date\s+Invoice Date",
            date_index=1,
        ) or self._extract_date_after_label(full_text, "Invoice Date")
        delivery_date = self._extract_date_from_header_block(
            full_text,
            r"FCR Date\s+Ex-Factory Date(?:\s+Ship Mode)?",
            date_index=1,
        ) or self._extract_date_after_label(full_text, "Ex-Factory Date") or invoice_date
        descriptions = self._extract_goods_descriptions(full_text)
        detail_rows = self._extract_detail_rows(full_text)
        money_rows = self._extract_money_rows(full_text)
        shas_rate, shas_charge = self._extract_shas_summary(full_text)
        warnings: list[str] = []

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
        )

    def fill_template(
        self,
        document: TcInvTemplateDocument,
        output_dir: str | Path,
        request_id: str = "",
    ) -> dict[str, Any]:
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
        if document.invoice_date:
            sheet["C17"] = document.invoice_date
        if document.delivery_date:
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
    def _extract_date_from_header_block(
        cls,
        text: str,
        header_pattern: str,
        date_index: int,
    ) -> date | None:
        match = re.search(
            rf"(?im)^[^\r\n]*{header_pattern}[^\r\n]*\r?\n(?P<values>[^\r\n]*)",
            text or "",
        )
        if not match:
            return None
        dates = re.findall(r"\b\d{4}-\d{2}-\d{2}\b", match.group("values"))
        if date_index < 0 or date_index >= len(dates):
            return None
        try:
            return date.fromisoformat(dates[date_index])
        except ValueError:
            return None

    @classmethod
    def _extract_date_after_label(cls, text: str, label: str) -> date | None:
        match = re.search(
            rf"{re.escape(label)}[ \t]*:?[ \t]*(?P<value>\d{{4}}-\d{{2}}-\d{{2}})(?![0-9A-Za-z_])",
            text or "",
            flags=re.IGNORECASE,
        )
        if not match:
            return None
        try:
            return date.fromisoformat(match.group("value"))
        except ValueError:
            return None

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
