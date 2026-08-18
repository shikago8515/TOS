"""受控附件元数据检查与确定性文档类型分类。"""

from __future__ import annotations

import base64
import zlib
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from openpyxl import load_workbook
from pypdf import PdfReader
import xlrd
from xlrd.book import Book

from modules.tos_agent.schemas import AttachmentClassification, DocumentType, StoredAttachment
from utils.excel_header_detection import normalize_whitespace_header


_OPENPYXL_EXTENSIONS = frozenset({".xlsx", ".xlsm"})
ALLOWED_EXCEL_EXTENSIONS = frozenset({".xls", *_OPENPYXL_EXTENSIONS})
_PDF_EXTENSION = ".pdf"
_MAX_SHEETS = 10
_MAX_CANDIDATE_HEADERS = 20
_MAX_HEADER_SCAN_ROWS = 20
_MAX_HEADER_SCAN_COLUMNS = 100
_MAX_PDF_PAGES = 3
_MAX_PDF_PAGE_CONTENT_BYTES = 64 * 1024
_MAX_PDF_CUMULATIVE_CONTENT_BYTES = 128 * 1024
_MAX_PDF_TEXT_CHARACTERS = 20_000
_MAX_INSPECTABLE_FILE_BYTES = 25 * 1024 * 1024
_MINIMUM_MATCHED_MARKERS = 3


class UnsupportedAttachmentError(ValueError):
    """附件扩展名不属于受控检查范围。"""


class PdfContentLimitError(ValueError):
    """PDF 页面内容流超出受控提取资源边界。"""


@dataclass(frozen=True)
class FileObservation:
    """仅包含可安全交给后续受监督流程的结构性附件证据。"""

    attachment_id: str
    safe_name: str
    extension: str
    sheet_names: tuple[str, ...] = ()
    candidate_headers: tuple[str, ...] = ()
    text_markers: tuple[str, ...] = ()
    warnings: tuple[str, ...] = ()

    def as_safe_mapping(self) -> dict[str, object]:
        """返回不含原始单元格内容、PDF 正文或内部路径的观测值。"""

        return {
            "attachment_id": self.attachment_id,
            "safe_name": self.safe_name,
            "extension": self.extension,
            "sheet_names": self.sheet_names,
            "candidate_headers": self.candidate_headers,
            "text_markers": self.text_markers,
            "warnings": self.warnings,
        }


@dataclass(frozen=True)
class DocumentRule:
    document_type: DocumentType
    markers: frozenset[str]
    minimum_matches: int
    strong_evidence_markers: frozenset[str]
    minimum_strong_matches: int


_DOCUMENT_RULES: tuple[DocumentRule, ...] = (
    DocumentRule(
        "invoice",
        frozenset({"invoice no", "invoice date", "amount"}),
        _MINIMUM_MATCHED_MARKERS,
        frozenset({"invoice no", "invoice date", "amount"}),
        3,
    ),
    DocumentRule(
        "reference",
        frozenset({"article no", "style no", "price"}),
        _MINIMUM_MATCHED_MARKERS,
        frozenset({"article no", "style no", "price"}),
        3,
    ),
    DocumentRule(
        "packing_list",
        frozenset({"packing list", "carton", "gross weight", "net weight"}),
        _MINIMUM_MATCHED_MARKERS,
        frozenset({"packing list", "carton"}),
        2,
    ),
    DocumentRule(
        "tc_invoice",
        frozenset({"tax invoice", "invoice no", "total amount"}),
        _MINIMUM_MATCHED_MARKERS,
        frozenset({"tax invoice", "total amount"}),
        2,
    ),
)
_CONTROLLED_MARKERS = frozenset(marker for rule in _DOCUMENT_RULES for marker in rule.markers)
_CONTROLLED_MARKER_ORDER = (
    "packing list",
    "carton",
    "gross weight",
    "net weight",
    "tax invoice",
    "invoice no",
    "total amount",
    "invoice date",
    "amount",
    "article no",
    "style no",
    "price",
)
_MARKER_ALIASES: dict[str, str] = {
    "invoice number": "invoice no",
    "invoice no.": "invoice no",
    "invoice #": "invoice no",
    "inv no.:": "invoice no",
    "inv no.": "invoice no",
    "date:": "invoice date",
    "unit price(pc)": "amount",
    "total": "amount",
    "final total": "amount",
    "article number": "article no",
    "article no.": "article no",
    "style number": "style no",
    "style no.": "style no",
    "carton no": "carton",
    "carton number": "carton",
}


