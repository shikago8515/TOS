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
    normalize_xo_header,
    validation_error,
)


INVOICE_HEADERS = {"invoice", "invoice#", "invoiceno", "invoicenum", "invoicenumber", "inv", "inv#", "invno", "invnumber"}
CHARGE_HEADERS = {"charge", "chargecode", "reason", "reasoncode", "code"}
AMOUNT_HEADERS = {"amount", "fee", "total", "upcharge", "upchargetotal", "upchargeusd", "upchargeusdtotal", "upcharge$total"}
PODD_HEADERS = {"podd", "poddate", "podddate", "submission", "submissiondate", "submitdate"}
PO_HEADERS = {"po", "po#", "pono", "ponumber"}
SUPPORTED_CHARGE_CODES = {"ZADD", "ZDOC", "ZEQS"}


def select_xo_sheet(worksheets: list[WorksheetData], preferred_sheet_name: str = "") -> tuple[WorksheetData, dict[str, Any]]:
    if preferred_sheet_name:
        for sheet in worksheets:
            if sheet.name == preferred_sheet_name:
                header = _find_header(sheet.rows)
                if header:
                    return sheet, header
                break
    for sheet in worksheets:
        if sheet.name.strip().lower() == "sor":
            header = _find_header(sheet.rows)
            if header:
                return sheet, header
    for sheet in worksheets:
        header = _find_header(sheet.rows)
        if header:
            return sheet, header
    if not worksheets:
        raise WorkbookPreflightError("XO TC INV Excel 中没有可读取的工作表。")
    raise WorkbookPreflightError("XO TC INV Excel 未找到表头。请上传包含 Inv No、Charge Code、upcharge $ total 的 PO issue list。")


def validate_xo_tc_inv_workbook(sheet: WorksheetData, header: dict[str, Any]) -> dict[str, Any]:
    rows: list[dict[str, Any]] = []
    active_invoice = ""
    for zero_index in range(header["zeroBasedRowIndex"] + 1, len(sheet.rows)):
        values = sheet.rows[zero_index]
        if not any(cell_text(value) for value in values):
            continue
        invoice = _normalize_invoice(_value_at(values, header["invoiceColumn"]))
        charge_code = _normalize_charge(_value_at(values, header["chargeCodeColumn"])) if header["chargeCodeColumn"] >= 0 else ""
        amount_raw = _value_at(values, header["amountColumn"])
        amount_text = cell_text(amount_raw)
        effective_charge = charge_code or ("ZEQS" if amount_text else "")
        podd_raw = _value_at(values, header["poddColumn"]) if header["poddColumn"] >= 0 else ""
        po_number = cell_text(_value_at(values, header["poColumn"])) if header["poColumn"] >= 0 else ""
        if invoice:
            active_invoice = invoice
            group_invoice = invoice
        elif active_invoice and (effective_charge in SUPPORTED_CHARGE_CODES and amount_text or po_number or charge_code):
            invoice = active_invoice
            group_invoice = active_invoice
        else:
            group_invoice = invoice or active_invoice
        rows.append({
            "rowIndex": zero_index + 1,
            "invoiceNumber": invoice,
            "groupInvoiceNumber": group_invoice,
            "chargeCode": charge_code,
            "effectiveChargeCode": effective_charge,
            "amountRaw": amount_raw,
            "poddRaw": podd_raw,
            "poddDate": normalize_podd_date(podd_raw),
            "poNumber": po_number,
        })

    if not rows:
        raise WorkbookPreflightError("XO TC INV Excel 没有可执行的 SOR 数据行。")

    unsupported = sorted({
        row["effectiveChargeCode"]
        for row in rows
        if cell_text(row["amountRaw"])
        and row["effectiveChargeCode"]
        and row["effectiveChargeCode"] not in SUPPORTED_CHARGE_CODES
    })
    if unsupported:
        raise WorkbookPreflightError(
            f"XO TC INV Excel 存在未支持的费用类型：{', '.join(unsupported)}。"
            "当前支持 ZADD、ZDOC、ZEQS，已停止执行以避免漏加金额。",
            code="XO_TC_INV_UNSUPPORTED_CHARGE_CODE",
        )

    invoice_numbers: list[str] = []
    for row in rows:
        invoice = row["groupInvoiceNumber"] or row["invoiceNumber"]
        if invoice and invoice not in invoice_numbers:
            invoice_numbers.append(invoice)
    if not invoice_numbers:
        raise WorkbookPreflightError("XO TC INV Excel 没有可执行的 Invoice 数据行。")

    errors: list[dict[str, Any]] = []
    if header["poddColumn"] < 0:
        errors.append(validation_error(header["rowIndex"], "Submission/PODD", "", "缺少必需表头"))
    if header["poColumn"] < 0:
        errors.append(validation_error(header["rowIndex"], "PO no.", "", "缺少必需表头"))

    for invoice in invoice_numbers:
        invoice_rows = [row for row in rows if row["groupInvoiceNumber"] == invoice or row["invoiceNumber"] == invoice]
        first_row = invoice_rows[0]
        if not any(row["poddDate"] for row in invoice_rows):
            errors.append(validation_error(
                first_row["rowIndex"],
                _header_label(header, "poddColumn", "Submission/PODD"),
                first_row["poddRaw"],
                "不是有效日期" if cell_text(first_row["poddRaw"]) else f"发票 {invoice} 的交期不能为空",
            ))
        if not any(row["poNumber"] for row in invoice_rows):
            errors.append(validation_error(
                first_row["rowIndex"],
                _header_label(header, "poColumn", "PO no."),
                "",
                f"发票 {invoice} 至少需要一个 PO",
            ))

    amount_header = _header_label(header, "amountColumn", "upcharge $ total")
    for row in rows:
        raw = row["amountRaw"]
        if cell_text(raw) and not is_valid_currency_input(raw):
            errors.append(validation_error(row["rowIndex"], amount_header, raw, "必须是有效金额"))
        elif row["effectiveChargeCode"] in SUPPORTED_CHARGE_CODES and not cell_text(raw):
            errors.append(validation_error(
                row["rowIndex"],
                amount_header,
                "",
                f"费用类型 {row['effectiveChargeCode']} 的金额不能为空；无费用时请同时留空费用类型",
            ))

    validation = {
        "ok": not errors,
        "automationId": "xo-tc-inv-automation",
        "rowCount": len(rows),
        "invoiceCount": len(invoice_numbers),
        "errorCount": len(errors),
        "requiredFields": ["Inv No", "Submission/PODD", "PO no.", "Charge Code", "upcharge $ total"],
        "errors": errors,
    }
    if errors:
        raise WorkbookPreflightError(
            format_validation_message(
                "XO TC INV Excel 前置校验未通过",
                validation,
                "请补齐发票号、Submission/PODD、PO 和费用字段后重试。任务尚未启动，Infor Nexus 未执行。",
            ),
            code="XO_TC_INV_WORKBOOK_VALIDATION_FAILED",
            validation=validation,
        )
    return validation


