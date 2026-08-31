# -*- coding: utf-8 -*-
"""VENT / YUEN TAI+XO Shipping PDF 结果核对。"""

from __future__ import annotations

import re
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Iterable, Sequence

import openpyxl
import pdfplumber
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.utils.datetime import from_excel

from utils.excel_header_detection import (
    HeaderDetectionError,
    locate_openpyxl_header,
    normalize_alnum_header,
)
from utils.excel_legacy_conversion import ensure_openpyxl_workbook_path
from utils.file_utils import build_generated_output_filename, write_generated_output_atomically


EXCEL_HEADER_REQUIREMENTS: tuple[tuple[str, ...], ...] = (
    ("inv number", "Invoice Number", "Invoice No", "Invoice No.", "Inv No"),
    ("QTY", "Quantity", "Order Qty", "Order Q'ty", "Order Quantity"),
    ("cartons", "carton", "箱数", "No. of Cartons", "Number of Cartons"),
    ("PODD DATE", "PODD Date", "PODD", "PODDDate"),
)
INVOICE_HEADER_KEY = normalize_alnum_header(EXCEL_HEADER_REQUIREMENTS[0][0])
QUANTITY_HEADER_KEY = normalize_alnum_header(EXCEL_HEADER_REQUIREMENTS[1][0])
CARTONS_HEADER_KEY = normalize_alnum_header(EXCEL_HEADER_REQUIREMENTS[2][0])
PODD_DATE_HEADER_KEY = normalize_alnum_header(EXCEL_HEADER_REQUIREMENTS[3][0])

INVOICE_TOKEN_PATTERN = re.compile(r"\b[A-Z0-9]{2,}(?:-[A-Z0-9]{2,}){3,}\b", re.IGNORECASE)
SHIPMENT_TOKEN_PATTERN = re.compile(r"^(?:-|[A-Z0-9]{6,24})$", re.IGNORECASE)
DECIMAL_PATTERN = r"([+-]?[0-9][0-9,]*(?:\.[0-9]+)?)"
PACKING_LIST_PDF_STRUCTURE_HINT = (
    "请上传 Infor Nexus 导出的 Packing List，文件应包含 Shipment Number、Invoice Number、"
    "Total Quantity、Total Cartons 和 Ex-Factory Date。"
)
NON_PACKING_LIST_PDF_MESSAGE = f"不是可识别的 Packing List PDF。{PACKING_LIST_PDF_STRUCTURE_HINT}"
RESULT_MODULE_LABELS: dict[str, str] = {
    "shipping-automation": "VENT",
    "xinlongtai-shipping-automation": "YUEN TAI+XO",
}

PASS_MARK = "✓"
FAIL_MARK = "X"
RESULT_PASS_FILL = PatternFill("solid", fgColor="92D050")
RESULT_FAIL_FILL = PatternFill("solid", fgColor="FF0000")
RESULT_STATUS_FONT = Font(color="000000", bold=True, size=13)
RESULT_HEADER_FONT = Font(color="000000", bold=True, size=11)
THIN_BORDER = Border(
    left=Side(style="thin", color="D9E2F3"),
    right=Side(style="thin", color="D9E2F3"),
    top=Side(style="thin", color="D9E2F3"),
    bottom=Side(style="thin", color="D9E2F3"),
)


class ShippingPdfReconciliationError(ValueError):
    """输入文件无法按 Shipping 核对规则处理。"""


@dataclass
class ExcelInvoiceBatch:
    invoice_number: str
    normalized_invoice_number: str
    first_row: int
    last_row: int
    quantity: Decimal = Decimal("0")
    cartons: Decimal = Decimal("0")
    podd_dates: set[str] = field(default_factory=set)
    issues: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class PdfInvoiceRecord:
    file_name: str
    invoice_number: str
    normalized_invoice_number: str
    total_quantity: Decimal | None
    total_cartons: Decimal | None
    shipment_number: str
    ex_factory_date: str
    issues: tuple[str, ...] = ()
    is_packing_list: bool | None = None


