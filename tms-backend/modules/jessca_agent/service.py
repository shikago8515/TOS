from __future__ import annotations

import hashlib
import os
import re
import shutil
import uuid
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Protocol

from fastapi import UploadFile

from modules.jessca_execution_service import (
    JesscaExecutionRequest,
    JesscaExecutionResult,
    JesscaExecutionService,
)
from modules.jessca_module import JesscaModule
from utils.excel_legacy_conversion import ALLOWED_EXCEL_EXTENSIONS
from utils.file_utils import copy_upload_to_path, validate_upload_filename
from utils.settings import BACKEND_ROOT

from .config import AgentConfigurationError, AgentDisabledError, JesscaAgentConfig, load_jessca_agent_config
from .inspection import inspect_jessca_inputs
from .ollama_gateway import ModelHealth, ModelUnavailableError, OllamaGateway
from .planner import JesscaAgentPlanner, PlanningResult
from .schemas import (
    AgentHealthResponse,
    ConfirmRunRequest,
    InputInspection,
    PlanResponse,
    PublicAgentPlan,
    PublicAgentRun,
    PublicExecutionResult,
    PublicInputInspection,
    PublicInspectedFile,
    PublicStoredInput,
    StoredInput,
)
from .store import (
    AgentExecutionResult,
    AgentRun,
    AgentRunStore,
    InvalidConfirmationTokenError,
    InvalidStateTransitionError,
    RunNotFoundError,
    StalePlanError,
)


_RUN_ID_PATTERN = re.compile(r"^[a-f0-9]{32}$")
_MAX_UPLOAD_BYTES = 25 * 1024 * 1024
_MAX_INVOICE_FILES = 20
_MAX_TC_INVOICE_FILES = 20
_PDF_EXTENSIONS = {".pdf"}
_OUTPUT_EXTENSIONS = {".xlsx", ".xlsm"}
_HASH_CHUNK_SIZE = 1024 * 1024
_MAX_SAFE_STORED_FILENAME_BYTES = 240


class AgentRunValidationError(ValueError):
    """Jessca Agent 请求不满足受控输入约束。"""


class AgentExecutionBoundaryError(ValueError):
    """执行结果未保留在当前运行的受信任输出目录中。"""


class InspectionFunction(Protocol):
    def __call__(
        self,
        input_set_id: str,
        inputs: Sequence[StoredInput],
        run_inputs_dir: Path,
    ) -> InputInspection: ...


class ModelHealthFunction(Protocol):
    def __call__(self) -> ModelHealth: ...


class ExecutionService(Protocol):
    def execute(self, request: JesscaExecutionRequest) -> JesscaExecutionResult: ...


