from __future__ import annotations

import re
from typing import Any

from .common import (
    WorkbookPreflightError,
    WorksheetData,
    cell_text,
    format_validation_message,
    normalize_scan_date,
    normalize_scan_header,
    validation_error,
)


PROFILE_LABELS = {
    "dispatch-automation": "样品自动化",
    "shipping-automation": "VENT",
    "xinlongtai-shipping-automation": "YUEN TAI+XO",
}
XINLONGTAI_AUTOMATION_ID = "xinlongtai-shipping-automation"

PO_HEADERS = {
    "pono", "pono1", "ponumber", "purchaseordernumber",
    "purchaseorder", "orderno", "order",
}
EQUIPMENT_HEADERS = {"changeequipmentid"}
CARTON_HEADERS = {"cartons", "carton"}
DATE_HEADERS = {"issuedate", "podddate", "date"}
INVOICE_HEADERS = {"invoicenumber", "invoiceno", "invnumber", "invoice", "invno"}


def validate_scan_workbook(sheet: WorksheetData, automation_id: str) -> dict[str, Any]:
    if not sheet.rows:
        raise WorkbookPreflightError("Uploaded workbook must contain at least one non-empty PO No value.")

    headers = [cell_text(value) for value in sheet.rows[0]]
    po_headers = set(PO_HEADERS)
    if automation_id == XINLONGTAI_AUTOMATION_ID:
        po_headers.add("po")

    business_rows: list[dict[str, Any]] = []
    for zero_index, values in enumerate(sheet.rows[1:], start=2):
        row = {
            "rowIndex": zero_index,
            "poNo": _read_value(headers, values, po_headers),
            "changeEquipmentId": _read_value(headers, values, EQUIPMENT_HEADERS),
            "cartons": _read_value(headers, values, CARTON_HEADERS),
            "issueDate": _read_value(headers, values, DATE_HEADERS, preserve_value=True),
            "invoiceNumber": _read_value(headers, values, INVOICE_HEADERS),
        }
        if any(cell_text(row[key]) for key in ("poNo", "changeEquipmentId", "cartons", "issueDate", "invoiceNumber")):
            business_rows.append(row)

    if not business_rows:
        raise WorkbookPreflightError("Uploaded workbook must contain at least one non-empty PO No value.")

    errors: list[dict[str, Any]] = []
    for row in business_rows:
        required = [
            ("changeEquipmentId", "change equipment ID"),
            ("poNo", "PO NUMBER"),
            ("issueDate", "PODD DATE"),
        ]
        if automation_id != XINLONGTAI_AUTOMATION_ID:
            required.append(("invoiceNumber", "inv number"))
        for key, column in required:
            if not cell_text(row[key]):
                errors.append(validation_error(row["rowIndex"], column, "", "不能为空"))

        cartons = cell_text(row["cartons"])
        normalized_cartons = cartons.replace(",", "").strip()
        if cartons and (not re.fullmatch(r"\d+", normalized_cartons) or int(normalized_cartons) <= 0):
            errors.append(validation_error(row["rowIndex"], "cartons", cartons, "必须是大于 0 的整数"))

        issue_date = row["issueDate"]
        if cell_text(issue_date) and not normalize_scan_date(issue_date):
            errors.append(validation_error(row["rowIndex"], "PODD DATE", issue_date, "不是有效日期"))

    _collect_group_errors(
        business_rows,
        errors,
        require_invoice_per_group=automation_id == XINLONGTAI_AUTOMATION_ID,
    )

    validation = {
        "ok": not errors,
        "automationId": automation_id,
        "rowCount": len(business_rows),
        "errorCount": len(errors),
        "requiredFields": ["change equipment ID", "PO NUMBER", "PODD DATE", "inv number"],
        "errors": errors,
    }
    if errors:
        invoice_requirement = (
            "同一 change equipment ID 组内至少填写一个 inv number"
            if automation_id == XINLONGTAI_AUTOMATION_ID
            else "每行填写 inv number"
        )
        message = format_validation_message(
            f"{PROFILE_LABELS.get(automation_id, automation_id)} Excel 前置校验未通过",
            validation,
            "请补齐 change equipment ID、PO NUMBER、PODD DATE；"
            f"{invoice_requirement}；cartons 如填写必须是大于 0 的整数。"
            "日期填写 yyyy/M/d 或 M/d/yy，例如 2026/7/10 或 7/10/26。"
            "任务尚未启动，Infor Nexus 未执行。",
        )
        raise WorkbookPreflightError(
            message,
            code=(
                "XINLONGTAI_WORKBOOK_VALIDATION_FAILED"
                if automation_id == XINLONGTAI_AUTOMATION_ID
                else "SHIPPING_WORKBOOK_VALIDATION_FAILED"
            ),
            validation=validation,
        )
    return validation


def _read_value(
    headers: list[str],
    values: list[Any],
    aliases: set[str],
    *,
    preserve_value: bool = False,
) -> Any:
    for index, header in enumerate(headers):
        if normalize_scan_header(header) not in aliases:
            continue
        value = values[index] if index < len(values) else ""
        if cell_text(value):
            return value if preserve_value else cell_text(value)
    return ""


def _collect_group_errors(
    rows: list[dict[str, Any]],
    errors: list[dict[str, Any]],
    *,
    require_invoice_per_group: bool,
) -> None:
    groups: dict[str, dict[str, Any]] = {}
    for row in rows:
        equipment_id = cell_text(row["changeEquipmentId"])
        if not equipment_id:
            continue
        group = groups.setdefault(equipment_id, {
            "invoiceNumber": "",
            "issueDate": "",
            "firstRow": row,
        })
        invoice_number = cell_text(row["invoiceNumber"])
        issue_date = row["issueDate"]
        if invoice_number and group["invoiceNumber"] and invoice_number != group["invoiceNumber"]:
            errors.append(validation_error(
                row["rowIndex"],
                "inv number",
                invoice_number,
                f"与同一 change equipment ID {equipment_id} 的发票号“{group['invoiceNumber']}”不一致",
            ))
        if cell_text(issue_date) and cell_text(group["issueDate"]):
            current = normalize_scan_date(issue_date) or cell_text(issue_date)
            previous = normalize_scan_date(group["issueDate"]) or cell_text(group["issueDate"])
            if current != previous:
                errors.append(validation_error(
                    row["rowIndex"],
                    "PODD DATE",
                    issue_date,
                    f"与同一 change equipment ID {equipment_id} 的日期“{cell_text(group['issueDate'])}”不一致",
                ))
        if invoice_number and not group["invoiceNumber"]:
            group["invoiceNumber"] = invoice_number
        if cell_text(issue_date) and not cell_text(group["issueDate"]):
            group["issueDate"] = issue_date

    if require_invoice_per_group:
        for equipment_id, group in groups.items():
            if group["invoiceNumber"]:
                continue
            first_row = group["firstRow"]
            errors.append(validation_error(
                first_row["rowIndex"],
                "inv number",
                "",
                f"同一 change equipment ID {equipment_id} 组内至少填写一个 inv number",
            ))