@dataclass(frozen=True)
class ReconciliationRow:
    invoice_number: str
    pdf_file: str
    excel_quantity: Decimal | None
    pdf_quantity: Decimal | None
    quantity_matches: bool
    excel_cartons: Decimal | None
    pdf_cartons: Decimal | None
    cartons_match: bool
    shipment_number: str
    shipment_present: bool
    excel_podd_date: str
    pdf_ex_factory_date: str
    date_matches: bool
    overall_passed: bool
    errors: tuple[str, ...]

    def as_dict(self) -> dict[str, object]:
        return {
            "invoice_number": self.invoice_number,
            "pdf_file": self.pdf_file,
            "excel_quantity": _decimal_to_text(self.excel_quantity),
            "pdf_total_quantity": _decimal_to_text(self.pdf_quantity),
            "quantity_matches": self.quantity_matches,
            "excel_cartons": _decimal_to_text(self.excel_cartons),
            "pdf_total_cartons": _decimal_to_text(self.pdf_cartons),
            "cartons_match": self.cartons_match,
            "shipment_number": self.shipment_number,
            "shipment_present": self.shipment_present,
            "excel_podd_date": self.excel_podd_date,
            "pdf_ex_factory_date": self.pdf_ex_factory_date,
            "date_matches": self.date_matches,
            "overall_passed": self.overall_passed,
            "errors": list(self.errors),
        }


@dataclass(frozen=True)
class ReconciliationResult:
    output_path: Path
    output_filename: str
    rows: tuple[ReconciliationRow, ...]
    excel_invoice_count: int
    pdf_file_count: int
    matched_count: int
    passed_count: int
    failed_count: int
    shipment_missing_count: int
    missing_pdf_count: int
    unmatched_pdf_count: int

    def summary_dict(self) -> dict[str, int]:
        return {
            "excel_invoice_count": self.excel_invoice_count,
            "pdf_file_count": self.pdf_file_count,
            "matched_count": self.matched_count,
            "passed_count": self.passed_count,
            "failed_count": self.failed_count,
            "shipment_missing_count": self.shipment_missing_count,
            "missing_pdf_count": self.missing_pdf_count,
            "unmatched_pdf_count": self.unmatched_pdf_count,
        }


