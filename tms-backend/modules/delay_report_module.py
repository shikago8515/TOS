"""Delay Report workbook inspection, mapping, validation, and export."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from io import BytesIO
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill


@dataclass(frozen=True)
class DelayReportField:
    key: str
    label: str
    group: str
    data_type: str = "text"
    required: bool = False
    aliases: tuple[str, ...] = ()


@dataclass(frozen=True)
class DetailReasonOption:
    label: str
    code: int


DELAY_REPORT_FIELDS: tuple[DelayReportField, ...] = (
    DelayReportField("factory_code", "Factory Code", "order", aliases=("Factory", "工厂代码")),
    DelayReportField("po_number", "PO Number", "order", required=True, aliases=("PO No.", "PO No", "PO#", "PO", "采购订单号")),
    DelayReportField(
        "eucs_po",
        "EUCS PO (Y/N) /PO Line Aggregator (S4 PO only)",
        "order",
        aliases=("EUCS PO", "PO Line Aggregator"),
    ),
    DelayReportField("order_classification", "Order Classification", "order", aliases=("Order Class", "订单分类")),
    DelayReportField("salesline", "Salesline", "order", aliases=("Sales Line", "PO Line", "销售行")),
    DelayReportField("po_qty", "PO Qty", "quantity", data_type="decimal", aliases=("PO Quantity", "订单数量")),
    DelayReportField("bal_qty", "Bal. Qty", "quantity", data_type="decimal", aliases=("Balance Qty", "Bal Qty", "剩余数量")),
    DelayReportField("crd", "CRD", "lpd", data_type="date"),
    DelayReportField("current_lpd", "Current LPD", "lpd", data_type="date", aliases=("Original LPD",)),
    DelayReportField("new_lpd", "New LPD", "lpd", data_type="date", aliases=("Revised LPD", "修改后 LPD")),
    DelayReportField("drc_new_lpd", "DRC for New LPD", "lpd", data_type="integer", aliases=("LPD DRC",)),
    DelayReportField("lpd_detail_reason", "LPD Detail Reason", "lpd", data_type="reason", aliases=("LPD Delay Reason",)),
    DelayReportField("psdd", "PSDD", "podd", data_type="date"),
    DelayReportField("current_podd", "Current PODD", "podd", data_type="date", aliases=("Original PODD", "当前交期")),
    DelayReportField("new_podd", "New PODD", "podd", data_type="date", aliases=("Revised PODD", "修改后交期", "新交期")),
    DelayReportField("drc_new_podd", "DRC for New PODD", "podd", data_type="integer", aliases=("PODD DRC",)),
    DelayReportField("podd_detail_reason", "PODD Detail Reason", "podd", data_type="reason", aliases=("PODD Delay Reason", "Delay Reason", "延误原因")),
    DelayReportField("ticket_number", "Ticket#", "follow_up", aliases=("Ticket", "Ticket No.", "Ticket Number")),
    DelayReportField("t2_name", "T2 Name", "follow_up", aliases=("T2", "Supplier Name")),
    DelayReportField("shipment_mode", "Shipment Mode", "follow_up", aliases=("Ship Mode", "运输方式")),
    DelayReportField("working_number", "Working Number", "follow_up", aliases=("Working No.", "Working No", "工作号")),
    DelayReportField("supplier_confirmed", "Supplier Confirmed", "follow_up", data_type="supplier_confirmed", aliases=("Supplier Confirmation", "供应商确认")),
    DelayReportField("tms_merchandiser", "TMS Merchandiser", "follow_up", aliases=("Merchandiser", "TMS 跟单员")),
    DelayReportField("fill_in_date", "Fill-in Date", "follow_up", data_type="date", aliases=("Fill In Date", "填表日期")),
)

DETAIL_REASON_OPTIONS: tuple[DetailReasonOption, ...] = (
    DetailReasonOption("01    0001    T2/T3 MATERIAL / COMPONENT QUALITY ISSUE", 1),
    DetailReasonOption("01    0002    T2/T3 MATERIAL / COMPONENT WRONG OR DELAYED", 2),
    DetailReasonOption("01    0061    OTHER T2/T3 RELATED DELAY REASON", 61),
    DetailReasonOption("01    0161    SUBCONTRACTOR RELATED ISSUE", 161),
    DetailReasonOption("02    0006    FACTORY GENERAL CAPACITY PROBLEM", 6),
    DetailReasonOption("02    0007    PRODUCTION PROBLEM (UNRELATED TO CAPACITY OR QUALITY)", 7),
    DetailReasonOption("02    0008    QUALITY  PROBLEM (FACTORY)", 8),
    DetailReasonOption("02    0062    OTHER T1 RELATED DELAY REASON", 62),
    DetailReasonOption("02    0068    T1-MANAGED MATERIAL / COMPONENTS ISSUE", 68),
    DetailReasonOption("03    0000    IMPROVED / CHANGED BACK TO ON-TIME", 0),
    DetailReasonOption("03    0003    DESIGN / DEVELOPMENT / COMMERCIALIZATION DELAY", 3),
    DetailReasonOption("03    0046    DEMAND EXCEEDS TOOLING CAPACITY", 46),
    DetailReasonOption("03    0049    ADIDAS SYSTEM PROBLEM", 49),
    DetailReasonOption("03    0063    OTHER ADIDAS GOPS RELATED DELAY REASON", 63),
    DetailReasonOption("03    0074    LATE RE-ALLOCATION OR PRODUCT TRANSFER", 74),
    DetailReasonOption("03    0081    3PL/CARRIER RELATED DELAY REASON (OTHER THAN CY PORT OPENING)", 81),
    DetailReasonOption("03    0084    UNFORECASTED MATERIAL", 84),
    DetailReasonOption("03    0105    CRD  DELAY DUE TO PLANNED DATE COMPLIANCE", 105),
    DetailReasonOption("03    0174   DELAY CAUSED DUE TO REPRIORITIZATION", 174),
    DetailReasonOption("03    0328    CY PORT OPENING MISMATCHED WITH REQUESTED PODD", 328),
    DetailReasonOption("04    0004    LABEL / HANGTAG / VAS PROVIDED LATE BY CUSTOMER", 4),
    DetailReasonOption("04    0010    HOLD SHIPMENT - CUSTOMER REQUESTED OR APPROVED", 10),
    DetailReasonOption("04    0022    PRODUCTION SHIFT ADIDAS FREIGHT SCHEDULE", 22),
    DetailReasonOption("04    0027    EX-FACTORY DATE ADIDAS FREIGHT SCHEDULE", 27),
    DetailReasonOption("04    0032    LATE REQUEST FOR SWITCH / CHANGE / REPRIORITIZATION BY CUSTOMER", 32),
    DetailReasonOption("04    0047    LATE SHIPMENT CONF. / LATE CHANGE OF SHIP INSTR. BY CUSTOMER", 47),
    DetailReasonOption("04    0064    OTHER CUSTOMER RELATED DELAY REASON", 64),
    DetailReasonOption("04    0090    EARLY SHIPMENT - CUSTOMER REQUESTED OR APPROVED", 90),
    DetailReasonOption("04    0093    ORDER VOLUME TOO HIGH FOR STANDARD LEAD TIME", 93),
    DetailReasonOption("05    0083    NATURAL / MAN-MADE DISASTER", 83),
)

SUPPLIER_CONFIRMED_OPTIONS: tuple[str, ...] = ("Yes", "No", "Null")

_FIELD_BY_KEY = {field.key: field for field in DELAY_REPORT_FIELDS}
_REASON_BY_LABEL = {option.label: option for option in DETAIL_REASON_OPTIONS}
_REASON_BY_NORMALIZED_LABEL = {
    re.sub(r"\s+", " ", option.label).strip().casefold(): option
    for option in DETAIL_REASON_OPTIONS
}
_REASON_BY_CODE = {option.code: option for option in DETAIL_REASON_OPTIONS}
_DUPLICATE_MODES = {"append", "update", "skip"}


def _normalize_header(value: object) -> str:
    text = str(value or "").strip().casefold()
    return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", text)


_FIELD_ALIASES: dict[str, str] = {}
for _field in DELAY_REPORT_FIELDS:
    for _alias in (_field.label, *_field.aliases):
        _FIELD_ALIASES[_normalize_header(_alias)] = _field.key


def _display_text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _candidate_header_rows(worksheet: Any) -> list[dict[str, int]]:
    candidates: list[dict[str, int]] = []
    for row_index in range(1, min(worksheet.max_row, 25) + 1):
        values = [worksheet.cell(row_index, column).value for column in range(1, worksheet.max_column + 1)]
        nonempty = sum(value not in (None, "") for value in values)
        matches = sum(_normalize_header(value) in _FIELD_ALIASES for value in values if value not in (None, ""))
        if nonempty:
            candidates.append({"row": row_index, "matches": matches, "nonempty": nonempty})
    return sorted(candidates, key=lambda item: (item["matches"], item["nonempty"], -item["row"]), reverse=True)[:5]


def inspect_delay_report_workbook(
    path: str | Path,
    sheet_name: str | None = None,
    header_row: int | None = None,
) -> dict[str, Any]:
    workbook_path = Path(path)
    workbook = load_workbook(workbook_path, data_only=True, read_only=True)
    try:
        sheets = [
            {"name": worksheet.title, "max_row": worksheet.max_row, "max_column": worksheet.max_column}
            for worksheet in workbook.worksheets
        ]
        if not sheets:
            raise ValueError("Excel 文件中没有可读取的工作表")
        if sheet_name:
            if sheet_name not in workbook.sheetnames:
                raise ValueError(f"找不到工作表：{sheet_name}")
            worksheet = workbook[sheet_name]
        else:
            worksheet = max(
                workbook.worksheets,
                key=lambda sheet: (_candidate_header_rows(sheet)[0]["matches"] if _candidate_header_rows(sheet) else 0, sheet.max_column),
            )
        candidates = _candidate_header_rows(worksheet)
        selected_header_row = header_row or (candidates[0]["row"] if candidates else 1)
        if selected_header_row < 1 or selected_header_row > worksheet.max_row:
            raise ValueError("表头行超出工作表范围")
        headers: list[dict[str, Any]] = []
        suggestions: list[dict[str, Any]] = []
        used_targets: set[str] = set()
        for column_index in range(1, worksheet.max_column + 1):
            label = _display_text(worksheet.cell(selected_header_row, column_index).value)
            if not label:
                continue
            sample_value = ""
            for sample_row in range(selected_header_row + 1, min(worksheet.max_row, selected_header_row + 20) + 1):
                sample_value = _display_text(worksheet.cell(sample_row, column_index).value)
                if sample_value:
                    break
            headers.append({"index": column_index, "label": label, "sample_value": sample_value})
            normalized = _normalize_header(label)
            target_key = _FIELD_ALIASES.get(normalized)
            if target_key and target_key not in used_targets:
                field = _FIELD_BY_KEY[target_key]
                confidence = "exact" if normalized == _normalize_header(field.label) else "alias"
                suggestions.append(
                    {
                        "target_field": target_key,
                        "target_label": field.label,
                        "source_column": column_index,
                        "source_header": label,
                        "confidence": confidence,
                    }
                )
                used_targets.add(target_key)
        fingerprint_hasher = hashlib.sha256()
        fingerprint_hasher.update(workbook_path.read_bytes())
        fingerprint_hasher.update(worksheet.title.encode("utf-8"))
        fingerprint_hasher.update(str(selected_header_row).encode("ascii"))
        return {
            "sheets": sheets,
            "selected_sheet": {
                "name": worksheet.title,
                "header_row": selected_header_row,
                "max_row": worksheet.max_row,
                "max_column": worksheet.max_column,
                "headers": headers,
                "candidate_header_rows": candidates,
            },
            "suggestions": suggestions,
            "fingerprint": fingerprint_hasher.hexdigest(),
        }
    finally:
        workbook.close()


def _normalize_text(value: object) -> str:
    return _display_text(value)


def _normalize_decimal(value: object) -> str | None:
    if value in (None, ""):
        return None
    text = _display_text(value).replace(",", "")
    try:
        decimal_value = Decimal(text)
    except (InvalidOperation, ValueError) as exc:
        raise ValueError("不是有效数字") from exc
    normalized = format(decimal_value, "f")
    if "." in normalized:
        normalized = normalized.rstrip("0").rstrip(".")
    return normalized or "0"


def _normalize_integer(value: object) -> int | None:
    if value in (None, ""):
        return None
    try:
        decimal_value = Decimal(_display_text(value).replace(",", ""))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError("不是有效整数") from exc
    if decimal_value != decimal_value.to_integral_value():
        raise ValueError("不是有效整数")
    return int(decimal_value)


def _normalize_date(value: object) -> str | None:
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = _display_text(value)
    for date_format in ("%Y-%m-%d", "%Y/%m/%d", "%Y.%m.%d", "%m/%d/%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(text, date_format).date().isoformat()
        except ValueError:
            continue
    raise ValueError("不是可识别的日期")


def _normalize_supplier_confirmed(value: object) -> str:
    text = _display_text(value).casefold()
    if text in {"", "null", "none", "n/a", "na", "未确认"}:
        return "Null"
    if text in {"yes", "y", "true", "1", "是", "已确认"}:
        return "Yes"
    if text in {"no", "n", "false", "0", "否"}:
        return "No"
    raise ValueError("只支持 Yes、No 或 Null")


def _normalize_reason(value: object) -> str | None:
    text = _display_text(value)
    if not text:
        return None
    option = _REASON_BY_NORMALIZED_LABEL.get(re.sub(r"\s+", " ", text).strip().casefold())
    if option is None:
        raise ValueError("不是受支持的 Detail Reason")
    return option.label


def _normalize_field(field: DelayReportField, value: object) -> Any:
    if field.data_type == "decimal":
        return _normalize_decimal(value)
    if field.data_type == "integer":
        return _normalize_integer(value)
    if field.data_type == "date":
        return _normalize_date(value)
    if field.data_type == "reason":
        return _normalize_reason(value)
    if field.data_type == "supplier_confirmed":
        return _normalize_supplier_confirmed(value)
    return _normalize_text(value) or None


def _issue(code: str, message: str, row: int | None = None, field: str | None = None) -> dict[str, Any]:
    return {"code": code, "message": message, "row": row, "field": field}


def _validate_reason_pair(
    normalized_row: dict[str, Any],
    *,
    code_field: str,
    reason_field: str,
    row_number: int,
    errors: list[dict[str, Any]],
) -> None:
    code = normalized_row.get(code_field)
    reason = normalized_row.get(reason_field)
    if reason:
        expected_code = _REASON_BY_LABEL[reason].code
        if code is None:
            normalized_row[code_field] = expected_code
        elif code != expected_code:
            errors.append(
                _issue(
                    "reason_code_conflict",
                    f"{_FIELD_BY_KEY[code_field].label} 与 {_FIELD_BY_KEY[reason_field].label} 不一致",
                    row_number,
                    reason_field,
                )
            )
    elif code is not None:
        option = _REASON_BY_CODE.get(code)
        if option is None:
            errors.append(_issue("unsupported_reason_code", f"不支持的 DRC：{code}", row_number, code_field))
        else:
            normalized_row[reason_field] = option.label


def preview_delay_report_import(
    path: str | Path,
    *,
    sheet_name: str,
    header_row: int,
    mapping: Mapping[str, int],
    duplicate_mode: str,
    match_fields: Sequence[str],
) -> dict[str, Any]:
    if duplicate_mode not in _DUPLICATE_MODES:
        raise ValueError("重复数据处理方式无效")
    if "po_number" not in mapping:
        raise ValueError("必须映射 PO Number")
    unknown_fields = sorted(set(mapping) - set(_FIELD_BY_KEY))
    if unknown_fields:
        raise ValueError(f"存在未知目标字段：{', '.join(unknown_fields)}")
    if len(set(mapping.values())) != len(mapping):
        raise ValueError("同一个来源列不能重复映射")
    invalid_match_fields = [field for field in match_fields if field not in mapping]
    if duplicate_mode != "append" and (not match_fields or invalid_match_fields):
        raise ValueError("更新或跳过重复记录时，匹配字段必须已完成映射")

    formula_workbook = load_workbook(path, data_only=False, read_only=True)
    value_workbook = load_workbook(path, data_only=True, read_only=True)
    try:
        if sheet_name not in value_workbook.sheetnames:
            raise ValueError(f"找不到工作表：{sheet_name}")
        formula_sheet = formula_workbook[sheet_name]
        value_sheet = value_workbook[sheet_name]
        if header_row < 1 or header_row >= value_sheet.max_row + 1:
            raise ValueError("表头行超出工作表范围")
        source_columns = tuple(mapping.values())
        if any(column < 1 or column > value_sheet.max_column for column in source_columns):
            raise ValueError("字段映射的来源列超出工作表范围")
        max_source_column = max(source_columns)
        errors: list[dict[str, Any]] = []
        warnings: list[dict[str, Any]] = []
        normalized_rows: list[dict[str, Any]] = []
        preview_rows: list[dict[str, Any]] = []
        match_keys_seen: dict[tuple[Any, ...], int] = {}
        invalid_row_numbers: set[int] = set()

        formula_rows = formula_sheet.iter_rows(
            min_row=header_row + 1,
            max_row=value_sheet.max_row,
            max_col=max_source_column,
            values_only=True,
        )
        value_rows = value_sheet.iter_rows(
            min_row=header_row + 1,
            max_row=value_sheet.max_row,
            max_col=max_source_column,
            values_only=True,
        )
        for row_number, (formula_values, cached_values) in enumerate(
            zip(formula_rows, value_rows),
            start=header_row + 1,
        ):
            raw_values = {
                field_key: cached_values[source_column - 1]
                for field_key, source_column in mapping.items()
            }
            if all(value in (None, "") for value in raw_values.values()):
                continue
            normalized_row: dict[str, Any] = {}
            row_error_start = len(errors)
            for field_key, source_column in mapping.items():
                formula_value = formula_values[source_column - 1]
                cached_value = raw_values[field_key]
                if isinstance(formula_value, str) and formula_value.startswith("=") and cached_value is None:
                    errors.append(
                        _issue(
                            "formula_result_missing",
                            f"{_FIELD_BY_KEY[field_key].label} 的公式没有已保存计算结果",
                            row_number,
                            field_key,
                        )
                    )
                    normalized_row[field_key] = None
                    continue
                try:
                    normalized_row[field_key] = _normalize_field(_FIELD_BY_KEY[field_key], cached_value)
                except ValueError as exc:
                    errors.append(_issue("invalid_value", str(exc), row_number, field_key))
                    normalized_row[field_key] = None
            if not normalized_row.get("po_number"):
                errors.append(_issue("required_value_missing", "PO Number 不能为空", row_number, "po_number"))
            _validate_reason_pair(
                normalized_row,
                code_field="drc_new_lpd",
                reason_field="lpd_detail_reason",
                row_number=row_number,
                errors=errors,
            )
            _validate_reason_pair(
                normalized_row,
                code_field="drc_new_podd",
                reason_field="podd_detail_reason",
                row_number=row_number,
                errors=errors,
            )
            if duplicate_mode != "append":
                match_key = tuple(normalized_row.get(field) for field in match_fields)
                if any(value in (None, "") for value in match_key):
                    errors.append(_issue("empty_match_key", "匹配字段不能为空", row_number))
                elif match_key in match_keys_seen:
                    first_row = match_keys_seen[match_key]
                    errors.append(
                        _issue(
                            "duplicate_match_key",
                            f"匹配字段与第 {first_row} 行重复",
                            row_number,
                        )
                    )
                    invalid_row_numbers.add(first_row)
                else:
                    match_keys_seen[match_key] = row_number
            if len(errors) > row_error_start:
                invalid_row_numbers.add(row_number)
            normalized_rows.append(normalized_row)
            if len(preview_rows) < 20:
                preview_rows.append({"row_number": row_number, "values": normalized_row})

        total_rows = len(normalized_rows)
        invalid_rows = len(invalid_row_numbers)
        return {
            "commit_ready": not errors,
            "summary": {
                "total_rows": total_rows,
                "valid_rows": total_rows - invalid_rows,
                "error_rows": invalid_rows,
                "warning_rows": len({issue["row"] for issue in warnings if issue.get("row")}),
            },
            "rows": preview_rows,
            "errors": errors,
            "warnings": warnings,
            "normalized_rows": normalized_rows,
        }
    finally:
        formula_workbook.close()
        value_workbook.close()


def build_delay_report_workbook(rows: Iterable[Mapping[str, Any]]) -> bytes:
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "Delay Report"
    header_fill = PatternFill("solid", fgColor="DDEDEA")
    for column_index, field in enumerate(DELAY_REPORT_FIELDS, start=1):
        cell = worksheet.cell(1, column_index, field.label)
        cell.font = Font(bold=True, color="163047")
        cell.fill = header_fill
        cell.alignment = Alignment(vertical="center", wrap_text=True)
        worksheet.column_dimensions[cell.column_letter].width = min(max(len(field.label) + 3, 14), 38)
    for row_index, row in enumerate(rows, start=2):
        for column_index, field in enumerate(DELAY_REPORT_FIELDS, start=1):
            value = row.get(field.key)
            if value in (None, ""):
                continue
            if field.data_type == "date":
                value = datetime.strptime(str(value), "%Y-%m-%d").date() if not isinstance(value, (date, datetime)) else value
                worksheet.cell(row_index, column_index, value).number_format = "yyyy-mm-dd"
            elif field.data_type == "decimal":
                worksheet.cell(row_index, column_index, float(Decimal(str(value)))).number_format = "#,##0.##"
            else:
                worksheet.cell(row_index, column_index, value)
    worksheet.freeze_panes = "A2"
    worksheet.auto_filter.ref = f"A1:X{max(1, worksheet.max_row)}"
    output = BytesIO()
    workbook.save(output)
    workbook.close()
    return output.getvalue()