class JesscaAgentService:
    """受控编排 Jessca 本地 Agent，不向模型暴露执行能力或本地路径。"""

    def __init__(
        self,
        *,
        config: JesscaAgentConfig,
        store: AgentRunStore,
        planner: JesscaAgentPlanner,
        execution_service: ExecutionService,
        inspect_inputs: InspectionFunction = inspect_jessca_inputs,
        model_health: ModelHealthFunction | None = None,
        close_model_client: Callable[[], None] | None = None,
    ) -> None:
        self._config = config
        self._store = store
        self._planner = planner
        self._execution_service = execution_service
        self._inspect_inputs = inspect_inputs
        self._model_health = model_health or _unavailable_model_health
        self._close_model_client = close_model_client

    def recover_interrupted_runs(self) -> int:
        """仅由应用启动流程调用，避免首个请求隐式修改运行状态。"""

        return self._store.recover_interrupted_executions()

    def close(self) -> None:
        if self._close_model_client is not None:
            self._close_model_client()

    def health(self) -> AgentHealthResponse:
        self._config.require_enabled()
        health = self._model_health()
        if not health.reachable:
            raise ModelUnavailableError("AI 模型服务暂时不可用，请稍后重试。")
        return AgentHealthResponse(
            reachable=True,
            version=health.version,
            model_name=health.model_name,
            message=health.message,
        )

    def create_run(
        self,
        goal: str,
        invoices: Sequence[UploadFile] | None,
        reference_files: Sequence[UploadFile] | None,
        tc_invoice_files: Sequence[UploadFile] | None,
    ) -> PublicAgentRun:
        self._config.require_enabled()
        normalized_goal = _validate_goal(goal)
        invoice_uploads = tuple(invoices or ())
        reference_uploads = tuple(reference_files or ())
        tc_uploads = tuple(tc_invoice_files or ())
        if len(invoice_uploads) > _MAX_INVOICE_FILES:
            raise AgentRunValidationError("最多可上传 20 个发票文件。")
        if len(tc_uploads) > _MAX_TC_INVOICE_FILES:
            raise AgentRunValidationError("最多可上传 20 个 TC INV PDF。")
        if len(reference_uploads) > 1:
            raise AgentRunValidationError("参考文件最多只能上传 1 个。")

        pending_uploads = _validate_uploads(invoice_uploads, reference_uploads, tc_uploads)
        run_id = uuid.uuid4().hex
        runs_dir = self._config.data_dir.resolve() / "runs"
        staging_root = runs_dir / f".pending-{run_id}"
        run_root = runs_dir / run_id
        staging_inputs_dir = staging_root / "inputs"
        staging_outputs_dir = staging_root / "outputs"
        try:
            staging_inputs_dir.mkdir(parents=True, exist_ok=False)
            staging_outputs_dir.mkdir(parents=True, exist_ok=False)
            saved_inputs = tuple(_save_upload(item, staging_inputs_dir) for item in pending_uploads)
            inputs = tuple(
                stored_input.model_copy(update={"stored_path": run_root / "inputs" / stored_input.stored_path.name})
                for stored_input in saved_inputs
            )
            staging_root.rename(run_root)
            run = self._store.create_run(normalized_goal, run_id=run_id, inputs=inputs)
        except Exception:
            shutil.rmtree(run_root, ignore_errors=True)
            shutil.rmtree(staging_root, ignore_errors=True)
            _remove_empty_directory(runs_dir)
            raise
        return _to_public_run(run)

    def plan_run(self, run_id: str) -> PlanResponse:
        self._config.require_enabled()
        safe_run_id = _validate_run_id(run_id)
        existing = self._get_required_run(safe_run_id)
        if existing.status not in {"draft", "blocked", "awaiting_confirmation"}:
            raise InvalidStateTransitionError("当前状态不允许生成规划。")

        inspecting_run = self._store.begin_inspection(safe_run_id)
        try:
            _run_root, inputs_dir, _outputs_dir = self._run_directories(safe_run_id, create=False)
            inspection = self._inspect_inputs(safe_run_id, inspecting_run.inputs, inputs_dir)
        except AgentRunValidationError:
            self._store.mark_failed(safe_run_id, "invalid_input")
            raise
        except Exception:
            failed = self._store.mark_failed(safe_run_id, "invalid_input")
            return PlanResponse(run=_to_public_run(failed), plan_version=failed.plan_version)
        try:
            planning_run = self._store.begin_planning(safe_run_id)
            planning_result = self._planner.plan(planning_run.goal, inspection)
            planning_result = _enforce_inspection_requirements(planning_result, inspection)
            challenge = self._store.save_plan(safe_run_id, inspection, planning_result)
        except Exception:
            self._store.mark_failed(safe_run_id, "model_unavailable")
            raise ModelUnavailableError("AI 模型服务暂时不可用，请稍后重试。")
        return PlanResponse(
            run=_to_public_run(challenge.run),
            plan_version=challenge.plan_version,
            confirmation_token=challenge.confirmation_token,
        )

    def confirm_run(self, run_id: str, request: ConfirmRunRequest) -> PublicAgentRun:
        self._config.require_enabled()
        safe_run_id = _validate_run_id(run_id)
        existing = self._get_required_run(safe_run_id)
        if existing.status in {"succeeded", "failed", "cancelled"}:
            return _to_public_run(existing)
        if existing.status in {"confirmed", "running"}:
            return _to_public_run(existing)

        self._store.confirm(safe_run_id, request.plan_version, request.confirmation_token)
        try:
            running = self._store.mark_running(safe_run_id)
            execution_request = self._execution_request(running)
            execution_result = self._execution_service.execute(execution_request)
            if not execution_result.success:
                return _to_public_run(self._store.mark_failed(safe_run_id, "execution_failed"))
            _validate_current_run_output(execution_request.output_dir, execution_result.output_filename)
            stored_result = AgentExecutionResult(
                output_filename=execution_result.output_filename,
                response_payload=_public_execution_payload(execution_result, safe_run_id),
            )
            return _to_public_run(self._store.mark_succeeded(safe_run_id, stored_result))
        except AgentExecutionBoundaryError:
            return _to_public_run(self._store.mark_failed(safe_run_id, "execution_failed"))
        except Exception:
            return _to_public_run(self._store.mark_failed(safe_run_id, "execution_failed"))

    def get_run(self, run_id: str) -> PublicAgentRun:
        self._config.require_enabled()
        return _to_public_run(self._get_required_run(_validate_run_id(run_id)))

    def cancel_run(self, run_id: str) -> PublicAgentRun:
        self._config.require_enabled()
        return _to_public_run(self._store.cancel(_validate_run_id(run_id)))

    def get_result_download_path(self, run_id: str) -> Path:
        self._config.require_enabled()
        run = self._get_required_run(_validate_run_id(run_id))
        if run.status != "succeeded" or run.result is None:
            raise InvalidStateTransitionError("当前运行尚无可下载结果。")
        _run_root, _inputs_dir, outputs_dir = self._run_directories(run.run_id, create=False)
        _validate_current_run_output(str(outputs_dir), run.result.output_filename)
        return _require_path_under(outputs_dir / run.result.output_filename, outputs_dir)

    def _get_required_run(self, run_id: str) -> AgentRun:
        run = self._store.get_run(run_id)
        if run is None:
            raise RunNotFoundError("运行记录不存在。")
        return run

    def _run_directories(self, run_id: str, *, create: bool) -> tuple[Path, Path, Path]:
        safe_run_id = _validate_run_id(run_id)
        root = self._config.data_dir.resolve() / "runs" / safe_run_id
        inputs_dir = root / "inputs"
        outputs_dir = root / "outputs"
        if create:
            inputs_dir.mkdir(parents=True, exist_ok=False)
            outputs_dir.mkdir(parents=True, exist_ok=False)
        elif not inputs_dir.is_dir() or not outputs_dir.is_dir():
            raise AgentRunValidationError("运行文件不可用，请创建新任务重试。")
        return root, inputs_dir, outputs_dir

    def _execution_request(self, run: AgentRun) -> JesscaExecutionRequest:
        if run.plan is None or run.plan.action != "jessca_invoice_check":
            raise AgentExecutionBoundaryError("运行计划无效。")
        _run_root, inputs_dir, outputs_dir = self._execution_directories(run.run_id)
        invoices = tuple(str(item.stored_path) for item in run.inputs if item.role == "invoice")
        references = tuple(str(item.stored_path) for item in run.inputs if item.role == "reference")
        tc_invoices = tuple(str(item.stored_path) for item in run.inputs if item.role == "tc_invoice")
        if not invoices or len(references) != 1:
            raise AgentExecutionBoundaryError("运行输入不完整。")
        for path in (*invoices, references[0], *tc_invoices):
            _require_path_under(path, inputs_dir)
        return JesscaExecutionRequest(
            invoice_paths=invoices,
            reference_path=references[0],
            tc_invoice_paths=tc_invoices,
            output_dir=str(outputs_dir),
            request_id=run.run_id,
        )

    def _execution_directories(self, run_id: str) -> tuple[Path, Path, Path]:
        """仅在已存在且受控的 run/inputs 边界内补建执行输出目录。"""

        safe_run_id = _validate_run_id(run_id)
        runs_dir = (self._config.data_dir.resolve() / "runs").resolve(strict=True)
        run_root = _require_path_under(runs_dir / safe_run_id, runs_dir)
        inputs_dir = _require_path_under(run_root / "inputs", run_root)
        if not run_root.is_dir() or not inputs_dir.is_dir():
            raise AgentExecutionBoundaryError("运行文件边界无效。")

        outputs_candidate = run_root / "outputs"
        if not outputs_candidate.exists():
            try:
                outputs_candidate.mkdir(exist_ok=False)
            except OSError as error:
                raise AgentExecutionBoundaryError("运行输出目录不可用。") from error
        outputs_dir = _require_path_under(outputs_candidate, run_root)
        if not outputs_dir.is_dir():
            raise AgentExecutionBoundaryError("运行输出目录不可用。")
        return run_root, inputs_dir, outputs_dir


