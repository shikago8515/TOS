from __future__ import annotations

import logging
import os
import re
import shutil
import uuid
from decimal import Decimal
from pathlib import Path
from time import monotonic
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse

from api.jason_pdf_reorder_schemas import (
    JasonPdfReorderExtractResponse,
    JasonPdfReorderHealthResponse,
    JasonPdfReorderPoPreviewResponse,
    JasonPdfReorderPreviewResponse,
    JasonPdfReorderProcessResponse,
)
from modules.it_invoice_pdf_reorder_module import (
    build_reordered_pdf,
    extract_pdf_pages_text,
    normalize_po_order,
    parse_invoice_pdf,
    parse_po_pdf_pages,
)
from utils.excel_result_history import (
    archive_excel_result_history,
    build_process_history_success_record,
    process_history_response_fields,
    record_process_history_failure,
)
from utils.excel_upload_backup import ExcelUploadBackupContext
from utils.file_utils import backup_saved_upload_path
from utils.public_error_utils import (
    PROCESSING_ERROR_MESSAGE,
    PublicProcessingError,
    public_error_message,
    sanitize_public_logs,
)
from utils.request_identity import DataScope, require_portal_data_scope


router = APIRouter(prefix="/jason/pdf-reorder", tags=["Jason PDF Reorder"])
compat_router = APIRouter(prefix="/it-invoice-pdf-reorder", tags=["Jason PDF Reorder Legacy Prefix"])
legacy_router = APIRouter(tags=["Jason PDF Reorder Legacy"])
logger = logging.getLogger(__name__)
MODULE_ID = "jason-pdf-reorder"

DATA_ROOT = Path(
    os.environ.get("TMS_BACKEND_DATA_DIR", Path(__file__).resolve().parents[1])
) / "it_invoice_pdf_reorder"
RUNTIME_DIR = DATA_ROOT / "runtime"
JOBS_DIR = RUNTIME_DIR / "jobs"
PREVIEWS_DIR = RUNTIME_DIR / "previews"
EXTRACTS_DIR = RUNTIME_DIR / "extracts"


def _raise_public_processing_error(
    exc: PublicProcessingError,
    logs: list[str],
    *path_aliases: tuple[Path, str],
) -> None:
    message = public_error_message(exc, path_aliases=path_aliases)
    public_logs = sanitize_public_logs([*logs, message], path_aliases=path_aliases)
    raise HTTPException(status_code=400, detail={"message": message, "logs": public_logs}) from exc


def _raise_internal_processing_error(exc: Exception, log_message: str) -> None:
    logger.exception(log_message)
    raise HTTPException(
        status_code=500,
        detail={"message": PROCESSING_ERROR_MESSAGE, "logs": [PROCESSING_ERROR_MESSAGE]},
    ) from exc


def _record_failed_process(
    *,
    request_id: str,
    message: str,
    started_at: float,
    scope: DataScope,
) -> None:
    try:
        record_process_history_failure(
            module_id=MODULE_ID,
            request_id=request_id,
            message=message,
            duration_ms=max(0, int((monotonic() - started_at) * 1000)),
            data_scope=scope,
        )
    except Exception:
        # 统计写入失败不能覆盖 PDF 处理原始错误。
        logger.warning(
            "Jason PDF reorder failure history could not be saved: request_id=%s",
            request_id,
            exc_info=True,
        )


@router.get("/health", response_model=JasonPdfReorderHealthResponse)
@compat_router.get("/health", response_model=JasonPdfReorderHealthResponse)
def health() -> dict[str, str]:
    return {"status": "ok"}