def classify_attachments(attachments: Sequence[StoredAttachment]) -> tuple[AttachmentClassification, ...]:
    """以固定规则分类已由服务完成路径校验的附件，冲突一律保守地返回 unknown。"""

    return tuple(_classify_attachment(attachment) for attachment in attachments)


def inspect_excel_structure(attachment: StoredAttachment) -> FileObservation:
    """读取有限的 Excel 结构性字段，不序列化数据行或文件系统路径。"""

    extension = _extension_for(attachment)
    if extension not in ALLOWED_EXCEL_EXTENSIONS:
        raise UnsupportedAttachmentError("文件类型不支持")
    size_warning = _inspection_size_warning(attachment)
    if size_warning is not None:
        return _empty_observation(attachment, extension, size_warning)
    if extension == ".xls":
        return _inspect_legacy_excel_structure(attachment, extension)

    workbook = None
    try:
        workbook = load_workbook(
            attachment.stored_path,
            read_only=True,
            data_only=True,
            keep_vba=False,
        )
        sheet_names = tuple(f"sheet_{index}" for index, _ in enumerate(workbook.worksheets[:_MAX_SHEETS], start=1))
        candidate_headers = _collect_excel_headers(workbook.worksheets[:_MAX_SHEETS])
        return FileObservation(
            attachment_id=attachment.attachment_id,
            safe_name=_safe_name(extension),
            extension=extension,
            sheet_names=sheet_names,
            candidate_headers=candidate_headers,
        )
    except Exception:
        return _empty_observation(attachment, extension, "无法读取 Excel 安全结构信息")
    finally:
        if workbook is not None:
            workbook.close()


def inspect_pdf_document_type(attachment: StoredAttachment) -> FileObservation:
    """在固定页数内提取受控文档标记，绝不返回 PDF 正文。"""

    extension = _extension_for(attachment)
    if extension != _PDF_EXTENSION:
        raise UnsupportedAttachmentError("文件类型不支持")
    size_warning = _inspection_size_warning(attachment)
    if size_warning is not None:
        return _empty_observation(attachment, extension, size_warning)
    try:
        reader = PdfReader(attachment.stored_path, strict=True)
        markers: list[str] = []
        cumulative_content_bytes = 0
        for page in reader.pages[:_MAX_PDF_PAGES]:
            text, page_content_bytes = _extract_bounded_pdf_page_text(page)
            cumulative_content_bytes += page_content_bytes
            if cumulative_content_bytes > _MAX_PDF_CUMULATIVE_CONTENT_BYTES:
                raise PdfContentLimitError
            normalized_text = normalize_whitespace_header(text)
            for marker in _CONTROLLED_MARKER_ORDER:
                if marker in normalized_text and marker not in markers:
                    markers.append(marker)
        return FileObservation(
            attachment_id=attachment.attachment_id,
            safe_name=_safe_name(extension),
            extension=extension,
            text_markers=tuple(marker for marker in _CONTROLLED_MARKER_ORDER if marker in markers),
        )
    except PdfContentLimitError:
        return _empty_observation(attachment, extension, "PDF 内容流超出受控检查上限")
    except Exception:
        return _empty_observation(attachment, extension, "无法读取 PDF 安全文档标记")


