"""TOS 受监督 Agent 的本地应用服务与公开 DTO。"""

from __future__ import annotations

import hashlib
import json
import logging
import shutil
import stat
import threading
import uuid
from collections.abc import Callable, Iterator, Mapping, Sequence
from pathlib import Path
from typing import Literal, Protocol, cast

from fastapi import UploadFile
from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator
from pydantic.alias_generators import to_camel

from modules.jessca_execution_service import JesscaExecutionService
from modules.jessca_module import JesscaModule
from modules.tos_agent.config import TosAgentConfig, load_tos_agent_config
from modules.tos_agent.file_intelligence import classify_attachments
from modules.tos_agent.jessca_tool import JesscaToolAdapter
from modules.tos_agent.model_gateway import (
    MODEL_UNAVAILABLE_MESSAGE,
    ModelGateway,
    ModelUnavailableError,
)
from modules.tos_agent.model_gateway_factory import build_model_gateway
from modules.tos_agent.orchestrator import (
    AgentAttachment,
    AgentContext,
    AgentOrchestrator,
    OrchestratorOutcome,
)
from modules.tos_agent.schemas import (
    AgentEvent,
    AgentMessage,
    AgentThread,
    ArtifactRecord,
    AttachmentClassification,
    PlanSnapshot,
    StoredAttachment,
    TaskRun,
    TaskRunStatus,
    ToolCallRecord,
    ToolName,
)
from modules.tos_agent.store import (
    AnalysisTraceWrite,
    ArtifactWrite,
    AttachmentWrite,
    InvalidStateTransitionError,
    TosAgentStore,
    TosAgentStoreError,
)
from modules.tos_agent.tool_registry import (
    ToolArtifact,
    ToolContext,
    ToolObservation,
    ToolRegistry,
    build_registry,
)
from utils.request_identity import DataScope


logger = logging.getLogger(__name__)

MAX_UPLOAD_FILES = 20
MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024
MAX_SUBMISSION_SIZE_BYTES = 100 * 1024 * 1024
UPLOAD_CHUNK_SIZE_BYTES = 1024 * 1024
SUPPORTED_UPLOAD_EXTENSIONS = frozenset({".xlsx", ".xlsm", ".xls", ".pdf"})
SUPPORTED_ARTIFACT_EXTENSIONS = frozenset({".xlsx", ".xlsm"})

DISABLED_MESSAGE = "AI 助手当前未启用。"
CONFLICT_MESSAGE = "当前任务正在处理中，请稍后再试。"
INVALID_REQUEST_MESSAGE = "消息内容不合法。"
INVALID_UPLOAD_MESSAGE = "附件不符合安全要求。"
ATTACHMENT_SAVE_MESSAGE = "保存附件失败，请重试。"
ANALYSIS_FAILED_MESSAGE = "AI 分析失败，请稍后重试。"
EXECUTION_FAILED_MESSAGE = "业务执行失败，请检查输入后重试。"
INVALID_ARTIFACT_MESSAGE = "结果文件不可用。"

_MUTABLE_RUN_STATUSES = frozenset({
    "needs_input",
    "awaiting_confirmation",
    "failed",
    "interrupted",
})
_ACTIVE_RUN_STATUSES = frozenset({"collecting", "analyzing", "running"})
_TERMINAL_RUN_STATUSES = frozenset({"succeeded", "cancelled"})
_WINDOWS_RESERVED_STEMS = frozenset({
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{index}" for index in range(1, 10)),
    *(f"LPT{index}" for index in range(1, 10)),
})


def _is_reparse_boundary(path: Path) -> bool:
    """保守识别符号链接、junction 及其他 Windows reparse point。"""

    try:
        if path.is_symlink():
            return True
        is_junction = getattr(path, "is_junction", None)
        if callable(is_junction) and is_junction():
            return True
        file_attributes = getattr(path.lstat(), "st_file_attributes", 0)
        reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
        return bool(reparse_flag and file_attributes & reparse_flag)
    except (OSError, RuntimeError, TypeError):
        return True


class AgentServiceError(ValueError):
    """可由 API 层安全映射的应用服务错误。"""


class AgentDisabledError(AgentServiceError):
    """本地 AI 助手未启用。"""


class AgentConflictError(AgentServiceError):
    """同一 Thread 已有活动 Run。"""


class AgentRequestError(AgentServiceError):
    """用户消息不符合公开请求边界。"""


class UnsafeUploadError(AgentServiceError):
    """附件未通过名称、大小或文件边界检查。"""


class UploadTooLargeError(UnsafeUploadError):
    """附件字节数超过单文件或单次提交上限。"""


class UnsafeArtifactError(AgentServiceError):
    """结果产物未通过二次文件边界检查。"""


class _FrozenPublicMapping(Mapping[str, object]):
    """仅用不可变 tuple 保存公开 JSON object，避免保留可变 backing store。"""

    __slots__ = ("_items",)

    def __init__(self, items: Sequence[tuple[str, object]]) -> None:
        object.__setattr__(self, "_items", tuple(items))

    def __getitem__(self, key: str) -> object:
        for item_key, item_value in self._items:
            if item_key == key:
                return item_value
        raise KeyError(key)

    def __iter__(self) -> Iterator[str]:
        return (key for key, _ in self._items)

    def __len__(self) -> int:
        return len(self._items)

    def __setattr__(self, name: str, value: object) -> None:
        del name, value
        raise AttributeError("公开 DTO 映射不可修改。")

    def __delattr__(self, name: str) -> None:
        del name
        raise AttributeError("公开 DTO 映射不可修改。")


