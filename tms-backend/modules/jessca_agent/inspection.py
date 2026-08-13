from __future__ import annotations

import logging
from collections.abc import Sequence
from pathlib import Path

from openpyxl import load_workbook
from pypdf import PdfReader
from pypdf.errors import PdfReadError, PdfStreamError

from .schemas import InputInspection, InputRole, InspectedFile, StoredInput


REQUIRED_INPUT_ROLES: tuple[InputRole, ...] = ("invoice", "reference")
_WORKBOOK_EXTENSIONS = {".xlsx", ".xlsm"}


class InputBoundaryError(ValueError):
    """输入文件不属于当前本地运行的受信任目录。"""


def inspect_jessca_inputs(
    input_set_id: str,
    inputs: Sequence[StoredInput],
    run_inputs_dir: Path,
) -> InputInspection:
    """读取运行目录下文件的受限元数据，避免将业务数据交给模型。"""

    try:
        trusted_inputs_dir = run_inputs_dir.resolve(strict=True)
    except (OSError, RuntimeError) as error:
        raise InputBoundaryError("输入目录不可用。") from error
    if not trusted_inputs_dir.is_dir():
        raise InputBoundaryError("Jessca Agent 输入目录无效。")

    inspected_files = tuple(
        _inspect_stored_input(stored_input, trusted_inputs_dir)
        for stored_input in inputs
    )
    present_roles = {stored_input.role for stored_input in inputs}
    missing_inputs = tuple(role for role in REQUIRED_INPUT_ROLES if role not in present_roles)
    warnings = tuple(
        warning
        for inspected_file in inspected_files
        for warning in inspected_file.warnings
    )[:20]

    return InputInspection(
        input_set_id=input_set_id,
        files=inspected_files,
        missing_inputs=missing_inputs,
        warnings=warnings,
    )


def _inspect_stored_input(stored_input: StoredInput, trusted_inputs_dir: Path) -> InspectedFile:
    try:
        stored_path = stored_input.stored_path.resolve(strict=True)
    except (OSError, RuntimeError) as error:
        raise InputBoundaryError("输入文件不可用。") from error
    try:
        stored_path.relative_to(trusted_inputs_dir)
    except ValueError as error:
        raise InputBoundaryError("输入文件不属于当前运行目录。") from error
    if not stored_path.is_file():
        raise InputBoundaryError("输入文件不存在或不是常规文件。")

    extension = stored_path.suffix.lower()
    sheet_names: tuple[str, ...] = ()
    candidate_headers: tuple[str, ...] = ()
    page_count: int | None = None
    warnings: tuple[str, ...] = ()

    if extension in _WORKBOOK_EXTENSIONS:
        sheet_names, candidate_headers, warnings = _inspect_workbook(stored_path, extension)
    elif extension == ".pdf":
        page_count, warnings = _inspect_pdf(stored_path)
    elif extension == ".xls":
        warnings = ("旧版 .xls 文件仅提供安全元数据，完整业务校验仍由 Jessca 解析器处理。",)
    else:
        warnings = ("文件类型未提供内容检查，仅保留安全元数据。",)

    return InspectedFile(
        input_id=stored_input.input_id,
        role=stored_input.role,
        original_name=stored_input.original_name,
        extension=extension or ".bin",
        size_bytes=stored_input.size_bytes,
        sha256=stored_input.sha256,
        sheet_names=sheet_names,
        candidate_headers=candidate_headers,
        page_count=page_count,
        warnings=warnings,
    )


def _inspect_workbook(path: Path, extension: str) -> tuple[tuple[str, ...], tuple[str, ...], tuple[str, ...]]:
    workbook = None
    try:
        workbook = load_workbook(
            path,
            read_only=True,
            data_only=True,
            keep_vba=extension == ".xlsm",
        )
        sheet_names = tuple(worksheet.title[:128] for worksheet in workbook.worksheets[:10])
        candidate_headers = _find_candidate_headers(workbook.active)
        return sheet_names, candidate_headers, ()
    # OOXML/XML 解析器异常必须脱敏，不能把解析器细节或文件路径返回给模型。
    except Exception:
        return (), (), ("无法读取 Excel 安全元数据。",)
    finally:
        if workbook is not None:
            workbook.close()


def _find_candidate_headers(worksheet: object) -> tuple[str, ...]:
    for row in worksheet.iter_rows(min_row=1, max_row=30, values_only=True):  # type: ignore[attr-defined]
        header_values = tuple(
            value.strip()[:300]
            for value in row
            if isinstance(value, str) and value.strip()
        )
        if _is_recognized_header_row(header_values):
            return header_values[:20]
    return ()


def _is_recognized_header_row(values: tuple[str, ...]) -> bool:
    normalized_values = {" ".join(value.upper().split()) for value in values}
    known_fields = {
        "PO",
        "ARTICLE",
        "STYLE",
        "ARTICLE NO.",
        "STYLE NO.",
        "PRICE",
    }
    return len(normalized_values & known_fields) >= 2


def _inspect_pdf(path: Path) -> tuple[int | None, tuple[str, ...]]:
    reader_logger = logging.getLogger("pypdf._reader")
    previous_disabled = reader_logger.disabled
    try:
        reader_logger.disabled = True
        reader = PdfReader(path, strict=True)
        return len(reader.pages), ()
    except (OSError, ValueError, KeyError, PdfReadError, PdfStreamError):
        return None, ("无法读取 PDF 页数。",)
    finally:
        reader_logger.disabled = previous_disabled
