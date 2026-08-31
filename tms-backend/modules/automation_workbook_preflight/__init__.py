from __future__ import annotations

from typing import Any

from .common import WorkbookPreflightError, read_workbook, select_sheet
from .scan_validator import PROFILE_LABELS, validate_scan_workbook
from .tc_inv_validator import validate_tc_inv_workbook
from .xo_tc_inv_validator import select_xo_sheet, validate_xo_tc_inv_workbook


SCAN_AUTOMATION_IDS = frozenset(PROFILE_LABELS)
SUPPORTED_AUTOMATION_IDS = SCAN_AUTOMATION_IDS | {
    "tc-inv-automation",
    "xo-tc-inv-automation",
}


def validate_automation_workbook(
    *,
    automation_id: str,
    content: bytes,
    filename: str,
    sheet_name: str = "",
) -> dict[str, Any]:
    normalized_id = str(automation_id or "").strip()
    if normalized_id not in SUPPORTED_AUTOMATION_IDS:
        raise WorkbookPreflightError(
            f"当前自动化模块不支持 Excel 前置校验：{normalized_id or '未提供模块 ID'}。",
            code="WORKBOOK_PREFLIGHT_AUTOMATION_UNSUPPORTED",
        )

    worksheets = read_workbook(content, filename)
    if normalized_id in SCAN_AUTOMATION_IDS:
        validation = validate_scan_workbook(select_sheet(worksheets, sheet_name), normalized_id)
        message = (
            f"{PROFILE_LABELS.get(normalized_id, normalized_id)} Excel 前置校验通过，"
            f"共 {validation['rowCount']} 行业务数据。"
        )
    elif normalized_id == "tc-inv-automation":
        validation = validate_tc_inv_workbook(select_sheet(worksheets, sheet_name))
        message = (
            f"TC INV Excel 前置校验通过，共 {validation['invoiceCount']} 张发票、"
            f"{validation['rowCount']} 行数据。"
        )
    else:
        sheet, header = select_xo_sheet(worksheets, sheet_name)
        validation = validate_xo_tc_inv_workbook(sheet, header)
        message = (
            f"XO TC INV Excel 前置校验通过，共 {validation['invoiceCount']} 张发票、"
            f"{validation['rowCount']} 行数据。"
        )

    return {
        "ok": True,
        "preflightOnly": True,
        "message": message,
        "validation": validation,
    }


__all__ = [
    "SUPPORTED_AUTOMATION_IDS",
    "WorkbookPreflightError",
    "validate_automation_workbook",
]