@router.post("/preview-invoice", response_model=JasonPdfReorderPreviewResponse)
@compat_router.post("/preview-invoice", response_model=JasonPdfReorderPreviewResponse)
@legacy_router.post("/preview-invoice", response_model=JasonPdfReorderPreviewResponse)
async def preview_invoice(invoice_pdf: UploadFile = File(...)) -> dict[str, Any]:
    ensure_pdf(invoice_pdf, "发票PDF")
    logs = [f"收到发票PDF：{invoice_pdf.filename or 'invoice.pdf'}"]

    request_id = uuid.uuid4().hex
    preview_dir = PREVIEWS_DIR / request_id
    preview_dir.mkdir(parents=True, exist_ok=True)
    invoice_path = preview_dir / safe_filename(invoice_pdf.filename or "invoice.pdf")

    try:
        await save_upload(
            invoice_pdf,
            invoice_path,
            backup_context=_pdf_backup_context(
                invoice_pdf,
                request_id=request_id,
                file_role="preview_invoice_pdf",
            ),
        )
        logs.append(f"发票PDF已保存到临时目录，大小 {invoice_path.stat().st_size} 字节")
        entries, totals = parse_invoice_pdf(invoice_path)
        logs.append(f"发票解析完成，识别到 {len(entries)} 个PO")
        logs.append(
            "数量合计 "
            + str(sum((entry.quantity for entry in entries), Decimal("0")))
            + "，净额合计 "
            + str(sum((entry.net_amount or Decimal("0") for entry in entries), Decimal("0")))
        )
        if not entries:
            raise PublicProcessingError("没有从发票 PDF 中识别到 PO 明细")
        return {
            "entries": [entry_to_payload(idx, entry) for idx, entry in enumerate(entries, 1)],
            "summary": build_invoice_preview_summary(entries, totals),
            "logs": logs,
        }
    except PublicProcessingError as exc:
        _raise_public_processing_error(exc, logs, (invoice_path, invoice_pdf.filename or invoice_path.name))
    except Exception as exc:
        _raise_internal_processing_error(exc, "Invoice PDF preview failed")
    finally:
        shutil.rmtree(preview_dir, ignore_errors=True)


@router.post("/preview-po", response_model=JasonPdfReorderPoPreviewResponse)
@compat_router.post("/preview-po", response_model=JasonPdfReorderPoPreviewResponse)
@legacy_router.post("/preview-po", response_model=JasonPdfReorderPoPreviewResponse)
async def preview_po(po_pdf: UploadFile = File(...)) -> dict[str, Any]:
    ensure_pdf(po_pdf, "PO PDF")
    logs = [f"收到PO PDF：{po_pdf.filename or 'po.pdf'}"]

    request_id = uuid.uuid4().hex
    preview_dir = PREVIEWS_DIR / request_id
    preview_dir.mkdir(parents=True, exist_ok=True)
    po_path = preview_dir / safe_filename(po_pdf.filename or "po.pdf")

    try:
        await save_upload(
            po_pdf,
            po_path,
            backup_context=_pdf_backup_context(
                po_pdf,
                request_id=request_id,
                file_role="preview_po_pdf",
            ),
        )
        logs.append(f"PO PDF已保存到临时目录，大小 {po_path.stat().st_size} 字节")
        po_pages = parse_po_pdf_pages(po_path)
        logs.append(f"PO页码识别完成，识别到 {len(po_pages)} 个PO")
        if not po_pages:
            raise PublicProcessingError("没有从 PO PDF 中识别到 PO 页码")
        return {
            "poPages": [{"po": po, "pages": pages} for po, pages in po_pages.items()],
            "poCount": len(po_pages),
            "pageCount": sum(len(pages) for pages in po_pages.values()),
            "logs": logs,
        }
    except PublicProcessingError as exc:
        _raise_public_processing_error(exc, logs, (po_path, po_pdf.filename or po_path.name))
    except Exception as exc:
        _raise_internal_processing_error(exc, "PO PDF preview failed")
    finally:
        shutil.rmtree(preview_dir, ignore_errors=True)