def _classify_attachment(attachment: StoredAttachment) -> AttachmentClassification:
    try:
        extension = _extension_for(attachment)
        if extension in ALLOWED_EXCEL_EXTENSIONS:
            observation = inspect_excel_structure(attachment)
            markers = frozenset(observation.candidate_headers)
        elif extension == _PDF_EXTENSION:
            observation = inspect_pdf_document_type(attachment)
            markers = frozenset(observation.text_markers)
        else:
            return _unknown_classification(attachment, (), ("文件类型不支持受控分类",))
    except UnsupportedAttachmentError:
        return _unknown_classification(attachment, (), ("文件类型不支持受控分类",))

    if observation.warnings:
        return _unknown_classification(attachment, (), observation.warnings)

    scores = {
        rule.document_type: len(markers & rule.markers)
        for rule in _DOCUMENT_RULES
    }
    matching_rules = tuple(
        rule
        for rule in _DOCUMENT_RULES
        if scores[rule.document_type] >= rule.minimum_matches
    )
    strong_rules = tuple(
        rule
        for rule in _DOCUMENT_RULES
        if len(markers & rule.strong_evidence_markers) >= rule.minimum_strong_matches
    )
    if len(strong_rules) > 1:
        return _unknown_classification(
            attachment,
            tuple(rule.document_type for rule in strong_rules),
            ("受控文档证据冲突，无法确定类型",),
        )
    if len(matching_rules) != 1:
        evidence = tuple(
            document_type
            for document_type, score in scores.items()
            if score > 0
        )
        if len(matching_rules) > 1:
            warning = "受控文档证据冲突，无法确定类型"
        else:
            warning = "受控文档证据不足，无法确定类型"
        return _unknown_classification(attachment, evidence, (warning,))

    rule = matching_rules[0]
    confidence = scores[rule.document_type] / len(rule.markers)
    if confidence < 0.8:
        return _unknown_classification(attachment, (rule.document_type,), ("分类置信度不足，无法确定类型",))
    return AttachmentClassification(
        attachment_id=attachment.attachment_id,
        document_type=rule.document_type,
        confidence=confidence,
        evidence=(rule.document_type,),
    )


def _unknown_classification(
    attachment: StoredAttachment,
    evidence: tuple[str, ...],
    warnings: tuple[str, ...],
) -> AttachmentClassification:
    return AttachmentClassification(
        attachment_id=attachment.attachment_id,
        document_type="unknown",
        confidence=0.0,
        evidence=evidence[:20],
        warnings=warnings[:20],
    )


def _collect_excel_headers(worksheets: Sequence[object]) -> tuple[str, ...]:
    matched_markers: list[str] = []
    for worksheet in worksheets:
        for row in worksheet.iter_rows(  # type: ignore[attr-defined]
            min_row=1,
            max_row=_MAX_HEADER_SCAN_ROWS,
            min_col=1,
            max_col=_MAX_HEADER_SCAN_COLUMNS,
            values_only=True,
        ):
            for value in row:
                marker = _controlled_marker(value)
                if marker is not None and marker not in matched_markers:
                    matched_markers.append(marker)
                    if len(matched_markers) >= _MAX_CANDIDATE_HEADERS:
                        return tuple(matched_markers)
    return tuple(matched_markers)


def _inspect_legacy_excel_structure(
    attachment: StoredAttachment,
    extension: str,
) -> FileObservation:
    workbook: Book | None = None
    try:
        workbook = xlrd.open_workbook(str(attachment.stored_path), on_demand=True)
        sheet_count = min(workbook.nsheets, _MAX_SHEETS)
        return FileObservation(
            attachment_id=attachment.attachment_id,
            safe_name=_safe_name(extension),
            extension=extension,
            sheet_names=tuple(f"sheet_{index}" for index in range(1, sheet_count + 1)),
            candidate_headers=_collect_xlrd_headers(workbook, sheet_count),
        )
    except Exception:
        return _empty_observation(attachment, extension, "无法读取 Excel 安全结构信息")
    finally:
        if workbook is not None:
            workbook.release_resources()