class ShippingPdfReconciliationModule:
    """按 Invoice Number 连接 Excel 批次与下载后的 Packing List PDF。"""

    def process(
        self,
        *,
        excel_path: str | Path,
        pdf_paths: Sequence[str | Path],
        output_dir: str | Path,
        source_module_id: str,
        merge_with_source: bool = False,
        request_id: str = "",
    ) -> ReconciliationResult:
        source_path = Path(excel_path)
        destination = Path(output_dir)
        destination.mkdir(parents=True, exist_ok=True)

        batches = self.read_excel_batches(source_path)
        pdf_records = tuple(self.read_pdf_record(Path(path)) for path in pdf_paths)
        if pdf_records and all(record.is_packing_list is False for record in pdf_records):
            raise ShippingPdfReconciliationError(
                f"上传的 PDF {NON_PACKING_LIST_PDF_MESSAGE}"
            )
        rows = self.reconcile(batches, pdf_records)

        module_label = RESULT_MODULE_LABELS.get(source_module_id, "SHIPPING")
        result_label = "最终结果" if merge_with_source else "核对结果"
        filename_prefix = (
            f"{module_label}_{'final_result' if merge_with_source else 'reconciliation_result'}"
        )
        output_filename = build_generated_output_filename(filename_prefix, request_id)
        output_path = destination / output_filename
        summary = self._build_summary(batches, pdf_records, rows)
        write_generated_output_atomically(
            str(output_path),
            lambda temporary_path: self.write_result_workbook(
                output_path=Path(temporary_path),
                source_workbook_path=source_path if merge_with_source else None,
                rows=rows,
            ),
        )
        return ReconciliationResult(
            output_path=output_path,
            output_filename=output_filename,
            rows=rows,
            **summary,
        )

    def read_excel_batches(self, excel_path: Path) -> tuple[ExcelInvoiceBatch, ...]:
        prepared_path = ensure_openpyxl_workbook_path(
            excel_path,
            excel_path.parent,
            role_label="Shipping 核对 Excel",
        )
        try:
            workbook = openpyxl.load_workbook(
                prepared_path,
                data_only=True,
                read_only=True,
                keep_links=False,
            )
        except Exception as exc:
            raise ShippingPdfReconciliationError(
                "无法读取 Shipping 核对 Excel，请确认文件未加密且可正常打开。"
            ) from exc

        try:
            try:
                header = locate_openpyxl_header(
                    workbook,
                    EXCEL_HEADER_REQUIREMENTS,
                    file_label=excel_path.name,
                    role_label="Shipping 核对 Excel",
                    max_scan_rows=30,
                    normalizer=normalize_alnum_header,
                )
            except HeaderDetectionError as exc:
                raise ShippingPdfReconciliationError(str(exc)) from exc

            worksheet = workbook[header.sheet_name]
            batches: OrderedDict[str, ExcelInvoiceBatch] = OrderedDict()
            current_batch: ExcelInvoiceBatch | None = None

            invoice_column = header.columns[INVOICE_HEADER_KEY]
            quantity_column = header.columns[QUANTITY_HEADER_KEY]
            cartons_column = header.columns[CARTONS_HEADER_KEY]
            date_column = header.columns[PODD_DATE_HEADER_KEY]

            for row_index, values in enumerate(
                worksheet.iter_rows(min_row=header.header_row + 1, values_only=True),
                start=header.header_row + 1,
            ):
                invoice_value = _row_value(values, invoice_column)
                quantity_value = _row_value(values, quantity_column)
                cartons_value = _row_value(values, cartons_column)
                podd_value = _row_value(values, date_column)
                if all(_is_blank(value) for value in (invoice_value, quantity_value, cartons_value, podd_value)):
                    continue

                invoice_number = _clean_invoice_number(invoice_value)
                if invoice_number:
                    normalized_invoice = _normalize_invoice_number(invoice_number)
                    current_batch = batches.get(normalized_invoice)
                    if current_batch is None:
                        current_batch = ExcelInvoiceBatch(
                            invoice_number=invoice_number,
                            normalized_invoice_number=normalized_invoice,
                            first_row=row_index,
                            last_row=row_index,
                        )
                        batches[normalized_invoice] = current_batch
                elif current_batch is None:
                    continue

                if current_batch is None:
                    continue
                current_batch.last_row = row_index
                self._add_excel_numeric_value(
                    current_batch,
                    quantity_value,
                    row_index=row_index,
                    field_label="QTY",
                    target_field="quantity",
                )
                self._add_excel_numeric_value(
                    current_batch,
                    cartons_value,
                    row_index=row_index,
                    field_label="cartons",
                    target_field="cartons",
                )
                if not _is_blank(podd_value):
                    normalized_date = _normalize_date(podd_value)
                    if normalized_date:
                        current_batch.podd_dates.add(normalized_date)
                    else:
                        current_batch.issues.append(
                            f"Excel 第 {row_index} 行 PODD DATE 无法识别：{podd_value}"
                        )

            if not batches:
                raise ShippingPdfReconciliationError(
                    "Excel 中没有识别到有效的 inv number 批次。"
                )
            return tuple(batches.values())
        finally:
            workbook.close()
            if prepared_path != excel_path:
                prepared_path.unlink(missing_ok=True)

    def _add_excel_numeric_value(
        self,
        batch: ExcelInvoiceBatch,
        raw_value: object,
        *,
        row_index: int,
        field_label: str,
        target_field: str,
    ) -> None:
        # Excel SUM 对空白单元格按 0 处理；这里保持同样语义，避免正常的分组空白被误报。
        if _is_blank(raw_value):
            return
        value = _to_decimal(raw_value)
        if value is None:
            batch.issues.append(f"Excel 第 {row_index} 行 {field_label} 不是数字。")
            return
        setattr(batch, target_field, getattr(batch, target_field) + value)

    def read_pdf_record(self, pdf_path: Path) -> PdfInvoiceRecord:
        try:
            with pdfplumber.open(pdf_path) as document:
                text = "\n".join((page.extract_text() or "") for page in document.pages)
        except Exception as exc:
            # 单份 PDF 损坏时仍输出整批核对结果，便于用户按 Invoice 异常清单补文件重试。
            return PdfInvoiceRecord(
                file_name=pdf_path.name,
                invoice_number="",
                normalized_invoice_number="",
                total_quantity=None,
                total_cartons=None,
                shipment_number="-",
                ex_factory_date="",
                issues=(f"PDF“{pdf_path.name}”无法读取，请确认文件未损坏。",),
                is_packing_list=None,
            )
        return parse_shipping_pdf_text(text, file_name=pdf_path.name)

    def reconcile(
        self,
        batches: Sequence[ExcelInvoiceBatch],
        pdf_records: Sequence[PdfInvoiceRecord],
    ) -> tuple[ReconciliationRow, ...]:
        pdf_by_invoice: dict[str, list[PdfInvoiceRecord]] = {}
        for record in pdf_records:
            if not record.normalized_invoice_number:
                continue
            pdf_by_invoice.setdefault(record.normalized_invoice_number, []).append(record)

        rows: list[ReconciliationRow] = []
        matched_pdf_keys: set[tuple[str, str]] = set()
        for batch in batches:
            candidates = pdf_by_invoice.get(batch.normalized_invoice_number, [])
            if not candidates:
                rows.append(self._missing_pdf_row(batch))
                continue

            record = candidates[0]
            matched_pdf_keys.add((record.normalized_invoice_number, record.file_name))
            duplicate_issue = (
                f"同一个 Invoice Number 匹配到 {len(candidates)} 份 PDF："
                + "、".join(item.file_name for item in candidates)
                if len({_pdf_business_signature(item) for item in candidates}) > 1
                else ""
            )
            rows.append(self._matched_row(batch, record, duplicate_issue))
            for duplicate in candidates[1:]:
                matched_pdf_keys.add((duplicate.normalized_invoice_number, duplicate.file_name))

        for record in pdf_records:
            key = (record.normalized_invoice_number, record.file_name)
            if key in matched_pdf_keys:
                continue
            rows.append(self._unmatched_pdf_row(record))
        return tuple(rows)

    def _matched_row(
        self,
        batch: ExcelInvoiceBatch,
        record: PdfInvoiceRecord,
        duplicate_issue: str,
    ) -> ReconciliationRow:
        errors = list(batch.issues) + list(record.issues)
        if duplicate_issue:
            errors.append(duplicate_issue)

        quantity_matches = record.total_quantity is not None and batch.quantity == record.total_quantity
        cartons_match = record.total_cartons is not None and batch.cartons == record.total_cartons
        shipment_present = bool(record.shipment_number and record.shipment_number != "-")
        excel_date = next(iter(batch.podd_dates), "") if len(batch.podd_dates) == 1 else ""
        if len(batch.podd_dates) > 1:
            errors.append(
                "Excel 同一 inv number 存在多个 PODD DATE：" + "、".join(sorted(batch.podd_dates))
            )
        date_matches = bool(excel_date and record.ex_factory_date and excel_date == record.ex_factory_date)

        if not quantity_matches:
            errors.append(
                f"QTY 不一致：Excel 合计 {_decimal_to_text(batch.quantity)}，"
                f"PDF Total Quantity {_decimal_to_text(record.total_quantity)}。"
            )
        if not cartons_match:
            errors.append(
                f"cartons 不一致：Excel 合计 {_decimal_to_text(batch.cartons)}，"
                f"PDF Total Cartons {_decimal_to_text(record.total_cartons)}。"
            )
        if not shipment_present:
            errors.append(
                f"Invoice Number {batch.invoice_number} 的 Shipment Number 为空或显示“-”。"
            )
        if not date_matches:
            errors.append(
                f"日期不一致：Excel PODD DATE {excel_date or '-'}，"
                f"PDF Ex-Factory Date {record.ex_factory_date or '-'}。"
            )

        errors = _deduplicate_messages(errors)
        overall_passed = (
            quantity_matches
            and cartons_match
            and shipment_present
            and date_matches
            and not errors
        )
        return ReconciliationRow(
            invoice_number=batch.invoice_number,
            pdf_file=record.file_name,
            excel_quantity=batch.quantity,
            pdf_quantity=record.total_quantity,
            quantity_matches=quantity_matches,
            excel_cartons=batch.cartons,
            pdf_cartons=record.total_cartons,
            cartons_match=cartons_match,
            shipment_number=record.shipment_number or "-",
            shipment_present=shipment_present,
            excel_podd_date=excel_date,
            pdf_ex_factory_date=record.ex_factory_date,
            date_matches=date_matches,
            overall_passed=overall_passed,
            errors=tuple(errors),
        )

    def _missing_pdf_row(self, batch: ExcelInvoiceBatch) -> ReconciliationRow:
        errors = list(batch.issues)
        errors.append(f"Invoice Number {batch.invoice_number} 未找到对应 PDF。")
        excel_date = next(iter(batch.podd_dates), "") if len(batch.podd_dates) == 1 else ""
        if len(batch.podd_dates) > 1:
            errors.append(
                "Excel 同一 inv number 存在多个 PODD DATE：" + "、".join(sorted(batch.podd_dates))
            )
        return ReconciliationRow(
            invoice_number=batch.invoice_number,
            pdf_file="",
            excel_quantity=batch.quantity,
            pdf_quantity=None,
            quantity_matches=False,
            excel_cartons=batch.cartons,
            pdf_cartons=None,
            cartons_match=False,
            shipment_number="-",
            shipment_present=False,
            excel_podd_date=excel_date,
            pdf_ex_factory_date="",
            date_matches=False,
            overall_passed=False,
            errors=tuple(_deduplicate_messages(errors)),
        )

    def _unmatched_pdf_row(self, record: PdfInvoiceRecord) -> ReconciliationRow:
        invoice_label = record.invoice_number or "未识别"
        errors = list(record.issues)
        errors.append(
            f"PDF“{record.file_name}”中的 Invoice Number {invoice_label} 未在 Excel 中找到。"
        )
        shipment_present = bool(record.shipment_number and record.shipment_number != "-")
        if not shipment_present:
            errors.append(
                f"Invoice Number {invoice_label} 的 Shipment Number 为空或显示“-”。"
            )
        return ReconciliationRow(
            invoice_number=record.invoice_number,
            pdf_file=record.file_name,
            excel_quantity=None,
            pdf_quantity=record.total_quantity,
            quantity_matches=False,
            excel_cartons=None,
            pdf_cartons=record.total_cartons,
            cartons_match=False,
            shipment_number=record.shipment_number or "-",
            shipment_present=shipment_present,
            excel_podd_date="",
            pdf_ex_factory_date=record.ex_factory_date,
            date_matches=False,
            overall_passed=False,
            errors=tuple(_deduplicate_messages(errors)),
        )

    def _build_summary(
        self,
        batches: Sequence[ExcelInvoiceBatch],
        pdf_records: Sequence[PdfInvoiceRecord],
        rows: Sequence[ReconciliationRow],
    ) -> dict[str, int]:
        matched_count = sum(bool(row.pdf_file and row.excel_quantity is not None) for row in rows)
        passed_count = sum(row.overall_passed for row in rows)
        return {
            "excel_invoice_count": len(batches),
            "pdf_file_count": len(pdf_records),
            "matched_count": matched_count,
            "passed_count": passed_count,
            "failed_count": len(rows) - passed_count,
            "shipment_missing_count": sum(not row.shipment_present for row in rows if row.pdf_file),
            "missing_pdf_count": sum(not row.pdf_file for row in rows),
            "unmatched_pdf_count": sum(bool(row.pdf_file and row.excel_quantity is None) for row in rows),
        }

    def write_result_workbook(
        self,
        *,
        output_path: Path,
        source_workbook_path: Path | None,
        rows: Sequence[ReconciliationRow],
    ) -> None:
        prepared_path: Path | None = None
        if source_workbook_path is not None:
            prepared_path = ensure_openpyxl_workbook_path(
                source_workbook_path,
                output_path.parent,
                role_label="Shipping 最终结果 Excel",
            )
            workbook = openpyxl.load_workbook(prepared_path, keep_links=False)
        else:
            workbook = openpyxl.Workbook()
        try:
            if "PDF结果校对" in workbook.sheetnames:
                workbook.remove(workbook["PDF结果校对"])
            if source_workbook_path is None and len(workbook.sheetnames) == 1:
                result_sheet = workbook.active
                result_sheet.title = "PDF结果校对"
            else:
                result_sheet = workbook.create_sheet("PDF结果校对")
            result_sheet.append([
                "发票号",
                "数量核对",
                "箱数核对",
                "Shipment Number",
                "日期核对",
                "总体结果",
            ])
            for row in rows:
                result_sheet.append([
                    row.invoice_number or f"未识别：{row.pdf_file or '-'}",
                    _check_mark(row.quantity_matches),
                    _check_mark(row.cartons_match),
                    _check_mark(row.shipment_present),
                    _check_mark(row.date_matches),
                    _check_mark(row.overall_passed),
                ])
                if row.errors and not row.overall_passed:
                    result_sheet.cell(row=result_sheet.max_row, column=6).comment = Comment(
                        "\n".join(row.errors),
                        "TOS",
                    )
            self._style_result_sheet(result_sheet, len(rows))
            workbook.save(output_path)
        finally:
            workbook.close()
            if prepared_path is not None and prepared_path != source_workbook_path:
                prepared_path.unlink(missing_ok=True)

    def _style_result_sheet(self, worksheet: openpyxl.worksheet.worksheet.Worksheet, row_count: int) -> None:
        worksheet.freeze_panes = "A2"
        worksheet.auto_filter.ref = f"A1:F{max(row_count + 1, 1)}"
        worksheet.sheet_view.zoomScale = 100
        widths = [23, 15, 15, 24, 15, 15]
        for column_index, width in enumerate(widths, 1):
            worksheet.column_dimensions[get_column_letter(column_index)].width = width
        for cell in worksheet[1]:
            cell.font = RESULT_HEADER_FONT
            cell.alignment = Alignment(horizontal="left", vertical="center")
            cell.border = THIN_BORDER
        for row_index in range(2, row_count + 2):
            invoice_cell = worksheet.cell(row=row_index, column=1)
            invoice_cell.alignment = Alignment(horizontal="left", vertical="center")
            invoice_cell.border = THIN_BORDER
            for column_index in range(2, 7):
                cell = worksheet.cell(row=row_index, column=column_index)
                passed = cell.value == PASS_MARK
                cell.fill = RESULT_PASS_FILL if passed else RESULT_FAIL_FILL
                cell.font = RESULT_STATUS_FONT
                cell.alignment = Alignment(horizontal="center", vertical="center")
                cell.border = THIN_BORDER
            worksheet.row_dimensions[row_index].height = 24
        worksheet.row_dimensions[1].height = 26