@router.post("/extract-numbers", response_model=JasonPdfReorderExtractResponse)
@compat_router.post("/extract-numbers", response_model=JasonPdfReorderExtractResponse)
@legacy_router.post("/extract-numbers", response_model=JasonPdfReorderExtractResponse)
async def extract_numbers(
    files: list[UploadFile] | None = File(None),
    pattern: str = Form("090|45"),
    search_type: str = Form("startsWith"),
) -> dict[str, Any]:
    if not files:
        raise HTTPException(status_code=400, detail="请上传至少一个PDF文件")

    try:
        regex = build_number_regex(pattern, search_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    logs = [f"开始自定义数字提取：规则={pattern}，类型={search_type}，文件数={len(files)}"]
    request_id = uuid.uuid4().hex
    extract_dir = EXTRACTS_DIR / request_id
    extract_dir.mkdir(parents=True, exist_ok=True)
    seen: set[str] = set()
    ordered_numbers: list[str] = []
    file_results: list[dict[str, Any]] = []

    try:
        for upload in files:
            ensure_pdf(upload, "提取PDF")
            path = extract_dir / safe_filename(upload.filename or "extract.pdf")
            await save_upload(
                upload,
                path,
                backup_context=_pdf_backup_context(
                    upload,
                    request_id=request_id,
                    file_role="extract_pdf",
                ),
            )
            logs.append(f"解析文件：{upload.filename or path.name}")

            page_results: list[dict[str, Any]] = []
            for page_num, text in enumerate(extract_pdf_pages_text(path), 1):
                numbers = []
                for value in extract_numbers_from_text(text, regex):
                    if value not in seen:
                        seen.add(value)
                        ordered_numbers.append(value)
                        numbers.append(value)
                if numbers:
                    page_results.append({"pageNum": page_num, "numbers": numbers})
                    logs.append(f"{upload.filename or path.name} 第 {page_num} 页提取到 {len(numbers)} 个新号码")

            file_results.append({"fileName": upload.filename or path.name, "pages": page_results})

        logs.append(f"自定义数字提取完成，共 {len(ordered_numbers)} 个去重号码")
        return {
            "files": file_results,
            "numbers": ordered_numbers,
            "count": len(ordered_numbers),
            "logs": logs,
        }
    except HTTPException:
        raise
    except Exception as exc:
        _raise_internal_processing_error(exc, "Number extraction failed")
    finally:
        shutil.rmtree(extract_dir, ignore_errors=True)


@router.post("/process", response_model=JasonPdfReorderProcessResponse)
@compat_router.post("/process", response_model=JasonPdfReorderProcessResponse)
@legacy_router.post("/process", response_model=JasonPdfReorderProcessResponse)
async def process_pdfs(
    request: Request,
    invoice_pdf: UploadFile | None = File(None),
    po_pdf: UploadFile = File(...),
    po_order_text: str | None = Form(None),
    print_current_only: str = Form("true"),
    print_next_page: str = Form("true"),
    include_not_found: str = Form("false"),
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    job_id = uuid.uuid4().hex
    started_at = monotonic()
    job_dir = JOBS_DIR / job_id
    logs: list[str] = []
    invoice_path: Path | None = None
    po_path: Path | None = None

    try:
        ensure_pdf(po_pdf, "PO PDF")
        if invoice_pdf is not None:
            ensure_pdf(invoice_pdf, "发票PDF")

        po_order = normalize_po_order([po_order_text]) if po_order_text else None
        if invoice_pdf is None and not po_order:
            raise HTTPException(
                status_code=400,
                detail="请先在排序与核对中心输入 PO 顺序，或上传发票 PDF 自动提取",
            )

        logs.extend([
            f"开始生成重排PDF：发票={(invoice_pdf.filename or 'invoice.pdf') if invoice_pdf else '手动PO顺序'}，PO={po_pdf.filename or 'po.pdf'}",
            f"选项：当前页={parse_bool(print_current_only, True)}，下一页={parse_bool(print_next_page, True)}",
        ])
        upload_dir = job_dir / "uploads"
        upload_dir.mkdir(parents=True, exist_ok=True)
        invoice_path = (
            upload_dir / safe_filename(invoice_pdf.filename or "invoice.pdf")
            if invoice_pdf
            else None
        )
        po_path = upload_dir / safe_filename(po_pdf.filename or "po.pdf")
        output_filename = (
            "PO按发票顺序重排_含汇总页.pdf"
            if invoice_pdf
            else "PO按手动顺序重排_含汇总页.pdf"
        )
        output_path = job_dir / output_filename

        if invoice_pdf and invoice_path:
            await save_upload(
                invoice_pdf,
                invoice_path,
                backup_context=_pdf_backup_context(
                    invoice_pdf,
                    request_id=job_id,
                    file_role="invoice_pdf",
                ),
            )
        await save_upload(
            po_pdf,
            po_path,
            backup_context=_pdf_backup_context(
                po_pdf,
                request_id=job_id,
                file_role="po_pdf",
            ),
        )
        logs.append("上传文件已写入任务目录")
        logs.append(f"前端PO顺序数量：{len(po_order) if po_order else '未指定，使用发票顺序'}")
        result = build_reordered_pdf(
            invoice_path,
            po_path,
            output_path,
            po_order=po_order,
            print_current_only=parse_bool(print_current_only, True),
            print_next_page=parse_bool(print_next_page, True),
        )
        logs.append(f"PDF生成完成，输出PO数量 {len(result.invoice_entries) - len(result.missing_po_numbers)}")
        if result.missing_po_numbers:
            logs.append("发票中有但PO PDF未找到：" + ", ".join(result.missing_po_numbers))
        if result.extra_po_numbers:
            logs.append("PO PDF中有但发票未包含，已跳过：" + ", ".join(result.extra_po_numbers))
        result_summary = build_summary(result)
        history_fields = process_history_response_fields(
            job_id,
            archive_excel_result_history(
                file_path=output_path,
                module_id=MODULE_ID,
                request_id=job_id,
                original_filename=output_path.name,
                content_type="application/pdf",
                data_scope=scope,
                history_record=build_process_history_success_record(
                    module_name=MODULE_ID,
                    duration_ms=int((monotonic() - started_at) * 1000),
                    message="PDF 重排完成，结果文件已生成。",
                    input_files=[
                        *([invoice_pdf.filename or "invoice.pdf"] if invoice_pdf else []),
                        po_pdf.filename or "po.pdf",
                    ],
                    output_file=output_path.name,
                    summary=[
                        {"label": "发票 PO 数", "value": result_summary["invoicePoCount"]},
                        {"label": "输出 PO 数", "value": result_summary["outputPoCount"]},
                        {"label": "缺失 PO 数", "value": len(result.missing_po_numbers)},
                        {"label": "额外 PO 数", "value": len(result.extra_po_numbers)},
                    ],
                ),
            ),
        )
        return {
            "jobId": job_id,
            "fileName": output_path.name,
            "output_file": output_path.name,
            "downloadUrl": f"{download_prefix_for_request(request)}/download/{job_id}",
            "summary": result_summary,
            "entries": [
                entry_to_payload(idx, entry, result.po_pages)
                for idx, entry in enumerate(result.invoice_entries, 1)
            ],
            "logs": logs,
            **history_fields,
        }
    except HTTPException as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        _record_failed_process(
            request_id=job_id,
            message=str(exc.detail),
            started_at=started_at,
            scope=scope,
        )
        raise
    except PublicProcessingError as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        path_aliases: list[tuple[Path, str]] = []
        if po_path is not None:
            path_aliases.append((po_path, po_pdf.filename or po_path.name))
        if invoice_path is not None and invoice_pdf is not None:
            path_aliases.append((invoice_path, invoice_pdf.filename or invoice_path.name))
        _record_failed_process(
            request_id=job_id,
            message=public_error_message(exc, path_aliases=path_aliases),
            started_at=started_at,
            scope=scope,
        )
        _raise_public_processing_error(exc, logs, *path_aliases)
    except Exception as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        _record_failed_process(
            request_id=job_id,
            message=PROCESSING_ERROR_MESSAGE,
            started_at=started_at,
            scope=scope,
        )
        _raise_internal_processing_error(exc, "PDF reorder failed")


@router.get("/download/{job_id}")
@compat_router.get("/download/{job_id}")
def download_result(job_id: str) -> FileResponse:
    if not job_id or not all(ch in "0123456789abcdef" for ch in job_id.lower()):
        raise HTTPException(status_code=404, detail="结果不存在")

    output_path = resolve_job_result_path(JOBS_DIR / job_id)
    if output_path is None:
        raise HTTPException(status_code=404, detail="结果不存在")

    return FileResponse(
        path=output_path,
        media_type="application/pdf",
        filename=output_path.name,
    )


def resolve_job_result_path(job_dir: Path) -> Path | None:
    if not job_dir.is_dir():
        return None

    known_names = [
        "PO按发票顺序重排_含汇总页.pdf",
        "PO按手动顺序重排_含汇总页.pdf",
    ]
    for name in known_names:
        path = job_dir / name
        if path.is_file():
            return path

    pdfs = [path for path in job_dir.glob("*.pdf") if path.is_file()]
    if not pdfs:
        return None
    return max(pdfs, key=lambda path: path.stat().st_mtime)


def download_prefix_for_request(request: Request) -> str:
    if request.url.path.startswith("/api/jason/pdf-reorder/"):
        return "/api/jason/pdf-reorder"
    return "/api/it-invoice-pdf-reorder"


def ensure_pdf(upload: UploadFile, label: str) -> None:
    name = upload.filename or ""
    content_type = upload.content_type or ""
    safe_filename(name or f"{label}.pdf")
    if not name.lower().endswith(".pdf") and content_type != "application/pdf":
        raise HTTPException(status_code=400, detail=f"{label}必须是PDF文件")


async def save_upload(
    upload: UploadFile,
    target: Path,
    *,
    backup_context: ExcelUploadBackupContext | None = None,
) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("wb") as fh:
        while True:
            chunk = await upload.read(1024 * 1024)
            if not chunk:
                break
            fh.write(chunk)
    if backup_context is not None:
        backup_saved_upload_path(str(target), backup_context)


def _pdf_backup_context(
    upload: UploadFile,
    *,
    request_id: str,
    file_role: str,
) -> ExcelUploadBackupContext:
    return ExcelUploadBackupContext(
        module_id="jason-pdf-reorder",
        request_id=request_id,
        file_role=file_role,
        original_filename=safe_filename(upload.filename or "source.pdf"),
        content_type=getattr(upload, "content_type", "") or "application/pdf",
    )


def safe_filename(filename: str) -> str:
    cleaned = Path(filename).name.strip()
    if cleaned != filename.strip() or not cleaned or cleaned in {".", ".."}:
        raise HTTPException(status_code=400, detail="文件名无效")
    cleaned = "".join(ch for ch in cleaned if ch not in '<>:"/\\|?*')
    if not cleaned.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="仅支持PDF文件")
    return cleaned


def parse_bool(value: str | bool | None, default: bool) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"1", "true", "yes", "y", "on"}


