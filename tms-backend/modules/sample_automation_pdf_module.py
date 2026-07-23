from __future__ import annotations

import hashlib
import json
import re
from datetime import date
from io import BytesIO
from typing import Any, Iterable

import pdfplumber
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.table import Table, TableStyleInfo


AUTOMATION_ID = "dispatch-automation"
BUCKET_KEY = "dispatch_automation"
OBJECT_ROOT = "dispatch-automation"
EXCEL_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
PDF_CONTENT_TYPE = "application/pdf"
SUMMARY_HEADERS = (
    "Purchase Order",
    "Change Equipment ID",
    "No. of Carton",
    "PODD DATE",
    "inv number",
)

_PURCHASE_ORDER_HEADERS = {
    "purchaseorder",
    "purchaseordernumber",
    "pono",
    "ponumber",
}
_CARTON_HEADERS = {
    "noofcarton",
    "noofcartons",
    "numberofcarton",
    "numberofcartons",
    "carton",
    "cartons",
}


class SampleAutomationPdfError(ValueError):
    def __init__(self, message: str, *, details: list[dict[str, Any]] | None = None) -> None:
        super().__init__(message)
        self.details = details or []


def extract_pdf_summary(files: Iterable[tuple[str, bytes]]) -> dict[str, Any]:
    rows: list[dict[str, Any]] = []
    sources: list[dict[str, Any]] = []
    failures: list[dict[str, Any]] = []

    for file_index, (filename, content) in enumerate(files, start=1):
        try:
            result = extract_pdf_file(filename, content, file_index=file_index)
        except SampleAutomationPdfError as exc:
            failures.append({
                "fileName": filename,
                "message": str(exc),
                "details": exc.details,
            })
            continue
        rows.extend(result["rows"])
        sources.append(result["source"])

    if failures:
        raise SampleAutomationPdfError(
            "部分 PDF 无法可靠识别。为避免漏单，本次未生成汇总，请处理提示中的文件后重新上传。",
            details=failures,
        )
    if not rows:
        raise SampleAutomationPdfError("上传的 PDF 中没有识别到 Shipping Order 明细行。")

    assignment = assign_change_equipment_ids(rows, start_id=1111)
    rows = assignment["rows"]
    for source in sources:
        equipment_ids = list(dict.fromkeys(
            row["changeEquipmentId"]
            for row in rows
            if row.get("sourceId") == source["sourceId"] and row.get("changeEquipmentId")
        ))
        source["changeEquipmentIds"] = equipment_ids
        source["batchCount"] = len(equipment_ids)

    duplicate_keys: dict[tuple[str, str], list[int]] = {}
    for index, row in enumerate(rows):
        key = (row["purchaseOrder"], row["changeEquipmentId"])
        duplicate_keys.setdefault(key, []).append(index)
    for key, indexes in duplicate_keys.items():
        if len(indexes) <= 1 or not any(key):
            continue
        for index in indexes:
            rows[index]["issues"].append(_issue(
                "row",
                "duplicate-row",
                "warning",
                "该 Purchase Order / Change Equipment ID 组合在本批 PDF 中重复，请确认是否需要保留。",
            ))
            rows[index]["needsReview"] = True

    warning_count = sum(len(row["issues"]) for row in rows)
    return {
        "method": "native-pdf-table-grid",
        "rows": rows,
        "sources": sources,
        "summary": {
            "fileCount": len(sources),
            "rowCount": len(rows),
            "batchCount": assignment["batchCount"],
            "needsReviewCount": sum(1 for row in rows if row["needsReview"]),
            "warningCount": warning_count,
        },
    }


