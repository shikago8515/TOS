# -*- coding: utf-8 -*-
"""Shared Excel header detection and diagnostics helpers."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

from openpyxl.workbook.workbook import Workbook
from openpyxl.worksheet.worksheet import Worksheet


HeaderNormalizer = Callable[[Any], str]
HeaderRequirement = str | Sequence[str]
MetadataMissingReader = Callable[[Worksheet], Sequence[str]]

MAX_DIAGNOSTIC_SHEETS = 10
MAX_DIAGNOSTIC_HEADERS = 20


class HeaderDetectionError(ValueError):
    """Raised when a workbook/sheet does not contain the required headers."""


@dataclass(frozen=True)
class HeaderScanResult:
    sheet_name: str
    header_row: int
    columns: Dict[str, int]
    missing_headers: Tuple[str, ...]
    matched_count: int
    required_count: int
    sheet_state: str = "visible"


@dataclass(frozen=True)
class HeaderCandidateDiagnostic:
    sheet_name: str
    sheet_state: str
    best_row: int
    matched_count: int
    required_count: int
    missing_headers: Tuple[str, ...]
    metadata_missing: Tuple[str, ...] = ()


@dataclass(frozen=True)
class _RequirementSpec:
    display: str
    primary_key: str
    aliases: Tuple[str, ...]


def normalize_whitespace_header(value: Any) -> str:
    """Normalize header text without changing field semantics."""

    if value is None:
        return ""
    text = str(value).replace("\u00a0", " ").strip()
    if text.lower() in {"none", "nan", "nat"}:
        return ""
    return " ".join(text.split()).lower()


def normalize_compact_header(value: Any) -> str:
    """Normalize headers that ignore whitespace and asterisks but keep punctuation."""

    text = normalize_whitespace_header(value).upper()
    return re.sub(r"[\s*]+", "", text)


def normalize_alnum_header(value: Any) -> str:
    """Normalize headers by keeping only alphanumeric characters."""

    return "".join(char for char in normalize_whitespace_header(value) if char.isalnum())


def format_available_sheets(
    file_label: str,
    sheet_names: Sequence[str],
    *,
    limit: int = MAX_DIAGNOSTIC_SHEETS,
) -> str:
    shown = list(sheet_names[:limit])
    suffix = f"；仅显示前 {limit} 个 sheet" if len(sheet_names) > limit else ""
    return f"{file_label} 可用 sheet：{', '.join(shown)}{suffix}"


def _coerce_requirements(
    required_headers: Sequence[HeaderRequirement],
    normalizer: HeaderNormalizer,
) -> List[_RequirementSpec]:
    specs: List[_RequirementSpec] = []
    for requirement in required_headers:
        if isinstance(requirement, str):
            aliases = (requirement,)
        else:
            aliases = tuple(str(alias) for alias in requirement)
        display = aliases[0] if aliases else ""
        specs.append(
            _RequirementSpec(
                display=display,
                primary_key=normalizer(display),
                aliases=tuple(
                    normalized
                    for alias in aliases
                    for normalized in [normalizer(alias)]
                    if normalized
                ),
            )
        )
    return specs


def _truncate_headers(headers: Sequence[str], *, limit: int = MAX_DIAGNOSTIC_HEADERS) -> Tuple[str, ...]:
    if len(headers) <= limit:
        return tuple(headers)
    return tuple(headers[:limit]) + (f"...等 {len(headers)} 个字段",)


def _scan_rows_best(
    rows: Sequence[Sequence[Any]],
    required_headers: Sequence[HeaderRequirement],
    *,
    sheet_name: str,
    max_scan_rows: int,
    normalizer: HeaderNormalizer,
    sheet_state: str = "visible",
) -> Tuple[Optional[HeaderScanResult], HeaderCandidateDiagnostic]:
    specs = _coerce_requirements(required_headers, normalizer)
    required_count = len(specs)
    best_row = 0
    best_matched_count = -1
    best_missing: Tuple[str, ...] = tuple(spec.display for spec in specs)

    for row_offset, values in enumerate(rows[:max_scan_rows], start=1):
        header_map: Dict[str, int] = {}
        for column_index, value in enumerate(values, start=1):
            header_key = normalizer(value)
            if header_key and header_key not in header_map:
                header_map[header_key] = column_index

        columns: Dict[str, int] = {}
        missing: List[str] = []
        for spec in specs:
            matched_column = next((header_map[alias] for alias in spec.aliases if alias in header_map), None)
            if matched_column is None:
                missing.append(spec.display)
            else:
                columns[spec.primary_key] = matched_column

        matched_count = required_count - len(missing)
        if matched_count > best_matched_count:
            best_row = row_offset
            best_matched_count = matched_count
            best_missing = tuple(missing)
        if not missing:
            result = HeaderScanResult(
                sheet_name=sheet_name,
                header_row=row_offset,
                columns=columns,
                missing_headers=(),
                matched_count=matched_count,
                required_count=required_count,
                sheet_state=sheet_state,
            )
            diagnostic = HeaderCandidateDiagnostic(
                sheet_name=sheet_name,
                sheet_state=sheet_state,
                best_row=row_offset,
                matched_count=matched_count,
                required_count=required_count,
                missing_headers=(),
            )
            return result, diagnostic

    diagnostic = HeaderCandidateDiagnostic(
        sheet_name=sheet_name,
        sheet_state=sheet_state,
        best_row=best_row,
        matched_count=max(best_matched_count, 0),
        required_count=required_count,
        missing_headers=_truncate_headers(best_missing),
    )
    return None, diagnostic


def scan_rows_for_header(
    rows: Sequence[Sequence[Any]],
    required_headers: Sequence[HeaderRequirement],
    *,
    sheet_name: str = "Sheet1",
    file_label: str = "",
    role_label: str = "Excel",
    max_scan_rows: int = 30,
    normalizer: HeaderNormalizer = normalize_whitespace_header,
) -> HeaderScanResult:
    result, diagnostic = _scan_rows_best(
        rows,
        required_headers,
        sheet_name=sheet_name,
        max_scan_rows=max_scan_rows,
        normalizer=normalizer,
    )
    if result is not None:
        return result
    raise HeaderDetectionError(
        _format_header_detection_error(
            file_label=file_label,
            role_label=role_label,
            diagnostics=[diagnostic],
        )
    )


def scan_openpyxl_sheet_for_header(
    ws: Worksheet,
    required_headers: Sequence[HeaderRequirement],
    *,
    max_scan_rows: int = 30,
    normalizer: HeaderNormalizer = normalize_whitespace_header,
) -> HeaderScanResult:
    rows = _read_openpyxl_scan_rows(ws, max_scan_rows)
    result, diagnostic = _scan_rows_best(
        rows,
        required_headers,
        sheet_name=ws.title,
        max_scan_rows=max_scan_rows,
        normalizer=normalizer,
        sheet_state=getattr(ws, "sheet_state", "visible"),
    )
    if result is not None:
        return result
    raise HeaderDetectionError(
        _format_header_detection_error(
            file_label="",
            role_label="Excel",
            diagnostics=[diagnostic],
        )
    )


def locate_openpyxl_header(
    workbook: Workbook,
    required_headers: Sequence[HeaderRequirement],
    *,
    file_label: str,
    role_label: str,
    preferred_sheet_names: Sequence[str] = (),
    max_scan_rows: int = 30,
    normalizer: HeaderNormalizer = normalize_whitespace_header,
    metadata_missing_reader: Optional[MetadataMissingReader] = None,
) -> HeaderScanResult:
    diagnostics: List[HeaderCandidateDiagnostic] = []
    for ws in _ordered_worksheets(workbook, preferred_sheet_names):
        if hasattr(ws, "reset_dimensions"):
            ws.reset_dimensions()
        rows = _read_openpyxl_scan_rows(ws, max_scan_rows)
        result, diagnostic = _scan_rows_best(
            rows,
            required_headers,
            sheet_name=ws.title,
            max_scan_rows=max_scan_rows,
            normalizer=normalizer,
            sheet_state=getattr(ws, "sheet_state", "visible"),
        )
        metadata_missing = tuple(metadata_missing_reader(ws)) if metadata_missing_reader else ()
        if result is not None and not metadata_missing:
            return result

        diagnostics.append(
            HeaderCandidateDiagnostic(
                sheet_name=diagnostic.sheet_name,
                sheet_state=diagnostic.sheet_state,
                best_row=diagnostic.best_row,
                matched_count=diagnostic.matched_count,
                required_count=diagnostic.required_count,
                missing_headers=diagnostic.missing_headers,
                metadata_missing=metadata_missing,
            )
        )

    raise HeaderDetectionError(
        _format_header_detection_error(
            file_label=file_label,
            role_label=role_label,
            diagnostics=diagnostics,
        )
    )


def _ordered_worksheets(workbook: Workbook, preferred_sheet_names: Sequence[str]) -> List[Worksheet]:
    ordered: List[Worksheet] = []
    seen: set[str] = set()

    def add_sheet(ws: Worksheet) -> None:
        if ws.title not in seen:
            ordered.append(ws)
            seen.add(ws.title)

    for sheet_name in preferred_sheet_names:
        if sheet_name in workbook.sheetnames:
            add_sheet(workbook[sheet_name])

    active = workbook.active
    if active is not None:
        add_sheet(active)

    for ws in workbook.worksheets:
        if getattr(ws, "sheet_state", "visible") == "visible":
            add_sheet(ws)

    for ws in workbook.worksheets:
        if getattr(ws, "sheet_state", "visible") != "visible":
            add_sheet(ws)

    return ordered


def _read_openpyxl_scan_rows(ws: Worksheet, max_scan_rows: int) -> List[List[Any]]:
    max_column = getattr(ws, "max_column", None)
    max_row = getattr(ws, "max_row", None)
    if max_column:
        row_limit = min(max_row or max_scan_rows, max_scan_rows)
        return [
            [ws.cell(row=row_index, column=column_index).value for column_index in range(1, max_column + 1)]
            for row_index in range(1, row_limit + 1)
        ]
    return [
        list(row)
        for row in ws.iter_rows(
            min_row=1,
            max_row=max_scan_rows,
            values_only=True,
        )
    ]


def _format_header_detection_error(
    *,
    file_label: str,
    role_label: str,
    diagnostics: Sequence[HeaderCandidateDiagnostic],
) -> str:
    prefix_parts = [part for part in [file_label, role_label] if part]
    prefix = " / ".join(prefix_parts) or "Excel"
    shown = list(diagnostics[:MAX_DIAGNOSTIC_SHEETS])
    candidate_text = "；".join(_format_candidate_diagnostic(candidate) for candidate in shown)
    if len(diagnostics) > MAX_DIAGNOSTIC_SHEETS:
        candidate_text += f"；仅显示前 {MAX_DIAGNOSTIC_SHEETS} 个候选"
    return f"{prefix} 未找到可用表头；候选 sheet：{candidate_text}"


def _format_candidate_diagnostic(candidate: HeaderCandidateDiagnostic) -> str:
    state = "" if candidate.sheet_state == "visible" else f" ({candidate.sheet_state})"
    notes: List[str] = []
    if candidate.metadata_missing:
        notes.append("缺少 " + ", ".join(candidate.metadata_missing))
    if candidate.missing_headers:
        notes.append("缺少表头 " + ", ".join(candidate.missing_headers))
    else:
        notes.append("表头完整")
    if candidate.best_row:
        notes.append(
            f"最接近第 {candidate.best_row} 行匹配 {candidate.matched_count}/{candidate.required_count}"
        )
    return f"{candidate.sheet_name}{state}: {'；'.join(notes)}"