def _collect_xlrd_headers(workbook: Book, sheet_count: int) -> tuple[str, ...]:
    matched_markers: list[str] = []
    for sheet_index in range(sheet_count):
        worksheet = workbook.sheet_by_index(sheet_index)
        row_count = min(worksheet.nrows, _MAX_HEADER_SCAN_ROWS)
        column_count = min(worksheet.ncols, _MAX_HEADER_SCAN_COLUMNS)
        for row_index in range(row_count):
            for column_index in range(column_count):
                marker = _controlled_marker(worksheet.cell_value(row_index, column_index))
                if marker is not None and marker not in matched_markers:
                    matched_markers.append(marker)
                    if len(matched_markers) >= _MAX_CANDIDATE_HEADERS:
                        return tuple(matched_markers)
    return tuple(matched_markers)


def _controlled_marker(value: object) -> str | None:
    normalized = normalize_whitespace_header(value)
    if not normalized:
        return None
    marker = _MARKER_ALIASES.get(normalized, normalized)
    return marker if marker in _CONTROLLED_MARKERS else None


def _extract_bounded_pdf_page_text(page: object) -> tuple[str, int]:
    content_reference = page.raw_get("/Contents")  # type: ignore[attr-defined]
    content_references = content_reference if isinstance(content_reference, list) else (content_reference,)
    decoded_parts: list[bytes] = []
    page_content_bytes = 0
    for reference in content_references:
        stream = reference.get_object() if hasattr(reference, "get_object") else reference
        raw_data = getattr(stream, "_data", None)
        if not isinstance(raw_data, bytes):
            raise PdfContentLimitError
        page_content_bytes += len(raw_data)
        if page_content_bytes > _MAX_PDF_PAGE_CONTENT_BYTES:
            raise PdfContentLimitError
        decoded_parts.append(_decode_bounded_pdf_content_stream(stream, raw_data))

    decoded_content = b"".join(decoded_parts)
    if len(decoded_content) > _MAX_PDF_TEXT_CHARACTERS:
        raise PdfContentLimitError
    return decoded_content.decode("latin-1", errors="ignore"), page_content_bytes


def _decode_bounded_pdf_content_stream(stream: object, raw_data: bytes) -> bytes:
    filters = getattr(stream, "get", lambda _name: None)("/Filter")
    if filters is None:
        return raw_data
    if getattr(stream, "get", lambda _name: None)("/DecodeParms") is not None:
        raise PdfContentLimitError

    decoded_data = raw_data
    filter_values = filters if isinstance(filters, (list, tuple)) else (filters,)
    for filter_value in filter_values:
        filter_name = str(filter_value)
        if filter_name in {"/ASCII85Decode", "/A85"}:
            if not decoded_data.endswith(b"~>"):
                raise PdfContentLimitError
            decoded_data = base64.a85decode(decoded_data[:-2], adobe=False)
        elif filter_name in {"/FlateDecode", "/Fl"}:
            decoded_data = _inflate_pdf_content_with_limit(decoded_data)
        else:
            raise PdfContentLimitError
        if len(decoded_data) > _MAX_PDF_TEXT_CHARACTERS:
            raise PdfContentLimitError
    return decoded_data


def _inflate_pdf_content_with_limit(compressed_data: bytes) -> bytes:
    decompressor = zlib.decompressobj()
    decompressed_data = decompressor.decompress(compressed_data, _MAX_PDF_TEXT_CHARACTERS + 1)
    if (
        len(decompressed_data) > _MAX_PDF_TEXT_CHARACTERS
        or decompressor.unconsumed_tail
        or not decompressor.eof
    ):
        raise PdfContentLimitError
    return decompressed_data


def _extension_for(attachment: StoredAttachment) -> str:
    return Path(attachment.original_name).suffix.lower()


def _inspection_size_warning(attachment: StoredAttachment) -> str | None:
    try:
        if attachment.stored_path.stat().st_size > _MAX_INSPECTABLE_FILE_BYTES:
            return "文件大小超出受控检查上限"
    except OSError:
        return "无法读取附件安全元数据"
    return None


def _empty_observation(
    attachment: StoredAttachment,
    extension: str,
    warning: str,
) -> FileObservation:
    return FileObservation(
        attachment_id=attachment.attachment_id,
        safe_name=_safe_name(extension),
        extension=extension,
        warnings=(warning,),
    )


def _safe_name(extension: str) -> str:
    return f"attachment{extension or '.bin'}"
