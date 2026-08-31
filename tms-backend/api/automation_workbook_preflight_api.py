from __future__ import annotations

import base64
import binascii
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from modules.automation_workbook_preflight import (
    WorkbookPreflightError,
    validate_automation_workbook,
)
from utils.request_identity import require_portal_data_scope


MAX_WORKBOOK_BYTES = 64 * 1024 * 1024
MAX_BASE64_LENGTH = ((MAX_WORKBOOK_BYTES + 2) // 3) * 4 + 4096

router = APIRouter(
    prefix="/automation",
    tags=["Automation Workbook Preflight"],
    dependencies=[Depends(require_portal_data_scope)],
)


class WorkbookPreflightPayload(BaseModel):
    automationId: str = Field(min_length=1, max_length=128)
    fileBase64: str = Field(min_length=1)
    fileName: str = Field(min_length=1, max_length=255)
    sheetName: str = Field(default="", max_length=255)


@router.post("/workbook-preflight")
async def preflight_workbook(payload: WorkbookPreflightPayload) -> dict[str, Any]:
    suffix = Path(payload.fileName).suffix.lower()
    if suffix not in {".xls", ".xlsx", ".xlsm"}:
        raise HTTPException(status_code=400, detail="Excel 前置校验仅支持 .xls / .xlsx / .xlsm 文件。")

    encoded = payload.fileBase64.strip()
    if encoded.lower().startswith("data:") and ";base64," in encoded.lower():
        encoded = encoded.split(",", 1)[1]
    if len(encoded) > MAX_BASE64_LENGTH:
        raise HTTPException(status_code=413, detail="Excel 文件超过 64 MB 单文件上限，无法执行前置校验。")
    try:
        content = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Excel 文件编码无效，请重新选择原始文件上传。") from exc
    if not content:
        raise HTTPException(status_code=400, detail="Excel 文件内容为空，请重新上传。")
    if len(content) > MAX_WORKBOOK_BYTES:
        raise HTTPException(status_code=413, detail="Excel 文件超过 64 MB 单文件上限，无法执行前置校验。")

    try:
        return await run_in_threadpool(
            validate_automation_workbook,
            automation_id=payload.automationId,
            content=content,
            filename=payload.fileName,
            sheet_name=payload.sheetName,
        )
    except WorkbookPreflightError as exc:
        detail: dict[str, Any] = {
            "message": str(exc),
            "code": exc.code,
        }
        if exc.validation is not None:
            detail["validation"] = exc.validation
        raise HTTPException(status_code=400, detail=detail) from exc