def build_jessca_agent_service(config: JesscaAgentConfig | None = None) -> JesscaAgentService:
    config = config or load_jessca_agent_config()
    config.require_enabled()
    gateway = OllamaGateway(config)
    upload_dir = Path(os.environ.get("TMS_BACKEND_DATA_DIR") or BACKEND_ROOT / "data") / "uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    return JesscaAgentService(
        config=config,
        store=AgentRunStore(config.data_dir / "agent-runs.sqlite3"),
        planner=JesscaAgentPlanner(gateway, model_name=config.model_name),
        execution_service=JesscaExecutionService(JesscaModule(), str(upload_dir)),
        model_health=gateway.health,
        close_model_client=gateway.close,
    )


def _validate_goal(goal: str) -> str:
    if not isinstance(goal, str):
        raise AgentRunValidationError("任务目标无效。")
    normalized = goal.strip()
    if not normalized or len(normalized) > 2_000:
        raise AgentRunValidationError("任务目标长度必须在 1 到 2000 个字符之间。")
    return normalized


def _validate_run_id(run_id: str) -> str:
    if not isinstance(run_id, str) or not _RUN_ID_PATTERN.fullmatch(run_id):
        raise AgentRunValidationError("运行标识无效。")
    return run_id


def _validate_uploads(
    invoices: Sequence[UploadFile],
    reference_files: Sequence[UploadFile],
    tc_invoice_files: Sequence[UploadFile],
) -> tuple[tuple[str, str, UploadFile], ...]:
    validated: list[tuple[str, str, UploadFile]] = []
    for upload in invoices:
        validated.append(("invoice", _validate_upload_name(upload, ALLOWED_EXCEL_EXTENSIONS, "发票文件"), upload))
    for upload in reference_files:
        validated.append(("reference", _validate_upload_name(upload, ALLOWED_EXCEL_EXTENSIONS, "参考文件"), upload))
    for upload in tc_invoice_files:
        validated.append(("tc_invoice", _validate_upload_name(upload, _PDF_EXTENSIONS, "TC INV PDF"), upload))
    return tuple(validated)