def extract_pdf_file(filename: str, content: bytes, *, file_index: int = 1) -> dict[str, Any]:
    if not content or not content.startswith(b"%PDF"):
        raise SampleAutomationPdfError("文件不是有效 PDF。")

    source_sha256 = hashlib.sha256(content).hexdigest()
    source_id = f"{file_index:03d}-{source_sha256[:16]}"
    rows: list[dict[str, Any]] = []
    pages_with_tables = 0
    page_count = 0
    source_carton_total_checks: list[dict[str, Any]] = []
    source_carton_totals: list[tuple[int, int]] = []

    try:
        with pdfplumber.open(BytesIO(content)) as pdf:
            page_count = len(pdf.pages)
            for page_number, page in enumerate(pdf.pages, start=1):
                page_text = page.extract_text(x_tolerance=2, y_tolerance=3) or ""
                page_total_cartons = _extract_total_cartons(page_text)
                if page_total_cartons is not None:
                    source_carton_totals.append((page_number, page_total_cartons))
                page_tables = page.extract_tables() or []
                page_rows: list[dict[str, Any]] = []
                for table_index, table in enumerate(page_tables, start=1):
                    extracted = extract_rows_from_table(
                        table,
                        source_file=filename,
                        source_id=source_id,
                        source_page=page_number,
                        table_index=table_index,
                        row_offset=len(rows) + len(page_rows),
                    )
                    if not extracted["matched"]:
                        continue
                    pages_with_tables += 1
                    page_rows.extend(extracted["rows"])

                if page_rows:
                    rows.extend(page_rows)
    except SampleAutomationPdfError:
        raise
    except Exception as exc:
        raise SampleAutomationPdfError(f"PDF 解析失败：{exc}") from exc

    if pages_with_tables == 0 or not rows:
        raise SampleAutomationPdfError(
            "未找到包含 Purchase Order 和 No. of Carton 的原生表格。扫描版或结构不同的 PDF 不会自动猜测。",
        )

    distinct_totals = {value for _, value in source_carton_totals}
    if len(distinct_totals) > 1:
        raise SampleAutomationPdfError(
            "同一 PDF 中识别到多个不一致的 Total Number of Cartons，无法可靠确认箱数。",
            details=[{"page": page, "totalCartons": value} for page, value in source_carton_totals],
        )
    expected_cartons = next(iter(distinct_totals), None)
    extracted_cartons = sum(
        int(row["noOfCarton"])
        for row in rows
        if row["noOfCarton"].isdigit()
    )
    carton_check = {
        "page": source_carton_totals[0][0] if source_carton_totals else 0,
        "expected": expected_cartons,
        "extracted": extracted_cartons,
        "matched": expected_cartons is None or expected_cartons == extracted_cartons,
    }
    source_carton_total_checks.append(carton_check)
    if not carton_check["matched"]:
        for row in rows:
            row["issues"].append(_issue(
                "noOfCarton",
                "carton-total-mismatch",
                "warning",
                f"该 PDF 箱数合计 {extracted_cartons} 与 Shipping Totals {expected_cartons} 不一致。",
            ))
            row["needsReview"] = True

    return {
        "rows": rows,
        "source": {
            "sourceId": source_id,
            "fileName": filename,
            "fileIndex": file_index,
            "sha256": source_sha256,
            "pageCount": page_count,
            "rowCount": len(rows),
            "cartonTotalChecks": source_carton_total_checks,
        },
    }


def extract_rows_from_table(
    table: list[list[Any]],
    *,
    source_file: str,
    source_id: str,
    source_page: int,
    table_index: int = 1,
    row_offset: int = 0,
) -> dict[str, Any]:
    header_index = -1
    header_map: dict[str, int] = {}
    for index, row in enumerate(table or []):
        candidate = map_summary_headers(row or [])
        if "purchaseOrder" in candidate and "noOfCarton" in candidate:
            header_index = index
            header_map = candidate
            break
    if header_index < 0:
        return {"matched": False, "rows": []}

    extracted_rows: list[dict[str, Any]] = []
    for table_row_index, raw_row in enumerate(table[header_index + 1 :], start=header_index + 2):
        purchase_order = _normalize_identifier(_read_cell(raw_row, header_map.get("purchaseOrder")))
        if not purchase_order:
            continue
        no_of_carton = _normalize_carton(_read_cell(raw_row, header_map.get("noOfCarton")))
        issues = validate_summary_values(
            purchase_order,
            "",
            no_of_carton,
            require_change_equipment_id=False,
        )
        row_number = row_offset + len(extracted_rows) + 1
        extracted_rows.append({
            "rowId": f"{source_id}-p{source_page}-t{table_index}-r{table_row_index}",
            "purchaseOrder": purchase_order,
            "changeEquipmentId": "",
            "noOfCarton": no_of_carton,
            "poddDate": "",
            "invoiceNumber": "",
            "sourceId": source_id,
            "sourceFile": source_file,
            "sourcePage": source_page,
            "sourceRow": table_row_index,
            "sourceSequence": row_number,
            "issues": issues,
            "needsReview": bool(issues),
        })

    return {
        "matched": True,
        "rows": extracted_rows,
    }