def parse_shipping_pdf_text(text: str, *, file_name: str = "") -> PdfInvoiceRecord:
    normalized_text = _normalize_pdf_text(text)
    issues: list[str] = []

    if normalized_text.strip() and not _looks_like_packing_list_pdf(normalized_text):
        return PdfInvoiceRecord(
            file_name=file_name,
            invoice_number="",
            normalized_invoice_number="",
            total_quantity=None,
            total_cartons=None,
            shipment_number="-",
            ex_factory_date="",
            issues=(f"PDF“{file_name or '未命名文件'}”{NON_PACKING_LIST_PDF_MESSAGE}",),
            is_packing_list=False,
        )

    invoice_number, shipment_number = _extract_invoice_and_shipment(normalized_text)
    total_quantity = _extract_labeled_decimal(normalized_text, "Total Quantity")
    total_cartons = _extract_labeled_decimal(normalized_text, "Total Cartons")
    ex_factory_date = _extract_ex_factory_date(normalized_text)

    if not normalized_text.strip():
        issues.append("PDF 没有可读取文字，可能是扫描件或文件内容为空。")
    if not invoice_number:
        issues.append("PDF 未识别到 Invoice Number。")
    if total_quantity is None:
        issues.append("PDF 未识别到 Total Quantity。")
    if total_cartons is None:
        issues.append("PDF 未识别到 Total Cartons。")
    if not ex_factory_date:
        issues.append("PDF 未识别到 Ex-Factory Date。")

    return PdfInvoiceRecord(
        file_name=file_name,
        invoice_number=invoice_number,
        normalized_invoice_number=_normalize_invoice_number(invoice_number),
        total_quantity=total_quantity,
        total_cartons=total_cartons,
        shipment_number=shipment_number or "-",
        ex_factory_date=ex_factory_date,
        issues=tuple(issues),
        is_packing_list=True if normalized_text.strip() else None,
    )