def _validate_upload_name(upload: UploadFile, extensions: set[str], label: str) -> str:
    try:
        safe_name = validate_upload_filename(upload.filename, extensions, label)
    except ValueError as error:
        raise AgentRunValidationError(str(error)) from error
    if len(f"{'f' * 32}_{safe_name}".encode("utf-8")) > _MAX_SAFE_STORED_FILENAME_BYTES:
        raise AgentRunValidationError("文件名过长，请缩短后重试。")
    size = _upload_size(upload)
    if size > _MAX_UPLOAD_BYTES:
        raise AgentRunValidationError(f"{label} 不能超过 25 MiB。")
    return safe_name


def _upload_size(upload: UploadFile) -> int:
    try:
        position = upload.file.tell()
        upload.file.seek(0, os.SEEK_END)
        size = upload.file.tell()
        upload.file.seek(position)
    except (AttributeError, OSError):
        size = getattr(upload, "size", None)
    if isinstance(size, bool) or not isinstance(size, int) or size < 0:
        raise AgentRunValidationError("上传文件大小无效。")
    return size


def _save_upload(item: tuple[str, str, UploadFile], inputs_dir: Path) -> StoredInput:
    role, safe_name, upload = item
    input_id = uuid.uuid4().hex
    destination = inputs_dir / f"{input_id}_{safe_name}"
    _require_path_under(destination, inputs_dir, require_exists=False)
    upload.file.seek(0)
    copy_upload_to_path(upload, str(destination))
    size_bytes, sha256 = _file_size_and_sha256(destination)
    if size_bytes > _MAX_UPLOAD_BYTES:
        destination.unlink(missing_ok=True)
        raise AgentRunValidationError("上传文件不能超过 25 MiB。")
    return StoredInput(
        input_id=input_id,
        role=role,  # type: ignore[arg-type]
        original_name=safe_name,
        stored_path=destination,
        size_bytes=size_bytes,
        sha256=sha256,
    )


def _file_size_and_sha256(path: Path) -> tuple[int, str]:
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as source:
        while chunk := source.read(_HASH_CHUNK_SIZE):
            size += len(chunk)
            if size > _MAX_UPLOAD_BYTES:
                break
            digest.update(chunk)
    return size, digest.hexdigest()


def _require_path_under(path: str | Path, root: Path, *, require_exists: bool = True) -> Path:
    try:
        trusted_root = root.resolve(strict=True)
        candidate = Path(path).resolve(strict=require_exists)
        candidate.relative_to(trusted_root)
    except (OSError, RuntimeError, ValueError) as error:
        raise AgentExecutionBoundaryError("运行文件边界无效。") from error
    return candidate


def _validate_current_run_output(output_dir: str, output_filename: str) -> None:
    try:
        safe_name = validate_upload_filename(output_filename, _OUTPUT_EXTENSIONS, "结果文件")
    except ValueError as error:
        raise AgentExecutionBoundaryError("结果文件无效。") from error
    _require_path_under(Path(output_dir) / safe_name, Path(output_dir))