def _freeze_public_json(value: object) -> object:
    if isinstance(value, _FrozenPublicMapping):
        return value
    if isinstance(value, Mapping):
        frozen_items: list[tuple[str, object]] = []
        for key, item_value in value.items():
            if type(key) is not str:
                raise ValueError("公开 DTO JSON object 的键必须是字符串。")
            frozen_items.append((key, _freeze_public_json(item_value)))
        return _FrozenPublicMapping(frozen_items)
    if isinstance(value, (list, tuple)):
        return tuple(_freeze_public_json(item) for item in value)
    if value is None or type(value) in {str, int, float, bool}:
        return value
    raise ValueError("公开 DTO 只能包含 JSON 值。")


def _freeze_public_mapping(value: Mapping[str, object]) -> Mapping[str, object]:
    frozen = _freeze_public_json(value)
    if not isinstance(frozen, Mapping):
        raise ValueError("公开 DTO 字段必须是 JSON object。")
    return frozen


def _serialize_public_json(value: object) -> object:
    if isinstance(value, Mapping):
        return {key: _serialize_public_json(item) for key, item in value.items()}
    if isinstance(value, tuple):
        return [_serialize_public_json(item) for item in value]
    return value


class _PublicModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        extra="forbid",
        frozen=True,
        strict=True,
        serialize_by_alias=True,
    )


class PublicAttachment(_PublicModel):
    attachment_id: str
    name: str
    size_bytes: int
    sha256: str
    document_type: str
    confidence: float | None
    evidence: tuple[str, ...]
    warnings: tuple[str, ...]
    created_at: str


class PublicPlan(_PublicModel):
    plan_version: int
    tool_name: str
    attachment_ids: tuple[str, ...]
    normalized_arguments: Mapping[str, object]
    steps: tuple[str, ...]
    expected_artifacts: tuple[str, ...]
    warnings: tuple[str, ...]

    @field_validator("normalized_arguments", mode="after")
    @classmethod
    def _freeze_normalized_arguments(
        cls,
        value: Mapping[str, object],
    ) -> Mapping[str, object]:
        del cls
        return _freeze_public_mapping(value)

    @field_serializer("normalized_arguments")
    def _serialize_normalized_arguments(
        self,
        value: Mapping[str, object],
    ) -> object:
        del self
        return _serialize_public_json(value)


class PublicToolCall(_PublicModel):
    tool_call_id: str
    tool_name: str
    side_effect: str
    normalized_arguments: Mapping[str, object]
    status: str
    observation: Mapping[str, object] | None
    created_at: str
    finished_at: str | None

    @field_validator("normalized_arguments", "observation", mode="after")
    @classmethod
    def _freeze_json_mapping(
        cls,
        value: Mapping[str, object] | None,
    ) -> Mapping[str, object] | None:
        del cls
        return None if value is None else _freeze_public_mapping(value)

    @field_serializer("normalized_arguments", "observation")
    def _serialize_json_mapping(
        self,
        value: Mapping[str, object] | None,
    ) -> object:
        del self
        return None if value is None else _serialize_public_json(value)


class PublicArtifact(_PublicModel):
    artifact_id: str
    name: str
    size_bytes: int
    sha256: str
    created_at: str


class PublicTaskRun(_PublicModel):
    run_id: str
    thread_id: str
    message_id: str
    goal: str
    attachment_ids: tuple[str, ...]
    status: TaskRunStatus
    plan_version: int
    plan: PublicPlan | None
    tool_calls: tuple[PublicToolCall, ...]
    artifacts: tuple[PublicArtifact, ...]
    created_at: str
    updated_at: str


class PublicAgentMessage(_PublicModel):
    message_id: str
    thread_id: str
    role: str
    content: str
    attachment_ids: tuple[str, ...]
    created_at: str


class PublicAgentEvent(_PublicModel):
    event_id: int
    thread_id: str
    run_id: str | None
    event_type: str
    payload: Mapping[str, object]
    created_at: str

    @field_validator("payload", mode="after")
    @classmethod
    def _freeze_payload(
        cls,
        value: Mapping[str, object],
    ) -> Mapping[str, object]:
        del cls
        return _freeze_public_mapping(value)

    @field_serializer("payload")
    def _serialize_payload(self, value: Mapping[str, object]) -> object:
        del self
        return _serialize_public_json(value)


class PublicAgentThread(_PublicModel):
    thread_id: str
    title: str
    messages: tuple[PublicAgentMessage, ...]
    attachments: tuple[PublicAttachment, ...]
    runs: tuple[PublicTaskRun, ...]
    created_at: str
    updated_at: str


class PublicAgentThreadSummary(_PublicModel):
    thread_id: str
    title: str
    updated_at: str
    latest_run_status: TaskRunStatus | None = None


class AcceptedAgentRun(_PublicModel):
    message_id: str
    run_id: str
    status: TaskRunStatus


class ConfirmRunRequest(_PublicModel):
    plan_version: int = Field(ge=1)
    confirmation_token: str = Field(min_length=1, max_length=500)


class ConfirmationChallengeResponse(_PublicModel):
    run_id: str
    plan_version: int
    confirmation_token: str


class _Orchestrator(Protocol):
    def run(
        self,
        context: AgentContext,
        emit: Callable[[dict[str, object]], None],
    ) -> OrchestratorOutcome: ...