def _pdf_business_signature(record: PdfInvoiceRecord) -> tuple[object, ...]:
    """Treat byte-different downloads with identical reconciliation values as one PDF."""
    return (
        record.normalized_invoice_number,
        record.total_quantity,
        record.total_cartons,
        record.shipment_number,
        record.ex_factory_date,
        record.issues,
        record.is_packing_list,
    )


def _looks_like_packing_list_pdf(text: str) -> bool:
    normalized = text.casefold()
    if "packing list" in normalized:
        return True
    return all(
        label in normalized
        for label in (
            "shipment number",
            "invoice number",
            "total quantity",
            "total cartons",
        )
    )


def _extract_invoice_and_shipment(text: str) -> tuple[str, str]:
    lines = [" ".join(line.split()) for line in text.splitlines() if line.strip()]
    for index, line in enumerate(lines):
        if "shipment number" not in line.lower() or "invoice number" not in line.lower():
            continue
        candidate_lines = lines[index + 1:index + 8]
        for relative_index, candidate_line in enumerate(candidate_lines):
            invoice_match = INVOICE_TOKEN_PATTERN.search(candidate_line)
            if not invoice_match:
                continue
            invoice_number = invoice_match.group(0).strip()
            prefix_tokens = candidate_line[:invoice_match.start()].strip().split()
            shipment_number = _find_shipment_token(reversed(prefix_tokens))
            if not shipment_number and relative_index > 0:
                previous_tokens = candidate_lines[relative_index - 1].strip().split()
                shipment_number = _find_shipment_token(reversed(previous_tokens))
            return invoice_number, shipment_number or "-"

    invoice_number = ""
    for match in re.finditer(r"Invoice\s+Number\s*:?", text, re.IGNORECASE):
        nearby = text[match.end():match.end() + 320]
        invoice_match = INVOICE_TOKEN_PATTERN.search(nearby)
        if invoice_match:
            invoice_number = invoice_match.group(0).strip()
            break
    if not invoice_number:
        match = INVOICE_TOKEN_PATTERN.search(text)
        invoice_number = match.group(0).strip() if match else ""

    shipment_number = ""
    shipment_match = re.search(r"Shipment\s+Number\s*:?", text, re.IGNORECASE)
    if shipment_match:
        nearby = text[shipment_match.end():shipment_match.end() + 320]
        for token in re.split(r"\s+", nearby):
            stripped = token.strip(".,:;()[]")
            if stripped == invoice_number:
                continue
            if SHIPMENT_TOKEN_PATTERN.fullmatch(stripped) and not stripped.lower().startswith("phone"):
                shipment_number = stripped
                break
    return invoice_number, shipment_number or "-"