def _remove_empty_directory(directory: Path) -> None:
    try:
        directory.rmdir()
    except OSError:
        pass


def _enforce_inspection_requirements(
    result: PlanningResult,
    inspection: InputInspection,
) -> PlanningResult:
    """规划器之外再执行一次确定性输入门禁，避免替换实现绕过必填文件。"""

    if not inspection.missing_inputs:
        return result
    missing_inputs = tuple(dict.fromkeys((*result.plan.missing_inputs, *inspection.missing_inputs)))
    return PlanningResult(
        plan=result.plan.model_copy(update={"status": "blocked", "missing_inputs": missing_inputs}),
        model_name=result.model_name,
        duration_ms=result.duration_ms,
        repair_count=result.repair_count,
    )


def _to_public_run(run: AgentRun) -> PublicAgentRun:
    status = "running" if run.status in {"confirmed", "running"} else "planning" if run.status == "inspecting" else run.status
    result = _to_public_result(run.result) if run.result is not None else None
    return PublicAgentRun(
        run_id=run.run_id,
        status=status,  # type: ignore[arg-type]
        goal=run.goal,
        plan_version=run.plan_version,
        inputs=tuple(
            PublicStoredInput(
                input_id=item.input_id,
                role=item.role,
                original_name=item.original_name,
                size_bytes=item.size_bytes,
                sha256=item.sha256,
            )
            for item in run.inputs
        ),
        inspection=_to_public_inspection(run.inspection),
        plan=(PublicAgentPlan(**run.plan.model_dump()) if run.plan is not None else None),
        model_name=run.model_name,
        model_duration_ms=run.model_duration_ms,
        repair_count=run.repair_count,
        result=result,
        public_error=run.public_error,
        created_at=run.created_at,
        updated_at=run.updated_at,
    )


def _to_public_inspection(inspection: InputInspection | None) -> PublicInputInspection | None:
    if inspection is None:
        return None
    return PublicInputInspection(
        input_set_id=inspection.input_set_id,
        files=tuple(
            PublicInspectedFile(
                input_id=file.input_id,
                role=file.role,
                original_name=file.original_name,
                extension=file.extension,
                size_bytes=file.size_bytes,
                sha256=file.sha256,
                sheet_names=file.sheet_names,
                candidate_headers=file.candidate_headers,
                page_count=file.page_count,
                warnings=file.warnings,
            )
            for file in inspection.files
        ),
        missing_inputs=inspection.missing_inputs,
        warnings=inspection.warnings,
    )


def _public_execution_payload(execution_result: JesscaExecutionResult, run_id: str) -> dict[str, object]:
    payload = execution_result.response_payload
    filename = execution_result.output_filename
    return {
        "success": True,
        "message": _bounded_text(payload.get("message"), "处理完成"),
        "logs": tuple(_bounded_text(item, "") for item in _string_sequence(payload.get("logs"), 100) if item),
        "invoice_count": _non_negative_int(payload.get("invoice_count")),
        "total_items": _non_negative_int(payload.get("total_items")),
        "matches": _integer_mapping(payload.get("matches")),
        "output_file": filename,
        "request_id": _bounded_identifier(payload.get("request_id")),
        "history_id": _bounded_identifier(payload.get("history_id")),
        "result_download_path": f"/api/agent/jessca/runs/{run_id}/download",
        "result_download_backend_target": "local",
        "history_warnings": tuple(_bounded_text(item, "") for item in _string_sequence(payload.get("history_warnings"), 20) if item),
    }


def _to_public_result(result: AgentExecutionResult) -> PublicExecutionResult:
    return PublicExecutionResult.model_validate(result.response_payload)


def _bounded_text(value: object, fallback: str) -> str:
    if not isinstance(value, str):
        return fallback
    return value[:500]


def _bounded_identifier(value: object) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value):
        return ""
    return value


def _string_sequence(value: object, limit: int) -> tuple[str, ...]:
    if not isinstance(value, list | tuple):
        return ()
    return tuple(item for item in value[:limit] if isinstance(item, str))


def _non_negative_int(value: object) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def _integer_mapping(value: object) -> dict[str, int]:
    if not isinstance(value, dict):
        return {}
    return {
        key[:128]: item
        for key, item in value.items()
        if isinstance(key, str) and isinstance(item, int) and not isinstance(item, bool)
    }


def _unavailable_model_health() -> ModelHealth:
    return ModelHealth(False, "", "", "AI 模型服务暂时不可用，请稍后重试。")