def build_number_regex(pattern: str, search_type: str) -> re.Pattern[str]:
    cleaned = (pattern or "").strip()
    if not cleaned:
        raise ValueError("提取规则不能为空")

    if search_type == "startsWith":
        prefixes = [item.strip() for item in cleaned.split("|") if item.strip()]
        if not prefixes:
            raise ValueError("开头匹配规则不能为空")
        source = r"\b(?:" + "|".join(re.escape(item) for item in prefixes) + r")\d*\b"
    elif search_type == "contains":
        source = r"\b\d*" + re.escape(cleaned) + r"\d*\b"
    elif search_type == "exact":
        values = [item.strip() for item in cleaned.split("|") if item.strip()]
        if not values:
            raise ValueError("精确匹配规则不能为空")
        source = r"\b(?:" + "|".join(re.escape(item) for item in values) + r")\b"
    elif search_type == "regex":
        source = cleaned
    else:
        raise ValueError(f"不支持的提取类型：{search_type}")

    return re.compile(source)


def extract_numbers_from_text(text: str, regex: re.Pattern[str]) -> list[str]:
    values: list[str] = []
    for match in regex.finditer(text or ""):
        value = match.group(1) if match.groups() else match.group(0)
        value = value.strip()
        if value:
            values.append(value)
    return values