def _find_header(rows: list[list[Any]]) -> dict[str, Any] | None:
    for zero_index, values in enumerate(rows):
        columns = {
            "amountColumn": -1,
            "chargeCodeColumn": -1,
            "invoiceColumn": -1,
            "poddColumn": -1,
            "poColumn": -1,
        }
        for index, value in enumerate(values):
            label = normalize_xo_header(value)
            if columns["invoiceColumn"] < 0 and label in INVOICE_HEADERS:
                columns["invoiceColumn"] = index
            if columns["chargeCodeColumn"] < 0 and label in CHARGE_HEADERS:
                columns["chargeCodeColumn"] = index
            if columns["amountColumn"] < 0 and label in AMOUNT_HEADERS:
                columns["amountColumn"] = index
            if columns["poddColumn"] < 0 and label in PODD_HEADERS:
                columns["poddColumn"] = index
            if columns["poColumn"] < 0 and label in PO_HEADERS:
                columns["poColumn"] = index
        if columns["invoiceColumn"] >= 0 and columns["amountColumn"] >= 0:
            return {
                **columns,
                "headers": [cell_text(value) for value in values],
                "rowIndex": zero_index + 1,
                "zeroBasedRowIndex": zero_index,
            }
    return None


def _value_at(values: list[Any], index: int) -> Any:
    return values[index] if 0 <= index < len(values) else ""


def _normalize_invoice(value: Any) -> str:
    text = cell_text(value)
    if not text or re.fullmatch(r"total|subtotal", text, flags=re.I) or not re.search(r"\d", text):
        return ""
    return text


def _normalize_charge(value: Any) -> str:
    normalized = re.sub(r"[^A-Za-z0-9]+", "", cell_text(value)).upper()
    for code in ("ZADD", "ZDOC", "ZEQS"):
        if normalized.startswith(code):
            return code
    return normalized


def _header_label(header: dict[str, Any], column_key: str, fallback: str) -> str:
    index = int(header.get(column_key, -1))
    headers = header.get("headers") or []
    return headers[index] if 0 <= index < len(headers) and headers[index] else fallback
