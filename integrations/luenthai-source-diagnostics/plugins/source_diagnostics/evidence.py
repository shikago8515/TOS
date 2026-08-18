"""Lease-scoped business evidence materialization for local analysis only."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import mimetypes
import re
import tempfile
import zipfile
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator
from xml.etree import ElementTree

from .job_contract import failure_evidence
from .transport import ObserverTransport, TransportError


_FILE_ID = re.compile(r"^[1-9][0-9]{0,18}$")
_SHA256 = re.compile(r"^[a-f0-9]{64}$")
_MAX_FILES = 128
_MAX_FILE_BYTES = 100 * 1024 * 1024
_MAX_TOTAL_BYTES = 256 * 1024 * 1024
_MAX_PARSE_BYTES = 2 * 1024 * 1024
_MAX_TEXT_CHARS = 40_000
_MAX_ARCHIVE_MEMBER_BYTES = 8 * 1024 * 1024
_TEXT_EXTENSIONS = {
    ".txt", ".log", ".json", ".jsonl", ".csv", ".tsv", ".xml",
    ".yaml", ".yml", ".md", ".html", ".htm",
}


def _decode(value: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gb18030", "utf-16"):
        try:
            return value.decode(encoding)
        except UnicodeError:
            continue
    return value.decode("utf-8", errors="replace")


def _bounded_lines(text: str, limit: int = _MAX_TEXT_CHARS) -> str:
    output = "\n".join(line[:4_000] for line in str(text).splitlines()[:1_000])
    return output[:limit]


def _archive_member(archive: zipfile.ZipFile, name: str) -> bytes:
    try:
        info = archive.getinfo(name)
    except KeyError:
        return b""
    if info.file_size > _MAX_ARCHIVE_MEMBER_BYTES:
        return b""
    with archive.open(info, "r") as handle:
        return handle.read(_MAX_ARCHIVE_MEMBER_BYTES + 1)[:_MAX_ARCHIVE_MEMBER_BYTES]


def _xlsx_text(path: Path) -> str:
    rows: list[str] = []
    with zipfile.ZipFile(path) as archive:
        shared: list[str] = []
        raw_shared = _archive_member(archive, "xl/sharedStrings.xml")
        if raw_shared:
            root = ElementTree.fromstring(raw_shared)
            for item in root.iter():
                if item.tag.endswith("}si"):
                    shared.append("".join(node.text or "" for node in item.iter() if node.tag.endswith("}t")))
        sheets = sorted(
            name for name in archive.namelist()
            if re.fullmatch(r"xl/worksheets/sheet[0-9]+\.xml", name)
        )[:20]
        for sheet_name in sheets:
            raw = _archive_member(archive, sheet_name)
            if not raw:
                continue
            root = ElementTree.fromstring(raw)
            for row in root.iter():
                if not row.tag.endswith("}row"):
                    continue
                values: list[str] = []
                for cell in list(row)[:100]:
                    if not cell.tag.endswith("}c"):
                        continue
                    cell_type = cell.attrib.get("t")
                    raw_value = ""
                    for node in cell.iter():
                        if node.tag.endswith("}v") or node.tag.endswith("}t"):
                            raw_value += node.text or ""
                    if cell_type == "s" and raw_value.isdigit():
                        index = int(raw_value)
                        raw_value = shared[index] if 0 <= index < len(shared) else raw_value
                    values.append(raw_value[:1_000])
                if values:
                    rows.append("\t".join(values))
                if len(rows) >= 500:
                    break
            if len(rows) >= 500:
                break
    return _bounded_lines("\n".join(rows))


def _docx_text(path: Path) -> str:
    with zipfile.ZipFile(path) as archive:
        raw = _archive_member(archive, "word/document.xml")
    if not raw:
        return ""
    root = ElementTree.fromstring(raw)
    paragraphs: list[str] = []
    for paragraph in root.iter():
        if paragraph.tag.endswith("}p"):
            value = "".join(
                node.text or "" for node in paragraph.iter() if node.tag.endswith("}t")
            ).strip()
            if value:
                paragraphs.append(value)
        if len(paragraphs) >= 1_000:
            break
    return _bounded_lines("\n".join(paragraphs))


def _csv_text(raw: bytes, delimiter: str) -> str:
    rows: list[str] = []
    reader = csv.reader(io.StringIO(_decode(raw)), delimiter=delimiter)
    for row in reader:
        rows.append("\t".join(str(value)[:1_000] for value in row[:100]))
        if len(rows) >= 500:
            break
    return _bounded_lines("\n".join(rows))


def extract_evidence_text(path: Path, file_name: str, content_type: str) -> tuple[str, str]:
    """Return bounded local text and the parser label; never returns a path."""

    suffix = Path(file_name).suffix.casefold()
    if suffix == ".xlsx":
        try:
            return _xlsx_text(path), "xlsx"
        except (OSError, ValueError, zipfile.BadZipFile, ElementTree.ParseError):
            return "", "xlsx-unreadable"
    if suffix == ".docx":
        try:
            return _docx_text(path), "docx"
        except (OSError, ValueError, zipfile.BadZipFile, ElementTree.ParseError):
            return "", "docx-unreadable"
    if suffix == ".pdf" or content_type == "application/pdf":
        return "", "pdf-ignored"
    raw = path.read_bytes()[:_MAX_PARSE_BYTES]
    if suffix == ".csv":
        return _csv_text(raw, ","), "csv"
    if suffix == ".tsv":
        return _csv_text(raw, "\t"), "tsv"
    if suffix in _TEXT_EXTENSIONS or content_type.startswith("text/") or content_type.endswith("+json"):
        return _bounded_lines(_decode(raw)), "text"
    if suffix == ".json" or content_type == "application/json":
        try:
            return _bounded_lines(json.dumps(json.loads(_decode(raw)), ensure_ascii=False)), "json"
        except ValueError:
            return _bounded_lines(_decode(raw)), "json-unreadable"
    return "", "metadata-only"


def _safe_file(value: Any) -> dict[str, Any] | None:
    item = value if isinstance(value, dict) else {}
    file_id = str(item.get("fileId") or "").strip()
    reference = str(item.get("refId") or "").strip()
    if not _FILE_ID.fullmatch(file_id) or reference != f"tos-download-center:file:{file_id}":
        return None
    file_name = re.split(r"[\\/]", str(item.get("fileName") or "business-file"))[-1][:255]
    size = item.get("size")
    declared_size = size if isinstance(size, int) and not isinstance(size, bool) else 0
    digest = str(item.get("sha256") or "").strip().lower()
    return {
        "fileId": file_id,
        "fileName": file_name or "business-file",
        "role": str(item.get("role") or "result")[:64],
        "contentType": str(item.get("contentType") or mimetypes.guess_type(file_name)[0] or "application/octet-stream")[:128],
        "size": max(0, declared_size),
        "sha256": digest if _SHA256.fullmatch(digest) else "",
    }


@contextmanager
def materialized_evidence(
    transport: ObserverTransport,
    job: dict[str, Any],
    *,
    agent_id: str,
    lease_id: str,
) -> Iterator[list[dict[str, Any]]]:
    """Download and parse run-scoped evidence, then remove every raw file."""

    documents: list[dict[str, Any]] = []
    diagnostic_lines = failure_evidence(job).get("diagnosticEvidence") or []
    if diagnostic_lines:
        documents.append({
            "fileId": "diagnostic-log",
            "fileName": "runtime-diagnostics.log",
            "role": "diagnostic_log",
            "contentType": "text/plain",
            "size": len("\n".join(diagnostic_lines).encode("utf-8")),
            "sha256": hashlib.sha256("\n".join(diagnostic_lines).encode("utf-8")).hexdigest(),
            "parser": "diagnostic-log",
            "text": _bounded_lines("\n".join(diagnostic_lines)),
            "status": "ready",
        })
    with tempfile.TemporaryDirectory(prefix="luenthai-evidence-") as temp:
        root = Path(temp)
        downloaded_total = 0
        for raw in list(job.get("evidenceFiles") or [])[:_MAX_FILES]:
            item = _safe_file(raw)
            if item is None:
                continue
            if (
                item["contentType"].casefold() == "application/pdf"
                or item["fileName"].casefold().endswith(".pdf")
            ):
                continue
            document = dict(item)
            document.update({"parser": "none", "text": "", "status": "failed"})
            if item["size"] > _MAX_FILE_BYTES:
                document["error"] = "file exceeds the local evidence limit"
                documents.append(document)
                continue
            remaining = _MAX_TOTAL_BYTES - downloaded_total
            if remaining <= 0 or (item["size"] and item["size"] > remaining):
                document["error"] = "investigation evidence exceeds the local total limit"
                documents.append(document)
                continue
            safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", item["fileName"])[-180:]
            destination = root / f"evidence-{item['fileId']}-{safe_name or 'file'}"
            try:
                downloaded = transport.download_evidence_file(
                    str(job.get("jobId") or job.get("id") or ""),
                    item["fileId"],
                    agent_id=agent_id,
                    lease_id=lease_id,
                    destination=destination,
                    max_bytes=min(_MAX_FILE_BYTES, remaining),
                )
                downloaded_total += int(downloaded["size"] or 0)
                if item["size"] and downloaded["size"] != item["size"]:
                    raise TransportError("evidence file size does not match the job manifest")
                if item["sha256"] and downloaded["sha256"] != item["sha256"]:
                    raise TransportError("evidence file checksum does not match the job manifest")
                text, parser = extract_evidence_text(
                    destination, item["fileName"], item["contentType"]
                )
                document.update({
                    "size": downloaded["size"],
                    "sha256": downloaded["sha256"],
                    "parser": parser,
                    "text": text,
                    "localPath": str(destination),
                    "status": "ready",
                })
            except Exception as exc:
                document["error"] = str(exc)[:500]
            documents.append(document)
        yield documents


def safe_evidence_prompt(documents: list[dict[str, Any]]) -> str:
    """Serialize only bounded, path-free evidence for a loopback model."""

    payload = []
    for item in documents[:_MAX_FILES + 1]:
        payload.append({
            key: item.get(key)
            for key in (
                "fileId", "fileName", "role", "contentType", "size", "sha256",
                "parser", "status", "error", "text",
            )
            if item.get(key) not in (None, "")
        })
    return json.dumps(payload, ensure_ascii=False)[:240_000]
