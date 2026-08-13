from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Mapping, Protocol

from modules.jessca_module import JesscaModule
from utils.excel_result_history import archive_process_output_history
from utils.file_utils import (
    copy_output_to_directory,
    sanitize_output_logs,
    sanitize_output_reference,
)


MODULE_ID = "jessca"


@dataclass(frozen=True)
class JesscaExecutionRequest:
    """已由调用方校验并写入本地的 Jessca 输入文件。"""

    invoice_paths: tuple[str, ...]
    reference_path: str
    tc_invoice_paths: tuple[str, ...]
    output_dir: str
    request_id: str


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
        tc_invoice_paths = list(request.tc_invoice_paths)
        result = self._module.process_invoices(
            list(request.invoice_paths),
            request.reference_path,
            request.output_dir,
            tc_invoice_path=tc_invoice_paths[0] if len(tc_invoice_paths) == 1 else None,
            tc_invoice_paths=tc_invoice_paths if len(tc_invoice_paths) > 1 else None,
        )

        if not result["success"] or not result["output_path"]:
            return JesscaExecutionResult(
                success=False,
                response_payload={
                    "success": False,
                    "message": result["message"],
                    "logs": result["logs"],
                },
            )

        output_path = str(result["output_path"])
        output_filename = self._copy_output(output_path, self._upload_dir)
        payload: dict[str, object] = {
            "success": True,
            "message": sanitize_output_reference(
                str(result["message"]),
                output_path,
                output_filename,
            ),
            "logs": sanitize_output_logs(
                result["logs"],
                output_path,
                output_filename,
            ),
            "invoice_count": result["invoice_count"],
            "total_items": result["total_items"],
            "matches": result["matches"],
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
            "output_file": output_filename,
        }
        payload.update(
            self._archive_output_history(
                upload_dir=self._upload_dir,
                module_id=MODULE_ID,
                request_id=request.request_id,
                output_filename=output_filename,
            )
        )
        return JesscaExecutionResult(
            success=True,
            response_payload=payload,
            output_filename=output_filename,
        )