def build_summary(result: Any) -> dict[str, Any]:
    total_quantity = sum((entry.quantity for entry in result.invoice_entries), Decimal("0"))
    total_amount = sum((entry.total_amount for entry in result.invoice_entries), Decimal("0"))
    net_values = [entry.net_amount for entry in result.invoice_entries if entry.net_amount is not None]
    total_net_amount = sum(net_values, Decimal("0")) if net_values else None
    total_shas_vas_price = sum_optional_decimal(entry.shas_vas_price for entry in result.invoice_entries)
    total_merchandise_amount = sum((entry.merchandise_amount for entry in result.invoice_entries), Decimal("0"))
    total_adjustment = sum((entry.total_adjustment for entry in result.invoice_entries), Decimal("0"))
    total_taxes = sum_optional_decimal(entry.total_taxes for entry in result.invoice_entries)
    order_total = sum_optional_decimal(entry.order_total for entry in result.invoice_entries)

    return {
        "invoicePoCount": len(result.invoice_entries),
        "outputPoCount": len(result.invoice_entries) - len(result.missing_po_numbers),
        "missingPoNumbers": result.missing_po_numbers,
        "extraPoNumbers": result.extra_po_numbers,
        "totalQuantity": decimal_to_text(total_quantity),
        "totalAmount": decimal_to_text(total_amount),
        "totalNetAmount": decimal_to_text(total_net_amount),
        "totalShasVasPrice": decimal_to_text(total_shas_vas_price),
        "totalMerchandiseAmount": decimal_to_text(total_merchandise_amount),
        "totalAdjustment": decimal_to_text(total_adjustment),
        "totalTaxes": decimal_to_text(total_taxes),
        "orderTotal": decimal_to_text(order_total),
        "invoiceTotals": {key: decimal_to_text(value) for key, value in result.invoice_totals.items()},
    }