class TosAgentService:
    """把本地持久化、模型分析和冻结执行组合为受监督闭环。"""

    def __init__(
        self,
        config: TosAgentConfig,
        *,
        store: TosAgentStore | None = None,
        orchestrator: _Orchestrator | None = None,
        registry: ToolRegistry | None = None,
        close_callback: Callable[[], None] | None = None,
    ) -> None:
        self._config = config
        self._enabled = config.enabled
        self._store = store
        self._orchestrator = orchestrator
        self._registry = registry
        self._close_callback = close_callback
        self._closed = False
        self._locks_guard = threading.Lock()
        self._run_locks: dict[str, threading.Lock] = {}
        self._thread_locks: dict[str, threading.Lock] = {}
        self._data_dir: Path | None = None
        self._runs_root: Path | None = None

        if not self._enabled:
            return
        if store is None or orchestrator is None or registry is None:
            raise ValueError("启用 AI 助手时必须提供完整运行依赖。")
        config.data_dir.mkdir(parents=True, exist_ok=True)
        self._data_dir = config.data_dir.resolve(strict=True)
        runs_root = self._data_dir / "runs"
        runs_root.mkdir(parents=True, exist_ok=True)
        if _is_reparse_boundary(runs_root):
            raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
        resolved_runs_root = runs_root.resolve(strict=True)
        if resolved_runs_root.parent != self._data_dir or not resolved_runs_root.is_dir():
            raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
        self._runs_root = resolved_runs_root

    def create_thread(self, title: str = "新对话") -> PublicAgentThread:
        self._require_enabled()
        if type(title) is not str:
            raise AgentRequestError(INVALID_REQUEST_MESSAGE)
        normalized_title = title.strip()
        if not normalized_title or len(normalized_title) > 500:
            raise AgentRequestError(INVALID_REQUEST_MESSAGE)
        assert self._store is not None
        thread = self._store.create_thread(normalized_title)
        return self._public_thread(thread)

    def submit_message(
        self,
        thread_id: str,
        content: str,
        uploads: Sequence[UploadFile],
    ) -> AcceptedAgentRun:
        self._require_enabled()
        normalized_content = self._validated_content(content)
        normalized_uploads = tuple(uploads)
        assert self._store is not None

        thread_lock = self._thread_lock(thread_id)
        with thread_lock:
            runs = self._store.list_runs(thread_id)
            latest_run = runs[-1] if runs else None
            if latest_run is None or latest_run.status in _TERMINAL_RUN_STATUSES:
                return self._create_submission(
                    thread_id,
                    normalized_content,
                    normalized_uploads,
                )
            if latest_run.status in _MUTABLE_RUN_STATUSES:
                return self._resume_submission(
                    latest_run,
                    normalized_content,
                    normalized_uploads,
                )
            if latest_run.status in _ACTIVE_RUN_STATUSES:
                raise AgentConflictError(CONFLICT_MESSAGE)
            raise AgentConflictError(CONFLICT_MESSAGE)

    def process_run(self, run_id: str) -> None:
        self._require_enabled()
        run_lock = self._acquire_run_lock(run_id)
        if run_lock is None:
            return
        analyzing_run: TaskRun | None = None
        try:
            assert self._store is not None
            assert self._orchestrator is not None
            run = self._store.get_run(run_id)
            if run.status == "collecting":
                run = self._store.begin_analysis(run_id)
            elif run.status != "analyzing":
                return
            analyzing_run = run

            attachments = tuple(
                self._store.get_attachment(attachment_id)
                for attachment_id in run.attachment_ids
            )
            attachments = self._validated_run_attachments(run, attachments)
            classifications = classify_attachments(attachments)
            classified_attachments = self._store.save_attachment_classifications(classifications)
            classification_by_id = {
                item.attachment_id: item for item in classifications
            }
            attachment_by_id = {
                item.attachment_id: item for item in classified_attachments
            }
            tool_context = self._build_tool_context(
                run,
                attachment_by_id,
                classification_by_id,
            )
            context = AgentContext(
                thread_id=run.thread_id,
                run_id=run.run_id,
                goal=run.goal,
                messages=tuple(
                    message
                    for message in self._store.list_messages(run.thread_id)
                    if message.role in {"user", "assistant"}
                ),
                attachments=tuple(
                    AgentAttachment.from_stored_attachment(attachment_by_id[attachment_id])
                    for attachment_id in run.attachment_ids
                ),
                prior_observations=(),
                tool_context=tool_context,
            )
            outcome = self._orchestrator.run(context, self._ignore_orchestrator_event)
            self._persist_analysis_outcome(run, attachment_by_id, outcome)
        except ModelUnavailableError:
            if analyzing_run is not None:
                self._fail_analysis(
                    analyzing_run,
                    MODEL_UNAVAILABLE_MESSAGE,
                    "model_unavailable",
                )
        except InvalidStateTransitionError:
            return
        except Exception as error:
            logger.error(
                "TOS Agent analysis failed code=analysis_failed error_type=%s",
                type(error).__name__,
            )
            if analyzing_run is not None:
                self._fail_analysis(
                    analyzing_run,
                    ANALYSIS_FAILED_MESSAGE,
                    "analysis_failed",
                )
        finally:
            self._release_run_lock(run_id, run_lock)

    def issue_confirmation_challenge(self, run_id: str) -> ConfirmationChallengeResponse:
        self._require_enabled()
        assert self._store is not None
        run = self._store.get_run(run_id)
        if run.current_plan is None:
            raise InvalidStateTransitionError("当前状态不允许发起确认。")
        challenge = self._store.issue_confirmation_challenge(
            run_id,
            run.current_plan.plan_version,
        )
        return ConfirmationChallengeResponse(
            run_id=challenge.run_id,
            plan_version=challenge.plan_version,
            confirmation_token=challenge.confirmation_token,
        )

    def confirm_run(
        self,
        run_id: str,
        request: ConfirmRunRequest,
    ) -> AcceptedAgentRun:
        self._require_enabled()
        assert self._store is not None
        run = self._store.confirm_plan(
            run_id,
            request.plan_version,
            request.confirmation_token,
        )
        return AcceptedAgentRun(
            message_id=run.message_id,
            run_id=run.run_id,
            status=run.status,
        )

    def execute_confirmed_run(
        self,
        run_id: str,
        data_scope: DataScope | None = None,
    ) -> None:
        self._require_enabled()
        run_lock = self._acquire_run_lock(run_id)
        if run_lock is None:
            return
        pending_tool_call_id: str | None = None
        try:
            assert self._store is not None
            assert self._registry is not None
            try:
                run = self._store.mark_running(run_id)
            except InvalidStateTransitionError:
                return
            plan = run.current_plan
            if plan is None:
                raise ValueError("confirmed run has no plan")
            definition = self._registry.get_execution_tool(plan.tool_name)
            validated_arguments = definition.input_model.model_validate(
                dict(plan.normalized_arguments),
            )
            tool_context = self._tool_context_for_persisted_run(run, data_scope)
            pending = self._store.append_tool_call(
                run_id,
                plan.tool_name,
                "execution",
                dict(plan.normalized_arguments),
            )
            pending_tool_call_id = pending.tool_call_id
            raw_observation = definition.handler(tool_context, validated_arguments)
            clean_observation = (
                raw_observation.model_dump(mode="python")
                if isinstance(raw_observation, BaseModel)
                else raw_observation
            )
            observation = definition.output_model.model_validate(clean_observation)
            if (
                not isinstance(observation, ToolObservation)
                or observation.tool_name != plan.tool_name
                or len(observation.artifacts) != 1
            ):
                raise ValueError("execution result is invalid")
            artifact_metadata = self._validated_artifacts(
                run_id,
                tool_context.output_dir,
                observation.artifacts,
            )
            safe_name, stored_path, size_bytes, sha256 = artifact_metadata[0]
            self._store.complete_execution_success(
                run_id,
                pending_tool_call_id,
                {
                    "summary": observation.summary,
                    "artifact_count": len(artifact_metadata),
                },
                ArtifactWrite(
                    safe_name=safe_name,
                    stored_path=stored_path,
                    size_bytes=size_bytes,
                    sha256=sha256,
                ),
            )
        except Exception as error:
            logger.error(
                "TOS Agent execution failed code=execution_failed error_type=%s",
                type(error).__name__,
            )
            self._fail_execution(run_id, pending_tool_call_id)
        finally:
            self._release_run_lock(run_id, run_lock)

    def get_thread(self, thread_id: str) -> PublicAgentThread:
        self._require_enabled()
        assert self._store is not None
        return self._public_thread(self._store.get_thread(thread_id))

    def list_threads(self, limit: int = 50) -> tuple[PublicAgentThreadSummary, ...]:
        self._require_enabled()
        assert self._store is not None
        return tuple(
            PublicAgentThreadSummary(
                thread_id=summary.thread_id,
                title=summary.title,
                updated_at=summary.updated_at,
                latest_run_status=summary.latest_run_status,
            )
            for summary in self._store.list_threads(limit)
        )

    def get_run(self, run_id: str) -> PublicTaskRun:
        self._require_enabled()
        assert self._store is not None
        return self._public_run(self._store.get_run(run_id))

    def cancel_run(self, run_id: str) -> PublicTaskRun:
        self._require_enabled()
        assert self._store is not None
        return self._public_run(self._store.cancel_run(run_id))

    def list_events(
        self,
        thread_id: str,
        after_event_id: int,
    ) -> tuple[PublicAgentEvent, ...]:
        self._require_enabled()
        assert self._store is not None
        return tuple(
            self._public_event(event)
            for event in self._store.list_events(thread_id, after_event_id)
        )

    def get_artifact_path(self, artifact_id: str) -> Path:
        self._require_enabled()
        assert self._store is not None
        artifact = self._store.get_artifact(artifact_id)
        run = self._store.get_run(artifact.run_id)
        try:
            output_dir = self._run_output_dir(run.run_id)
            stored_path = Path(artifact.stored_path)
            if (
                _is_reparse_boundary(stored_path)
                or stored_path.name != artifact.safe_name
            ):
                raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE)
            resolved = stored_path.resolve(strict=True)
            if resolved.parent != output_dir or not resolved.is_file():
                raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE)
            digest = hashlib.sha256()
            size_bytes = 0
            with resolved.open("rb") as artifact_file:
                while True:
                    chunk = artifact_file.read(UPLOAD_CHUNK_SIZE_BYTES)
                    if not chunk:
                        break
                    size_bytes += len(chunk)
                    digest.update(chunk)
            if (
                _is_reparse_boundary(stored_path)
                or stored_path.resolve(strict=True) != resolved
                or not resolved.is_file()
                or size_bytes != artifact.size_bytes
                or digest.hexdigest() != artifact.sha256
            ):
                raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE)
            return resolved
        except UnsafeArtifactError:
            raise
        except (OSError, RuntimeError, TypeError, ValueError):
            raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE) from None

    def recover_interrupted_runs(self) -> int:
        self._require_enabled()
        assert self._store is not None
        return len(self._store.recover_running_as_interrupted())

    def close(self) -> None:
        callback: Callable[[], None] | None = None
        with self._locks_guard:
            if self._closed:
                return
            self._closed = True
            callback = self._close_callback
            self._close_callback = None
            self._run_locks.clear()
            self._thread_locks.clear()
        if callback is not None:
            callback()

    def _create_submission(
        self,
        thread_id: str,
        content: str,
        uploads: tuple[UploadFile, ...],
    ) -> AcceptedAgentRun:
        run_id = uuid.uuid4().hex
        writes = self._save_new_run_uploads(run_id, uploads)
        assert self._store is not None
        try:
            message, run, _ = self._store.create_submission(
                thread_id,
                run_id,
                content,
                writes,
            )
        except TosAgentStoreError:
            self._remove_new_run(run_id)
            raise
        except Exception:
            self._remove_new_run(run_id)
            raise UnsafeUploadError(ATTACHMENT_SAVE_MESSAGE) from None
        return AcceptedAgentRun(
            message_id=message.message_id,
            run_id=run.run_id,
            status=run.status,
        )

    def _resume_submission(
        self,
        run: TaskRun,
        content: str,
        uploads: tuple[UploadFile, ...],
    ) -> AcceptedAgentRun:
        assert self._store is not None
        existing_attachments = tuple(
            self._store.get_attachment(attachment_id)
            for attachment_id in run.attachment_ids
        )
        if len(existing_attachments) + len(uploads) > MAX_UPLOAD_FILES:
            raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
        existing_names = {item.original_name.casefold() for item in existing_attachments}
        writes, moved_paths = self._save_resume_uploads(
            run.run_id,
            uploads,
            existing_names,
        )
        try:
            message, resumed, _ = self._store.resume_submission(
                run.run_id,
                content,
                writes,
            )
        except TosAgentStoreError:
            self._remove_paths(moved_paths)
            raise
        except Exception:
            self._remove_paths(moved_paths)
            raise UnsafeUploadError(ATTACHMENT_SAVE_MESSAGE) from None
        return AcceptedAgentRun(
            message_id=message.message_id,
            run_id=resumed.run_id,
            status=resumed.status,
        )

    def _save_new_run_uploads(
        self,
        run_id: str,
        uploads: tuple[UploadFile, ...],
    ) -> tuple[AttachmentWrite, ...]:
        self._validate_upload_set(uploads, existing_names=frozenset())
        runs_root = self._required_runs_root()
        staging_root = runs_root / f".pending-{run_id}"
        run_root = runs_root / run_id
        try:
            staging_inputs = staging_root / "inputs"
            staging_outputs = staging_root / "outputs"
            staging_inputs.mkdir(parents=True, exist_ok=False)
            staging_outputs.mkdir()
            saved = self._write_uploads(uploads, staging_inputs)
            staging_root.replace(run_root)
            return tuple(
                AttachmentWrite(
                    original_name=name,
                    stored_path=run_root / "inputs" / name,
                    size_bytes=size_bytes,
                    sha256=sha256,
                )
                for name, size_bytes, sha256 in saved
            )
        except UnsafeUploadError:
            shutil.rmtree(staging_root, ignore_errors=True)
            shutil.rmtree(run_root, ignore_errors=True)
            raise
        except Exception:
            shutil.rmtree(staging_root, ignore_errors=True)
            shutil.rmtree(run_root, ignore_errors=True)
            raise UnsafeUploadError(ATTACHMENT_SAVE_MESSAGE) from None

    def _save_resume_uploads(
        self,
        run_id: str,
        uploads: tuple[UploadFile, ...],
        existing_names: set[str],
    ) -> tuple[tuple[AttachmentWrite, ...], tuple[Path, ...]]:
        self._validate_upload_set(uploads, existing_names=frozenset(existing_names))
        if not uploads:
            return (), ()
        runs_root = self._required_runs_root()
        staging_root = runs_root / f".pending-{run_id}"
        staging_inputs = staging_root / "inputs"
        destination_inputs = self._run_inputs_dir(run_id)
        moved_paths: list[Path] = []
        try:
            staging_inputs.mkdir(parents=True, exist_ok=False)
            saved = self._write_uploads(uploads, staging_inputs)
            for name, _, _ in saved:
                source = staging_inputs / name
                destination = destination_inputs / name
                source.replace(destination)
                moved_paths.append(destination)
            shutil.rmtree(staging_root, ignore_errors=True)
            writes = tuple(
                AttachmentWrite(
                    original_name=name,
                    stored_path=destination_inputs / name,
                    size_bytes=size_bytes,
                    sha256=sha256,
                )
                for name, size_bytes, sha256 in saved
            )
            return writes, tuple(moved_paths)
        except UnsafeUploadError:
            self._remove_paths(moved_paths)
            shutil.rmtree(staging_root, ignore_errors=True)
            raise
        except Exception:
            self._remove_paths(moved_paths)
            shutil.rmtree(staging_root, ignore_errors=True)
            raise UnsafeUploadError(ATTACHMENT_SAVE_MESSAGE) from None

    def _validate_upload_set(
        self,
        uploads: tuple[UploadFile, ...],
        *,
        existing_names: frozenset[str],
    ) -> None:
        if len(uploads) > MAX_UPLOAD_FILES:
            raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
        names = set(existing_names)
        for upload in uploads:
            filename = upload.filename
            if type(filename) is not str:
                raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
            self._validate_windows_basename(filename)
            if Path(filename).suffix.lower() not in SUPPORTED_UPLOAD_EXTENSIONS:
                raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
            normalized_name = filename.casefold()
            if normalized_name in names:
                raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
            names.add(normalized_name)

    def _write_uploads(
        self,
        uploads: tuple[UploadFile, ...],
        destination: Path,
    ) -> tuple[tuple[str, int, str], ...]:
        saved: list[tuple[str, int, str]] = []
        total_size = 0
        for upload in uploads:
            filename = cast(str, upload.filename)
            target = destination / filename
            file_size = 0
            digest = hashlib.sha256()
            try:
                with target.open("xb") as output:
                    while True:
                        chunk = upload.file.read(UPLOAD_CHUNK_SIZE_BYTES)
                        if not isinstance(chunk, bytes):
                            raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
                        if not chunk:
                            break
                        file_size += len(chunk)
                        total_size += len(chunk)
                        if (
                            file_size > MAX_FILE_SIZE_BYTES
                            or total_size > MAX_SUBMISSION_SIZE_BYTES
                        ):
                            raise UploadTooLargeError(INVALID_UPLOAD_MESSAGE)
                        digest.update(chunk)
                        output.write(chunk)
            except UnsafeUploadError:
                raise
            except Exception:
                raise UnsafeUploadError(ATTACHMENT_SAVE_MESSAGE) from None
            if file_size == 0:
                raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
            saved.append((filename, file_size, digest.hexdigest()))
        return tuple(saved)

    def _persist_analysis_outcome(
        self,
        run: TaskRun,
        attachments: Mapping[str, StoredAttachment],
        outcome: OrchestratorOutcome,
    ) -> None:
        assert self._store is not None
        trace_writes: list[AnalysisTraceWrite] = []
        for trace in outcome.tool_traces:
            if trace.status == "succeeded" and trace.observation is not None:
                observation = {
                    "summary": trace.observation.summary,
                    "details": trace.observation.model_dump(mode="json")["details"],
                    "artifact_count": len(trace.observation.artifacts),
                }
            else:
                observation = {"error_code": "read_only_tool_error"}
            trace_writes.append(
                AnalysisTraceWrite(
                    tool_name=cast(ToolName, trace.tool_name),
                    side_effect="read_only",
                    normalized_arguments=dict(trace.normalized_arguments),
                    status=trace.status,
                    observation=observation,
                )
            )

        target_status: Literal[
            "needs_input",
            "failed",
            "awaiting_confirmation",
        ]
        plan_snapshot: PlanSnapshot | None = None
        if outcome.status in {"needs_input", "responded"}:
            target_status = "needs_input"
        elif outcome.status == "failed":
            target_status = "failed"
        elif outcome.status == "awaiting_confirmation" and outcome.plan is not None:
            target_status = "awaiting_confirmation"
        else:
            raise ValueError("analysis outcome is invalid")

        if target_status == "awaiting_confirmation":
            assert outcome.plan is not None
            plan_arguments = outcome.plan.model_dump(mode="json")["arguments"]
            if not isinstance(plan_arguments, dict):
                raise ValueError("plan arguments are invalid")
            attachment_ids = run.attachment_ids
            digest_payload = {
                "goal": run.goal,
                "attachments": [
                    {
                        "attachment_id": attachment_id,
                        "sha256": attachments[attachment_id].sha256,
                    }
                    for attachment_id in attachment_ids
                ],
                "tool_name": outcome.plan.tool_name,
                "normalized_arguments": plan_arguments,
            }
            input_digest = hashlib.sha256(
                json.dumps(
                    digest_payload,
                    ensure_ascii=False,
                    sort_keys=True,
                    separators=(",", ":"),
                ).encode("utf-8")
            ).hexdigest()
            plan_snapshot = PlanSnapshot(
                plan_version=run.plan_version + 1,
                tool_name=cast(ToolName, outcome.plan.tool_name),
                attachment_ids=attachment_ids,
                input_digest=input_digest,
                normalized_arguments=plan_arguments,
                steps=outcome.plan.steps,
                expected_artifacts=outcome.plan.expected_artifacts,
                warnings=outcome.plan.warnings,
            )

        self._store.commit_analysis_outcome(
            run.run_id,
            run.message_id,
            run.attachment_ids,
            outcome.message,
            tuple(trace_writes),
            target_status,
            plan_snapshot,
        )

    def _fail_analysis(
        self,
        run: TaskRun,
        public_message: str,
        code: str,
    ) -> None:
        del code
        assert self._store is not None
        try:
            self._store.commit_analysis_outcome(
                run.run_id,
                run.message_id,
                run.attachment_ids,
                public_message,
                (),
                "failed",
            )
        except InvalidStateTransitionError:
            return
        except Exception as error:
            logger.error(
                "TOS Agent analysis cleanup failed code=analysis_cleanup_failed error_type=%s",
                type(error).__name__,
            )

    def _fail_execution(
        self,
        run_id: str,
        pending_tool_call_id: str | None,
    ) -> None:
        assert self._store is not None
        try:
            self._store.complete_execution_failure(
                run_id,
                pending_tool_call_id,
                {"error_code": "execution_failed"},
                EXECUTION_FAILED_MESSAGE,
            )
        except InvalidStateTransitionError:
            return
        except Exception as error:
            logger.error(
                "TOS Agent execution cleanup failed code=execution_cleanup_failed error_type=%s",
                type(error).__name__,
            )

    def _validated_artifacts(
        self,
        run_id: str,
        output_dir: Path,
        artifacts: Sequence[ToolArtifact],
    ) -> tuple[tuple[str, Path, int, str], ...]:
        validated: list[tuple[str, Path, int, str]] = []
        names: set[str] = set()
        for artifact in artifacts:
            self._validate_windows_basename(artifact.safe_name)
            if artifact.extension not in SUPPORTED_ARTIFACT_EXTENSIONS:
                raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE)
            normalized_name = artifact.safe_name.casefold()
            if normalized_name in names:
                raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE)
            names.add(normalized_name)
            candidate = output_dir / artifact.safe_name
            try:
                if candidate.is_symlink():
                    raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE)
                resolved = candidate.resolve(strict=True)
                resolved.relative_to(output_dir)
                if resolved.parent != output_dir or not resolved.is_file():
                    raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE)
                digest = hashlib.sha256()
                size_bytes = 0
                with resolved.open("rb") as artifact_file:
                    while True:
                        chunk = artifact_file.read(UPLOAD_CHUNK_SIZE_BYTES)
                        if not chunk:
                            break
                        size_bytes += len(chunk)
                        digest.update(chunk)
                if (
                    candidate.is_symlink()
                    or candidate.resolve(strict=True) != resolved
                    or not resolved.is_file()
                    or size_bytes != artifact.size_bytes
                ):
                    raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE)
                validated.append(
                    (
                        artifact.safe_name,
                        resolved,
                        size_bytes,
                        digest.hexdigest(),
                    )
                )
            except UnsafeArtifactError:
                raise
            except (OSError, RuntimeError, TypeError, ValueError):
                raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE) from None
        if not validated:
            raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE)
        # run_id 在这里参与边界检查，防止调用方把别的 outputs 目录传入。
        if output_dir != self._run_output_dir(run_id):
            raise UnsafeArtifactError(INVALID_ARTIFACT_MESSAGE)
        return tuple(validated)

    def _build_tool_context(
        self,
        run: TaskRun,
        attachments: Mapping[str, StoredAttachment],
        classifications: Mapping[str, AttachmentClassification],
        data_scope: DataScope | None = None,
    ) -> ToolContext:
        return ToolContext(
            run_id=run.run_id,
            attachments=attachments,
            classifications=classifications,
            inputs_dir=self._run_inputs_dir(run.run_id),
            output_dir=self._run_output_dir(run.run_id),
            data_scope=data_scope,
        )

    def _tool_context_for_persisted_run(
        self,
        run: TaskRun,
        data_scope: DataScope | None = None,
    ) -> ToolContext:
        assert self._store is not None
        stored_attachments = tuple(
            self._store.get_attachment(attachment_id)
            for attachment_id in run.attachment_ids
        )
        validated_attachments = self._validated_run_attachments(run, stored_attachments)
        attachments = {
            attachment.attachment_id: attachment
            for attachment in validated_attachments
        }
        classifications = {
            attachment_id: AttachmentClassification(
                attachment_id=attachment.attachment_id,
                document_type=attachment.document_type,
                confidence=attachment.classification_confidence or 0,
                evidence=attachment.classification_evidence,
                warnings=attachment.classification_warnings,
            )
            for attachment_id, attachment in attachments.items()
        }
        return self._build_tool_context(run, attachments, classifications, data_scope)

    def _public_thread(self, thread: AgentThread) -> PublicAgentThread:
        assert self._store is not None
        return PublicAgentThread(
            thread_id=thread.thread_id,
            title=thread.title,
            messages=tuple(
                self._public_message(message)
                for message in self._store.list_messages(thread.thread_id)
            ),
            attachments=tuple(
                self._public_attachment(attachment)
                for attachment in self._store.list_attachments(thread.thread_id)
            ),
            runs=tuple(
                self._public_run(run)
                for run in self._store.list_runs(thread.thread_id)
            ),
            created_at=thread.created_at,
            updated_at=thread.updated_at,
        )

    def _public_run(self, run: TaskRun) -> PublicTaskRun:
        assert self._store is not None
        return PublicTaskRun(
            run_id=run.run_id,
            thread_id=run.thread_id,
            message_id=run.message_id,
            goal=run.goal,
            attachment_ids=run.attachment_ids,
            status=run.status,
            plan=self._public_plan(run.current_plan) if run.current_plan is not None else None,
            plan_version=run.plan_version,
            tool_calls=tuple(
                self._public_tool_call(call)
                for call in self._store.list_tool_calls(run.run_id)
            ),
            artifacts=tuple(
                self._public_artifact(artifact)
                for artifact in self._store.list_artifacts(run.run_id)
            ),
            created_at=run.created_at,
            updated_at=run.updated_at,
        )

    @staticmethod
    def _public_attachment(attachment: StoredAttachment) -> PublicAttachment:
        return PublicAttachment(
            attachment_id=attachment.attachment_id,
            name=attachment.original_name,
            size_bytes=attachment.size_bytes,
            sha256=attachment.sha256,
            document_type=attachment.document_type,
            confidence=attachment.classification_confidence,
            evidence=attachment.classification_evidence,
            warnings=attachment.classification_warnings,
            created_at=attachment.created_at,
        )

    @staticmethod
    def _public_message(message: AgentMessage) -> PublicAgentMessage:
        return PublicAgentMessage(
            message_id=message.message_id,
            thread_id=message.thread_id,
            role=message.role,
            content=message.content,
            attachment_ids=message.attachment_ids,
            created_at=message.created_at,
        )

    @staticmethod
    def _public_plan(plan: PlanSnapshot) -> PublicPlan:
        return PublicPlan(
            plan_version=plan.plan_version,
            tool_name=plan.tool_name,
            attachment_ids=plan.attachment_ids,
            normalized_arguments=dict(plan.normalized_arguments),
            steps=plan.steps,
            expected_artifacts=plan.expected_artifacts,
            warnings=plan.warnings,
        )

    @staticmethod
    def _public_tool_call(call: ToolCallRecord) -> PublicToolCall:
        return PublicToolCall(
            tool_call_id=call.tool_call_id,
            tool_name=call.tool_name,
            side_effect=call.side_effect,
            normalized_arguments=dict(call.normalized_arguments),
            status=call.status,
            observation=dict(call.observation) if call.observation is not None else None,
            created_at=call.created_at,
            finished_at=call.finished_at,
        )

    @staticmethod
    def _public_artifact(artifact: ArtifactRecord) -> PublicArtifact:
        return PublicArtifact(
            artifact_id=artifact.artifact_id,
            name=artifact.safe_name,
            size_bytes=artifact.size_bytes,
            sha256=artifact.sha256,
            created_at=artifact.created_at,
        )

    @staticmethod
    def _public_event(event: AgentEvent) -> PublicAgentEvent:
        return PublicAgentEvent(
            event_id=event.event_id,
            thread_id=event.thread_id,
            run_id=event.run_id,
            event_type=event.event_type,
            payload=dict(event.payload),
            created_at=event.created_at,
        )

    def _run_inputs_dir(self, run_id: str) -> Path:
        path = self._required_runs_root() / run_id / "inputs"
        return self._resolved_run_directory(path, run_id)

    def _run_output_dir(self, run_id: str) -> Path:
        path = self._required_runs_root() / run_id / "outputs"
        return self._resolved_run_directory(path, run_id)

    def _resolved_run_directory(self, path: Path, run_id: str) -> Path:
        try:
            run_root = self._resolved_run_root(run_id)
            if _is_reparse_boundary(path):
                raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
            resolved = path.resolve(strict=True)
            if resolved.parent != run_root or not resolved.is_dir():
                raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
            return resolved
        except UnsafeUploadError:
            raise
        except (OSError, RuntimeError, TypeError, ValueError):
            raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE) from None

    def _resolved_run_root(self, run_id: str) -> Path:
        try:
            runs_root = self._required_runs_root()
            raw_run_root = runs_root / run_id
            if _is_reparse_boundary(raw_run_root):
                raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
            resolved_run_root = raw_run_root.resolve(strict=True)
            if (
                resolved_run_root.parent != runs_root
                or not resolved_run_root.is_dir()
            ):
                raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
            return resolved_run_root
        except UnsafeUploadError:
            raise
        except (OSError, RuntimeError, TypeError, ValueError):
            raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE) from None

    def _validated_run_attachments(
        self,
        run: TaskRun,
        attachments: Sequence[StoredAttachment],
    ) -> tuple[StoredAttachment, ...]:
        """在分类或执行前把持久化附件重新锚定到当前 Run 的 inputs。"""

        inputs_dir = self._run_inputs_dir(run.run_id)
        self._run_output_dir(run.run_id)
        by_id = {attachment.attachment_id: attachment for attachment in attachments}
        if len(by_id) != len(attachments) or set(by_id) != set(run.attachment_ids):
            raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)

        validated: list[StoredAttachment] = []
        for attachment_id in run.attachment_ids:
            attachment = by_id[attachment_id]
            self._validate_windows_basename(attachment.original_name)
            if (
                attachment.attachment_id != attachment_id
                or attachment.thread_id != run.thread_id
                or Path(attachment.original_name).suffix.lower()
                not in SUPPORTED_UPLOAD_EXTENSIONS
            ):
                raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
            stored_path = Path(attachment.stored_path)
            try:
                if (
                    _is_reparse_boundary(stored_path)
                    or stored_path.name != attachment.original_name
                ):
                    raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
                resolved = stored_path.resolve(strict=True)
                if (
                    resolved.parent != inputs_dir
                    or not resolved.is_file()
                    or not stat.S_ISREG(resolved.stat().st_mode)
                ):
                    raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)
            except UnsafeUploadError:
                raise
            except (OSError, RuntimeError, TypeError, ValueError):
                raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE) from None
            validated.append(attachment)
        return tuple(validated)

    def _remove_new_run(self, run_id: str) -> None:
        shutil.rmtree(self._required_runs_root() / run_id, ignore_errors=True)

    @staticmethod
    def _remove_paths(paths: Sequence[Path]) -> None:
        for path in paths:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass

    def _required_runs_root(self) -> Path:
        if self._runs_root is None:
            raise AgentDisabledError(DISABLED_MESSAGE)
        return self._runs_root

    def _thread_lock(self, thread_id: str) -> threading.Lock:
        with self._locks_guard:
            return self._thread_locks.setdefault(thread_id, threading.Lock())

    def _acquire_run_lock(self, run_id: str) -> threading.Lock | None:
        with self._locks_guard:
            lock = self._run_locks.setdefault(run_id, threading.Lock())
        return lock if lock.acquire(blocking=False) else None

    def _release_run_lock(self, run_id: str, lock: threading.Lock) -> None:
        del run_id
        lock.release()

    def _require_enabled(self) -> None:
        if not self._enabled:
            raise AgentDisabledError(DISABLED_MESSAGE)

    @staticmethod
    def _validated_content(content: str) -> str:
        if type(content) is not str:
            raise AgentRequestError(INVALID_REQUEST_MESSAGE)
        normalized = content.strip()
        if not normalized or len(normalized) > 10_000:
            raise AgentRequestError(INVALID_REQUEST_MESSAGE)
        return normalized

    @staticmethod
    def _validate_windows_basename(value: str) -> None:
        invalid_characters = '<>:"/\\|?*'
        if (
            type(value) is not str
            or not value
            or len(value) > 255
            or value in {".", ".."}
            or value[-1] in {".", " "}
            or any(ord(character) < 32 for character in value)
            or any(character in invalid_characters for character in value)
            or value.split(".", 1)[0].upper() in _WINDOWS_RESERVED_STEMS
            or Path(value).name != value
        ):
            raise UnsafeUploadError(INVALID_UPLOAD_MESSAGE)

    @staticmethod
    def _ignore_orchestrator_event(event: dict[str, object]) -> None:
        del event


