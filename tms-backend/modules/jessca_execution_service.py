from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from time import perf_counter
from typing import Callable, Mapping, Protocol

from modules.jessca_module import JesscaModule
from utils.excel_result_history import (
    archive_process_output_history,
    build_process_history_success_record,
)
from utils.file_utils import (
    copy_output_to_directory,
    sanitize_output_reference,
)
from utils.public_error_utils import sanitize_public_text
from utils.request_identity import DataScope


MODULE_ID = "jessca"
PROCESSING_ERROR_MESSAGE = "处理失败，请查看诊断日志或稍后重试"
ALLOWED_OUTPUT_EXTENSIONS = {".xlsx", ".xlsm"}
PATH_FILE_SUFFIX_PATTERN = r"\.(?:xlsx|xlsm|xls|pdf)"
URL_PATTERN = re.compile(r"https?://[^\s<>\"'，。]+", re.IGNORECASE)
QUOTED_ABSOLUTE_PATH_PATTERNS = (
    re.compile(rf'(["\'])(?:[A-Za-z]:[\\/]|\\\\)[^"\'\r\n]+{PATH_FILE_SUFFIX_PATTERN}\1', re.IGNORECASE),
    re.compile(rf'(["\'])/[^"\'\r\n]+{PATH_FILE_SUFFIX_PATTERN}\1', re.IGNORECASE),
)
UNQUOTED_ABSOLUTE_PATH_PATTERNS = (
    re.compile(rf"[A-Za-z]:[\\/](?:[^\\/\r\n,;，。:：]+[\\/])*[^\\/\r\n,;，。:：]+{PATH_FILE_SUFFIX_PATTERN}", re.IGNORECASE),
    re.compile(rf"\\\\(?:[^\\/\r\n,;，。:：]+\\)*[^\\/\r\n,;，。:：]+{PATH_FILE_SUFFIX_PATTERN}", re.IGNORECASE),
    re.compile(rf"(?<![A-Za-z0-9._:/])/(?:[^/\r\n,;，。:：]+/)*[^/\r\n,;，。:：]+{PATH_FILE_SUFFIX_PATTERN}", re.IGNORECASE),
)


@dataclass(frozen=True)
class JesscaExecutionRequest:
    """已由调用方校验并写入本地的 Jessca 输入文件。"""

    invoice_paths: tuple[str, ...]
    reference_path: str
    tc_invoice_paths: tuple[str, ...]
    output_dir: str
    request_id: str
    data_scope: DataScope | None = None


@dataclass(frozen=True)
class JesscaExecutionResult:
    success: bool
    response_payload: dict[str, object]
    output_filename: str = ""


class JesscaProcessor(Protocol):
    def process_invoices(
        self,
        invoice_paths: list[str],
        ref_path: str,
        output_dir: str,
        packing_path: str | None = None,
        packing_paths: list[str] | None = None,
        tc_invoice_path: str | None = None,
        tc_invoice_paths: list[str] | None = None,
        request_id: str = "",
    ) -> Mapping[str, object]: ...


CopyOutput = Callable[[str, str], str]
ArchiveOutputHistory = Callable[..., dict[str, object]]