def map_summary_headers(header_cells: list[Any]) -> dict[str, int]:
    mapped: dict[str, int] = {}
    for index, value in enumerate(header_cells):
        normalized = normalize_header(value)
        if not normalized:
            continue
        if normalized in _PURCHASE_ORDER_HEADERS:
            mapped.setdefault("purchaseOrder", index)
        elif normalized in _CARTON_HEADERS:
            mapped.setdefault("noOfCarton", index)
    return mapped


def normalize_header(value: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def validate_confirmed_rows(rows: Any) -> list[dict[str, Any]]:
    if not isinstance(rows, list) or not rows:
        raise SampleAutomationPdfError("确认结果至少需要保留一行。")
    normalized_rows: list[dict[str, Any]] = []
    for index, raw_row in enumerate(rows, start=1):
        if not isinstance(raw_row, dict):
            raise SampleAutomationPdfError(
                "确认结果包含格式无效的行。",
                details=[{"row": index, "message": "行数据格式无效。"}],
            )
        purchase_order = _normalize_identifier(raw_row.get("purchaseOrder"))
        no_of_carton = _normalize_carton(raw_row.get("noOfCarton"))
        normalized_rows.append({
            "rowId": str(raw_row.get("rowId") or f"confirmed-{index}"),
            "purchaseOrder": purchase_order,
            "changeEquipmentId": "",
            "noOfCarton": no_of_carton,
            "poddDate": _normalize_free_text(raw_row.get("poddDate") or raw_row.get("PODD DATE")),
            "invoiceNumber": _normalize_free_text(raw_row.get("invoiceNumber") or raw_row.get("inv number")),
            "sourceId": str(raw_row.get("sourceId") or ""),
            "sourceFile": str(raw_row.get("sourceFile") or ""),
            "sourcePage": int(raw_row.get("sourcePage") or 0),
            "sourceRow": int(raw_row.get("sourceRow") or 0),
        })

    normalized_rows = assign_change_equipment_ids(normalized_rows, start_id=1111)["rows"]
    errors: list[dict[str, Any]] = []
    for index, row in enumerate(normalized_rows, start=1):
        row_issues = validate_summary_values(
            row["purchaseOrder"],
            row["changeEquipmentId"],
            row["noOfCarton"],
        )
        blocking = [issue for issue in row_issues if issue["severity"] == "error"]
        if blocking:
            errors.append({
                "row": index,
                "sourceFile": row["sourceFile"],
                "messages": [issue["message"] for issue in blocking],
            })

    batches: dict[str, list[tuple[int, dict[str, Any]]]] = {}
    for index, row in enumerate(normalized_rows, start=1):
        equipment_id = str(row.get("changeEquipmentId") or "")
        if equipment_id:
            batches.setdefault(equipment_id, []).append((index, row))

    for equipment_id, batch_rows in batches.items():
        first_row_index, first_row = batch_rows[0]
        podd_dates = list(dict.fromkeys(
            row["poddDate"] for _, row in batch_rows if row.get("poddDate")
        ))
        invoice_numbers = list(dict.fromkeys(
            row["invoiceNumber"] for _, row in batch_rows if row.get("invoiceNumber")
        ))

        if not podd_dates:
            errors.append({
                "row": first_row_index,
                "sourceFile": first_row["sourceFile"],
                "changeEquipmentId": equipment_id,
                "field": "poddDate",
                "messages": [f"批次 {equipment_id} 的 PODD DATE 不能为空。"],
            })
        elif any(not _is_valid_iso_date(value) for value in podd_dates):
            errors.append({
                "row": first_row_index,
                "sourceFile": first_row["sourceFile"],
                "changeEquipmentId": equipment_id,
                "field": "poddDate",
                "messages": [f"批次 {equipment_id} 的 PODD DATE 必须是有效的 YYYY-MM-DD 日期。"],
            })
        elif len(podd_dates) > 1:
            errors.append({
                "row": first_row_index,
                "sourceFile": first_row["sourceFile"],
                "changeEquipmentId": equipment_id,
                "field": "poddDate",
                "messages": [f"批次 {equipment_id} 存在多个不同的 PODD DATE。"],
            })
        else:
            for _, row in batch_rows:
                row["poddDate"] = podd_dates[0]

        if not invoice_numbers:
            errors.append({
                "row": first_row_index,
                "sourceFile": first_row["sourceFile"],
                "changeEquipmentId": equipment_id,
                "field": "invoiceNumber",
                "messages": [f"批次 {equipment_id} 的 inv number 不能为空。"],
            })
        elif any(len(value) > 100 for value in invoice_numbers):
            errors.append({
                "row": first_row_index,
                "sourceFile": first_row["sourceFile"],
                "changeEquipmentId": equipment_id,
                "field": "invoiceNumber",
                "messages": [f"批次 {equipment_id} 的 inv number 不能超过 100 个字符。"],
            })
        elif len(invoice_numbers) > 1:
            errors.append({
                "row": first_row_index,
                "sourceFile": first_row["sourceFile"],
                "changeEquipmentId": equipment_id,
                "field": "invoiceNumber",
                "messages": [f"批次 {equipment_id} 存在多个不同的 inv number。"],
            })
        else:
            for _, row in batch_rows:
                row["invoiceNumber"] = invoice_numbers[0]

    if errors:
        raise SampleAutomationPdfError(
            "确认结果仍有必填项、批次信息或格式错误，请在弹窗中修正后再执行。",
            details=errors,
        )
    return normalized_rows


def validate_summary_values(
    purchase_order: str,
    change_equipment_id: str,
    no_of_carton: str,
    *,
    require_change_equipment_id: bool = True,
) -> list[dict[str, str]]:
    issues: list[dict[str, str]] = []
    if not purchase_order:
        issues.append(_issue("purchaseOrder", "purchase-order-required", "error", "Purchase Order 不能为空。"))
    elif not re.fullmatch(r"\d{10}", purchase_order):
        issues.append(_issue("purchaseOrder", "purchase-order-format", "error", "Purchase Order 应为 10 位数字。"))

    if require_change_equipment_id and not change_equipment_id:
        issues.append(_issue(
            "changeEquipmentId",
            "change-equipment-id-required",
            "error",
            "Change Equipment ID 不能为空。",
        ))
    elif change_equipment_id and not re.fullmatch(r"\d{4,20}", change_equipment_id):
        issues.append(_issue(
            "changeEquipmentId",
            "change-equipment-id-format",
            "error",
            "Change Equipment ID 应为 4 至 20 位数字。",
        ))

    if no_of_carton and not re.fullmatch(r"\d+", no_of_carton):
        issues.append(_issue("noOfCarton", "carton-format", "error", "No. of Carton 应为空或非负整数。"))
    return issues


def assign_change_equipment_ids(
    rows: list[dict[str, Any]],
    *,
    start_id: int = 1111,
) -> dict[str, Any]:
    next_id = int(start_id)
    batch_count = 0
    current_source_id: str | None = None
    current_equipment_id = ""
    assigned_rows: list[dict[str, Any]] = []

    for raw_row in rows:
        row = dict(raw_row)
        source_id = str(row.get("sourceId") or "")
        if source_id != current_source_id:
            current_source_id = source_id
            current_equipment_id = ""

        no_of_carton = _normalize_carton(row.get("noOfCarton"))
        if no_of_carton:
            current_equipment_id = str(next_id)
            next_id += 1
            batch_count += 1

        row["noOfCarton"] = no_of_carton
        row["changeEquipmentId"] = current_equipment_id
        issues = [
            issue
            for issue in list(row.get("issues") or [])
            if issue.get("code") != "missing-batch-start"
        ]
        if not current_equipment_id:
            issues.append(_issue(
                "noOfCarton",
                "missing-batch-start",
                "error",
                "该 PDF 的第一批尚未出现非空 No. of Carton，无法确定 Change Equipment ID。",
            ))
        row["issues"] = issues
        row["needsReview"] = bool(issues)
        assigned_rows.append(row)

    return {
        "rows": assigned_rows,
        "batchCount": batch_count,
        "nextId": next_id,
    }


def build_confirmed_workbook_bytes(rows: list[dict[str, Any]]) -> bytes:
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "PDF Summary"
    worksheet.sheet_view.showGridLines = False
    worksheet.freeze_panes = "A2"
    worksheet.append(list(SUMMARY_HEADERS))

    for row in rows:
        carton = row.get("noOfCarton", "")
        purchase_order = str(row.get("purchaseOrder") or "")
        podd_date = str(row.get("poddDate") or "")
        podd_date_value: date | str = date.fromisoformat(podd_date) if _is_valid_iso_date(podd_date) else podd_date
        worksheet.append([
            int(purchase_order) if re.fullmatch(r"\d{10}", purchase_order) else purchase_order,
            str(row.get("changeEquipmentId") or ""),
            int(carton) if str(carton).isdigit() else "",
            podd_date_value,
            str(row.get("invoiceNumber") or ""),
        ])

    header_fill = PatternFill("solid", fgColor="0F6CBD")
    header_font = Font(color="FFFFFF", bold=True)
    thin_border = Border(bottom=Side(style="thin", color="B8C7D9"))
    for cell in worksheet[1]:
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = thin_border
    worksheet.row_dimensions[1].height = 24

    for row_number in range(2, worksheet.max_row + 1):
        worksheet.cell(row_number, 1).number_format = "0000000000"
        worksheet.cell(row_number, 2).number_format = "@"
        worksheet.cell(row_number, 4).number_format = "yyyy-mm-dd"
        worksheet.cell(row_number, 5).number_format = "@"
        worksheet.cell(row_number, 5).data_type = "s"
        worksheet.cell(row_number, 1).alignment = Alignment(horizontal="left")
        worksheet.cell(row_number, 2).alignment = Alignment(horizontal="left")
        worksheet.cell(row_number, 3).alignment = Alignment(horizontal="right")
        worksheet.cell(row_number, 4).alignment = Alignment(horizontal="center")
        worksheet.cell(row_number, 5).alignment = Alignment(horizontal="left")
        if row_number % 2 == 0:
            for column in range(1, 6):
                worksheet.cell(row_number, column).fill = PatternFill("solid", fgColor="F4F8FC")

    worksheet.column_dimensions["A"].width = 20
    worksheet.column_dimensions["B"].width = 22
    worksheet.column_dimensions["C"].width = 18
    worksheet.column_dimensions["D"].width = 16
    worksheet.column_dimensions["E"].width = 24
    if worksheet.max_row >= 2:
        table = Table(displayName="SamplePdfSummaryTable", ref=f"A1:E{worksheet.max_row}")
        table.tableStyleInfo = TableStyleInfo(
            name="TableStyleMedium2",
            showFirstColumn=False,
            showLastColumn=False,
            showRowStripes=True,
            showColumnStripes=False,
        )
        worksheet.add_table(table)

    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def safe_json(value: Any) -> Any:
    if isinstance(value, (dict, list)):
        return value
    if not value:
        return {}
    try:
        return json.loads(str(value))
    except (TypeError, ValueError, json.JSONDecodeError):
        return {}


def _read_cell(row: list[Any], index: int | None) -> str:
    if index is None or index < 0 or index >= len(row or []):
        return ""
    return str(row[index] or "")


def _normalize_identifier(value: Any) -> str:
    return re.sub(r"\s+", "", str(value or "").replace("\u00a0", " ")).strip()


def _normalize_carton(value: Any) -> str:
    normalized = _normalize_identifier(value).replace(",", "")
    if re.fullmatch(r"\d+\.0+", normalized):
        return normalized.split(".", 1)[0]
    return normalized


def _normalize_free_text(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _is_valid_iso_date(value: str) -> bool:
    normalized = str(value or "").strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", normalized):
        return False
    try:
        return date.fromisoformat(normalized).isoformat() == normalized
    except ValueError:
        return False


def _extract_total_cartons(page_text: str) -> int | None:
    match = re.search(r"Total\s+Number\s+of\s+Cartons\s*:\s*(\d+)", page_text or "", re.IGNORECASE)
    return int(match.group(1)) if match else None


def _issue(field: str, code: str, severity: str, message: str) -> dict[str, str]:
    return {
        "field": field,
        "code": code,
        "severity": severity,
        "message": message,
    }