def build_tos_agent_service(config: TosAgentConfig | None = None) -> TosAgentService:
    """按本地配置构建 Service；关闭状态下不创建任何运行资源。"""

    resolved_config = config or load_tos_agent_config()
    if not resolved_config.enabled:
        return TosAgentService(resolved_config)

    gateway: ModelGateway | None = None
    try:
        store = TosAgentStore(resolved_config.data_dir / "agent.sqlite3")
        gateway = build_model_gateway(resolved_config)
        execution_service = JesscaExecutionService(
            JesscaModule(),
            str(resolved_config.data_dir / "shared-results"),
        )
        adapter = JesscaToolAdapter(execution_service)
        registry = build_registry(
            handlers={"execute_jessca_invoice_check": adapter.execute},
        )
        orchestrator = AgentOrchestrator(model=gateway, registry=registry)
        return TosAgentService(
            resolved_config,
            store=store,
            orchestrator=orchestrator,
            registry=registry,
            close_callback=gateway.close,
        )
    except Exception:
        if gateway is not None:
            gateway.close()
        raise


__all__ = [
    "AcceptedAgentRun",
    "AgentConflictError",
    "AgentDisabledError",
    "AgentRequestError",
    "ConfirmationChallengeResponse",
    "ConfirmRunRequest",
    "PublicAgentEvent",
    "PublicAgentMessage",
    "PublicAgentThread",
    "PublicAgentThreadSummary",
    "PublicArtifact",
    "PublicAttachment",
    "PublicPlan",
    "PublicTaskRun",
    "PublicToolCall",
    "TosAgentService",
    "UploadTooLargeError",
    "UnsafeArtifactError",
    "UnsafeUploadError",
    "build_tos_agent_service",
]