def build_invoice_preview_summary(entries: list[Any], totals: dict[str, Decimal]) -> dict[str, Any]:
    total_quantity = sum((entry.quantity for entry in entries), Decimal("0"))
    total_amount = sum((entry.total_amount for entry in entries), Decimal("0"))
    net_values = [entry.net_amount for entry in entries if entry.net_amount is not None]
    total_net_amount = sum(net_values, Decimal("0")) if net_values else None
    total_shas_vas_price = sum_optional_decimal(entry.shas_vas_price for entry in entries)
    total_merchandise_amount = sum((entry.merchandise_amount for entry in entries), Decimal("0"))
    total_adjustment = sum((entry.total_adjustment for entry in entries), Decimal("0"))
    total_taxes = sum_optional_decimal(entry.total_taxes for entry in entries)
    order_total = sum_optional_decimal(entry.order_total for entry in entries)

    return {
        "invoicePoCount": len(entries),
        "totalQuantity": decimal_to_text(total_quantity),
        "totalAmount": decimal_to_text(total_amount),
        "totalNetAmount": decimal_to_text(total_net_amount),
        "totalShasVasPrice": decimal_to_text(total_shas_vas_price),
        "totalMerchandiseAmount": decimal_to_text(total_merchandise_amount),
        "totalAdjustment": decimal_to_text(total_adjustment),
        "totalTaxes": decimal_to_text(total_taxes),
        "orderTotal": decimal_to_text(order_total),
        "invoiceTotals": {key: decimal_to_text(value) for key, value in totals.items()},
    }


def entry_to_payload(idx: int, entry: Any, po_pages: dict[str, list[int]] | None = None) -> dict[str, Any]:
    pages = po_pages.get(entry.po, []) if po_pages else []
    return {
        "index": idx,
        "po": entry.po,
        "invoicePages": entry.invoice_pages or [],
        "poPages": pages,
        "workingNo": entry.working_no,
        "articleNo": entry.article_no,
        "description": entry.description,
        "quantity": decimal_to_text(entry.quantity),
        "unitPrice": decimal_to_text(entry.unit_price),
        "totalAmount": decimal_to_text(entry.total_amount),
        "netAmount": decimal_to_text(entry.net_amount),
        "shasVasPrice": decimal_to_text(entry.shas_vas_price),
        "merchandiseAmount": decimal_to_text(entry.merchandise_amount),
        "totalAdjustment": decimal_to_text(entry.total_adjustment),
        "totalTaxes": decimal_to_text(entry.total_taxes),
        "orderTotal": decimal_to_text(entry.order_total),
        "status": "found" if pages else "missing",
    }


def sum_optional_decimal(values: Any) -> Decimal | None:
    total = Decimal("0")
    found = False
    for value in values:
        if value is not None:
            total += value
            found = True
    return total if found else None


def decimal_to_text(value: Decimal | None) -> str | None:
    if value is None:
        return None
    if value == value.to_integral():
        return str(value.quantize(Decimal("1")))
    return format(value.normalize(), "f")
