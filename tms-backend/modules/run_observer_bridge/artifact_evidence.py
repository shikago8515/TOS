from __future__ import annotations

import csv
import io
import json
import re
import zipfile
from collections.abc import Callable
from pathlib import PurePath
from typing import Any

from utils.minio_storage import get_object_response


MAX_STORED_FILE_BYTES = 20 * 1024 * 1024
MAX_UNCOMPRESSED_XLSX_BYTES = 64 * 1024 * 1024
MAX_PREVIEW_CHARS = 96 * 1024
MAX_TEXT_LINES = 1_200
MAX_EXCEL_SHEETS = 8
MAX_EXCEL_ROWS = 80
MAX_EXCEL_COLUMNS = 24

_SECRET_VALUE = re.compile(
    r"(?i)(?:\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|"
    r"(?:token|password|secret|api[_-]?key|cookie|authorization)\s*[=:]\s*[^\s,;]+|"
    r"([?&](?:token|sign|signature|password|secret|key)=)[^&#\s]+)"
)
_TEXT_EXTENSIONS = {".txt", ".log", ".json", ".jsonl", ".csv", ".tsv", ".xml", ".yaml", ".yml"}
_EXCEL_EXTENSIONS = {".xlsx", ".xlsm", ".xltx", ".xltm"}


class ArtifactEvidenceUnavailable(RuntimeError):
    """文件不能在当前安全预算内转换为云端分析证据。"""


def load_artifact_analysis_preview(file_record: dict[str, Any]) -> dict[str, Any]:
    """读取 TOS 已授权文件并生成受限、脱敏的文本证据。

    返回值只包含业务文件摘要，不包含 bucket、object key、绝对路径或签名地址。
    """

    try:
        content = _read_stored_file(file_record)
        return build_artifact_analysis_preview(file_record, content)
    except ArtifactEvidenceUnavailable as exc:
        return {
            "status": "unavailable",
            "reason": str(exc)[:128],
            "truncated": False,
            "text": "",
            "structure": {},
        }
    except Exception:
        # 存储或解析器异常不能阻断运行事件，但必须明确标记证据不完整。
        return {
            "status": "unavailable",
            "reason": "artifact_read_failed",
            "truncated": False,
            "text": "",
            "structure": {},
        }


def build_artifact_analysis_preview(
    file_record: dict[str, Any],
    content: bytes,
) -> dict[str, Any]:
    """把一个受信文件转换为云端模型可读的有界证据。"""

    file_name = _safe_file_name(file_record.get("original_filename"))
    content_type = str(file_record.get("content_type") or "").lower()
    suffix = PurePath(file_name).suffix.lower()
    if len(content) > MAX_STORED_FILE_BYTES:
        raise ArtifactEvidenceUnavailable("artifact_too_large")

    if suffix in _EXCEL_EXTENSIONS or "spreadsheetml" in content_type:
        text, structure, truncated = _extract_excel(content)
        kind = "excel"
    elif suffix in _TEXT_EXTENSIONS or _is_text_content_type(content_type):
        text, structure, truncated = _extract_text(content, suffix)
        kind = "structured-text" if suffix in {".json", ".jsonl", ".csv", ".tsv"} else "text"
    else:
        raise ArtifactEvidenceUnavailable("artifact_type_not_supported")

    safe_text = _redact(text)
    if len(safe_text) > MAX_PREVIEW_CHARS:
        safe_text = safe_text[:MAX_PREVIEW_CHARS]
        truncated = True
    return {
        "status": "ready",
        "kind": kind,
        "truncated": bool(truncated),
        "text": safe_text,
        "structure": structure,
    }


def trusted_artifact_payload(
    *,
    file_record: dict[str, Any],
    preview: dict[str, Any],
) -> dict[str, Any]:
    """由数据库元数据重建事件载荷，忽略浏览器传入的文件描述。"""

    file_id = str(file_record.get("id") or "")
    sha256 = str(file_record.get("sha256") or "").strip().lower()
    if not re.fullmatch(r"[a-f0-9]{64}", sha256):
        sha256 = ""
    return {
        "fileId": file_id,
        "artifactRef": f"tos-download-center:file:{file_id}",
        "displayName": _safe_file_name(file_record.get("original_filename")),
        "role": _safe_role(file_record.get("file_role")),
        "contentType": str(file_record.get("content_type") or "application/octet-stream")[:128],
        "size": max(0, int(file_record.get("file_size") or 0)),
        "sha256": sha256,
        "analysisPreview": preview,
    }


