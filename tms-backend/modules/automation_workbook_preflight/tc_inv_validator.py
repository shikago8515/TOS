from __future__ import annotations

import re
from typing import Any

from .common import (
    WorkbookPreflightError,
    WorksheetData,
    cell_text,
    format_validation_message,
    is_valid_currency_input,
    normalize_podd_date,
    normalize_tc_header,
    validation_error,
)


INVOICE_HEADERS = {
    "invoice#", "invoice", "invoiceno", "invoicenum", "invoicenumber",
    "inv#", "invno", "invnumber", "发票号", "发票号码", "商业发票号",
}
PODD_HEADERS = {"podd", "poddate", "podddate", "podd日期", "podd日", "podd时间"}
AMOUNT_HEADERS = {
    "ZADD": {"zadd", "additional", "additionalcharge", "附加", "附加费"},
    "ZDOC": {"zdoc", "documentation", "documentationcharge", "文件", "文件费"},
    "ZEQS": {"zeqs", "equivalentseafreight", "equivalentoceanfreight"},
    "Other": {
        "other", "othercost", "othercharge", "othercharges", "otherfee", "otherfees",
        "misc", "miscellaneous", "其他", "其它",
    },
}
AMOUNT_SUFFIX = re.compile(r"(?:amount|amt|value|usd|us|dollars?|costs?|charges?|fees?|金额|费用|收费)$", re.I)
TOTAL_MARKERS = {
    "total", "subtotal", "grandtotal", "invoicetotal", "totalcost", "totalamount",
    "合计", "总计", "小计", "发票合计",
}