def _find_shipment_token(tokens: Iterable[str]) -> str:
    for token in tokens:
        stripped = token.strip(".,:;()[]")
        if SHIPMENT_TOKEN_PATTERN.fullmatch(stripped):
            return stripped
    return ""


def _extract_labeled_decimal(text: str, label: str) -> Decimal | None:
    pattern = re.compile(rf"{re.escape(label)}\s*:?\s*{DECIMAL_PATTERN}", re.IGNORECASE)
    match = pattern.search(text)
    return _to_decimal(match.group(1)) if match else None


def _extract_ex_factory_date(text: str) -> str:
    label_match = re.search(r"Ex\s*-?\s*Factory\s+Date\s*:?", text, re.IGNORECASE)
    if not label_match:
        return ""
    nearby = text[label_match.end():label_match.end() + 360]
    for raw_value in _date_candidates(nearby):
        normalized = _normalize_date(raw_value)
        if normalized:
            return normalized
    return ""


def _date_candidates(text: str) -> list[str]:
    patterns = (
        r"\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b",
        r"\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b",
        r"\b\d{1,2}\s+[A-Za-z]{3,9},?\s+\d{4}\b",
        r"\b[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}\b",
    )
    candidates: list[str] = []
    for pattern in patterns:
        candidates.extend(match.group(0) for match in re.finditer(pattern, text))
    return candidates