class JesscaExecutionService:
    """执行已受信任的 Jessca 文件路径，并组装旧接口的响应载荷。"""

    def __init__(
        self,
        module: JesscaProcessor | JesscaModule,
        upload_dir: str,
        *,
        copy_output: CopyOutput = copy_output_to_directory,
        archive_output_history: ArchiveOutputHistory = archive_process_output_history,
    ) -> None:
        self._module = module
        self._upload_dir = upload_dir
        self._copy_output = copy_output
        self._archive_output_history = archive_output_history

    def execute(self, request: JesscaExecutionRequest) -> JesscaExecutionResult:
        """不管理调用方的临时输入文件，避免越过其上传生命周期边界。"""
        started_at = perf_counter()
        tc_invoice_paths = list(request.tc_invoice_paths)
        result = self._module.process_invoices(
            list(request.invoice_paths),
            request.reference_path,
            request.output_dir,
            tc_invoice_path=tc_invoice_paths[0] if len(tc_invoice_paths) == 1 else None,
            tc_invoice_paths=tc_invoice_paths if len(tc_invoice_paths) > 1 else None,
            request_id=request.request_id,
        )

        if not result.get("success") or not result.get("output_path"):
            return self._controlled_failure(result, request)

        delivery = self._deliver_output(str(result["output_path"]), request.output_dir)
        if delivery is None:
            return self._controlled_failure()

        output_path, output_filename = delivery
        payload: dict[str, object] = {
            "success": True,
            "message": self._sanitize_success_text(
                str(result.get("message", "")),
                output_path=output_path,
                output_filename=output_filename,
                request=request,
            ),
            "logs": self._sanitize_success_logs(
                result.get("logs", []),
                output_path=output_path,
                output_filename=output_filename,
                request=request,
            ),
            "invoice_count": result.get("invoice_count", 0),
            "total_items": result.get("total_items", 0),
            "matches": result.get("matches", {}),
            "diagnostics": result.get("diagnostics", {}),
            "amount_words_count": result.get("amount_words_count", 0),
            "amount_words_matched_count": result.get("amount_words_matched_count", 0),
            "amount_words_issue_count": result.get("amount_words_issue_count", 0),
            "tc_count": result.get("tc_count", 0),
            "tc_matched_count": result.get("tc_matched_count", 0),
            "tc_issue_count": result.get("tc_issue_count", 0),
            "tc_summary_count": result.get("tc_summary_count", 0),
            "tc_summary_issue_count": result.get("tc_summary_issue_count", 0),
            "tc_total_issue_count": result.get("tc_total_issue_count", 0),
            "packing_count": result.get("packing_count", 0),
            "packing_matched_count": result.get("packing_matched_count", 0),
            "packing_issue_count": result.get("packing_issue_count", 0),
            "output_file": output_filename,
        }
        payload.update(
            self._archive_output_history(
                upload_dir=self._upload_dir,
                module_id=MODULE_ID,
                request_id=request.request_id,
                output_filename=output_filename,
                data_scope=request.data_scope,
                history_record=build_process_history_success_record(
                    module_name=MODULE_ID,
                    duration_ms=int((perf_counter() - started_at) * 1000),
                    message=payload["message"],
                    input_files=[
                        *request.invoice_paths,
                        request.reference_path,
                        *request.tc_invoice_paths,
                    ],
                    output_file=output_filename,
                    summary=[
                        {"label": "发票数", "value": result.get("invoice_count", 0)},
                        {"label": "商品数", "value": result.get("total_items", 0)},
                        {
                            "label": "大写金额异常数",
                            "value": result.get("amount_words_issue_count", 0),
                        },
                        {"label": "TC 异常数", "value": result.get("tc_total_issue_count", 0)},
                        {
                            "label": "Packing 异常数",
                            "value": result.get("packing_issue_count", 0),
                        },
                    ],
                ),
            )
        )
        return JesscaExecutionResult(
            success=True,
            response_payload=payload,
            output_filename=output_filename,
        )

    @classmethod
    def _controlled_failure(
        cls,
        result: Mapping[str, object] | None = None,
        request: JesscaExecutionRequest | None = None,
    ) -> JesscaExecutionResult:
        public_error = str((result or {}).get("public_error") or "").strip()
        message = PROCESSING_ERROR_MESSAGE
        if public_error and request is not None:
            sanitized_error = cls._sanitize_request_text(public_error, request)
            if sanitized_error:
                message = f"处理失败：{sanitized_error[:1000]}"
        return JesscaExecutionResult(
            success=False,
            response_payload={
                "success": False,
                "message": message,
                "logs": [],
            },
        )

    def _deliver_output(
        self,
        output_path: str,
        request_output_dir: str,
    ) -> tuple[str, str] | None:
        try:
            source_path = Path(output_path).resolve(strict=True)
            source_dir = Path(request_output_dir).resolve(strict=True)
            if not source_path.is_file() or source_path.suffix.lower() not in ALLOWED_OUTPUT_EXTENSIONS:
                return None
            if not source_dir.is_dir():
                return None
            source_path.relative_to(source_dir)

            upload_dir = Path(self._upload_dir).resolve(strict=True)
            if not upload_dir.is_dir():
                return None
            output_filename = self._copy_output(str(source_path), str(upload_dir))
            delivery_path = (upload_dir / output_filename).resolve(strict=True)
            delivery_path.relative_to(upload_dir)
            if not delivery_path.is_file() or delivery_path.suffix.lower() not in ALLOWED_OUTPUT_EXTENSIONS:
                return None
            return str(source_path), delivery_path.name
        except (OSError, ValueError, TypeError):
            return None

    @staticmethod
    def _sanitize_success_text(
        text: str,
        *,
        output_path: str,
        output_filename: str,
        request: JesscaExecutionRequest,
    ) -> str:
        sanitized = sanitize_output_reference(text, output_path, output_filename)
        return JesscaExecutionService._sanitize_request_text(sanitized, request)

    @staticmethod
    def _sanitize_request_text(
        text: str,
        request: JesscaExecutionRequest,
    ) -> str:
        sanitized = text
        for input_path in (*request.invoice_paths, request.reference_path, *request.tc_invoice_paths):
            sanitized = sanitize_output_reference(
                sanitized,
                input_path,
                Path(input_path).name,
            )
        sanitized = _sanitize_remaining_absolute_paths(sanitized)
        sanitized = sanitize_public_text(
            sanitized,
            fallback="",
        )
        return sanitized

    def _sanitize_success_logs(
        self,
        logs: object,
        *,
        output_path: str,
        output_filename: str,
        request: JesscaExecutionRequest,
    ) -> list[str]:
        raw_logs = logs if isinstance(logs, list) else []
        sanitized_logs: list[str] = []
        for entry in raw_logs:
            text = str(entry)
            if "traceback" in text.lower():
                continue
            sanitized_logs.append(
                self._sanitize_success_text(
                    text,
                    output_path=output_path,
                    output_filename=output_filename,
                    request=request,
                )
            )
        return sanitized_logs


def _sanitize_remaining_absolute_paths(text: str) -> str:
    """替换未知绝对文件路径，保留周边业务文案而不使用贪婪匹配。"""
    protected_urls: list[str] = []

    def protect_url(match: re.Match[str]) -> str:
        protected_urls.append(match.group(0))
        return f"\x00URL{len(protected_urls) - 1}\x00"

    sanitized = URL_PATTERN.sub(protect_url, text)
    for pattern in QUOTED_ABSOLUTE_PATH_PATTERNS:
        sanitized = pattern.sub("<文件路径>", sanitized)
    for pattern in UNQUOTED_ABSOLUTE_PATH_PATTERNS:
        sanitized = pattern.sub("<文件路径>", sanitized)
    for index, url in enumerate(protected_urls):
        sanitized = sanitized.replace(f"\x00URL{index}\x00", url)
    return sanitized