def _read_stored_file(
    file_record: dict[str, Any],
    response_factory: Callable[[str, str], Any] = get_object_response,
) -> bytes:
    declared_size = max(0, int(file_record.get("file_size") or 0))
    if declared_size > MAX_STORED_FILE_BYTES:
        raise ArtifactEvidenceUnavailable("artifact_too_large")
    response = response_factory(
        str(file_record.get("bucket") or ""),
        str(file_record.get("object_key") or ""),
    )
    content = bytearray()
    try:
        for chunk in response.stream(64 * 1024):
            content.extend(chunk)
            if len(content) > MAX_STORED_FILE_BYTES:
                raise ArtifactEvidenceUnavailable("artifact_too_large")
    finally:
        try:
            response.close()
        finally:
            release = getattr(response, "release_conn", None)
            if callable(release):
                release()
    return bytes(content)


def _extract_text(content: bytes, suffix: str) -> tuple[str, dict[str, Any], bool]:
    text = _decode_text(content)
    if suffix == ".json":
        try:
            parsed = json.loads(text)
            text = json.dumps(parsed, ensure_ascii=False, indent=2, default=str)
        except (ValueError, TypeError):
            pass
    elif suffix in {".csv", ".tsv"}:
        delimiter = "\t" if suffix == ".tsv" else ","
        rows: list[str] = []
        for index, row in enumerate(csv.reader(io.StringIO(text), delimiter=delimiter)):
            if index >= MAX_TEXT_LINES:
                break
            rows.append(" | ".join(str(cell)[:2_000] for cell in row[:MAX_EXCEL_COLUMNS]))
        text = "\n".join(rows)
    lines = text.splitlines()
    truncated = len(lines) > MAX_TEXT_LINES or len(text) > MAX_PREVIEW_CHARS
    selected = "\n".join(lines[:MAX_TEXT_LINES])[:MAX_PREVIEW_CHARS]
    return selected, {"lineCount": len(lines)}, truncated


def _extract_excel(content: bytes) -> tuple[str, dict[str, Any], bool]:
    _validate_xlsx_archive(content)
    from openpyxl import load_workbook

    workbook = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    parts: list[str] = []
    sheet_summaries: list[dict[str, Any]] = []
    truncated = len(workbook.sheetnames) > MAX_EXCEL_SHEETS
    try:
        for worksheet in list(workbook.worksheets)[:MAX_EXCEL_SHEETS]:
            parts.append(f"[工作表] {worksheet.title[:128]}")
            row_count = 0
            observed_columns = 0
            for row in worksheet.iter_rows(
                min_row=1,
                max_row=MAX_EXCEL_ROWS,
                max_col=MAX_EXCEL_COLUMNS,
                values_only=True,
            ):
                values = [_cell_text(value) for value in row]
                while values and not values[-1]:
                    values.pop()
                if not values:
                    continue
                row_count += 1
                observed_columns = max(observed_columns, len(values))
                parts.append(" | ".join(values))
                if sum(len(item) + 1 for item in parts) >= MAX_PREVIEW_CHARS:
                    truncated = True
                    break
            if int(worksheet.max_row or 0) > MAX_EXCEL_ROWS or int(worksheet.max_column or 0) > MAX_EXCEL_COLUMNS:
                truncated = True
            sheet_summaries.append(
                {
                    "name": worksheet.title[:128],
                    "rowsObserved": row_count,
                    "columnsObserved": observed_columns,
                    "declaredRows": min(int(worksheet.max_row or 0), 1_000_000),
                    "declaredColumns": min(int(worksheet.max_column or 0), 16_384),
                }
            )
            if sum(len(item) + 1 for item in parts) >= MAX_PREVIEW_CHARS:
                break
    finally:
        workbook.close()
    return "\n".join(parts)[:MAX_PREVIEW_CHARS], {"sheets": sheet_summaries}, truncated


def _validate_xlsx_archive(content: bytes) -> None:
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            total = sum(max(0, int(item.file_size)) for item in archive.infolist())
            if total > MAX_UNCOMPRESSED_XLSX_BYTES:
                raise ArtifactEvidenceUnavailable("artifact_archive_too_large")
    except zipfile.BadZipFile as exc:
        raise ArtifactEvidenceUnavailable("artifact_format_invalid") from exc


def _decode_text(content: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return content.decode(encoding)
        except UnicodeDecodeError:
            continue
    return content.decode("utf-8", errors="replace")


def _cell_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list, tuple)):
        return json.dumps(value, ensure_ascii=False, default=str)[:2_000]
    return str(value).replace("\r", " ").replace("\n", " ")[:2_000]


def _redact(value: str) -> str:
    return _SECRET_VALUE.sub("[redacted]", str(value))


def _safe_file_name(value: Any) -> str:
    raw = str(value or "artifact").replace("\\", "/")
    name = raw.rsplit("/", 1)[-1].strip() or "artifact"
    return re.sub(r"[\x00-\x1f]", "", name)[:255] or "artifact"


def _safe_role(value: Any) -> str:
    role = str(value or "result").strip().lower()
    return role if re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", role) else "result"


def _is_text_content_type(value: str) -> bool:
    return value.startswith("text/") or any(
        marker in value for marker in ("json", "xml", "yaml", "csv")
    )