def _normalize_pdf_text(text: str) -> str:
    return str(text or "").replace("\u00a0", " ").replace("\r\n", "\n").replace("\r", "\n")


def _normalize_invoice_number(value: object) -> str:
    text = _clean_invoice_number(value).upper()
    return re.sub(r"\s+", "", text).replace("–", "-").replace("—", "-")


def _clean_invoice_number(value: object) -> str:
    if _is_blank(value):
        return ""
    return " ".join(str(value).replace("\u00a0", " ").split()).strip()


def _normalize_date(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, (int, float)) and 1 <= float(value) <= 100000:
        try:
            converted = from_excel(float(value))
            if isinstance(converted, datetime):
                return converted.date().isoformat()
            if isinstance(converted, date):
                return converted.isoformat()
        except (OverflowError, TypeError, ValueError):
            return ""

    text = " ".join(str(value).strip().replace(".", "-").split())
    if not text:
        return ""
    formats = (
        "%Y-%m-%d",
        "%Y/%m/%d",
        "%d-%m-%Y",
        "%d/%m/%Y",
        "%d-%m-%y",
        "%d/%m/%y",
        "%d %b %Y",
        "%d %B %Y",
        "%d %b, %Y",
        "%d %B, %Y",
        "%b %d %Y",
        "%B %d %Y",
        "%b %d, %Y",
        "%B %d, %Y",
    )
    for candidate_format in formats:
        try:
            return datetime.strptime(text, candidate_format).date().isoformat()
        except ValueError:
            continue
    try:
        return datetime.fromisoformat(text).date().isoformat()
    except ValueError:
        return ""


def _to_decimal(value: object) -> Decimal | None:
    if _is_blank(value):
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, Decimal):
        return value
    try:
        return Decimal(str(value).replace(",", "").strip())
    except (InvalidOperation, TypeError, ValueError):
        return None


def _is_blank(value: object) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def _row_value(values: Sequence[object], one_based_column: int) -> object:
    index = one_based_column - 1
    return values[index] if 0 <= index < len(values) else None


def _decimal_to_text(value: Decimal | None) -> str:
    if value is None:
        return "-"
    normalized = value.normalize()
    if normalized == normalized.to_integral():
        return str(normalized.quantize(Decimal("1")))
    return format(normalized, "f")


def _check_mark(passed: bool) -> str:
    return PASS_MARK if passed else FAIL_MARK


def _deduplicate_messages(messages: Iterable[str]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for message in messages:
        normalized = str(message or "").strip()
        if normalized and normalized not in seen:
            seen.add(normalized)
            result.append(normalized)
    return result
