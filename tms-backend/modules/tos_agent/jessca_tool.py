"""Jessca 业务执行服务的受监督 Tool Adapter。"""

from __future__ import annotations

import logging
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field

from modules.jessca_execution_service import (
    JesscaExecutionRequest,
    JesscaExecutionResult,
    JesscaExecutionService,
)
from modules.tos_agent.tool_registry import (
    AttachmentId,
    INVALID_ARGUMENTS_MESSAGE,
    ToolArgumentsError,
    ToolArtifact,
    ToolContext,
    ToolExecutionError,
    ToolObservation,
)
from utils.excel_result_history import record_process_history_failure


JESSCA_EXECUTION_ERROR_MESSAGE = "Jessca 发票核对失败，请稍后重试。"
_ALLOWED_OUTPUT_EXTENSIONS = frozenset({".xlsx", ".xlsm"})
logger = logging.getLogger(__name__)


class JesscaExecutionArguments(BaseModel):
    """模型只能提交当前上下文的 Attachment ID，不能提交路径。"""

    model_config = ConfigDict(extra="forbid", frozen=True)

    invoice_attachment_ids: tuple[AttachmentId, ...] = Field(default=(), max_length=100)
    reference_attachment_id: AttachmentId
    tc_invoice_attachment_ids: tuple[AttachmentId, ...] = Field(default=(), max_length=100)


class JesscaToolAdapter:
    """在确认门之后把受控 Attachment ID 映射到现有 Jessca 服务契约。"""

    def __init__(self, execution_service: JesscaExecutionService) -> None:
        self._execution_service = execution_service

    def execute(
        self,
        context: ToolContext,
        request: JesscaExecutionArguments,
    ) -> ToolObservation:
        """校验材料、执行服务并只返回不含服务端路径的产物元数据。"""

        if not isinstance(request, JesscaExecutionArguments):
            raise ToolArgumentsError(INVALID_ARGUMENTS_MESSAGE)
        if not request.invoice_attachment_ids:
            raise ToolArgumentsError("Jessca 发票核对至少需要 1 个 Invoice。")

        all_attachment_ids = (
            *request.invoice_attachment_ids,
            request.reference_attachment_id,
            *request.tc_invoice_attachment_ids,
        )
        if len(all_attachment_ids) != len(set(all_attachment_ids)):
            raise ToolArgumentsError(INVALID_ARGUMENTS_MESSAGE)

        # 只有持久化分类与预期角色一致、且真实文件仍位于本 Run inputs 边界内，才进入业务服务。
        invoice_paths = context.require_paths(
            request.invoice_attachment_ids,
            expected_type="invoice",
        )
        reference_path = context.require_path(
            request.reference_attachment_id,
            expected_type="reference",
        )
        tc_invoice_paths = context.require_paths(
            request.tc_invoice_attachment_ids,
            expected_type="tc_invoice",
        )
        execution_request = JesscaExecutionRequest(
            invoice_paths=tuple(str(path) for path in invoice_paths),
            reference_path=str(reference_path),
            tc_invoice_paths=tuple(str(path) for path in tc_invoice_paths),
            output_dir=str(context.output_dir),
            request_id=context.run_id,
            data_scope=context.data_scope,
        )

        try:
            result = self._execution_service.execute(execution_request)
            if not isinstance(result, JesscaExecutionResult) or not result.success:
                raise ToolExecutionError(JESSCA_EXECUTION_ERROR_MESSAGE)
            output_path = _resolve_result_file(result.output_filename, context.output_dir)
            artifact = ToolArtifact(
                safe_name=output_path.name,
                extension=output_path.suffix.lower(),
                size_bytes=output_path.stat().st_size,
            )
        except ToolExecutionError:
            self._record_failure(context)
            raise
        except Exception:
            self._record_failure(context)
            raise ToolExecutionError(JESSCA_EXECUTION_ERROR_MESSAGE) from None
        return ToolObservation(
            tool_name="execute_jessca_invoice_check",
            summary="Jessca 发票核对已完成。",
            details={"artifact_count": 1},
            artifacts=(artifact,),
        )

    @staticmethod
    def _record_failure(context: ToolContext) -> None:
        if context.data_scope is None:
            return
        try:
            record_process_history_failure(
                module_id="jessca",
                request_id=context.run_id,
                message=JESSCA_EXECUTION_ERROR_MESSAGE,
                data_scope=context.data_scope,
            )
        except Exception:
            # 首页统计写入失败不能改变 Agent 已受控的业务错误响应。
            logger.warning(
                "TOS Agent Jessca failure history could not be saved: run_id=%s",
                context.run_id,
                exc_info=True,
            )


def _resolve_result_file(output_filename: object, output_dir: Path) -> Path:
    """只接受 output_dir 直属的真实 Excel 文件，拒绝绝对路径、穿越和 symlink。"""

    if not isinstance(output_filename, str) or not output_filename:
        raise ToolExecutionError(JESSCA_EXECUTION_ERROR_MESSAGE)
    if (
        output_filename in {".", ".."}
        or "/" in output_filename
        or "\\" in output_filename
        or Path(output_filename).is_absolute()
        or Path(output_filename).name != output_filename
        or Path(output_filename).suffix.lower() not in _ALLOWED_OUTPUT_EXTENSIONS
    ):
        raise ToolExecutionError(JESSCA_EXECUTION_ERROR_MESSAGE)

    candidate = output_dir / output_filename
    try:
        if candidate.is_symlink():
            raise ToolExecutionError(JESSCA_EXECUTION_ERROR_MESSAGE)
        resolved = candidate.resolve(strict=True)
        resolved.relative_to(output_dir)
        if not resolved.is_file() or resolved.suffix.lower() not in _ALLOWED_OUTPUT_EXTENSIONS:
            raise ToolExecutionError(JESSCA_EXECUTION_ERROR_MESSAGE)
        return resolved
    except ToolExecutionError:
        raise
    except (OSError, RuntimeError, ValueError, TypeError):
        raise ToolExecutionError(JESSCA_EXECUTION_ERROR_MESSAGE) from None


__all__ = [
    "JESSCA_EXECUTION_ERROR_MESSAGE",
    "JesscaExecutionArguments",
    "JesscaToolAdapter",
]