def validate_tc_inv_workbook(sheet: WorksheetData) -> dict[str, Any]:
    if not sheet.rows:
        raise WorkbookPreflightError("TC INV Excel 没有可执行的数据行。请确认文件包含出货明细、交期或费用信息。")
    headers = [cell_text(value) for value in sheet.rows[0]]
    normalized_rows: list[dict[str, Any]] = []
    active_invoice = ""

    for row_index, values in enumerate(sheet.rows[1:], start=2):
        if not any(cell_text(value) for value in values):
            continue
        invoice_index = _find_header_index(headers, INVOICE_HEADERS)
        podd_index = _find_header_index(headers, PODD_HEADERS)
        raw_invoice = _value_at(values, invoice_index)
        invoice_number = _normalize_invoice(raw_invoice)
        is_total = _is_total_marker(raw_invoice)
        if invoice_number:
            active_invoice = invoice_number
            group_invoice = invoice_number
        elif is_total:
            group_invoice = active_invoice
            active_invoice = ""
        else:
            group_invoice = active_invoice
            invoice_number = active_invoice
        original = _build_original_row(headers, values)
        normalized_rows.append({
            "rowIndex": row_index,
            "invoiceNumber": invoice_number,
            "groupInvoiceNumber": group_invoice,
            "invoiceSourceHeader": headers[invoice_index] if invoice_index >= 0 else "",
            "poddDate": normalize_podd_date(_value_at(values, podd_index)),
            "poddSourceHeader": headers[podd_index] if podd_index >= 0 else "",
            "originalRow": original,
        })

    if not normalized_rows:
        raise WorkbookPreflightError("TC INV Excel 没有可执行的数据行。请确认文件包含出货明细、交期或费用信息。")

    invoice_numbers: list[str] = []
    for row in normalized_rows:
        invoice_number = row["invoiceNumber"]
        if invoice_number and invoice_number not in invoice_numbers:
            invoice_numbers.append(invoice_number)
    if not invoice_numbers:
        raise WorkbookPreflightError("TC INV Excel 未找到 Invoice# 列的有效发票号。请确认第一行表头包含 Invoice#，且下面填写了发票号码。")

    errors: list[dict[str, Any]] = []
    normalized_headers = [normalize_tc_header(header) for header in headers]
    if not any(header in INVOICE_HEADERS for header in normalized_headers):
        errors.append(validation_error(1, "Invoice#", "", "缺少必需表头"))
    if not any(header in PODD_HEADERS for header in normalized_headers):
        errors.append(validation_error(1, "PODD", "", "缺少必需表头"))
    if not any(_matches_amount_header(header, aliases) for header in headers for aliases in AMOUNT_HEADERS.values()):
        errors.append(validation_error(1, "ZADD/ZDOC/ZEQS/Other", "", "至少需要一个费用表头"))

    for invoice_number in invoice_numbers:
        invoice_rows = [row for row in normalized_rows if row["invoiceNumber"] == invoice_number or row["groupInvoiceNumber"] == invoice_number]
        if any(row["poddDate"] for row in invoice_rows):
            continue
        first_row = invoice_rows[0]
        podd_header = first_row["poddSourceHeader"]
        raw_podd = first_row["originalRow"].get(podd_header, "") if podd_header else ""
        errors.append(validation_error(
            first_row["rowIndex"],
            podd_header or "PODD",
            raw_podd,
            "不是有效日期" if cell_text(raw_podd) else f"发票 {invoice_number} 的交期不能为空",
        ))

    seen_amount_cells: set[tuple[int, str]] = set()
    for row in normalized_rows:
        for label, aliases in AMOUNT_HEADERS.items():
            header, raw_value = _find_amount_cell(row["originalRow"], aliases)
            key = (row["rowIndex"], header)
            if not header or not cell_text(raw_value) or key in seen_amount_cells:
                continue
            seen_amount_cells.add(key)
            if not is_valid_currency_input(raw_value):
                errors.append(validation_error(row["rowIndex"], header or label, raw_value, "必须是有效金额"))

    validation = {
        "ok": not errors,
        "automationId": "tc-inv-automation",
        "rowCount": len(normalized_rows),
        "invoiceCount": len(invoice_numbers),
        "errorCount": len(errors),
        "requiredFields": ["Invoice#", "PODD", "ZADD/ZDOC/ZEQS/Other"],
        "errors": errors,
    }
    if errors:
        raise WorkbookPreflightError(
            format_validation_message(
                "TC INV Excel 前置校验未通过",
                validation,
                "请补齐发票号、PODD 交期和费用字段后重试。任务尚未启动，Infor Nexus 未执行。",
            ),
            code="TC_INV_WORKBOOK_VALIDATION_FAILED",
            validation=validation,
        )
    return validation


def _find_header_index(headers: list[str], aliases: set[str]) -> int:
    for index, header in enumerate(headers):
        if normalize_tc_header(header) in aliases:
            return index
    return -1


def _build_original_row(headers: list[str], values: list[Any]) -> dict[str, Any]:
    row: dict[str, Any] = {}
    for index, header in enumerate(headers):
        if header:
            row[header] = _value_at(values, index)
    return row


def _value_at(values: list[Any], index: int) -> Any:
    return values[index] if 0 <= index < len(values) else ""


def _normalize_invoice(value: Any) -> str:
    text = cell_text(value)
    if not text or _is_total_marker(text) or not re.search(r"\d", text):
        return ""
    return text


def _is_total_marker(value: Any) -> bool:
    marker = re.sub(r"[\s_\-./:：]+", "", cell_text(value)).lower()
    return marker in TOTAL_MARKERS


def _matches_amount_header(value: Any, aliases: set[str]) -> bool:
    normalized = normalize_tc_header(value)
    if normalized in aliases:
        return True
    previous = ""
    while normalized and normalized != previous:
        previous = normalized
        normalized = AMOUNT_SUFFIX.sub("", normalized)
        if normalized in aliases:
            return True
    return False


def _find_amount_cell(row: dict[str, Any], aliases: set[str]) -> tuple[str, Any]:
    first: tuple[str, Any] | None = None
    for header, value in row.items():
        if not _matches_amount_header(header, aliases):
            continue
        first = first or (header, value)
        if cell_text(value):
            return header, value
    return first or ("", "")
